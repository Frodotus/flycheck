"""Content-addressed data layout (schema 2, FlyCheck Stage 6 Task 1): blobs by sha256 (gzip),
per-set indexes, current.json written last. An hourly `--only uas` publish adds only the new uas
blob and index and replaces current.json; StaticStore answers the same from schema 2 as from the
schema-1 version dir of the same build; /data/ serves blobs gzip-encoded and immutable."""

import gzip
import json
import os
import shutil
import time
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from lennatys.api import create_app
from lennatys.build import BuildRejected, build, layout
from lennatys.build import population as pop_mod
from lennatys.build.__main__ import main
from lennatys.build.manifest import load_manifest, sha256_file
from lennatys.build.static_store import MAX_AGE_S, StaticStore
from lennatys.config import Settings
from tests.test_api import clock
from tests.test_build_country import SETS, client, transport
from tests.test_static_store import ALL_SETS, NOW, OSM, all_client

TS = "%Y-%m-%dT%H:%M:%SZ"


def _uas_renamed_client(base_handler):
    """Like `base_handler`, but every UAS zone name changes (same count: no gate)."""
    def handler(req: httpx.Request) -> httpx.Response:
        r = base_handler(req)
        if "uas-reservations" in str(req.url) and r.status_code == 200:
            d = json.loads(r.read())
            for f in d["features"]:
                f["name"] = f.get("name", "") + " B"
            return httpx.Response(200, json=d)
        return r
    return handler


def _all_handler():
    return all_client()._transport.handler  # type: ignore[attr-defined]


@pytest.fixture(scope="module")
def full(tmp_path_factory):
    """A schema-2 publish of every set (with the legacy version dir), built at NOW."""
    tmp = tmp_path_factory.mktemp("layout")
    pbf = tmp / "x.osm"
    pbf.write_text(OSM)
    saved, pop_mod._sleep = pop_mod._sleep, lambda s: None
    try:
        mp = pytest.MonkeyPatch()
        mp.setattr("lennatys.build._now", lambda: NOW.strftime(TS))
        build(tmp / "out", None, all_client(), only=ALL_SETS, pbf=pbf)
        mp.undo()
    finally:
        pop_mod._sleep = saved
    return tmp / "out"


def _files(out: Path) -> dict[str, bytes]:
    """Every file of the schema-2 layout (blobs, indexes, current.json), by path."""
    got = {"current.json": (out / "current.json").read_bytes()}
    for top in ("blobs", "index"):
        for p in (out / top).rglob("*"):
            if p.is_file():
                got[p.relative_to(out).as_posix()] = p.read_bytes()
    return got


def test_layout_blobs_indexes_and_pointer(full):
    out = full
    ptr = json.loads((out / "current.json").read_text())
    assert ptr["schema"] == 2 and ptr["generated_at"] == NOW.strftime(TS)
    assert set(ptr["sets"]) == ALL_SETS
    legacy = out / ptr["version"]  # still written for clients of the version-dir layout
    m1 = load_manifest(legacy)
    for name, e in ptr["sets"].items():
        assert set(e) == {"index", "generated_at", "count", "licence"}
        raw = (out / "index" / name / f"{e['index']}.json").read_bytes()
        assert layout.sha256_bytes(raw) == e["index"]
        idx = json.loads(raw)
        assert idx["set"] == name and idx["generated_at"] == e["generated_at"] == m1.sets[name].generated_at
        assert idx["count"] == e["count"] == m1.sets[name].count
        assert idx["files"] == m1.sets[name].sha256 and list(idx["files"]) == m1.sets[name].files
        assert idx["source_url"] == m1.sets[name].source_url and e["licence"] == m1.sets[name].licence
        for rel, sha in idx["files"].items():
            stored = (out / "blobs" / sha).read_bytes()
            assert stored[:2] == b"\x1f\x8b"  # gzip
            assert gzip.decompress(stored) == (legacy / rel).read_bytes()
    assert not list(out.rglob("*.tmp-*"))


