import dataclasses
import json
import os
import time
from pathlib import Path

import httpx
import pytest

from lennatys.build import BuildRejected, build
from lennatys.build import country
from lennatys.build.__main__ import main
from lennatys.build.country import area_from_feature
from lennatys.build.manifest import SetInfo, Manifest, load_manifest, sha256_file, write_manifest
from lennatys.sources.ed269 import parse_ed269

FIX = Path(__file__).parent / "fixtures"
SETS = ("airspace", "uas", "aerial", "aerodromes", "obstacles")


def transport(empty: set[str] = frozenset(), seen: list | None = None):
    def handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if seen is not None:
            seen.append(req.headers["user-agent"])
        if "fi_asp" in url:
            if "airspace" in empty:
                return httpx.Response(200, json={"type": "FeatureCollection", "features": []})
            return httpx.Response(200, content=(FIX / "openaip_fi_sample.json").read_bytes())
        if "uas-reservations" in url:
            if "uas" in empty:
                return httpx.Response(200, json={"features": []})
            return httpx.Response(200, content=(FIX / "ed269_sample.json").read_bytes())
        if "fi_apt" in url:
            return httpx.Response(200, content=(FIX / "aerodromes_sample.json").read_bytes())
        if "instructions-for-aerial" in url:
            return httpx.Response(200, text=(FIX / "aerial_page.html").read_text(encoding="utf-8"))
        if ".kmz" in url.lower():
            return httpx.Response(200, content=(FIX / "aerial_sample.kmz").read_bytes())
        if "obstacles-suomi" in url:
            return httpx.Response(200, text=(FIX / "obstacles_page.html").read_text(encoding="utf-8"))
        if ".zip" in url:
            return httpx.Response(200, content=(FIX / "obstacles_sample.zip").read_bytes())
        return httpx.Response(503)
    return handler


def client(**kw):
    return httpx.Client(transport=httpx.MockTransport(transport(**kw)), follow_redirects=True)


def seed(out: Path) -> None:
    """A previous publish with the five country sets, for tests that rebuild a subset with `only`."""
    build(out, None, client())


def schema1_only(out: Path) -> None:
    """Turn a publish into the Stage 4 layout (version dir + {"version"} pointer only), so the
    next build reads its previous sets from the version dir (as on the first schema-2 build)."""
    import shutil
    v = json.loads((out / "current.json").read_text())["version"]
    shutil.rmtree(out / "blobs")
    shutil.rmtree(out / "index")
    (out / "current.json").write_text(json.dumps({"version": v}))


def version_dirs(out: Path) -> list[str]:
    return sorted(p.name for p in out.iterdir()
                  if p.is_dir() and not p.is_symlink() and p.name not in ("blobs", "index"))


def snapshot(d: Path) -> dict:
    cur = (d / "current").resolve()
    return {"->": cur.name, **{p.name: p.read_bytes() for p in sorted(cur.iterdir())}}


def test_country_sets_written_with_manifest(tmp_path):
    seen = []
    m = build(tmp_path / "out", None, client(seen=seen))
    assert set(seen) == {"flycheck-build/0.1"}
    mf = load_manifest(tmp_path / "out" / "current" / "manifest.json")
    assert mf.schema == 1 and mf.generated_at.endswith("Z")
    assert set(mf.sets) == set(SETS) == set(m.sets)
    for name in SETS:
        path = tmp_path / "out" / "current" / f"{name}.json"
        doc = json.loads(path.read_text(encoding="utf-8"))
        assert doc["type"] == "FeatureCollection"
        info = mf.sets[name]
        assert info.count == len(doc["features"]) > 0
        assert info.files == [f"{name}.json"]
        assert info.sha256[f"{name}.json"] == sha256_file(path)
        assert info.licence and info.source_url
    assert mf.sets["airspace"].licence == "CC BY-NC 4.0"


