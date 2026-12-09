import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from shapely.geometry import box

from lennatys.config import DEFAULT_INTERVALS, Settings
from lennatys.models import Alt, Area, AreaKind, Context, DensityCell, Profile
from lennatys.sources.temporary import fetch_temporary, parse_alt, parse_temporary
from lennatys.store import OPTIONAL_SOURCES, SOURCES, Store
from lennatys.verdict import REQUIRED_SOURCES, evaluate

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
LAT, LON = 62.0, 25.0
RC = Profile("sil16", "rc")


def ring(cx=LON, cy=LAT, d=0.01):
    return [[cx - d, cy - d], [cx + d, cy - d], [cx + d, cy + d], [cx - d, cy + d], [cx - d, cy - d]]


def feat(code="T1", cls="TEMPO D", lower="GND", upper="700 FT MSL", active=True, becoming=False,
         start=None, end=None, coords=None, name=None, **extra):
    return {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [coords or ring()]},
            "properties": {"code": code, "name": name or code, "airspaceclass": cls, "lower": lower,
                           "upper": upper, "start": start, "end": end, "active": active,
                           "becomingActive": becoming, **extra}}


def fc(*features):
    return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode()


def one(**kw):
    (a,) = parse_temporary(fc(feat(**kw)))
    return a


# --- parse ---

def test_class_mapping():
    r = parse_temporary(fc(feat("A", "TEMPO R"), feat("B", "TEMPO D"), feat("C", "Other"),
                           feat("D", None)))
    assert [a.kind for a in r] == [AreaKind.R, AreaKind.D, AreaKind.OTHER, AreaKind.NOTAM]
    assert all(a.temporary and a.source == "temporary" for a in r)
    assert r[0].code == "A" and r[0].activation == "active"


@pytest.mark.parametrize("text,expected", [
    ("GND", Alt(0, "SFC")), ("SFC", Alt(0, "SFC")),
    ("700 FT MSL", Alt(700 * 0.3048, "MSL")), ("1300FT AMSL", Alt(1300 * 0.3048, "MSL")),
    ("120M AGL", Alt(120, "AGL")), ("100 FT AGL", Alt(100 * 0.3048, "AGL")),
    ("000", None), ("999", None), ("", None), (None, None), ("FL95", None),
])
def test_parse_alt(text, expected):
    got = parse_alt(text)
    if expected is None:
        assert got is None
    else:
        assert got.ref == expected.ref and got.value_m == pytest.approx(expected.value_m)


def test_unparseable_is_conservative():
    a = one(lower="000", upper="999")
    assert a.floor == Alt(0, "SFC") and a.ceiling.ref == "UNL"
    a = one(lower="GND", upper="30M AGL")
    assert a.ceiling == Alt(30, "AGL")


def test_times_and_flags():
    a = one(active=False, becoming=True, start="2026-12-08T08:00:00Z", end="2026-12-09T08:00:00+00:00")
    assert a.activation == "inactive" and a.becoming_active is True
    assert a.start == datetime(2026, 12, 8, 8, tzinfo=UTC) and a.end.tzinfo is not None
    a = one(start=None, end=None)
    assert a.start is None and a.end is None
    # active flag missing: unknown, never ignored
    f = feat()
    del f["properties"]["active"], f["properties"]["becomingActive"]
    (a,) = parse_temporary(fc(f))
    assert a.activation == "unknown" and a.becoming_active is False


@pytest.mark.parametrize("cls,kind", [("TEMPO R", "Rajoitus"), ("Other", "x")])
def test_missing_active_flag_tarkista(cls, kind):
    f = feat(cls=cls, name="Z1")
    del f["properties"]["active"]
    (a,) = parse_temporary(fc(f))
    r = ev(a)
    assert r.verdict == "tarkista"
    assert "Väliaikainen alue Z1 – aktiivisuus ei tiedossa, tarkista NOTAM" in r.reasons