def test_hourly_uas_rebuild_adds_only_the_uas_blob_index_and_pointer(full, tmp_path, monkeypatch):
    out = tmp_path / "out"
    shutil.copytree(full, out, symlinks=True)
    before = _files(out)
    old_uas = json.loads(before["current.json"])["sets"]["uas"]
    monkeypatch.setattr("lennatys.build._now", lambda: "2099-01-01T00:00:00Z")
    c = httpx.Client(transport=httpx.MockTransport(_uas_renamed_client(_all_handler())))
    assert main(["--out", str(out), "--only", "uas"], client=c) == 0  # as the hourly timer runs it
    after = _files(out)
    added = set(after) - set(before)
    changed = {k for k in set(after) & set(before) if after[k] != before[k]}
    assert set(before) <= set(after)  # nothing removed (the old version stays readable)
    assert changed == {"current.json"}
    ptr = json.loads(after["current.json"])
    new_uas = ptr["sets"]["uas"]
    idx = json.loads(after[f"index/uas/{new_uas['index']}.json"])
    assert added == {f"index/uas/{new_uas['index']}.json", *(f"blobs/{s}" for s in idx["files"].values())}
    assert len(added) == 2 and new_uas["index"] != old_uas["index"]
    old_ptr = json.loads(before["current.json"])
    assert {k: v for k, v in ptr["sets"].items() if k != "uas"} == \
           {k: v for k, v in old_ptr["sets"].items() if k != "uas"}


def test_unchanged_uas_rebuild_adds_only_its_index(full, tmp_path, monkeypatch):
    out = tmp_path / "out"
    shutil.copytree(full, out, symlinks=True)
    before = _files(out)
    monkeypatch.setattr("lennatys.build._now", lambda: "2099-01-01T00:00:00Z")
    build(out, None, all_client(), only={"uas"})
    after = _files(out)
    added = set(after) - set(before)
    assert len(added) == 1 and next(iter(added)).startswith("index/uas/")  # new generated_at only


