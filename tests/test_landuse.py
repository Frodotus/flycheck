"""Residential / commercial / industrial / recreational areas from OSM (A3 150 m rule)."""
import json
from datetime import UTC, datetime

import shapely
from lennatys.models import Profile
from lennatys.sources.powerlines import filter_landuse, filter_osm, load_landuse

OSM = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6">
  <node id="1" lat="62.0000" lon="25.0000"/><node id="2" lat="62.0000" lon="25.0100"/>
  <node id="3" lat="62.0050" lon="25.0100"/><node id="4" lat="62.0050" lon="25.0000"/>
  <node id="5" lat="62.1000" lon="25.0000"/><node id="6" lat="62.1000" lon="25.0100"/>
  <node id="7" lat="62.1050" lon="25.0100"/><node id="8" lat="62.1050" lon="25.0000"/>
  <node id="9" lat="62.2000" lon="25.0000"/><node id="10" lat="62.2000" lon="25.0100"/>
  <way id="20"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="1"/>
    <tag k="landuse" v="residential"/><tag k="name" v="Väinölä"/></way>
  <way id="21"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/>
    <tag k="leisure" v="park"/></way>
  <way id="22"><nd ref="5"/><nd ref="6"/><nd ref="7"/><nd ref="8"/><nd ref="5"/>
    <tag k="landuse" v="forest"/></way>
  <way id="23"><nd ref="9"/><nd ref="10"/><tag k="power" v="line"/></way>