def test_stray_vertex_dropped_others_kept(caplog):
    bad = ring()
    bad[2] = [10.0, 0.0]  # Africa
    with caplog.at_level("WARNING"):
        r = parse_temporary(fc(feat("OK1"), feat("EFR1919", "TEMPO R", coords=bad), feat("OK2")))
    assert [a.code for a in r if a.activation != "unreadable"] == ["OK1", "OK2"]
    assert "EFR1919" in caplog.text


def test_unknown_fields_not_retained():
    a = one(notams=[{"text": "SECRET NOTAM"}], activity="private text", url="http://x")
    assert "SECRET" not in repr(a) and "private" not in repr(a) and "http" not in repr(a)


def test_invalid_body_raises():
    for body in (b"not json", b"[]", b'{"features": 3}', b'{"type":"Feature"}'):
        with pytest.raises(ValueError):
            parse_temporary(body)


def test_empty_featurecollection_ok():
    assert list(parse_temporary(fc())) == []


def test_fixture_sample():
    r = parse_temporary((FIX / "supplements_sample.json").read_bytes())
    assert {a.kind for a in r} == {AreaKind.R, AreaKind.D, AreaKind.OTHER, AreaKind.NOTAM}
    assert all("notams" not in repr(a) for a in r)
    assert "LATERAL" not in {a.name for a in r}  # live feed ships malformed (string/NaN) coordinates


def test_malformed_geometry_dropped_others_kept():
    broken = feat("BAD")
    broken["geometry"]["coordinates"] = [["1,2NaN", "3,4"]]
    assert [a.code for a in parse_temporary(fc(broken, feat("OK")))] == ["OK"]


# --- verdict ---

def ctx(areas, stale=()):
    return Context(list(areas), DensityCell("g", 10), 100.0, [], [], set(stale), NOW)


def ev(*areas, stale=()):
    return evaluate(LAT, LON, RC, ctx(areas, stale))


def test_required_and_config():
    assert "temporary" in REQUIRED_SOURCES
    assert "temporary" in SOURCES and "temporary" not in OPTIONAL_SOURCES
    assert DEFAULT_INTERVALS["temporary"] == 120


def test_active_r_ei():
    r = ev(one(cls="TEMPO R", name="EFR1919"))
    assert r.verdict == "ei"
    assert r.reasons[0] == "Väliaikainen rajoitusalue EFR1919"


def test_active_d_info_only():
    r = ev(one(cls="TEMPO D", name="EFD1"))
    assert r.verdict == "voit"
    assert "Väliaikainen vaara-alue EFD1 – ei rajoita lennättämistä" in r.reasons


def test_d_with_unknown_activity_info_only():
    f = feat(cls="TEMPO D", name="Z1")
    del f["properties"]["active"]
    (a,) = parse_temporary(fc(f))
    r = ev(a)
    assert r.verdict == "voit"
    assert "Väliaikainen vaara-alue Z1 – ei rajoita lennättämistä" in r.reasons


def test_other_active_tarkista():
    r = ev(one(cls="Other", name="LATERAL"))
    assert r.verdict == "tarkista"
    assert r.reasons[0] == "Väliaikainen alue LATERAL – tarkista NOTAM"


def test_null_class_no_effect():
    r = ev(one(cls=None))
    assert r.verdict == "voit" and not any("Väliaikainen" in x for x in r.reasons)


def test_inactive_ignored():
    r = ev(one(cls="TEMPO R", active=False))
    assert r.verdict == "voit" and not any("Väliaikainen" in x for x in r.reasons)


def test_becoming_active_info_exact():
    a = one(cls="TEMPO R", name="EFR9", active=False, becoming=True, start="2026-12-08T08:00:00Z")
    r = ev(a)
    assert r.verdict == "voit"
    assert "Väliaikainen alue EFR9 aktivoitumassa 8.12. 10:00" in r.reasons
    a = one(cls="TEMPO R", name="EFR9", active=False, becoming=True, start=None)
    assert "Väliaikainen alue EFR9 aktivoitumassa" in ev(a).reasons


