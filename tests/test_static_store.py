"""StaticStore: the rules answer the same from the static build as from the live Store."""

import json
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
import shapely
from shapely.geometry import mapping

from lennatys.build import build
from lennatys.build import population as pop_mod
from lennatys.build.grid import write_grid
from lennatys.build.manifest import Manifest, SetInfo, load_manifest, sha256_file, write_manifest
from lennatys.build.static_store import LiveData, StaticStore
from lennatys.categories import CATEGORIES, profile_of
from lennatys.config import Settings
from lennatys.context import build_context
from lennatys.geo import to_wgs84, to_xy
from lennatys.sources.population import cell_id
from lennatys.sources.powerlines import filter_osm
from lennatys.store import Store
from lennatys.verdict import evaluate
from tests.test_build_country import transport as country_transport
from tests.test_store import Upstream

NOW = datetime.now(UTC).replace(microsecond=0) + timedelta(seconds=5)

# Land use: residential in Helsinki (dense population), commercial inside EFD524A, an industrial
# area straddling the lon 25.0 cell boundary, a park, and a power line.
OSM = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6">
  <node id="1" lat="60.1700" lon="24.9300"/><node id="2" lat="60.1700" lon="24.9400"/>
  <node id="3" lat="60.1750" lon="24.9400"/><node id="4" lat="60.1750" lon="24.9300"/>
  <node id="5" lat="61.7600" lon="24.0300"/><node id="6" lat="61.7600" lon="24.0400"/>
  <node id="7" lat="61.7650" lon="24.0400"/><node id="8" lat="61.7650" lon="24.0300"/>
  <node id="9" lat="62.0000" lon="24.9950"/><node id="10" lat="62.0000" lon="25.0050"/>
  <node id="11" lat="62.0040" lon="25.0050"/><node id="12" lat="62.0040" lon="24.9950"/>
  <node id="13" lat="60.0376" lon="25.5000"/><node id="14" lat="60.0376" lon="25.5100"/>
  <node id="15" lat="60.0426" lon="25.5100"/><node id="16" lat="60.0426" lon="25.5000"/>
  <node id="17" lat="62.2000" lon="25.0000"/><node id="18" lat="62.2000" lon="25.0100"/>
  <way id="20"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="1"/>
    <tag k="landuse" v="residential"/><tag k="name" v="Kamppi"/></way>
  <way id="21"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/>
    <tag k="landuse" v="commercial"/></way>
  <way id="22"><nd ref="9"/><nd ref="10"/><nd ref="11"/><nd ref="12"/><nd ref="9"/>
    <tag k="landuse" v="industrial"/><tag k="name" v="Raja"/></way>
  <way id="23"><nd ref="13"/><nd ref="14"/><nd ref="15"/><nd ref="16"/><nd ref="13"/>
    <tag k="leisure" v="park"/></way>
  <way id="24"><nd ref="17"/><nd ref="18"/><tag k="power" v="line"/></way>
