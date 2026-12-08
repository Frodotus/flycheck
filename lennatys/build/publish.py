"""Publish a content-addressed build (lennatys.build.layout, schema 2) to Cloudflare R2 (S3 API).

    python -m lennatys.build.publish --data OUT --target r2 [--bucket flycheck-data] [--dry-run]

Uploads only the blobs and indexes the bucket does not have yet (key listing), in the order
blobs -> indexes -> current.json; current.json goes last (and without the legacy `version` key),
so a failure part-way leaves the live pointer untouched. Before anything is uploaded the new
build is checked against the REMOTE current.json with the build gates (empty set, count drop);
a rejected publish uploads nothing. Takes the build lock of OUT.

Credentials: env R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, or (local use)
`--cf-token-file PATH --cf-token-name NAME` with R2_ACCOUNT_ID: the S3 key pair is derived from a
Cloudflare API token (access key id = token id, secret = sha256 hex of the token). Secrets are
never printed.
"""

import argparse
import fcntl
import hashlib
import json
import os
import sys
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from . import LOCK_NAME, BuildRejected, layout
from .country import MAX_DROP_OTHER, SPECS

DEFAULT_BUCKET = "flycheck-data"
UPLOAD_WORKERS = 16
IMMUTABLE = "public, max-age=31536000, immutable"
NO_CACHE = "no-cache"
JSON = "application/json"
CF_API = "https://api.cloudflare.com/client/v4"


class CredentialsError(Exception):
    pass


@dataclass(frozen=True)
class Credentials:
    account_id: str
    access_key_id: str
    secret_access_key: str = field(repr=False)

    @property
    def endpoint(self) -> str:
        return f"https://{self.account_id}.r2.cloudflarestorage.com"


def credentials_from_env(env: Mapping[str, str]) -> Credentials:
    names = ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
    missing = [n for n in names if not env.get(n)]
    if missing:
        raise CredentialsError(f"missing environment: {', '.join(missing)}")
    return Credentials(*(env[n] for n in names))


def credentials_from_token_file(path: Path, name: str, account_id: str, client: httpx.Client) -> Credentials:
    """S3 credentials of the Cloudflare account API token `name` (a `name=token` line of `path`):
    access key id = the token id (GET /accounts/{id}/tokens/verify), secret = sha256 hex of the token."""
    token = None
    try:
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            key, sep, val = line.partition("=")
            if sep and key.strip() == name:
                token = val.strip()
    except OSError:
        raise CredentialsError("cannot read the token file") from None
    if not token:
        raise CredentialsError(f"no token named {name!r} in the token file")
    try:
        r = client.get(f"{CF_API}/accounts/{account_id}/tokens/verify", headers={"Authorization": f"Bearer {token}"})
        tid = r.json()["result"]["id"]
    except Exception:  # never include the request (it carries the token)
        raise CredentialsError("token verification failed") from None
    if r.status_code != 200 or not isinstance(tid, str) or not tid:
        raise CredentialsError("token verification failed")
    return Credentials(account_id, tid, hashlib.sha256(token.encode()).hexdigest())


def make_client(creds: Credentials):
    import boto3
    from botocore.config import Config
    return boto3.client("s3", endpoint_url=creds.endpoint, aws_access_key_id=creds.access_key_id,
                        aws_secret_access_key=creds.secret_access_key, region_name="auto",
                        config=Config(max_pool_connections=UPLOAD_WORKERS + 4))


@dataclass
class Result:
    uploaded: list[str] = field(default_factory=list)
    would_upload: list[str] = field(default_factory=list)
    unchanged: bool = False  # the remote already has exactly these entries: nothing was written


def _remote_keys(client, bucket: str, prefix: str) -> set[str]:
    keys: set[str] = set()
    for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
        keys |= {o["Key"] for o in page.get("Contents", [])}
    return keys


def _remote_pointer(client, bucket: str) -> dict | None:
    try:
        body = client.get_object(Bucket=bucket, Key="current.json")["Body"].read()
    except Exception as exc:
        if getattr(exc, "response", {}).get("Error", {}).get("Code") in ("NoSuchKey", "404"):
            return None
        raise
    try:
        return layout.parse_pointer(body)
    except layout.LayoutError:
        raise BuildRejected("remote current.json unparseable") from None


def _gate(new: dict, remote: dict | None) -> None:
    for name, e in new["sets"].items():
        count = e.get("count")
        if not count:
            raise BuildRejected(f"{name}: empty set")
        old = (remote or {"sets": {}})["sets"].get(name)
        max_drop = SPECS[name].max_drop if name in SPECS else MAX_DROP_OTHER
        if old and old.get("count") and count < (1 - max_drop) * old["count"]:
            raise BuildRejected(f"{name}: count dropped {old['count']} -> {count} (> {max_drop:.0%})")
    for name in (remote or {"sets": {}})["sets"]:
        if name not in new["sets"]:
            raise BuildRejected(f"{name}: set missing from the new build")


