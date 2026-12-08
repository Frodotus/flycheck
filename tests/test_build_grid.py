import json
import re
from pathlib import Path

import httpx
import pytest

from lennatys.build import BuildRejected, build
from lennatys.build.grid import cell_of, cells_for_bbox, write_grid
from lennatys.build.manifest import load_manifest, sha256_file
from tests.test_build_country import client as country_client, seed
from tests.test_landuse import OSM


def test_cell_of_constants():
    assert cell_of(19.0, 59.0) == (0, 0)
    assert cell_of(23.76, 61.50) == (47, 50)
    assert cells_for_bbox((19.05, 59.02, 19.15, 59.07)) == [(0, 0), (0, 1), (1, 0), (1, 1)]


def test_feature_in_every_touched_cell(tmp_path):
    poly = {"type": "Polygon", "coordinates": [[[19.05, 59.02], [19.15, 59.02], [19.15, 59.07],
                                                [19.05, 59.07], [19.05, 59.02]]]}
    far = {"type": "Point", "coordinates": [19.01, 59.01]}
    feats = [{"type": "Feature", "geometry": poly, "properties": {"a": 1}},
             {"type": "Feature", "geometry": far, "properties": {}}]
    n = write_grid(tmp_path / "s", feats)
    assert n == 4
    assert json.loads((tmp_path / "s" / "index.json").read_text())["cells"] == ["0_0", "0_1", "1_0", "1_1"]
    for c in ("0_0", "0_1", "1_0", "1_1"):
        doc = json.loads((tmp_path / "s" / f"{c}.json").read_text())
        assert any(f["properties"] == {"a": 1} and f["id"] == 0 for f in doc["features"])
    assert not (tmp_path / "s" / "5_5.json").exists()


def test_landuse_and_powerlines_from_osm_fixture(tmp_path, sleeps):
    pbf = tmp_path / "x.osm"
    pbf.write_text(OSM)
    seed(tmp_path / "out")
    m = build(tmp_path / "out", None, country_client(), only={"landuse", "powerlines"}, pbf=pbf)
    cur = tmp_path / "out" / "current"
    assert {"landuse", "powerlines"} <= set(m.sets)
    for name in ("landuse", "powerlines"):
        info = load_manifest(cur).sets[name]
        assert "%s/index.json" % name in info.files
        for f in info.files:
            assert sha256_file(cur / f) == info.sha256[f]
    lu = m.sets["landuse"]
    assert lu.count == 2 and lu.licence == "ODbL 1.0"
    feats = [f for fn in lu.files if not fn.endswith("index.json")
             for f in json.loads((cur / fn).read_text())["features"]]
    assert {f["properties"]["kind"] for f in feats} == {"residential", "recreational"}
    assert any(f["properties"]["name"] == "Väinölä" for f in feats)
    pl = m.sets["powerlines"]
    assert pl.count == 1
    pf = json.loads((cur / [f for f in pl.files if not f.endswith("index.json")][0]).read_text())["features"][0]
    assert set(pf["properties"]) == {"power", "voltage"} and pf["properties"]["power"] == "line"
    with pytest.raises(BuildRejected):
        build(tmp_path / "o2", None, country_client(), only={"landuse"})  # no pbf


def square(lon, lat, d=0.009):
    return [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]]


def wfs(fail_chunk=None, seen=None):
    cells = {  # (lon, lat) -> (grid_id, residents)
        (19.25, 59.12): ("1kmN6540E0100", 12),
        (23.76, 61.50): ("1kmN6822E0328", 340),
    }

    def handler(req: httpx.Request) -> httpx.Response:
        assert req.headers["user-agent"] == "flycheck-build/0.1"
        m = re.search(r"bbox=([\d.]+),([\d.]+),([\d.]+),([\d.]+),urn", str(req.url))
        la0, lo0, la1, lo1 = map(float, m.groups())  # lat,lon axis order
        if seen is not None:
            seen.append((lo0, la0))
        if fail_chunk and fail_chunk[0] == (lo0, la0):
            return httpx.Response(500)
        feats = [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": square(lo, la)},
                  "properties": {"grd_id": gid, "vaesto": r}}
                 for (lo, la), (gid, r) in cells.items() if lo0 <= lo <= lo1 and la0 <= la <= la1]
        return httpx.Response(200, json={"type": "FeatureCollection", "features": feats})
    return handler