def test_floor_rule():
    high = one(cls="TEMPO R", lower="400 FT AGL", upper="999")  # 122 m > RC max 300? no: 122 <= 300
    assert ev(high).verdict == "ei"
    higher = one(cls="TEMPO R", lower="2000 FT AGL", upper="999")  # 610 m > 300
    assert ev(higher).verdict == "voit"


def test_temporary_stale_never_voit():
    r = ev(stale={"temporary"})
    assert r.verdict == "tarkista"
    assert "Tieto puuttuu tai vanhentunut: temporary" in r.reasons


def test_nearest_limit_includes_active_temporary_rd():
    far = one(cls="TEMPO R", name="EFR5", coords=ring(LON + 0.2, LAT))
    r = evaluate(LAT, LON, RC, ctx([far]))
    assert r.nearest_limit and r.nearest_limit.name == "EFR5"
    far_n = one(cls=None, coords=ring(LON + 0.2, LAT))
    assert evaluate(LAT, LON, RC, ctx([far_n])).nearest_limit is None
    far_i = one(cls="TEMPO R", active=False, coords=ring(LON + 0.2, LAT))
    assert evaluate(LAT, LON, RC, ctx([far_i])).nearest_limit is None


# --- store ---

class Clock:
    now = NOW

    def __call__(self):
        return self.now


def make(body):
    state = {"body": body, "status": 200, "calls": 0}

    def handler(req):
        assert "supplements" in str(req.url)
        assert req.headers["user-agent"].startswith("lennatys/0.1")
        state["calls"] += 1
        return httpx.Response(state["status"], content=state["body"])

    clk = Clock()
    store = Store(Settings(token="t"), httpx.Client(transport=httpx.MockTransport(handler)), clk)
    return store, state, clk


def test_store_refresh_and_keep_last_good():
    store, st, clk = make(fc(feat("A"), feat("B")))
    assert "temporary" in store.stale(NOW)
    assert store.refresh("temporary") is True and st["calls"] == 1
    assert "temporary" not in store.stale(NOW)
    assert len(store.areas("temporary")) == 2
    clk.now = NOW + timedelta(hours=1)
    st["status"] = 503
    assert store.refresh("temporary") is False
    assert len(store.areas("temporary")) == 2
    assert "temporary" in store.stale(clk.now)  # aged past 3x120 s
    st["status"], st["body"] = 200, b"garbage"
    assert store.refresh("temporary") is False and len(store.areas("temporary")) == 2


def test_store_no_count_drop_rule_and_empty_valid_accepted():
    # inactive areas only: the vanish rule (final review I2) tracks live areas, not counts
    store, st, _ = make(fc(*[feat(f"C{i}", active=False) for i in range(20)]))
    assert store.refresh("temporary")
    st["body"] = fc(feat("C0", active=False))
    assert store.refresh("temporary") and len(store.areas("temporary")) == 1
    st["body"] = fc()
    assert store.refresh("temporary") and store.areas("temporary") == []


def test_store_rejects_feed_wide_breakage():
    store, st, _ = make(fc(feat("A"), feat("B")))
    assert store.refresh("temporary")
    bad = lambda c: {**feat(c), "geometry": {"type": "Polygon", "coordinates": [["x,yNaN"]]}}
    st["body"] = fc(bad("A"), bad("B"), bad("C"))  # everything dropped
    assert store.refresh("temporary") is False
    assert len(store.areas("temporary")) == 2
    st["body"] = fc(*[feat(f"G{i}") for i in range(4)], bad("A"), bad("B"))  # 33 % dropped
    assert store.refresh("temporary") is False
    st["body"] = fc(*[feat(f"G{i}") for i in range(9)], bad("A"))  # 1 of 10
    assert store.refresh("temporary") is True and len(store.areas("temporary")) == 9


def test_store_includes_temporary_in_ages():
    store, _, _ = make(fc())
    assert "temporary" in store.ages(NOW)


# --- api ---

class FakeStore:
    def __init__(self, areas):
        self._areas = areas

    def areas(self, source=None):
        return [a for a in self._areas if source is None or a.source == source]

    def stale(self, now):
        return set()

    def ages(self, now):
        return {}

    def reservations(self, now):
        return None


