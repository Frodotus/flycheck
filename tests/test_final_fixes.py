"""Regression tests for the final whole-branch review findings (C1, C2, I1-I4, M1, M2)."""
import copy
import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from lennatys.api import create_app
from lennatys.config import Settings
from lennatys.models import Alt, AreaKind, DensityCell
from lennatys.sources.ed269 import parse_ed269
from lennatys.sources.openaip import parse_openaip
from lennatys.sources.population import parse_wfs_cell
from lennatys.store import Store

from test_verdict import area, ev

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
DENSE_CELL = DensityCell("g", 1200)
TERRAIN = 150.0


# --- C1: UAS zone vertical band ------------------------------------------------

def test_c1_ctr_allowing_zone_sfc_50_clamps_max_to_50():
    r = ev([area(AreaKind.CTR, "EFJY CTR"),
            area(AreaKind.UAS_ALLOWING, "Kenttä", ceiling=Alt(50, "AGL"))],
           density=DENSE_CELL, terrain=TERRAIN)
    assert r.verdict == "voit"
    assert r.max_agl_m == 50


def test_c1_ctr_allowing_zone_raised_floor_ceiling_clamps_max():
    r = ev([area(AreaKind.CTR, "EFJY CTR"),
            area(AreaKind.UAS_ALLOWING, "Kenttä", floor=Alt(60, "AGL"), ceiling=Alt(100, "AGL"))],
           density=DENSE_CELL, terrain=TERRAIN)
    assert r.verdict == "voit"
    assert r.max_agl_m == 100
    assert r.reasons[0] == "EFJY CTR – noudata UAS-vyöhykkeen ehtoja"


def test_c1_restrictive_zone_msl_ceiling_clamps_max():
    # ceiling 250 m MSL over 150 m terrain → 100 m AGL; no uas_max_agl_m set
    r = ev([area(AreaKind.UAS_RESTRICTIVE, "Z", ceiling=Alt(250, "MSL"))],
           density=DENSE_CELL, terrain=TERRAIN)
    assert r.verdict == "ei"  # needs permission
    assert r.max_agl_m == pytest.approx(100)


def test_c1_allowing_zone_outside_ctr_clamps_max():
    r = ev([area(AreaKind.UAS_ALLOWING, "Kenttä", ceiling=Alt(80, "AGL"))])
    assert r.verdict == "voit"
    assert r.max_agl_m == 80


def test_c1_ctr_allowing_zone_msl_ceiling_without_terrain_not_voit():
    r = ev([area(AreaKind.CTR, "EFJY CTR"),
            area(AreaKind.UAS_ALLOWING, "Kenttä", ceiling=Alt(250, "MSL"))], terrain=None)
    assert r.verdict != "voit"


def test_density_unknown_reason():
    r = ev(density=None)
    assert "Asukastiheys ei tiedossa – käytetään tiheästi asutun alueen rajoja" in r.reasons
    assert not any("asukastiheyden perusteella" in s for s in r.reasons)


# --- ED-269 helpers --------------------------------------------------------------

def _ed_doc():
    return json.loads((FIX / "ed269_sample.json").read_bytes())


def _ed_one(mutate, idx=0):
    d = _ed_doc()
    f = copy.deepcopy(d["features"][idx])
    mutate(f)
    d["features"] = [f]
    return json.dumps(d).encode()


# --- C2: silent drops ------------------------------------------------------------

def test_c2_unknown_restriction_is_restrictive():
    data = _ed_one(lambda f: f.update(restriction="CONDITIONAL"))
    areas = parse_ed269(data, now=NOW)
    assert len(areas) == 1 and areas[0].kind == AreaKind.UAS_RESTRICTIVE
    assert areas.skipped == []


def _bowtie():
    return {"type": "Polygon",
            "coordinates": [[[25.0, 62.0], [25.1, 62.1], [25.1, 62.0], [25.0, 62.1], [25.0, 62.0]]]}


def test_c2_ed269_self_intersecting_polygon_repaired():
    data = _ed_one(lambda f: f["geometry"][0].update(horizontalProjection=_bowtie()))
    areas = parse_ed269(data, now=NOW)
    assert len(areas) == 1
    assert areas[0].geom.is_valid and areas[0].geom.area > 0