def test_population_chunks(tmp_path, sleeps):
    seen = []
    c = httpx.Client(transport=httpx.MockTransport(wfs(seen=seen)))
    seed(tmp_path / "out")
    m = build(tmp_path / "out", None, c, only={"population"})
    assert len(seen) == 26 * 45 and seen[0] == (19.0, 59.0)  # sequential 0.5 x 0.25 chunks
    info = m.sets["population"]
    assert info.count == 2 and info.licence == "CC BY 4.0"
    cur = tmp_path / "out" / "current" / "population"
    assert json.loads((cur / "index.json").read_text())["cells"] == ["2_2", "47_50"]
    f = json.loads((cur / "47_50.json").read_text())["features"][0]
    assert f["properties"] == {"grid_id": "1kmN6822E0328", "residents": 340}
    assert f["geometry"]["type"] == "Polygon"
    # a failing chunk rejects the whole build
    bad = httpx.Client(transport=httpx.MockTransport(wfs(fail_chunk=[(25.5, 62.0)])))
    with pytest.raises(BuildRejected):
        build(tmp_path / "out", None, bad, only={"population"})
    assert load_manifest(tmp_path / "out" / "current").sets["population"].count == 2


# --- fix round 1 ---

from lennatys.build import population as pop_mod


@pytest.fixture
def sleeps(monkeypatch):
    calls = []
    monkeypatch.setattr(pop_mod, "_sleep", calls.append)
    return calls


def flaky(fail_times, chunk=(25.5, 62.0)):
    inner, n = wfs(), {"k": 0}

    def handler(req):
        m = re.search(r"bbox=([\d.]+),([\d.]+),", str(req.url))
        if (float(m.group(2)), float(m.group(1))) == chunk and n["k"] < fail_times:
            n["k"] += 1
            return httpx.Response(502)
        return inner(req)
    return handler


def test_population_chunk_retries(tmp_path, sleeps):
    c = httpx.Client(transport=httpx.MockTransport(flaky(1)))
    seed(tmp_path / "a")
    m = build(tmp_path / "a", None, c, only={"population"})
    assert m.sets["population"].count == 2
    assert 1 in sleeps and sleeps.count(0.2) >= 1170 - 1
    c = httpx.Client(transport=httpx.MockTransport(flaky(2)))
    seed(tmp_path / "b")
    build(tmp_path / "b", None, c, only={"population"})  # 2 retries are allowed
    assert 3 in sleeps
    c = httpx.Client(transport=httpx.MockTransport(flaky(3)))
    seed(tmp_path / "c")
    with pytest.raises(BuildRejected):
        build(tmp_path / "c", None, c, only={"population"})


def grid_set_build(tmp_path, name_dir, feats_by_name):
    pbf = tmp_path / "x.osm"
    pbf.write_text(OSM)
    return pbf


def test_grid_gating_empty_and_drop(tmp_path, monkeypatch):
    from lennatys.build import osm
    def pts(n):
        return [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [19.01 + i * 0.1, 59.01]},
                 "properties": {}} for i in range(n)]
    pbf = tmp_path / "x.osm"
    pbf.write_text(OSM)
    seed(tmp_path / "o")
    monkeypatch.setattr(osm, "powerline_features", lambda p: [])
    with pytest.raises(BuildRejected, match="empty"):
        build(tmp_path / "o", None, country_client(), only={"powerlines"}, pbf=pbf)
    monkeypatch.setattr(osm, "powerline_features", lambda p: pts(10))
    build(tmp_path / "o", None, country_client(), only={"powerlines"}, pbf=pbf)
    monkeypatch.setattr(osm, "powerline_features", lambda p: pts(7))  # -30 %
    with pytest.raises(BuildRejected, match="dropped"):
        build(tmp_path / "o", tmp_path / "o", country_client(), only={"powerlines"}, pbf=pbf)
    monkeypatch.setattr(osm, "powerline_features", lambda p: pts(8))  # -20 % is allowed
    build(tmp_path / "o", tmp_path / "o", country_client(), only={"powerlines"}, pbf=pbf)


def full_previous(tmp_path, sleeps):
    pbf = tmp_path / "x.osm"
    pbf.write_text(OSM)
    c = httpx.Client(transport=httpx.MockTransport(wfs()))
    seed(tmp_path / "out")
    build(tmp_path / "out", None, c, only={"landuse", "powerlines", "population"}, pbf=pbf)
    return tmp_path / "out"