def test_refresher_schedules_temporary():
    assert "temporary" in Settings(token="t").intervals


# --- unreadable active features fail safe ---

def broken(code="LAT", cls="TEMPO R", active=True, verts=(), **kw):
    f = feat(code, cls, active=active, **kw)
    f["geometry"]["coordinates"] = [[f"{x},{y}NaN" for x, y in [(1, 2)]] + [list(v) for v in verts]]
    return f


def test_broken_shape_uses_the_notams_own_polygon():
    notam_ring = ring()[:4]  # open ring: closed by the parser
    r = parse_temporary(fc(broken("LATERAL", "Other", notams=[{"id": "B2064/26", "coordinates": notam_ring}])))
    assert r.unreadable == [] and r.skipped == []
    (a,) = r
    assert (a.id, a.name, a.kind, a.activation, a.geom.geom_type) == \
        ("temp-LATERAL", "B2064/26", AreaKind.OTHER, "active", "Polygon")
    assert [list(c) for c in a.geom.exterior.coords] == [*notam_ring, notam_ring[0]]


def test_broken_notam_polygon_still_fails_safe():
    for coords in ([[LON, LAT], [LON + 0.01, LAT]], [[10, 0], [11, 0], [11, 1], [10, 0]], "x"):
        r = parse_temporary(fc(broken("LATERAL", "Other", notams=[{"id": "B1", "coordinates": coords}])))
        assert r.unreadable == ["LATERAL"]


def test_unreadable_recorded_and_hull_built():
    stray = [LON - 0.01, LAT - 0.01], [LON + 0.01, LAT - 0.01], [LON, LAT + 0.01], [10.0, 0.0]
    r = parse_temporary(fc(broken("EFR1919", verts=stray), feat("OK")))
    assert [a.code for a in r if a.activation != "unreadable"] == ["OK"]
    assert r.unreadable == ["EFR1919"]
    (hull,) = [a for a in r if a.activation == "unreadable"]
    assert hull.geom.contains(shapely_point(LON, LAT - 0.005))


def shapely_point(x, y):
    from shapely.geometry import Point
    return Point(x, y)


def test_unreadable_relevance():
    r = parse_temporary(fc(broken("A", "TEMPO D"), broken("B", "Other", active=False),
                           broken("C", None), broken("D", "TEMPO R", active=False, becomingActive=True)))
    assert r.unreadable == ["A", "D"]


def test_unreadable_few_vertices_info_only():
    r = parse_temporary(fc(broken("TWO", verts=[[LON, LAT], [LON + 0.01, LAT]])))
    assert r.unreadable == ["TWO"] and list(r) == []


def test_verdict_unreadable_info_and_hull_row():
    info = "Väliaikaisia alueita ei voitu lukea: A, B – tarkista NOTAM"
    c = Context([], DensityCell("g", 10), 100.0, [], [], set(), NOW, temporary_unreadable=("A", "B"))
    r = evaluate(LAT, LON, RC, c)
    assert r.verdict == "voit" and info in r.reasons
    r = ev(one())
    assert not any("ei voitu lukea" in x for x in r.reasons)
    stray = [[LON - 0.01, LAT - 0.01], [LON + 0.01, LAT - 0.01], [LON, LAT + 0.01]]
    (hull,) = [a for a in parse_temporary(fc(broken("H", verts=stray, name="Hullo"))) if a.activation == "unreadable"]
    r = ev(hull)
    assert r.verdict == "tarkista"
    assert "Väliaikainen alue Hullo – aluetta ei voitu lukea, tarkista NOTAM" in r.reasons


# --- OpenAIP copies of SUP areas (e.g. EFD507 JYVÄSKYLÄ, parachuting, NOTAM-activated) ---

def _openaip(name, kind=AreaKind.D):
    from shapely.geometry import box as _box
    return Area(f"oa-{name}", name, kind, _box(25, 62, 26, 63), Alt(0, "SFC"), Alt(float("inf"), "UNL"),
                "openaip", "unknown")


