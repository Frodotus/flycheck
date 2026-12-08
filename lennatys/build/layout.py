"""Content-addressed publish layout (schema 2, FlyCheck Stage 6).

    OUT/blobs/<sha256>                 a set file (GeoJSON), stored gzip; <sha256> = digest of the
                                       uncompressed bytes (what a client verifies after HTTP
                                       Content-Encoding: gzip decoding). Immutable.
    OUT/index/<set>/<sha256>.json      one set: {"schema": 2, "set", "generated_at", "count",
                                       "licence", "source_url", "files": {path: sha256}}; <sha256>
                                       = digest of the index bytes. Immutable.
    OUT/current.json                   {"schema": 2, "generated_at", "sets": {name: {"index": sha,
                                       "generated_at", "count", "licence"}}}; written last. May
                                       also carry "version" (the schema-1 version dir, while that
                                       layout is still written for older clients).

A rebuilt set whose files did not change produces the same blobs and the same index, so an
hourly `--only uas` publish adds one uas blob, one uas index and a new current.json.
"""

import gzip
import json
import os
import re
import tempfile
from pathlib import Path

from .manifest import Manifest, SetInfo

SCHEMA = 2
HEX64 = re.compile(r"[0-9a-f]{64}")
SET_NAME = re.compile(r"[a-z][a-z0-9_-]*")
POINTER_KEYS = ("index", "generated_at", "count", "licence")


class LayoutError(ValueError):
    pass


def sha256_bytes(data: bytes) -> str:
    import hashlib
    return hashlib.sha256(data).hexdigest()


def safe_rel(f: object) -> bool:
    return isinstance(f, str) and bool(f) and not Path(f).is_absolute() and ".." not in Path(f).parts \
        and "\\" not in f


def index_bytes(name: str, info: SetInfo) -> bytes:
    doc = {"schema": SCHEMA, "set": name, "generated_at": info.generated_at, "count": info.count,
           "licence": info.licence, "source_url": info.source_url,
           "files": {f: info.sha256[f] for f in info.files}}
    return json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def pointer_doc(generated_at: str, sets: dict[str, tuple[str, SetInfo]], version: str | None = None) -> dict:
    """current.json for `sets` = {name: (index sha, info)}."""
    doc: dict = {"schema": SCHEMA, "generated_at": generated_at,
                 "sets": {name: {"index": sha, "generated_at": info.generated_at, "count": info.count,
                                 "licence": info.licence} for name, (sha, info) in sets.items()}}
    if version is not None:
        doc["version"] = version
    return doc