</osm>
"""

# 1 km population cells: (lat, lon) inside the cell -> residents
POP = {(60.1725, 24.9350): 5200, (62.0020, 25.0000): 120, (61.7625, 24.0350): 900,
       (60.1863, 24.8669): 3000, (60.0401, 25.5050): 15}


def _pop_cells():
    out = []
    for (lat, lon), r in POP.items():
        x, y = to_xy(lat, lon)
        x0, y0 = (x // 1000) * 1000, (y // 1000) * 1000
        g = to_wgs84(shapely.box(x0, y0, x0 + 1000, y0 + 1000))
        out.append((cell_id(lat, lon), r, g))
    return out


def wfs_handler(req: httpx.Request) -> httpx.Response:
    m = re.search(r"bbox=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),urn", str(req.url))
    la0, lo0, la1, lo1 = map(float, m.groups())
    win = shapely.box(lo0, la0, lo1, la1)
    feats = [{"type": "Feature", "geometry": mapping(g), "properties": {"grd_id": gid, "vaesto": r}}
             for gid, r, g in _pop_cells() if g.intersects(win)]
    return httpx.Response(200, json={"type": "FeatureCollection", "features": feats})


def all_client():
    country, up = country_transport(), Upstream()

    def handler(req: httpx.Request) -> httpx.Response:
        url = str(req.url)
        if "geo.stat.fi" in url:
            return wfs_handler(req)
        if any(k in url for k in ("supplements", "flyk", "open-meteo", "adsb.lol")):
            return up(req)
        return country(req)
    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)


ALL_SETS = {"airspace", "uas", "aerial", "aerodromes", "obstacles", "landuse", "powerlines", "population"}


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("static")
    pbf = tmp / "x.osm"
    pbf.write_text(OSM)
    saved, pop_mod._sleep = pop_mod._sleep, lambda s: None
    try:
        build(tmp / "out", None, all_client(), only=ALL_SETS, pbf=pbf)
    finally:
        pop_mod._sleep = saved
    cache = tmp / "cache"
    cache.mkdir()
    (cache / "powerlines.geojson").write_text(json.dumps(filter_osm(pbf)))
    return tmp / "out", cache


class MutableClock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


def live_store(cache: Path, with_live: bool, clock=None) -> Store:
    store = Store(Settings(token="t"), all_client(), clock or (lambda: NOW), cache_dir=cache)
    assert store.load_powerlines_cache()
    for s in ("airspace", "uas", "aerial", "aerodromes") + (("flyk", "temporary") if with_live else ()):
        assert store.refresh(s), s
    return store


def live_data(store: Store, lat: float, lon: float, now: datetime) -> LiveData:
    """What the phone would hold: last-good live data plus which feeds are fresh."""
    stale = store.stale(now)
    fresh = {s for s in ("temporary", "flyk") if s not in stale}
    if store.reservations(now) is not None:
        fresh.add("reservations")
    return LiveData(
        temporary=store.areas("temporary"),
        temporary_unreadable=store.temporary_unreadable(),
        announcements=store.announcements(),
        reservations=store.reservations(now),
        terrain_m=store.terrain(lat, lon), traffic=store.traffic(lat, lon),
        fresh=frozenset(fresh))


def points(store: Store) -> list[tuple[float, float]]:
    pts = []
    for a in store.areas():
        if a.source == "temporary":
            continue
        p = a.geom.representative_point()
        x0, y0, x1, y1 = a.geom.bounds
        pts += [(p.y, p.x), (y1 + 0.01, (x0 + x1) / 2)]  # inside, just north of it
    pts += [(z.geom.representative_point().y, z.geom.representative_point().x) for z in store.aerial()[:3]]
    pts += [(ap.lat + 0.02, ap.lon) for ap in store.aerodromes()[:4]]  # ~2.2 km from an aerodrome
    pts += [(60.1725, 24.9350), (60.1725, 24.9425), (61.7625, 24.0350), (62.0020, 25.0000),
            (62.0020, 24.9940), (60.0401, 25.5050), (60.06, 25.505), (60.2293, 24.9119),
            (63.5, 28.0)]
    return pts


def _compare(store: Store, static: StaticStore, with_live: bool, now: datetime = NOW,
             extra: tuple = ()):
    pts = points(store) + list(extra)
    assert len(pts) >= 30
    for lat, lon in pts:
        lc = build_context(store, lat, lon, now)
        sc = static.context(lat, lon, now, live_data(store, lat, lon, now))
        assert sc.stale == lc.stale, (lat, lon)
        assert sc.density == lc.density, (lat, lon)
        assert sc.landuse == lc.landuse, (lat, lon)
        assert sc.areas == lc.areas and sc.announcements == lc.announcements, (lat, lon)
        for cid in CATEGORIES:
            p = profile_of(cid, True)
            a, b = evaluate(lat, lon, p, lc), evaluate(lat, lon, p, sc)
            assert (b.verdict, b.max_agl_m, b.reason_codes, b.zones) == \
                   (a.verdict, a.max_agl_m, a.reason_codes, a.zones), (lat, lon, cid)


def test_equivalence_with_live_store(built):
    out, cache = built
    static = StaticStore(out, lambda: NOW)
    assert static.stale(NOW) == set()
    _compare(live_store(cache, with_live=False), static, with_live=False)


def test_equivalence_with_live_inputs(built):
    out, cache = built
    _compare(live_store(cache, with_live=True), StaticStore(out, lambda: NOW), with_live=True)


TEMP_R = [(60.2293, 24.9119), (60.1997, 24.8666)]  # inside the active temporary EFR1919 / EFR1920


def test_equivalence_with_stale_temporary(built):
    """Feed gone stale: live keeps the last-good temporary areas and reports "temporary"."""
    out, cache = built
    clk = MutableClock(NOW)
    store = live_store(cache, with_live=True, clock=clk)
    later = NOW + timedelta(minutes=10)
    clk.now = later
    assert {"temporary", "flyk"} <= store.stale(later)
    static = StaticStore(out, lambda: later)
    _compare(store, static, with_live=True, now=later, extra=TEMP_R)
    for lat, lon in TEMP_R:
        ctx = static.context(lat, lon, later, live_data(store, lat, lon, later))
        assert "temporary" in ctx.stale and any(a.source == "temporary" for a in ctx.areas)
        assert evaluate(lat, lon, profile_of("rc_1_5", True), ctx).verdict == "ei"


def test_corrupt_landuse_a3_tarkista(built, tmp_path):
    d = _copy_build(built[0], tmp_path / "b")
    f = next(p for p in sorted((d / "landuse").glob("*_*.json")) if "Kamppi" in p.read_text())
    f.write_text(f.read_text().replace("Kamppi", "Kampp1"))
    s = StaticStore(d, lambda: NOW)
    lat, lon = 63.5, 28.0  # sparse, far from any land use: "voit" for A3 with intact data
    assert evaluate(lat, lon, profile_of("a3_c3", True),
                    StaticStore(built[0], lambda: NOW).context(lat, lon, NOW)).verdict != "ei"
    ctx = s.context(lat, lon, NOW)
    assert ctx.landuse is None and ctx.density.residents == 0
    r = evaluate(lat, lon, profile_of("a3_c3", True), ctx)
    assert r.verdict == "tarkista" and r.reason_codes[0].code == "landuse_missing"
    a1 = evaluate(lat, lon, profile_of("a1_c0", True), ctx)
    assert not any(c.code == "landuse_missing" for c in a1.reason_codes)


def test_no_live_means_stale_and_unknown(built):
    out, _ = built
    ctx = StaticStore(out, lambda: NOW).context(60.1725, 24.9350, NOW)
    assert ctx.stale == {"flyk", "temporary"}
    assert ctx.terrain_m is None and ctx.traffic is None and ctx.reservations is None
    assert ctx.announcements == [] and ctx.temporary_unreadable == ()


def test_temporary_replaces_openaip_copy(built):
    out, cache = built
    store = live_store(cache, with_live=True)
    d = next(a for a in store.areas("openaip") if a.name.startswith("EFD524A"))
    t = replace(d, id="t1", source="temporary", temporary=True, code="EFD524A", activation="active")
    store._areas = {**store._areas, "temporary": [t]}
    static = StaticStore(out, lambda: NOW)
    assert static.areas(temporary=[t]) == store.areas()
    assert not any(a.name.startswith("EFD524A") for a in static.areas(temporary=[t], source="openaip"))
    assert any(a.name.startswith("EFD524A") for a in static.areas(source="openaip"))  # no feed: kept


def _copy_build(out: Path, dst: Path) -> Path:
    import shutil
    shutil.copytree((out / "current").resolve(), dst)
    return dst


def test_reads_both_layouts(built, tmp_path):
    """current.json -> version dir (preferred), the legacy current symlink, or a flat build dir."""
    import shutil
    out = built[0]
    want = StaticStore(out, lambda: NOW).areas()
    assert want
    d = tmp_path / "pub"
    version = (out / "current").readlink().name
    shutil.copytree((out / "current").resolve(), d / version)
    (d / "current.json").write_text(json.dumps({"version": version}))
    s = StaticStore(d, lambda: NOW)  # pointer only, no symlink
    assert s.stale(NOW) == StaticStore(out, lambda: NOW).stale(NOW)
    assert s.areas() == want
    # the pointer wins over a symlink to another version
    shutil.copytree(d / version, d / "old")
    (d / "old" / "uas.json").write_text("corrupt")
    (d / "current").symlink_to("old")
    assert StaticStore(d, lambda: NOW).areas() == want
    # an unsafe or unreadable pointer is not followed (falls back to the symlink)
    for bad in ('{"version": "../x"}', "{", '{"version": 1}'):
        (d / "current.json").write_text(bad)
        assert "uas" in StaticStore(d, lambda: NOW).stale(NOW), bad


def test_sha_mismatch_marks_set_stale(built, tmp_path):
    d = _copy_build(built[0], tmp_path / "b")
    doc = json.loads((d / "uas.json").read_text())
    doc["features"] = doc["features"][:1]
    (d / "uas.json").write_text(json.dumps(doc))
    s = StaticStore(d, lambda: NOW)
    assert "uas" in s.stale(NOW)
    assert not any(a.source == "traficom" for a in s.areas())
    assert any(a.source == "openaip" for a in s.areas())
    assert "uas" in s.context(60.1863, 24.8669, NOW).stale


def test_corrupt_grid_file_marks_set_stale(built, tmp_path):
    d = _copy_build(built[0], tmp_path / "b")
    f = next(p for p in sorted((d / "population").glob("*_*.json")) if "5200" in p.read_text())
    f.write_text(f.read_text().replace("5200", "1"))
    s = StaticStore(d, lambda: NOW)
    assert "population" in s.stale(NOW) and s.density(60.1725, 24.9350) is None


def test_staleness_from_manifest_age(built, tmp_path):
    d = _copy_build(built[0], tmp_path / "b")
    m = load_manifest(d)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    m.sets["uas"].generated_at = (NOW - timedelta(hours=4)).strftime(fmt)
    m.sets["airspace"].generated_at = (NOW - timedelta(days=1)).strftime(fmt)
    m.sets["population"].generated_at = (NOW - timedelta(days=401)).strftime(fmt)
    write_manifest(d / "manifest.json", m)
    s = StaticStore(d, lambda: NOW)
    st = s.stale(NOW)
    assert "uas" in st and "airspace" not in st and "population" in st
    assert any(a.source == "traficom" for a in s.areas())  # stale by age: still served, but reported
    ctx = s.context(60.1725, 24.9350, NOW)
    assert {"uas", "population"} <= ctx.stale and ctx.density is None


def test_cell_boundary_lookup(tmp_path):
    # polygon only in cell ix 60 (lon >= 25.0); the point is on the west side of the edge, cell 59
    poly = shapely.box(25.0005, 62.0010, 25.0100, 62.0040)
    write_grid(tmp_path / "landuse", [{"type": "Feature", "geometry": mapping(poly),
                                       "properties": {"layer": "landuse", "kind": "residential",
                                                      "name": "Naapuri"}}])
    assert not (tmp_path / "landuse" / "59_60.json").exists()
    files = sorted(p.relative_to(tmp_path).as_posix() for p in (tmp_path / "landuse").iterdir())
    ts = NOW.strftime("%Y-%m-%dT%H:%M:%SZ")
    write_manifest(tmp_path / "manifest.json", Manifest(generated_at=ts, sets={"landuse": SetInfo(
        ts, 1, files, {f: sha256_file(tmp_path / f) for f in files}, "ODbL 1.0", "x")}))
    s = StaticStore(tmp_path, lambda: NOW)
    hits = s.landuse_near(62.0020, 24.9990)
    assert len(hits) == 1 and hits[0].name == "Naapuri" and not hits[0].inside
    assert 70 < hits[0].distance_m < 100
    assert s.landuse_near(62.0020, 24.9990 - 0.05) == ()  # ~2.6 km: out of range
