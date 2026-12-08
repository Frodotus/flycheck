"""Download the published data tree over plain HTTPS (public, no credentials) so that CI can build
incrementally: `python -m lennatys.build.pull --base https://data.flycheck.fi --out OUT`.

Writes exactly the layout the build writes (blobs/<sha>, index/<set>/<sha>.json, current.json last)
after verifying every sha256. When the host has no current.json yet (first publish) it fails
clearly: the first publish is done locally.
"""

import argparse
import gzip
import sys
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

from . import USER_AGENT, layout

DEFAULT_BASE = "https://data.flycheck.fi"
WORKERS = 32


class PullError(Exception):
    pass


def _get(http: httpx.Client, base: str, rel: str) -> bytes:
    try:
        r = http.get(f"{base.rstrip('/')}/{rel}")
    except httpx.HTTPError as e:
        raise PullError(f"{rel}: {type(e).__name__}") from None
    if r.status_code != 200:
        raise PullError(f"{rel}: HTTP {r.status_code}")
    return r.content


def _blob(http: httpx.Client, base: str, out: Path, sha: str) -> bool:
    try:
        layout.read_blob(out, sha)
        return False  # already here and verified
    except (OSError, ValueError):
        pass
    data = _get(http, base, f"blobs/{sha}")
    if layout.sha256_bytes(data) != sha:  # served as raw gzip (no Content-Encoding)
        try:
            data = gzip.decompress(data)
        except (OSError, EOFError, zlib.error):
            pass
    if layout.sha256_bytes(data) != sha:
        raise PullError(f"blobs/{sha}: does not verify against its digest")
    return layout.write_blob(out, sha, data)


def pull(base: str, out: Path, http: httpx.Client, sets: set[str] | None = None) -> int:
    """Mirror the published tree into `out`; returns the number of objects written. With `sets`,
    only those sets' blobs are downloaded (every index and current.json are still written)."""
    out = Path(out)
    ptr_bytes = _get(http, base, "current.json")
    try:
        ptr = layout.parse_pointer(ptr_bytes)
    except layout.LayoutError as e:
        raise PullError(f"current.json: {e}") from None
    written = 0
    blobs: set[str] = set()
    for name, e in ptr["sets"].items():
        data = _get(http, base, f"index/{name}/{e['index']}.json")
        if layout.sha256_bytes(data) != e["index"]:
            raise PullError(f"index/{name}: does not verify against its digest")
        try:
            info = layout.parse_index(data, name, e)
        except layout.LayoutError as err:
            raise PullError(str(err)) from None
        written += layout.write_index(out, name, data)[1]
        if sets is None or name in sets:
            blobs |= set(info.sha256.values())
    with ThreadPoolExecutor(WORKERS) as pool:
        written += sum(pool.map(lambda s: _blob(http, base, out, s), sorted(blobs)))
    layout._write_new(out / "current.json", ptr_bytes)  # pointer last
    return written + 1


def main(argv=None, client: httpx.Client | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m lennatys.build.pull")
    ap.add_argument("--base", default=DEFAULT_BASE, help="public data host (default %(default)s)")
    ap.add_argument("--out", required=True, type=Path)
    args = ap.parse_args(argv)
    own = client is None
    http = client or httpx.Client(timeout=60, follow_redirects=True, headers={"User-Agent": USER_AGENT},
                                   limits=httpx.Limits(max_connections=WORKERS, max_keepalive_connections=WORKERS))
    try:
        n = pull(args.base, args.out, http)
    except PullError as e:
        print(f"pull failed: {e}", file=sys.stderr)
        return 2
    finally:
        if own:
            http.close()
    print(f"pulled {n} objects into {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