def is_schema2(out: Path) -> bool:
    """`out/current.json` exists and says schema 2 (whatever else is in it)."""
    try:
        d = json.loads((Path(out) / "current.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return isinstance(d, dict) and d.get("schema") == SCHEMA


def parse_pointer(text: str | bytes) -> dict:
    """current.json (schema 2) -> the validated document; LayoutError when malformed."""
    try:
        d = json.loads(text)
    except ValueError:
        raise LayoutError("current.json unparseable") from None
    if not isinstance(d, dict) or d.get("schema") != SCHEMA or not isinstance(d.get("generated_at"), str) \
            or not isinstance(d.get("sets"), dict):
        raise LayoutError("current.json: bad shape")
    for name, e in d["sets"].items():
        if not SET_NAME.fullmatch(name) or not isinstance(e, dict) or not all(k in e for k in POINTER_KEYS) \
                or not isinstance(e["index"], str) or not HEX64.fullmatch(e["index"]) \
                or not isinstance(e["generated_at"], str):
            raise LayoutError(f"current.json: bad set {name!r}")
    return d


def parse_index(data: bytes, name: str, entry: dict) -> SetInfo:
    """An index file (already verified against its digest) -> SetInfo; LayoutError when malformed
    or not the set/time the pointer names."""
    try:
        d = json.loads(data)
    except ValueError:
        raise LayoutError(f"{name}: index unparseable") from None
    files = d.get("files") if isinstance(d, dict) else None
    if not isinstance(files, dict) or d.get("set") != name or d.get("generated_at") != entry["generated_at"]:
        raise LayoutError(f"{name}: bad index")
    for f, sha in files.items():
        if not safe_rel(f) or not isinstance(sha, str) or not HEX64.fullmatch(sha):
            raise LayoutError(f"{name}: unsafe file entry in index")
    return SetInfo(generated_at=d["generated_at"], count=d.get("count"), files=list(files),
                   sha256=dict(files), licence=d.get("licence"), source_url=d.get("source_url"))


def blob_path(out: Path, sha: str) -> Path:
    if not HEX64.fullmatch(sha):
        raise LayoutError("bad digest")
    return Path(out) / "blobs" / sha


def index_path(out: Path, name: str, sha: str) -> Path:
    if not HEX64.fullmatch(sha) or not SET_NAME.fullmatch(name):
        raise LayoutError("bad index name")
    return Path(out) / "index" / name / f"{sha}.json"


def read_blob(out: Path, sha: str) -> bytes:
    """The uncompressed bytes of blob `sha`; LayoutError when they do not match the digest.
    OSError when missing."""
    try:
        data = gzip.decompress(blob_path(out, sha).read_bytes())
    except (EOFError, gzip.BadGzipFile, OSError) as exc:
        if isinstance(exc, FileNotFoundError):
            raise
        raise LayoutError("blob unreadable") from None
    if sha256_bytes(data) != sha:
        raise LayoutError("blob does not match its digest")
    return data


def read_index(out: Path, name: str, sha: str) -> bytes:
    data = index_path(out, name, sha).read_bytes()
    if sha256_bytes(data) != sha:
        raise LayoutError(f"{name}: index does not match its digest")
    return data


def load(out: Path) -> tuple[Manifest, dict]:
    """The published sets of `out` (schema 2) as a Manifest, plus the pointer document. Raises
    (OSError/LayoutError) when current.json or an index is missing or does not verify."""
    ptr = parse_pointer((Path(out) / "current.json").read_bytes())
    m = Manifest(generated_at=ptr["generated_at"], schema=SCHEMA)
    for name, e in ptr["sets"].items():
        m.sets[name] = parse_index(read_index(out, name, e["index"]), name, e)
    return m, ptr


def _write_new(dst: Path, data: bytes) -> None:
    """Write `data` to `dst` via a temp file in the same dir: fsynced, 0644, renamed in."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=dst.name + ".tmp-", dir=dst.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o644)
        os.rename(tmp, dst)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def write_blob(out: Path, sha: str, data: bytes) -> bool:
    """Store `data` (uncompressed, digest `sha`) as blobs/<sha>, gzip. An existing blob that
    verifies is kept (False; its mtime is refreshed, so pruning keeps it); one that does not
    (corrupt, truncated, unreadable) is rewritten atomically (True)."""
    if sha256_bytes(data) != sha:
        raise LayoutError("blob data does not match its digest")
    dst = blob_path(out, sha)
    if dst.is_file():
        try:
            read_blob(out, sha)
            os.utime(dst)
            return False
        except (OSError, ValueError):
            pass  # repaired below
    _write_new(dst, gzip.compress(data, compresslevel=6, mtime=0))
    return True


def write_index(out: Path, name: str, data: bytes) -> tuple[str, bool]:
    """As write_blob, for an index (stored plain): an existing one that verifies is kept."""
    sha = sha256_bytes(data)
    dst = index_path(out, name, sha)
    if dst.is_file():
        try:
            read_index(out, name, sha)
            os.utime(dst)
            return sha, False
        except (OSError, ValueError):
            pass  # repaired below
    _write_new(dst, data)
    return sha, True


def referenced(out: Path) -> set[Path]:
    """Every blob and index file the current pointer of `out` references (empty when unreadable)."""
    try:
        m, ptr = load(out)
    except (OSError, ValueError):
        return set()
    keep = {index_path(out, n, e["index"]) for n, e in ptr["sets"].items()}
    for info in m.sets.values():
        keep |= {blob_path(out, s) for s in info.sha256.values()}
    return keep