def test_only_carries_over_multifile_grid_set(tmp_path, sleeps):
    out = full_previous(tmp_path, sleeps)
    before = load_manifest(out / "current").sets
    assert len(before["population"].files) == 3
    m = build(out, out, country_client(), only={"uas"})
    assert set(m.sets) == set(SETS_ALL)
    for n in ("landuse", "powerlines", "population"):
        assert m.sets[n].sha256 == before[n].sha256 and m.sets[n].files == before[n].files
        for f in m.sets[n].files:
            assert sha256_file(out / "current" / f) == before[n].sha256[f]
    # a corrupt cell file in the previous build is rejected (schema 2: tests/test_build_layout.py)
    from tests.test_build_country import schema1_only
    schema1_only(out)
    prev = out / "current"
    (prev / "population" / "47_50.json").write_text("x")
    with pytest.raises(BuildRejected):
        build(out, out, country_client(), only={"uas"})


def test_default_build_carries_over_unbuilt_sets(tmp_path, sleeps):
    out = full_previous(tmp_path, sleeps)
    before = load_manifest(out / "current").sets
    m = build(out, out, country_client())  # no pbf, no population
    assert set(m.sets) == set(SETS_ALL)
    on_disk = load_manifest(out / "current").sets
    for n in ("landuse", "powerlines", "population"):
        assert on_disk[n].sha256 == before[n].sha256


SETS_ALL = ("airspace", "uas", "aerial", "aerodromes", "obstacles", "landuse", "powerlines", "population")


# --- final-fix: WFS truncation ---


def test_truncated_chunk_is_completed_by_paging(sleeps):
    inner = wfs()
    cells = [("1kmN6540E0100", 1), ("1kmN6541E0100", 2), ("1kmN6542E0100", 3)]
    calls = []

    def handler(req):
        m = re.search(r"bbox=([\d.]+),([\d.]+),", str(req.url))
        if (float(m.group(2)), float(m.group(1))) != (19.0, 59.0):
            return httpx.Response(200, json={"type": "FeatureCollection", "features": []})
        q = req.url.params
        calls.append(dict(q))
        start, n = int(q.get("startIndex", 0)), min(int(q.get("count", 2)), 2)
        feats = [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": square(19.1, 59.1 + i * 0.01)},
                  "properties": {"grd_id": g, "vaesto": r}} for i, (g, r) in enumerate(cells)][start:start + n]
        return httpx.Response(200, json={"type": "FeatureCollection", "features": feats,
                                         "numberMatched": 3, "numberReturned": len(feats)})
    c = httpx.Client(transport=httpx.MockTransport(handler))
    feats = pop_mod.population_features(c)
    assert sorted(f["id"] for f in feats) == sorted(g for g, _ in cells)
    assert any("startIndex" in q for q in calls)


def test_truncated_chunk_unpageable_rejects(tmp_path, sleeps):
    def handler(req):  # ignores startIndex: always the same first 1 of 3
        m = re.search(r"bbox=([\d.]+),([\d.]+),", str(req.url))
        if (float(m.group(2)), float(m.group(1))) != (19.0, 59.0):
            return httpx.Response(200, json={"type": "FeatureCollection", "features": []})
        f = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": square(19.1, 59.1)},
             "properties": {"grd_id": "1kmN6540E0100", "vaesto": 5}}
        return httpx.Response(200, json={"type": "FeatureCollection", "features": [f],
                                         "numberMatched": 3, "numberReturned": 1})
    c = httpx.Client(transport=httpx.MockTransport(handler))
    with pytest.raises(Exception):
        pop_mod.population_features(c)


def test_complete_chunk_does_not_page(sleeps):
    seen = []
    c = httpx.Client(transport=httpx.MockTransport(wfs(seen=seen)), headers={"User-Agent": "flycheck-build/0.1"})
    pop_mod.population_features(c)
    assert len(seen) == 26 * 45  # one request per chunk, no paging requests


def test_default_build_without_previous_arg_carries_over(tmp_path, sleeps):
    out = full_previous(tmp_path, sleeps)
    before = load_manifest(out / "current").sets
    m = build(out, None, country_client())  # no previous, no pbf, no population
    assert set(m.sets) == set(SETS_ALL)
    for n in ("landuse", "powerlines", "population"):
        assert m.sets[n].sha256 == before[n].sha256
