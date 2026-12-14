"""Static data build: slow-changing sources -> GeoJSON files + manifest (FlyCheck Stage 2)."""

import fcntl
import json
import logging
import os
import re
import shutil
import tempfile
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import httpx

from . import layout, osm, population
from .country import MAX_DROP_OTHER, MAX_SKIP_RATIO, SPECS, feature_collection_bytes
from .grid import write_grid
from .manifest import Manifest, SetInfo, load_manifest, sha256_file, write_manifest

log = logging.getLogger(__name__)
USER_AGENT = "flycheck-build/0.1"


class BuildRejected(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _now() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _gate_drop(name: str, count: int, prev: Manifest | None, max_drop: float) -> None:
    old = prev.sets.get(name) if prev else None
    if old and old.count and count < (1 - max_drop) * old.count:
        raise BuildRejected(f"{name}: count dropped {old.count} -> {count} (> {max_drop:.0%})")


GRID_SETS = {
    "landuse": (osm.LICENCE, osm.SOURCE_URL),
    "powerlines": (osm.LICENCE, osm.SOURCE_URL),
    "population": (population.LICENCE, population.SOURCE_URL),
}


def _build_grid(name: str, client: httpx.Client, pbf: Path | None, prev: Manifest | None,
                tmp: Path, now: str) -> SetInfo:
    licence, source_url = GRID_SETS[name]
    try:
        if name == "population":
            features = population.population_features(client)
        else:
            features = (osm.landuse_features if name == "landuse" else osm.powerline_features)(pbf)
    except Exception as exc:  # never log URL/message
        raise BuildRejected(f"{name}: source failed ({type(exc).__name__})") from None
    if not features:
        raise BuildRejected(f"{name}: empty set")
    _gate_drop(name, len(features), prev, MAX_DROP_OTHER)
    write_grid(tmp / name, features)
    files = sorted(p.relative_to(tmp).as_posix() for p in (tmp / name).iterdir())
    return SetInfo(generated_at=now, count=len(features), files=files,
                   sha256={f: sha256_file(tmp / f) for f in files}, licence=licence, source_url=source_url)


def _build_country(name: str, client: httpx.Client, prev: Manifest | None, tmp: Path, now: str) -> SetInfo:
    spec = SPECS[name]
    try:
        features, skip_ratio, *rest = spec.produce(client)
    except Exception as exc:  # source failed or unparseable: never log URL/message
        raise BuildRejected(f"{name}: source failed ({type(exc).__name__})") from None
    as_of = rest[0].strftime("%Y-%m-%dT%H:%M:%SZ") if rest and rest[0] is not None else None
    old = prev.sets.get(name) if prev else None
    if as_of is not None and old is not None and old.generated_at >= as_of:
        raise BuildRejected(f"{name}: relay copy not newer than the published set")
    if not features:
        raise BuildRejected(f"{name}: empty set")
    if spec.check_skips and skip_ratio > MAX_SKIP_RATIO:
        raise BuildRejected(f"{name}: {skip_ratio:.1%} of features unparseable (> {MAX_SKIP_RATIO:.0%})")
    _gate_drop(name, len(features), prev, spec.max_drop)
    fname = f"{name}.json"
    (tmp / fname).write_bytes(feature_collection_bytes(features))
    return SetInfo(generated_at=as_of or now, count=len(features), files=[fname],
                   sha256={fname: sha256_file(tmp / fname)}, licence=spec.licence, source_url=spec.source_url)


_VERSION = re.compile(r"\d{8}T\d{6}Z(-\d+)?")
KEEP_VERSIONS = 2


def _pointer(path: Path) -> Path | None:
    """The version dir named by `path/current.json` ({"version": <dir name>}), if valid and present."""
    try:
        v = json.loads((path / "current.json").read_text(encoding="utf-8")).get("version")
    except (OSError, ValueError, AttributeError):
        return None
    if not isinstance(v, str) or not _VERSION.fullmatch(v) or not (path / v).is_dir():
        return None
    return path / v


def resolve(path: Path) -> Path:
    """The directory holding a build's files: the version named by `path/current.json`, else
    `path/current` (the symlink) if it exists, else `path` itself."""
    path = Path(path)
    ptr = _pointer(path)
    if ptr is not None:
        return ptr.resolve()
    cur = path / "current"
    return cur.resolve() if cur.exists() else path


def _fsync_path(path: Path) -> None:
    """fsync a file or a directory (a directory: its entries, e.g. a rename into it)."""
    flags = os.O_RDONLY | (getattr(os, "O_DIRECTORY", 0) if path.is_dir() else 0)
    fd = os.open(path, flags)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _fsync_tree(root: Path) -> None:
    """fsync every file and directory under `root`, deepest first, then `root` itself."""
    for p in sorted(root.rglob("*"), key=lambda p: len(p.parts), reverse=True):
        if not p.is_symlink():
            _fsync_path(p)
    _fsync_path(root)


def _publish(out_dir: Path, doc: dict, version: str | None) -> None:
    """Atomically point `out_dir/current` (symlink; only with a legacy `version` dir) and then
    `out_dir/current.json` (the schema-2 pointer the phone reads; also names `version` for clients
    of the version-dir layout) at the new publish, one os.replace each. The pointer is written
    before the switch, so a failure there leaves both unchanged."""
    link = out_dir / "current.tmp"
    if link.is_symlink() or link.exists():
        link.unlink()
    ptr = out_dir / "current.json.tmp"
    try:
        with open(ptr, "w", encoding="utf-8") as f:
            f.write(json.dumps(doc, separators=(",", ":")))
            f.flush()
            os.fsync(f.fileno())  # never an empty current.json after a power cut
        os.chmod(ptr, 0o644)
        if version is not None:
            os.symlink(version, link)  # relative target: out_dir stays relocatable
            os.replace(link, out_dir / "current")
        os.replace(ptr, out_dir / "current.json")
        _fsync_path(out_dir)  # the replaces themselves
    finally:
        if ptr.exists():
            ptr.unlink()


def _prune(out_dir: Path, keep: set[str]) -> None:
    """Keep the `keep` versions plus the newest others (by mtime) up to KEEP_VERSIONS in total."""
    others = sorted((p for p in out_dir.iterdir()
                     if p.is_dir() and not p.is_symlink() and _VERSION.fullmatch(p.name)
                     and p.name not in keep),
                    key=lambda p: p.stat().st_mtime, reverse=True)
    for old in others[max(KEEP_VERSIONS - len(keep), 0):]:
        shutil.rmtree(old, ignore_errors=True)


PRUNE_AFTER_S = 2 * 86_400  # unreferenced blobs/indexes: clients of an older pointer still finish


def _prune_layout(out_dir: Path, now: float | None = None) -> None:
    """Delete blobs and indexes the current pointer does not reference and nobody wrote or reused
    for PRUNE_AFTER_S (a reused file's mtime is refreshed), plus leftover temp files. Nothing when
    the pointer cannot be read."""
    keep = layout.referenced(out_dir)
    if not keep:
        return
    cutoff = (time.time() if now is None else now) - PRUNE_AFTER_S
    files = [*(out_dir / "blobs").glob("*"), *(out_dir / "index").glob("*/*")]
    for p in files:
        if p.is_file() and p not in keep and p.stat().st_mtime < cutoff:
            p.unlink(missing_ok=True)


Reader = Callable[[str, str | None], bytes]


def _previous(previous: Path) -> tuple[Manifest | None, Reader | None]:
    """The previous publish at `previous` (schema 2, else a schema-1 version dir / manifest dir)
    and a reader of its files by (path, sha256) that verifies the digest."""
    previous = Path(previous)
    if layout.is_schema2(previous):
        try:
            m, _ = layout.load(previous)
        except (OSError, ValueError, KeyError, TypeError):
            raise BuildRejected("previous manifest unreadable") from None
        return m, lambda rel, sha: layout.read_blob(previous, sha or "")
    prev_dir = resolve(previous)
    if not (prev_dir / "manifest.json").exists():
        return None, None
    try:
        m = load_manifest(prev_dir)
    except (ValueError, KeyError, TypeError):
        raise BuildRejected("previous manifest unreadable") from None

    def read(rel: str, sha: str | None) -> bytes:
        data = (prev_dir / rel).read_bytes()
        if layout.sha256_bytes(data) != sha:
            raise layout.LayoutError("mismatch")
        return data
    return m, read


def _carry_over(info: SetInfo, read: Reader, out_dir: Path, tmp: Path, name: str, materialize: bool) -> None:
    """A set not rebuilt: every file verified against the previous publish, its blob present in
    `out_dir`, and (legacy layout) copied into the new version dir."""
    for f in info.files:
        if not layout.safe_rel(f):
            raise BuildRejected(f"{name}: unsafe file name in previous manifest")
        sha = info.sha256.get(f)
        try:
            data = read(f, sha)
        except FileNotFoundError:
            raise BuildRejected(f"{name}: previous file {f} is missing") from None
        except (OSError, ValueError):
            raise BuildRejected(f"{name}: previous file {f} does not match the previous manifest") from None
        layout.write_blob(out_dir, sha, data)
        if materialize:
            (tmp / f).parent.mkdir(parents=True, exist_ok=True)
            (tmp / f).write_bytes(data)


def _write_set(out_dir: Path, tmp: Path, info: SetInfo) -> None:
    """Blobs of a rebuilt set (its files in `tmp`)."""
    for f in info.files:
        layout.write_blob(out_dir, info.sha256[f], (tmp / f).read_bytes())


LOCK_NAME = ".build.lock"


def build(out_dir: Path, previous: Path | None, client: httpx.Client,
          only: set[str] | None = None, pbf: Path | None = None,
          with_population: bool = False, legacy: bool = True) -> Manifest:
    """One build at a time per `out_dir` (flock on OUT/.build.lock, non-blocking): a second one
    raises BuildRejected before touching anything; the lock covers build, publish and pruning.
    See _build."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(out_dir / LOCK_NAME, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise BuildRejected(f"another build is running on {out_dir}") from None
        return _build(out_dir, previous, client, only, pbf, with_population, legacy)
    finally:
        os.close(fd)  # releases the lock


def _build(out_dir: Path, previous: Path | None, client: httpx.Client,
           only: set[str] | None, pbf: Path | None, with_population: bool, legacy: bool) -> Manifest:
    """Build and publish into `out_dir` (layout: lennatys.build.layout, schema 2): new blobs, the
    set indexes, then `out_dir/current.json` last. With `legacy`, also the schema-1 version dir
    `out_dir/<version>/` (files + manifest.json) and the `current` symlink, for clients of that
    layout (current.json then also names the version).

    Without `only`: the country sets, plus landuse/powerlines when `pbf` is given, plus population
    when `with_population`. `only` may name any set (landuse/powerlines need `pbf`) and needs a previous manifest.
    `previous` defaults to `out_dir` when it has a publish."""
    out_dir = Path(out_dir)
    if previous is None and ((out_dir / "current").exists() or _pointer(out_dir) is not None
                             or layout.is_schema2(out_dir)):
        previous = out_dir  # gate and carry over against the last publish by default
    prev, read_prev = _previous(previous) if previous else (None, None)
    if only is not None and prev is None and not {*SPECS, *GRID_SETS} <= only:
        raise BuildRejected("--only needs a previous manifest to carry the other sets over")
    unknown = (only or set()) - set(SPECS) - set(GRID_SETS)
    if unknown:
        raise BuildRejected(f"unknown sets: {sorted(unknown)}")
    if only is None:
        names = list(SPECS) + (["landuse", "powerlines"] if pbf else []) + (["population"] if with_population else [])
    else:
        names = [n for n in (*SPECS, *GRID_SETS) if n in only]
    if pbf is None and {"landuse", "powerlines"} & set(names):
        raise BuildRejected("landuse/powerlines need --pbf")
    now = _now()
    out_dir.mkdir(parents=True, exist_ok=True)
    version = now.replace("-", "").replace(":", "")
    n = 0
    while (out_dir / version).exists():
        n += 1
        version = f"{now.replace('-', '').replace(':', '')}-{n}"
    for stale in out_dir.glob("*.tmp-*"):  # leftovers of a killed build
        shutil.rmtree(stale, ignore_errors=True)
    for stale in [*out_dir.glob("blobs/*.tmp-*"), *out_dir.glob("index/*/*.tmp-*")]:
        if stale.stat().st_mtime < time.time() - 3600:
            stale.unlink(missing_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=version + ".tmp-", dir=out_dir))
    final = out_dir / version

    def ua(request: httpx.Request) -> None:
        request.headers["User-Agent"] = USER_AGENT

    hooks = client.event_hooks.setdefault("request", [])
    hooks.append(ua)
    published = False
    try:
        manifest = Manifest(generated_at=now)
        for name in names:
            manifest.sets[name] = (_build_grid(name, client, pbf, prev, tmp, now) if name in GRID_SETS
                                   else _build_country(name, client, prev, tmp, now))
            _write_set(out_dir, tmp, manifest.sets[name])
        if prev and read_prev is not None:  # sets that were not rebuilt
            for name, info in prev.sets.items():
                if name not in manifest.sets:
                    _carry_over(info, read_prev, out_dir, tmp, name, materialize=legacy)
                    manifest.sets[name] = info
        indexes = {name: (layout.write_index(out_dir, name, layout.index_bytes(name, info))[0], info)
                   for name, info in manifest.sets.items()}
        for d in [out_dir / "blobs", *(out_dir / "index" / name for name in indexes), out_dir / "index"]:
            _fsync_path(d)  # the blob/index renames are on disk before the pointer names them
        _fsync_path(out_dir)
        doc = layout.pointer_doc(now, indexes, version if legacy else None)
        if legacy:
            write_manifest(tmp / "manifest.json", manifest)
            os.chmod(tmp, 0o755)
            _fsync_tree(tmp)  # the version's files are on disk before anything points at them
            os.rename(tmp, final)
            _fsync_path(out_dir)
        else:
            shutil.rmtree(tmp, ignore_errors=True)
        try:
            _publish(out_dir, doc, version if legacy else None)
        except BaseException:
            cur = out_dir / "current"
            if legacy and not (cur.is_symlink() and cur.readlink().name == version):
                shutil.rmtree(final, ignore_errors=True)  # not switched: drop the new version
            raise
        published = True
        return manifest
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    finally:
        hooks.remove(ua)
        if published:  # after the switch: pruning problems never undo the publish
            try:
                cur = out_dir / "current"
                keep = {version} if legacy else set()
                if cur.is_symlink():
                    keep.add(cur.readlink().name)
                _prune(out_dir, keep)
                _prune_layout(out_dir)
            except Exception as exc:
                log.warning("pruning old versions failed (%s)", type(exc).__name__)