def test_feature_properties_roundtrip(tmp_path):
    build(tmp_path / "out", None, client())
    src = parse_ed269((FIX / "ed269_sample.json").read_bytes())
    doc = json.loads((tmp_path / "out" / "current" / "uas.json").read_text(encoding="utf-8"))
    got = [area_from_feature(f) for f in doc["features"]]
    assert len(got) == len(src) > 0
    for a, b in zip(src, got):
        assert (a.id, a.kind, a.floor, a.ceiling, a.activation, a.uas_max_agl_m, a.conditions) == \
               (b.id, b.kind, b.floor, b.ceiling, b.activation, b.uas_max_agl_m, b.conditions)
        assert a.geom.equals_exact(b.geom, 1e-9)


def test_empty_set_rejects_and_keeps_previous(tmp_path):
    out = tmp_path / "out"
    build(out, None, client())
    before = snapshot(out)
    with pytest.raises(BuildRejected, match="uas"):
        build(out, out, client(empty={"uas"}))
    assert snapshot(out) == before
    assert sorted(p.name for p in out.iterdir() if "tmp" in p.name) == []  # no temp leftovers
    assert main(["--out", str(out), "--previous", str(out)], client=client(empty={"uas"})) == 2
    assert snapshot(out) == before
    assert main(["--out", str(out), "--previous", str(out)], client=client()) == 0


def _prev_with_uas_count(tmp_path, n):
    prev = tmp_path / "prev"
    prev.mkdir()
    write_manifest(prev / "manifest.json", Manifest("2026-01-01T00:00:00Z", {
        "uas": SetInfo("2026-01-01T00:00:00Z", n, ["uas.json"], {}, "x", "u")}))
    return prev


@pytest.mark.parametrize("new,ok", [(85, False), (95, True)])
def test_count_drop_rejects(tmp_path, monkeypatch, new, ok):
    feat = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [25, 62]}, "properties": {}}
    spec = dataclasses.replace(country.SPECS["uas"], produce=lambda c: ([feat] * new, 0.0))
    monkeypatch.setitem(country.SPECS, "uas", spec)
    prev = _prev_with_uas_count(tmp_path, 100)
    if ok:
        m = build(tmp_path / "out", prev, client(), only={"uas"})
        assert m.sets["uas"].count == new
    else:
        with pytest.raises(BuildRejected, match="dropped"):
            build(tmp_path / "out", prev, client(), only={"uas"})
        assert not (tmp_path / "out" / "current").exists()


def test_skip_ratio_rejects(tmp_path, monkeypatch):
    feat = {"type": "Feature", "geometry": {"type": "Point", "coordinates": [25, 62]}, "properties": {}}
    seed(tmp_path / "out")
    spec = dataclasses.replace(country.SPECS["airspace"], produce=lambda c: ([feat], 0.05))
    monkeypatch.setitem(country.SPECS, "airspace", spec)
    with pytest.raises(BuildRejected, match="unparseable"):
        build(tmp_path / "out", None, client(), only={"airspace"})


def test_source_failure_rejects(tmp_path):
    c = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    with pytest.raises(BuildRejected):
        build(tmp_path / "out", None, c)
    assert not (tmp_path / "out" / "current").exists()


def test_only_carries_over_other_sets(tmp_path):
    out = tmp_path / "out"
    build(out, None, client())
    m = build(out, out, client(), only={"aerodromes"})
    assert set(m.sets) == set(SETS)
    assert (out / "current" / "uas.json").exists()


def test_no_contact_fields(tmp_path):
    build(tmp_path / "out", None, client())
    banned = {"phonenumber", "phone", "email", "contact", "zoneauthority", "authority"}
    flyk = (FIX / "flyk_announcements.json").read_text(encoding="utf-8")

    def walk(o, depth=0):
        if isinstance(o, dict):
            for k, v in o.items():
                assert k.lower() not in banned
                if k == "name":  # only the zone/place name directly in feature properties
                    assert isinstance(v, str) and depth == 3
                walk(v, depth + 1)
        elif isinstance(o, list):
            for v in o:
                walk(v, depth + 1)

    for p in (tmp_path / "out" / "current").glob("*.json"):
        text = p.read_text(encoding="utf-8")
        assert "phonenumber" not in text and "zoneAuthority" not in text
        assert "@" not in text.replace("@id", "")
        if p.name != "manifest.json":
            walk(json.loads(text))
    assert "0400000001" in flyk and "0400000001" not in "".join(
        p.read_text(encoding="utf-8") for p in (tmp_path / "out" / "current").glob("*.json"))