def test_c2_openaip_self_intersecting_polygon_repaired():
    feat = {"type": "Feature", "geometry": _bowtie(),
            "properties": {"_id": "bt", "name": "BT", "type": 1,
                           "upperLimit": {"value": 100, "unit": 1, "referenceDatum": 0},
                           "lowerLimit": {"value": 0, "unit": 1, "referenceDatum": 0}}}
    out = parse_openaip(json.dumps({"type": "FeatureCollection", "features": [feat]}).encode())
    assert [a.id for a in out] == ["bt"]
    assert out[0].geom.is_valid and out[0].geom.area > 0


def test_c2_parsers_report_skipped_with_reason(caplog):
    d = _ed_doc()
    d["features"].append({"identifier": "bad"})
    with caplog.at_level("WARNING"):
        out = parse_ed269(json.dumps(d).encode(), now=NOW)
    assert len(out) == 3
    assert [s[0] for s in out.skipped] == ["bad"] and out.skipped[0][1]
    assert "bad" in caplog.text
    bad = {"type": "Feature", "properties": {"_id": "oa-bad", "type": 1},
           "geometry": {"type": "Polygon", "coordinates": [[[24, 60], [25, 60], [25, 61], [24, 60]]]}}
    out2 = parse_openaip(json.dumps({"type": "FeatureCollection", "features": [bad]}).encode())
    assert out2 == [] and [s[0] for s in out2.skipped] == ["oa-bad"]


def _ed_many(n, bad=0, now=None):
    """ED-269 doc with n good zone features (+ `bad` malformed ones)."""
    d = _ed_doc()
    base = d["features"][0]
    feats = []
    for i in range(n):
        f = copy.deepcopy(base)
        f["identifier"] = f"Z{i}"
        feats.append(f)
    feats += [{"identifier": f"BAD{i}"} for i in range(bad)]
    d["features"] = feats
    return json.dumps(d).encode()


class _Seq:
    def __init__(self, bodies):
        self.bodies = list(bodies)

    def __call__(self, request):
        return httpx.Response(200, content=self.bodies.pop(0))


def _store(bodies):
    clk = lambda: NOW  # noqa: E731
    return Store(Settings(token="t"), httpx.Client(transport=httpx.MockTransport(_Seq(bodies))), clk)


def test_c2_store_rejects_refresh_with_too_many_skips():
    s = _store([_ed_many(100, bad=2)])  # 2/102 ≈ 2 % skipped
    assert s.refresh("uas") is False
    assert s.areas("traficom") == []


def test_c2_store_accepts_refresh_with_few_skips():
    s = _store([_ed_many(200, bad=1)])  # 1/201 < 1 %
    assert s.refresh("uas") is True
    assert len(s.areas("traficom")) == 200


def test_c2_store_rejects_count_drop_over_10_percent():
    s = _store([_ed_many(100), _ed_many(89), _ed_many(91)])
    assert s.refresh("uas") is True
    assert s.refresh("uas") is False  # 11 % drop
    assert len(s.areas("traficom")) == 100
    assert s.refresh("uas") is True  # 9 % drop vs last good set
    assert len(s.areas("traficom")) == 91


# --- I1: population own cell -----------------------------------------------------

HOME = (61.4978000, 23.7610000)


def _wfs_two():
    d = json.loads((FIX / "wfs_cell.json").read_bytes())
    own = d["features"][0]
    neigh = copy.deepcopy(own)
    neigh["properties"].update(grd_id="1kmN6823E0327", vaesto=12)
    d["features"] = [neigh, own]
    return d


def test_i1_population_picks_own_cell_not_first():
    assert parse_wfs_cell(json.dumps(_wfs_two()).encode(), *HOME) == \
        DensityCell("1kmN6822E0327", 1200)


def test_i1_population_own_cell_absent_is_zero():
    d = _wfs_two()
    d["features"] = d["features"][:1]  # only the neighbour
    c = parse_wfs_cell(json.dumps(d).encode(), *HOME)
    assert c.residents == 0


# --- I2: vertical reference --------------------------------------------------------

def test_i2_wgs84_reference_is_msl():
    def m(f):
        f["geometry"][0].update(upperVerticalReference="WGS84", lowerVerticalReference="WGS84",
                                lowerLimit=100)
    a = parse_ed269(_ed_one(m), now=NOW)[0]
    assert a.ceiling == Alt(50, "MSL") and a.floor == Alt(100, "MSL")
    assert a.uas_max_agl_m is None