def test_openaip_copy_replaced_by_fresh_temporary_area():
    store, _, clk = make(fc(feat("EFD507", name="EFD507 JYVASKYLA", active=False)))
    store._areas = {**store._areas, "airspace": [_openaip("EFD507 JYVÄSKYLÄ"), _openaip("EFD999 MUU")]}
    clk.now = NOW
    assert store.refresh("temporary")
    names = [a.name for a in store.areas()]
    assert "EFD507 JYVÄSKYLÄ" not in names  # live status from the SUP feed wins
    assert "EFD999 MUU" in names
    assert [a.name for a in store.areas("openaip")] == ["EFD999 MUU"]  # map layer too


def test_openaip_copy_kept_when_temporary_stale():
    store, _, clk = make(fc(feat("EFD507", active=False)))
    store._areas = {**store._areas, "airspace": [_openaip("EFD507 JYVÄSKYLÄ")]}
    assert store.refresh("temporary")
    clk.now = NOW + timedelta(hours=1)  # temporary now stale → fall back to the permanent copy
    assert "EFD507 JYVÄSKYLÄ" in [a.name for a in store.areas()]


# --- geometry handling (stage 3 task 4 fix round: TS and Python agree) ---

def _with_geom(code, geometry):
    f = feat(code, "TEMPO R")
    f["geometry"] = geometry
    return f


def test_numeric_string_polygon_kept_and_ei():
    g = {"type": "Polygon", "coordinates": [[[str(x), str(y)] for x, y in ring()]]}
    r = parse_temporary(fc(_with_geom("STR", g)))
    assert [a.code for a in r] == ["STR"] and r.skipped == []
    assert ev(r[0]).verdict == "ei"


def test_geometrycollection_polygons_kept():
    g = {"type": "GeometryCollection", "geometries": [
        {"type": "Point", "coordinates": [LON, LAT]},
        {"type": "Polygon", "coordinates": [ring()]},
        {"type": "MultiPolygon", "coordinates": [[ring(LON + 1, LAT)]]}]}
    r = parse_temporary(fc(_with_geom("GC", g)))
    assert [a.code for a in r] == ["GC"] and r[0].geom.geom_type == "MultiPolygon"
    assert len(r[0].geom.geoms) == 2
    assert ev(r[0]).verdict == "ei"


def _shifted(dlat):
    return [
        {"type": "Point", "coordinates": [LON, LAT + dlat]},
        {"type": "LineString", "coordinates": [[LON - 0.01, LAT + dlat], [LON + 0.01, LAT + dlat]]},
        {"type": "MultiPoint", "coordinates": [[LON, LAT + dlat], [LON + 1, LAT]]},
        {"type": "MultiLineString", "coordinates": [[[LON - 0.01, LAT + dlat], [LON + 0.01, LAT + dlat]]]},
        {"type": "GeometryCollection", "geometries": [{"type": "Point", "coordinates": [LON, LAT + dlat]}]},
    ]


UNREADABLE_INFO = "Väliaikaisia alueita ei voitu lukea: PT – tarkista NOTAM"


@pytest.mark.parametrize("idx", range(5))
@pytest.mark.parametrize("dlat,ei", [(0, True), (0.00007, True), (0.00045, False)])  # on it / ~8 m / ~50 m north
def test_point_line_geometry_kept_as_area_and_flagged(idx, dlat, ei):
    r = parse_temporary(fc(_with_geom("PT", _shifted(dlat)[idx])))
    assert [a.code for a in r] == ["PT"] and r.unreadable == ["PT"] and r.skipped == []
    res = evaluate(LAT, LON, RC, Context(list(r), DensityCell("g", 10), 100.0, [], [], set(), NOW,
                                         temporary_unreadable=tuple(r.unreadable)))
    assert (res.verdict == "ei") is ei
    assert UNREADABLE_INFO in res.reasons


def test_point_inactive_not_flagged():
    f = _with_geom("PT", {"type": "Point", "coordinates": [LON, LAT]})
    f["properties"]["active"] = False
    r = parse_temporary(fc(f))
    assert [a.code for a in r] == ["PT"] and r.unreadable == []