def publish(out: Path, client, bucket: str = DEFAULT_BUCKET, dry_run: bool = False,
            only: set[str] | None = None) -> Result:
    """Upload `out` to `bucket` (see the module docstring). Raises BuildRejected (gates, unreadable
    build, another build running) before uploading anything. With `only`, just those sets are uploaded
    and the pointer keeps the remote entries of all other sets (read again right before it is
    written), so concurrent workflows publishing different sets never roll each other back."""
    out = Path(out)
    if not out.is_dir():
        raise BuildRejected(f"{out} is not a directory")
    fd = os.open(out / LOCK_NAME, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise BuildRejected(f"another build is running on {out}") from None
        return _publish(out, client, bucket, dry_run, set(only) if only else None)
    finally:
        os.close(fd)


def _merged(ptr: dict, remote: dict | None, only: set[str] | None) -> dict:
    """The pointer to write: the local build's entries (all, or for `only` just those) over the remote's."""
    if not only:
        return ptr
    sets = {n: e for n, e in (remote or {"sets": {}})["sets"].items() if n not in only}
    sets.update({n: ptr["sets"][n] for n in only})
    return {**ptr, "sets": sets}


def _publish(out: Path, client, bucket: str, dry_run: bool, only: set[str] | None = None) -> Result:
    try:
        manifest, ptr = layout.load(out)
        if only and not only <= set(ptr["sets"]):
            raise BuildRejected("--only names a set that is not in the build")
        for name, info in manifest.sets.items():
            if only and name not in only:
                continue
            for sha in info.sha256.values():
                layout.read_blob(out, sha)  # verified: what we upload is what the digest names
    except (OSError, ValueError, KeyError, TypeError):
        raise BuildRejected("local build unreadable or inconsistent") from None
    ptr.pop("version", None)  # the legacy schema-1 key stays local
    remote = _remote_pointer(client, bucket)
    if only and remote is None:
        raise BuildRejected("--only needs a published current.json (first publish is a full one)")
    _gate(_merged(ptr, remote, only), remote)
    names = only or set(manifest.sets)
    have = _remote_keys(client, bucket, "blobs/") | _remote_keys(client, bucket, "index/")
    blobs = sorted({sha for n, i in manifest.sets.items() if n in names for sha in i.sha256.values()})
    plan: list[tuple[str, Path, bool]] = [(f"blobs/{s}", layout.blob_path(out, s), True) for s in blobs]
    plan += [(f"index/{n}/{e['index']}.json", layout.index_path(out, n, e["index"]), False)
             for n, e in sorted(ptr["sets"].items()) if n in names]
    plan = [p for p in plan if p[0] not in have]
    res = Result()
    if not plan and remote is not None and _merged(ptr, remote, only)["sets"] == remote["sets"]:
        res.unchanged = True  # no new current.json (its version would change every hour for nothing)
        return res
    if dry_run:
        res.would_upload = [k for k, _, _ in plan] + ["current.json"]
        return res
    def put(item: tuple[str, Path, bool]) -> str:
        key, path, is_blob = item
        extra = {"ContentEncoding": "gzip"} if is_blob else {}
        client.put_object(Bucket=bucket, Key=key, Body=path.read_bytes(), ContentType=JSON,
                          CacheControl=IMMUTABLE, **extra)
        return key

    # Parallel PUTs (a first publish is ~20k objects): all blobs, then the indexes naming them;
    # every one must succeed before the pointer.
    with ThreadPoolExecutor(max_workers=UPLOAD_WORKERS) as pool:
        for phase in (True, False):
            res.uploaded.extend(pool.map(put, [p for p in plan if p[2] is phase]))
    if only:  # whoever published meanwhile keeps their sets
        remote = _remote_pointer(client, bucket)
        if remote is None:
            raise BuildRejected("remote current.json vanished during publish")
        _gate(_merged(ptr, remote, only), remote)
    doc = _merged(ptr, remote, only)
    client.put_object(Bucket=bucket, Key="current.json", Body=json.dumps(doc, separators=(",", ":")).encode(),
                      ContentType=JSON, CacheControl=NO_CACHE)
    res.uploaded.append("current.json")
    return res


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m lennatys.build.publish")
    ap.add_argument("--data", required=True, type=Path, help="build output root (OUT)")
    ap.add_argument("--target", required=True, choices=["r2"])
    ap.add_argument("--bucket", default=DEFAULT_BUCKET)
    ap.add_argument("--only", help="comma-separated sets this build rebuilt: upload just those and keep the "
                                   "remote entries of the others (merge-safe for concurrent publishers)")
    ap.add_argument("--dry-run", action="store_true", help="list what would be uploaded; upload nothing")
    ap.add_argument("--cf-token-file", type=Path, help="derive the S3 credentials from a Cloudflare API token "
                                                       "(file of name=token lines; needs R2_ACCOUNT_ID)")
    ap.add_argument("--cf-token-name", help="the token's name in --cf-token-file")
    args = ap.parse_args(argv)
    try:
        if args.cf_token_file:
            account = os.environ.get("R2_ACCOUNT_ID")
            if not account or not args.cf_token_name:
                raise CredentialsError("--cf-token-file needs --cf-token-name and R2_ACCOUNT_ID")
            with httpx.Client(timeout=30) as http:
                creds = credentials_from_token_file(args.cf_token_file, args.cf_token_name, account, http)
        else:
            creds = credentials_from_env(os.environ)
    except CredentialsError as e:
        print(f"credentials: {e}", file=sys.stderr)
        return 2
    try:
        res = publish(args.data, make_client(creds), args.bucket, args.dry_run,
                      {x.strip() for x in args.only.split(",") if x.strip()} if args.only else None)
    except BuildRejected as e:
        print(f"publish rejected: {e.reason}", file=sys.stderr)
        return 2
    if res.unchanged:
        print("unchanged: remote current.json already matches; nothing uploaded")
    elif args.dry_run:
        print(f"dry run: would upload {len(res.would_upload)} objects")
        for k in res.would_upload:
            print(f"  {k}")
    else:
        print(f"uploaded {len(res.uploaded)} objects to {args.bucket}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