def test_publish_is_single_replace_and_prunes(tmp_path, monkeypatch):
    out = tmp_path / "out"
    calls = []
    real = os.replace
    monkeypatch.setattr(os, "replace", lambda a, b: (calls.append((str(a), str(b))), real(a, b))[1])
    versions = []
    for i in range(4):
        monkeypatch.setattr("lennatys.build._now", lambda i=i: f"2026-12-0{i + 1}T00:00:00Z")
        build(out, out, client())
        versions.append((out / "current").readlink().name)
    assert [c[1] for c in calls] == [str(out / "current"), str(out / "current.json")] * 4
    assert (out / "current").is_symlink()
    assert version_dirs(out) == versions[-2:]
    assert (out / "current").readlink().name == versions[-1]


def test_crash_before_replace_keeps_current(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    before = snapshot(out)
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")

    def boom(a, b):
        raise KeyboardInterrupt

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(KeyboardInterrupt):
        build(out, out, client())
    monkeypatch.undo()
    assert snapshot(out) == before
    assert version_dirs(out) == [(out / "current").readlink().name]


def test_only_rejects_corrupt_previous_file(tmp_path):
    out = tmp_path / "out"
    build(out, None, client())
    schema1_only(out)
    before = snapshot(out)
    (out / "current" / "uas.json").write_bytes(b"corrupt")
    with pytest.raises(BuildRejected, match="uas"):
        build(out, out, client(), only={"aerodromes"})
    assert main(["--out", str(out), "--previous", str(out), "--only", "aerodromes"], client=client()) == 2
    assert (out / "current").readlink().name == before["->"]


def test_only_rejects_missing_previous_file(tmp_path):
    out = tmp_path / "out"
    build(out, None, client())
    schema1_only(out)
    (out / "current" / "uas.json").unlink()
    assert main(["--out", str(out), "--previous", str(out), "--only", "aerodromes"], client=client()) == 2


def test_prune_error_does_not_undo_publish(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())

    def boom(*a, **k):
        raise OSError("disk")

    monkeypatch.setattr("lennatys.build._prune", boom)
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    build(out, out, client())
    assert (out / "current").readlink().name == "20261202T000000Z"
    assert (out / "current" / "manifest.json").exists()


def test_prune_never_removes_current_even_if_name_sorts_lowest(tmp_path, monkeypatch):
    out = tmp_path / "out"
    for day in ("05", "06", "01"):  # last build has the lowest name
        monkeypatch.setattr("lennatys.build._now", lambda day=day: f"2026-12-{day}T00:00:00Z")
        build(out, out, client())
        time.sleep(0.02)
    assert (out / "current").readlink().name == "20261201T000000Z"
    assert (out / "current" / "manifest.json").exists()
    assert len(version_dirs(out)) == 2


@pytest.mark.parametrize("bad", ["../x.json", "/etc/passwd"])
def test_carry_over_rejects_unsafe_names(tmp_path, bad):
    out = tmp_path / "out"
    build(out, None, client())
    schema1_only(out)
    mpath = out / "current" / "manifest.json"
    mf = load_manifest(mpath)
    mf.sets["uas"].files = [bad]
    write_manifest(mpath, mf)
    with pytest.raises(BuildRejected, match="unsafe"):
        build(out, out, client(), only={"aerodromes"})


# --- Stage 4: versioned pointer current.json ---
def test_current_json_names_the_symlink_target(tmp_path, monkeypatch):
    out = tmp_path / "out"
    for day in ("01", "02"):
        monkeypatch.setattr("lennatys.build._now", lambda day=day: f"2026-12-{day}T00:00:00Z")
        build(out, out, client())
        ptr = json.loads((out / "current.json").read_text(encoding="utf-8"))
        assert ptr["version"] == (out / "current").readlink().name == f"202612{day}T000000Z"
        assert ptr["schema"] == 2
        assert (out / ptr["version"] / "manifest.json").is_file()
    assert not list(out.glob("current.json.tmp*"))


def test_current_json_not_switched_when_publish_fails(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    before = (out / "current.json").read_bytes()
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    real = os.replace

    def boom(a, b):
        if str(b).endswith("current"):
            raise KeyboardInterrupt
        return real(a, b)

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(KeyboardInterrupt):
        build(out, out, client())
    monkeypatch.undo()
    assert (out / "current.json").read_bytes() == before
    assert not list(out.glob("current.json.tmp*"))


def test_pointer_only_layout_is_readable_as_previous(tmp_path, monkeypatch):
    """A copy without the symlink (e.g. static hosting) still serves as --previous via current.json."""
    out = tmp_path / "out"
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    (out / "current").unlink()
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-02T00:00:00Z")
    m = build(out, None, client(), only={"aerodromes"})
    assert set(m.sets) == set(SETS)


# --- final-fix: previous defaults to out ---

def _truncated_uas_client():
    inner = transport()

    def handler(req):
        r = inner(req)
        if "uas-reservations" in str(req.url):
            d = json.loads(r.content)
            d["features"] = d["features"][:1]
            return httpx.Response(200, json=d)
        return r
    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)


def test_out_twice_without_previous_gates_drop(tmp_path):
    out = tmp_path / "data"
    assert main(["--out", str(out)], client=client()) == 0
    n = load_manifest(out / "current").sets["uas"].count
    assert n > 2
    before = snapshot(out)
    assert main(["--out", str(out)], client=_truncated_uas_client()) == 2
    assert snapshot(out) == before


def test_build_default_previous_gates_drop(tmp_path):
    build(tmp_path / "o", None, client())
    with pytest.raises(BuildRejected, match="dropped"):
        build(tmp_path / "o", None, _truncated_uas_client())


def test_only_without_previous_manifest_exits_2(tmp_path):
    out = tmp_path / "data"
    assert main(["--out", str(out), "--only", "uas"], client=client()) == 2
    assert not (out / "current").exists()
    with pytest.raises(BuildRejected, match="previous"):
        build(out, None, client(), only={"uas"})


def test_publish_is_durable_fsyncs_files_dirs_and_pointer(tmp_path, monkeypatch):
    """A hard power-off after a publish must not leave an empty current.json or version file."""
    out = tmp_path / "out"
    events = []
    real_fsync, real_replace, real_rename = os.fsync, os.replace, os.rename

    def fsync(fd):
        events.append(("fsync", os.readlink(f"/proc/self/fd/{fd}")))
        real_fsync(fd)

    monkeypatch.setattr(os, "fsync", fsync)
    monkeypatch.setattr(os, "replace", lambda a, b: (events.append(("replace", str(b))), real_replace(a, b))[1])
    monkeypatch.setattr(os, "rename", lambda a, b: (events.append(("rename", str(b))), real_rename(a, b))[1])
    monkeypatch.setattr("lennatys.build._now", lambda: "2026-12-01T00:00:00Z")
    build(out, None, client())
    v = out / "20261201T000000Z"
    synced = lambda evs: [p for e, p in evs if e == "fsync"]  # noqa: E731
    i_ver = events.index(("rename", str(v)))
    i_ptr = events.index(("replace", str(out / "current.json")))
    # every file of the version and its directories are on disk before the version is renamed in
    before = synced(events[:i_ver])
    for f in v.rglob("*"):
        rel = f.relative_to(v).as_posix()
        assert any(".tmp-" in p and p.endswith("/" + rel) for p in before), rel
    assert any(p.rsplit("/", 1)[-1].startswith("20261201T000000Z.tmp-") for p in before)  # the dir itself
    # the renamed version dir entry, then the pointer content, before the pointer replace
    between = synced(events[i_ver:i_ptr])
    assert str(out) in between
    assert any(p.endswith("current.json.tmp") for p in between)
    # the directory entry of current.json after the replace
    assert str(out) in synced(events[i_ptr:])
    assert json.loads((out / "current.json").read_text())["version"] == v.name
    # schema 2: every blob and index (content and directory entry) is on disk before the pointer
    before_ptr = synced(events[:i_ptr])
    for f in [*(out / "blobs").iterdir(), *(out / "index").rglob("*.json")]:
        assert any(".tmp-" in p and p.rsplit("/", 1)[-1].startswith(f.name) for p in before_ptr), f
    assert str(out / "blobs") in before_ptr and str(out / "index") in before_ptr