def test_no_legacy_layout_and_readable_as_previous(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    assert main(["--out", str(out), "--no-legacy"], client=client()) == 0
    assert sorted(p.name for p in out.iterdir()) == [".build.lock", "blobs", "current.json", "index"]
    assert "version" not in json.loads((out / "current.json").read_text())
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    m = build(out, None, client(), only={"aerodromes"}, legacy=False)
    assert set(m.sets) == set(SETS)
    lm, _ = layout.load(out)
    assert lm.sets["uas"].generated_at == "2026-12-01T00:00:00Z"
    assert lm.sets["aerodromes"].generated_at == "2026-12-02T00:00:00Z"
    s = StaticStore(out, lambda: NOW)
    assert any(a.source == "traficom" for a in s.areas())


def test_first_schema2_build_carries_over_from_a_schema1_publish(tmp_path, monkeypatch):
    """The live dir before the switch: current.json = {"version"} only."""
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    v = json.loads((out / "current.json").read_text())["version"]
    shutil.rmtree(out / "blobs")
    shutil.rmtree(out / "index")
    (out / "current.json").write_text(json.dumps({"version": v}))
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    m = build(out, None, client(), only={"uas"})
    assert set(m.sets) == set(SETS)
    lm, ptr = layout.load(out)
    assert ptr["sets"]["airspace"]["generated_at"] == "2026-12-01T00:00:00Z"
    for info in lm.sets.values():
        for sha in info.sha256.values():
            assert layout.read_blob(out, sha)


@pytest.mark.parametrize("damage", ["corrupt", "missing"])
def test_corrupt_previous_blob_rejects_and_keeps_pointer(tmp_path, damage):
    out = tmp_path / "out"
    build(out, None, client())
    before = (out / "current.json").read_bytes()
    sha = json.loads((out / "index" / "uas" / (json.loads(before)["sets"]["uas"]["index"] + ".json"))
                     .read_text())["files"]["uas.json"]
    if damage == "corrupt":
        (out / "blobs" / sha).write_bytes(gzip.compress(b"corrupt"))
    else:
        (out / "blobs" / sha).unlink()
    with pytest.raises(BuildRejected, match="uas"):
        build(out, None, client(), only={"aerodromes"})
    assert (out / "current.json").read_bytes() == before


def test_failed_pointer_write_leaves_the_old_pointer_live(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client(), legacy=False)
    before = (out / "current.json").read_bytes()
    real = os.replace

    def boom(a, b):
        if str(b).endswith("current.json"):
            raise OSError("disk full")
        return real(a, b)

    monkeypatch.setattr(os, "replace", boom)
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    c = httpx.Client(transport=httpx.MockTransport(_uas_renamed_client(transport())))
    with pytest.raises(OSError):
        build(out, None, c, only={"uas"}, legacy=False)
    monkeypatch.undo()
    assert (out / "current.json").read_bytes() == before
    assert "uas" not in StaticStore(out, lambda: NOW).stale(datetime(2026, 12, 1, 1, tzinfo=UTC))
    layout.load(out)  # everything the old pointer names is still there
    assert not list(out.glob("current.json.tmp*"))


def test_prune_removes_only_old_unreferenced_files(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client(), legacy=False)
    first = _files(out)
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    c = httpx.Client(transport=httpx.MockTransport(_uas_renamed_client(transport())))
    build(out, None, c, only={"uas"}, legacy=False)
    gone = {k for k in first if k != "current.json" and (out / k) not in layout.referenced(out)}
    assert len(gone) == 2  # the old uas blob + index: recent, kept
    assert all((out / k).exists() for k in gone)
    old = time.time() - 3 * 86_400
    for k in gone:
        os.utime(out / k, (old, old))
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-03T00:00:00Z")
    build(out, None, client(), only={"aerodromes"}, legacy=False)
    assert not any((out / k).exists() for k in gone)
    layout.load(out)
    StaticStore(out, lambda: NOW)


# --- StaticStore reads schema 2 -----------------------------------------------------------------
POINTS = [(60.1725, 24.9350), (60.1725, 24.9425), (61.7625, 24.0350), (62.0020, 25.0000),
          (62.0020, 24.9940), (60.0401, 25.5050), (60.06, 25.505), (60.2293, 24.9119),
          (63.5, 28.0), (60.1863, 24.8669), (62.2, 25.005)]


def test_static_store_schema2_equals_schema1(full, tmp_path):
    v1 = tmp_path / "v1"
    shutil.copytree(full / json.loads((full / "current.json").read_text())["version"], v1)
    v2 = tmp_path / "v2"
    shutil.copytree(full / "blobs", v2 / "blobs")
    shutil.copytree(full / "index", v2 / "index")
    ptr = json.loads((full / "current.json").read_text())
    del ptr["version"]
    (v2 / "current.json").write_text(json.dumps(ptr))
    a, b = StaticStore(v1, lambda: NOW), StaticStore(v2, lambda: NOW)
    assert a.stale(NOW) == b.stale(NOW) == set()
    assert a.areas() == b.areas() and a.aerial() == b.aerial() and a.aerodromes() == b.aerodromes()
    for lat, lon in POINTS:
        assert a.context(lat, lon, NOW) == b.context(lat, lon, NOW), (lat, lon)
        assert a.landuse_near(lat, lon) == b.landuse_near(lat, lon)
        assert a.density(lat, lon, NOW) == b.density(lat, lon, NOW)


def _v2_copy(full: Path, dst: Path) -> Path:
    shutil.copytree(full / "blobs", dst / "blobs")
    shutil.copytree(full / "index", dst / "index")
    shutil.copy(full / "current.json", dst / "current.json")
    return dst


def test_static_store_schema2_corrupt_blob_or_index_marks_set_stale(full, tmp_path):
    d = _v2_copy(full, tmp_path / "d")
    ptr = json.loads((d / "current.json").read_text())
    idx = json.loads((d / "index" / "uas" / f"{ptr['sets']['uas']['index']}.json").read_text())
    (d / "blobs" / idx["files"]["uas.json"]).write_bytes(gzip.compress(b'{"features": []}'))
    (d / "index" / "aerial" / f"{ptr['sets']['aerial']['index']}.json").unlink()
    pop = json.loads((d / "index" / "population" / f"{ptr['sets']['population']['index']}.json").read_text())
    cell = next(s for s in pop["files"].values()
                if b"5200" in gzip.decompress((d / "blobs" / s).read_bytes()))
    (d / "blobs" / cell).write_bytes(b"not gzip")
    s = StaticStore(d, lambda: NOW)
    assert {"uas", "aerial", "population"} <= s.stale(NOW)
    assert "airspace" not in s.stale(NOW)
    assert not any(a.source == "traficom" for a in s.areas()) and s.aerial() == ()
    assert s.density(60.1725, 24.9350) is None


def test_static_store_schema2_bad_pointer_serves_nothing(full, tmp_path):
    d = _v2_copy(full, tmp_path / "d")
    for bad in ("{", '{"schema": 2}', '{"schema": 2, "generated_at": "x", "sets": {"uas": {"index": "../x"}}}'):
        (d / "current.json").write_text(bad)
        s = StaticStore(d, lambda: NOW)
        assert s.stale(NOW) == set(MAX_AGE_S) and s.areas() == []


# --- /data/ serves the layout ---------------------------------------------------------------------
def _app(data_dir):
    return TestClient(create_app(Settings(data_dir=data_dir), clock))


def test_data_serves_blobs_gzip_immutable_and_indexes(full):
    c = _app(full)
    ptr = c.get("/data/current.json", headers={"Accept-Encoding": "gzip"})
    assert ptr.status_code == 200 and ptr.headers["cache-control"] == "no-cache"
    e = ptr.json()["sets"]["uas"]
    r = c.get(f"/data/index/uas/{e['index']}.json", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and "immutable" in r.headers["cache-control"]
    assert layout.sha256_bytes(r.content) == e["index"]
    sha = r.json()["files"]["uas.json"]
    stored = (full / "blobs" / sha).read_bytes()
    b = c.get(f"/data/blobs/{sha}", headers={"Accept-Encoding": "gzip, deflate"})
    assert b.status_code == 200 and b.headers["content-encoding"] == "gzip"
    assert b.headers["content-length"] == str(len(stored))  # passed through, not re-compressed
    assert "immutable" in b.headers["cache-control"] and "max-age=31536000" in b.headers["cache-control"]
    assert layout.sha256_bytes(b.content) == sha  # decoded by the client
    # a client that does not take gzip gets the plain bytes
    p = c.get(f"/data/blobs/{sha}", headers={"Accept-Encoding": "identity"})
    assert p.status_code == 200 and "content-encoding" not in p.headers
    assert layout.sha256_bytes(p.content) == sha


@pytest.mark.parametrize("path", [
    "blobs/" + "0" * 64, "blobs/abc", "blobs/" + "A" * 64, "blobs/x/" + "0" * 64,
    "index/uas/" + "0" * 64 + ".json", "index/uas", "blobs", "index",
    "index/UAS/" + "0" * 64 + ".json"])
def test_data_rejects_unknown_or_unsafe_layout_paths(full, path):
    assert _app(full).get(f"/data/{path}").status_code == 404


def test_data_blob_tmp_files_are_not_served(full):
    sha = next(p.name for p in (full / "blobs").iterdir())
    (full / "blobs" / f"{sha}.tmp-x").write_bytes(b"x")
    try:
        assert _app(full).get(f"/data/blobs/{sha}.tmp-x").status_code == 404
    finally:
        (full / "blobs" / f"{sha}.tmp-x").unlink()


def test_sha256_file_and_bytes_agree(tmp_path):
    p = tmp_path / "f"
    p.write_bytes(b"abc")
    assert sha256_file(p) == layout.sha256_bytes(b"abc")


# --- fix round 1 ------------------------------------------------------------------------------------
def _uas_blob(out: Path) -> Path:
    ptr = json.loads((out / "current.json").read_text())
    idx = json.loads((out / "index" / "uas" / f"{ptr['sets']['uas']['index']}.json").read_text())
    return out / "blobs" / idx["files"]["uas.json"]


@pytest.mark.parametrize("damage", [b"not gzip", gzip.compress(b'{"features": []}'), b""])
def test_corrupt_existing_blob_is_repaired_by_a_rebuild(tmp_path, monkeypatch, damage):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client(), legacy=False)
    blob = _uas_blob(out)
    good = blob.read_bytes()
    blob.write_bytes(damage)
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    assert main(["--out", str(out), "--only", "uas", "--no-legacy"], client=client()) == 0  # same content
    assert _uas_blob(out) == blob
    assert gzip.decompress(blob.read_bytes()) == gzip.decompress(good)
    layout.read_blob(out, blob.name)  # verifies
    assert "uas" not in StaticStore(out, lambda: NOW).stale(datetime(2026, 12, 2, 1, tzinfo=UTC))
    assert not list(out.rglob("*.tmp-*"))


def test_write_index_repairs_a_corrupt_existing_index(tmp_path):
    data = b'{"x":1}'
    sha, new = layout.write_index(tmp_path, "uas", data)
    assert new
    p = layout.index_path(tmp_path, "uas", sha)
    p.write_bytes(b'{"x":2}')
    assert layout.write_index(tmp_path, "uas", data) == (sha, True)
    assert p.read_bytes() == data
    assert layout.write_index(tmp_path, "uas", data) == (sha, False)


def test_write_blob_refuses_data_not_matching_the_digest(tmp_path):
    with pytest.raises(layout.LayoutError):
        layout.write_blob(tmp_path, layout.sha256_bytes(b"a"), b"b")


def test_a_second_concurrent_build_is_refused_without_touching_anything(tmp_path, monkeypatch, capsys):
    import fcntl
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    tmp_left = out / "20261130T000000Z.tmp-left"  # another build's work dir: must survive
    tmp_left.mkdir()
    old = time.time() - 3 * 86_400
    junk = out / "blobs" / ("e" * 64)
    junk.write_bytes(b"x")
    os.utime(junk, (old, old))
    before = {p: p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name != ".build.lock"}
    fd = os.open(out / ".build.lock", os.O_RDWR)
    fcntl.flock(fd, fcntl.LOCK_EX)  # the other build
    try:
        monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
        assert main(["--out", str(out), "--only", "uas"], client=client()) == 2
        assert "another build is running" in capsys.readouterr().err
        with pytest.raises(BuildRejected, match="another build"):
            build(out, None, client(), only={"uas"})
    finally:
        os.close(fd)
    after = {p: p.read_bytes() for p in out.rglob("*") if p.is_file() and p.name != ".build.lock"}
    assert after == before and tmp_left.is_dir() and junk.exists()
    build(out, None, client(), only={"uas"})  # lock released: builds again
    assert not junk.exists()


def test_prune_keeps_old_files_the_live_pointer_references(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client(), legacy=False)
    live = sorted(layout.referenced(out))
    assert live and any(p.parent.name == "blobs" for p in live) and any(p.parent.parent.name == "index" for p in live)
    old = time.time() - 30 * 86_400
    for p in live:
        os.utime(p, (old, old))
    from lennatys.build import _prune_layout
    _prune_layout(out)
    assert all(p.exists() for p in live)
    layout.load(out)
    assert StaticStore(out, lambda: NOW).stale(datetime(2026, 12, 1, 1, tzinfo=UTC)) == {"landuse", "powerlines", "population"}


def test_data_corrupt_blob_for_an_identity_client_is_404(full, tmp_path):
    d = _v2_copy(full, tmp_path / "d")
    sha = next(p.name for p in (d / "blobs").iterdir())
    (d / "blobs" / sha).write_bytes(b"not gzip")
    assert _app(d).get(f"/data/blobs/{sha}", headers={"Accept-Encoding": "identity"}).status_code == 404