</osm>
"""


def _osm(tmp_path):
    p = tmp_path / "x.osm"
    p.write_text(OSM)
    return p


def test_filter_landuse_kinds(tmp_path):
    feats = filter_landuse(_osm(tmp_path))["features"]
    kinds = sorted(f["properties"]["kind"] for f in feats)
    assert kinds == ["recreational", "residential"]  # forest ignored
    res = next(f for f in feats if f["properties"]["kind"] == "residential")
    assert res["properties"]["name"] == "Väinölä"
    assert res["properties"]["layer"] == "landuse"
    assert res["geometry"]["type"] in ("Polygon", "MultiPolygon")


def test_filter_osm_combines_power_and_landuse(tmp_path):
    feats = filter_osm(_osm(tmp_path))["features"]
    assert sum(1 for f in feats if f["properties"].get("layer") == "landuse") == 2
    assert sum(1 for f in feats if "power" in f["properties"]) == 1


def test_load_landuse_skips_power(tmp_path):
    p = tmp_path / "c.geojson"
    p.write_text(json.dumps(filter_osm(_osm(tmp_path))))
    items = load_landuse(p)
    assert len(items) == 2 and all(props["layer"] == "landuse" for _, props in items)


# --- store: nearest areas ---

from pathlib import Path

import httpx

from lennatys.config import Settings
from lennatys.models import LanduseHit
from lennatys.store import Store


def _store(tmp_path, fc):
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / "powerlines.geojson").write_text(json.dumps(fc))
    s = Store(Settings(token="t"), httpx.Client(), lambda: datetime(2026, 12, 8, tzinfo=UTC),
              cache_dir=cache)
    assert s.load_powerlines_cache()
    return s


def test_store_landuse_near_inside_and_outside(tmp_path):
    s = _store(tmp_path, filter_osm(_osm(tmp_path)))
    inside = s.landuse_near(62.0025, 25.0050)  # centre of the residential square (~555 m wide)
    assert inside[0].kind == "residential" and inside[0].inside
    assert 200 < inside[0].distance_m < 300  # way out
    out = s.landuse_near(62.0025, 25.0130)  # ~150 m east of it
    assert out[0].kind == "residential" and not out[0].inside
    assert 130 < out[0].distance_m < 180
    assert s.landuse_near(63.0, 25.0) == ()  # nothing within range


def test_store_landuse_absent_cache_is_none(tmp_path):
    s = Store(Settings(token="t"), httpx.Client(), lambda: datetime(2026, 12, 8, tzinfo=UTC),
              cache_dir=tmp_path)
    assert s.landuse_near(62.0, 25.0) is None


# --- verdict: A3 150 m rule ---

from tests.test_verdict import ev  # noqa: E402

A3 = Profile("open", "drone", "A3", "C3")


def hit(kind="residential", d=90.0, inside=False, name="Väinölä"):
    return LanduseHit(kind, name, d, inside, (25.0, 62.0))


def test_a3_near_residential_ei():
    r = ev([], profile=A3, landuse=(hit(d=90.0),))
    assert r.verdict == "ei"
    assert r.reasons[0] == "Asuinalue Väinölä 90 m – A3 vaatii 150 m etäisyyden"


def test_a3_inside_recreational_ei():
    r = ev([], profile=A3, landuse=(hit("recreational", 40.0, True, None),))
    assert r.reasons[0] == "Virkistysalue – olet alueella, A3 vaatii 150 m etäisyyden"


def test_a3_far_enough_voit():
    r = ev([], profile=A3, landuse=(hit(d=160.0),))
    assert r.verdict == "voit"


def test_a3_landuse_unknown_is_tarkista():
    r = ev([], profile=A3, landuse=None)
    assert r.verdict == "tarkista" and any(s.startswith("A3:") for s in r.reasons)
    assert r.reason_codes[0].code == "landuse_missing"
    assert r.reasons[0] == "Asutusalueiden tieto puuttuu – varmista 150 m etäisyys itse"


def test_a3_no_landuse_nearby_voit():
    assert ev([], profile=A3, landuse=()).verdict == "voit"


def test_a1_unaffected_by_missing_landuse():
    r = ev([], profile=Profile("open", "drone", "A1", "C0"), landuse=None)
    assert r.verdict == "voit" and all(c.code != "landuse_missing" for c in r.reason_codes)


def test_live_store_without_landuse_a3_tarkista(tmp_path):
    from lennatys.context import build_context
    from lennatys.verdict import evaluate
    empty = lambda r: httpx.Response(200, json={"type": "FeatureCollection", "features": []})  # sparse
    s = Store(Settings(token="t"), httpx.Client(transport=httpx.MockTransport(empty)),
              lambda: datetime(2026, 12, 8, tzinfo=UTC), cache_dir=tmp_path)
    c = build_context(s, 62.0, 25.0, datetime(2026, 12, 8, tzinfo=UTC))
    assert c.landuse is None and c.density.residents == 0
    r = evaluate(62.0, 25.0, A3, c)
    assert any(x.code == "landuse_missing" for x in r.reason_codes) and r.verdict != "voit"


def test_a1_ignores_landuse():
    r = ev([], profile=Profile("open", "drone", "A1", "C0"), landuse=(hit(d=10.0),))
    assert r.verdict == "voit"


# --- edges: A3 rows get a line to the nearest area ---

from lennatys.verdict import nearest_edges  # noqa: E402
from tests.test_verdict import LAT, LON, ctx  # noqa: E402


def _hit_towards(d, inside=False, bearing_deg=0.0):
    """A hit whose nearest edge point lies d metres from (LAT, LON) in the given direction."""
    import math
    from lennatys.geo import to_lonlat, to_xy
    x, y = to_xy(LAT, LON)
    a = math.radians(bearing_deg)
    return LanduseHit("residential", "Väinölä", d, inside,
                      to_lonlat(x + d * math.sin(a), y + d * math.cos(a)))


def _metres(p1, p2):
    from lennatys.geo import to_xy
    (x1, y1), (x2, y2) = to_xy(p1[1], p1[0]), to_xy(p2[1], p2[0])
    return ((x1 - x2) ** 2 + (y1 - y2) ** 2) ** 0.5


def test_a3_edge_ends_at_150_m_boundary():
    h = _hit_towards(420.0)
    e = nearest_edges(LAT, LON, ctx(landuse=(h,)), A3)[0]
    assert (e.kind, e.name, e.land_kind, e.inside) == ("LANDUSE", "Väinölä", "residential", False)
    assert e.distance_m == 270.0  # room left before the 150 m boundary
    assert abs(_metres(e.point, (LON, LAT)) - 270) < 2
    assert abs(_metres(e.point, h.point) - 150) < 2


def test_a3_edge_inside_boundary_points_the_way_out():
    h = _hit_towards(90.0)
    e = nearest_edges(LAT, LON, ctx(landuse=(h,)), A3)[0]
    assert e.inside and e.distance_m == 60.0
    assert abs(_metres(e.point, h.point) - 150) < 2  # away from the area


def test_a3_edge_inside_area_way_out_plus_150():
    h = _hit_towards(40.0, inside=True)
    e = nearest_edges(LAT, LON, ctx(landuse=(h,)), A3)[0]
    assert e.inside and e.distance_m == 190.0
    assert abs(_metres(e.point, (LON, LAT)) - 190) < 2


def test_non_a3_no_landuse_edge():
    edges = nearest_edges(LAT, LON, ctx(landuse=(hit(d=420.0),)), Profile("open", "drone", "A1", "C0"))
    assert all(e.kind != "LANDUSE" for e in edges)


def test_api_context_includes_landuse(monkeypatch):
    from tests.test_api import FakeStore
    from tests.test_check_multi import get
    store = FakeStore()
    store.landuse_near = lambda lat, lon: (hit(d=60.0),)
    j = get(store, "a3_c3")
    assert j["rows"][0]["verdict"] == "ei"
    edge = j["rows"][0]["edges"][0]
    assert edge["kind"] == "LANDUSE" and edge["land_kind"] == "residential"
    assert edge["name"] == "Asuinalue Väinölä"  # fi label rendered server-side (output unchanged)


def test_landuse_edge_without_name_and_zone_edge_land_kind():
    h = _hit_towards(420.0)
    e = nearest_edges(LAT, LON, ctx(landuse=(LanduseHit("commercial", None, 420.0, False, h.point),)), A3)[0]
    assert (e.name, e.land_kind) == ("", "commercial")


def test_edge_label_renderer():
    from lennatys.models import Edge
    from lennatys.reasons import edge_label
    e = Edge("Väinölä", "LANDUSE", 1.0, "N", False, (25.0, 62.0), "residential")
    assert edge_label(e, "fi") == "Asuinalue Väinölä"
    assert edge_label(e, "en") == "Residential area Väinölä"
    assert edge_label(Edge("", "LANDUSE", 1.0, "N", False, (25.0, 62.0), "commercial"), "fi") == "Liikealue"
    assert edge_label(Edge("EFR1", "R", 1.0, "N", False, (25.0, 62.0)), "fi") == "EFR1"


# --- map layer: areas + merged 150 m boundary ---

def test_store_landuse_layer_areas_and_buffer(tmp_path):
    s = _store(tmp_path, filter_osm(_osm(tmp_path)))
    feats = s.landuse_layer((24.9, 61.95, 25.1, 62.05))  # around the residential square only
    roles = sorted(f["properties"]["role"] for f in feats)
    assert roles == ["area", "buffer"]
    area = next(f for f in feats if f["properties"]["role"] == "area")
    assert area["properties"]["kind"] == "residential" and area["properties"]["name"] == "Väinölä"
    buf = next(f for f in feats if f["properties"]["role"] == "buffer")
    # buffer reaches ~150 m beyond the area's east edge (25.0100 E ≈ 0.00287° per 150 m at 62 N)
    xs = [c[0] for ring in shapely.geometry.shape(buf["geometry"]).geoms for c in ring.exterior.coords] \
        if buf["geometry"]["type"] == "MultiPolygon" else \
        [c[0] for c in shapely.geometry.shape(buf["geometry"]).exterior.coords]
    assert 25.0125 < max(xs) < 25.0135


def test_store_landuse_layer_empty_bbox_and_no_data(tmp_path):
    s = _store(tmp_path, filter_osm(_osm(tmp_path)))
    assert s.landuse_layer((20.0, 60.0, 20.1, 60.1)) == []
    empty = Store(Settings(token="t"), httpx.Client(), lambda: datetime(2026, 12, 8, tzinfo=UTC),
                  cache_dir=tmp_path / "none")
    assert empty.landuse_layer((24.9, 61.95, 25.1, 62.05)) == []