def test_i2_missing_or_unknown_reference_is_skipped():
    for ref in (None, "STD"):
        def m(f, ref=ref):
            g = f["geometry"][0]
            if ref is None:
                g.pop("upperVerticalReference")
            else:
                g["upperVerticalReference"] = ref
        out = parse_ed269(_ed_one(m), now=NOW)
        assert out == [] and len(out.skipped) == 1


# --- I3: activation at parse time ----------------------------------------------------

def _allowing(app):
    # FIN345 is the NO_RESTRICTION (allowing) sample zone (index 2)
    return _ed_one(lambda f: f.update(applicability=app), idx=2)


ALLDAY = [{"day": ["ANY"], "startTime": "00:00:00Z", "endTime": "23:59:59Z"}]


def test_i3_expired_allowing_zone_inactive():
    data = _allowing([{"permanent": "YES", "startDateTime": "2020-01-01T00:00:00.00Z",
                       "endDateTime": "2026-12-01T00:00:00.00Z", "schedule": ALLDAY}])
    assert parse_ed269(data, now=NOW)[0].activation == "inactive"


def test_i3_future_allowing_zone_inactive():
    data = _allowing([{"permanent": "YES", "startDateTime": "2027-01-01T00:00:00.00Z",
                       "endDateTime": "2028-01-01T00:00:00.00Z", "schedule": ALLDAY}])
    assert parse_ed269(data, now=NOW)[0].activation == "inactive"


def test_i3_weekday_schedule_allowing_zone_unknown():
    sched = [{"day": ["MON", "TUE"], "startTime": "08:00:00Z", "endTime": "16:00:00Z"}]
    data = _allowing([{"permanent": "YES", "startDateTime": "2020-01-01T00:00:00.00Z",
                       "endDateTime": "2028-01-01T00:00:00.00Z", "schedule": sched}])
    assert parse_ed269(data, now=NOW)[0].activation == "unknown"


def test_i3_current_allday_allowing_zone_permanent():
    data = _allowing([{"permanent": "YES", "startDateTime": "2020-01-01T00:00:00.00Z",
                       "endDateTime": "2028-01-01T00:00:00.00Z", "schedule": ALLDAY}])
    assert parse_ed269(data, now=NOW)[0].activation == "permanent"


def test_i3_expired_restrictive_zone_stays_permanent():
    data = _ed_one(lambda f: f.update(applicability=[{
        "permanent": "YES", "startDateTime": "2020-01-01T00:00:00.00Z",
        "endDateTime": "2026-12-01T00:00:00.00Z", "schedule": ALLDAY}]))
    assert parse_ed269(data, now=NOW)[0].activation == "permanent"


def test_i3_store_passes_clock_now():
    data = _allowing([{"permanent": "YES", "startDateTime": "2020-01-01T00:00:00.00Z",
                       "endDateTime": "2026-12-01T00:00:00.00Z", "schedule": ALLDAY}])
    s = _store([data])
    assert s.refresh("uas") is True
    assert s.areas("traficom")[0].activation == "inactive"


# --- I4: multi-volume zones -------------------------------------------------------

def test_i4_two_volume_zone_yields_two_areas():
    def m(f):
        g2 = copy.deepcopy(f["geometry"][0])
        g2.update(lowerLimit=50, upperLimit=120)
        f["geometry"].append(g2)
    out = parse_ed269(_ed_one(m), now=NOW)
    assert len(out) == 2
    a, b = out
    assert a.id == "EFETUASA" and b.id == "EFETUASA#1"
    assert a.kind == b.kind and a.activation == b.activation
    assert a.ceiling == Alt(50, "AGL") and a.floor == Alt(0, "SFC")
    assert b.floor == Alt(50, "AGL") and b.ceiling == Alt(120, "AGL")


# --- M1 / M2: API ------------------------------------------------------------------

def _client():
    c = TestClient(create_app(Settings(), lambda: NOW))
    return c


def test_m1_no_redirect_at_all_so_no_open_redirect():
    for url in ("http://testserver//evil.example?k=tok", "http://testserver/%5Cevil.example?k=tok"):
        r = _client().get(url, follow_redirects=False)
        assert not 300 <= r.status_code < 400 and "location" not in r.headers


def test_numpy_declared_dependency():
    text = (Path(__file__).parent.parent / "pyproject.toml").read_text()
    assert '"numpy"' in text



