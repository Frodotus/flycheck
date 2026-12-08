import copy
import json
import math
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
import respx

from lennatys.models import Alt, AreaKind
from lennatys.sources.ed269 import ED269_URL, fetch_ed269, parse_ed269
from lennatys.sources.openaip import OPENAIP_URL, fetch_openaip, parse_openaip

FIX = Path(__file__).parent / "fixtures"
FT = 0.3048
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)  # fixed: sample zones have end dates


def _ed():
    return (FIX / "ed269_sample.json").read_bytes()


def _oa():
    return (FIX / "openaip_fi_sample.json").read_bytes()


def _by_id(areas):
    return {a.id: a for a in areas}


def test_ed269_kinds_and_limits():
    a = _by_id(parse_ed269(_ed(), now=NOW))
    assert a["EFETUASA"].kind == AreaKind.UAS_RESTRICTIVE
    assert a["EFETUASA"].uas_max_agl_m == 50
    assert a["EFETUASA"].ceiling == Alt(50, "AGL")
    assert a["EFETUASA"].floor == Alt(0, "SFC")
    assert a["FIN400"].kind == AreaKind.UAS_PROHIBITING
    assert a["FIN400"].uas_max_agl_m == 150
    assert a["FIN345"].kind == AreaKind.UAS_ALLOWING
    assert all(x.source == "traficom" and x.activation == "permanent" for x in a.values())
    assert a["EFETUASA"].name == "UAS-ilmatilavyöhyke A Enontekiö"
    assert a["EFETUASA"].conditions


def test_ed269_amsl_zone_has_no_uas_max():
    z = _by_id(parse_ed269(_ed(), now=NOW))["FIN345"]
    assert z.uas_max_agl_m is None
    assert z.ceiling.ref == "MSL"
    assert z.ceiling.value_m == pytest.approx(2300 * FT)


def test_ed269_missing_limits_and_time_windows():
    d = json.loads(_ed())
    f = copy.deepcopy(d["features"][0])
    del f["geometry"][0]["upperLimit"]
    f["applicability"] = [{"startDateTime": "x", "endDateTime": "y"}]
    d["features"] = [f]
    a = parse_ed269(json.dumps(d).encode(), now=NOW)[0]
    assert a.ceiling == Alt(math.inf, "UNL")
    assert a.uas_max_agl_m is None
    assert a.activation == "unknown"


def test_ed269_malformed_feature_skipped_and_garbage_raises():
    d = json.loads(_ed())
    d["features"].append({"identifier": "bad"})
    assert len(parse_ed269(json.dumps(d).encode(), now=NOW)) == 3
    with pytest.raises(ValueError):
        parse_ed269(b"not json")


def test_openaip_sample_kinds_and_metres():
    a = _by_id(parse_openaip(_oa()))
    kinds = {x.kind for x in a.values()}
    assert {AreaKind.CTR, AreaKind.P, AreaKind.R, AreaKind.D, AreaKind.TSA, AreaKind.RMZ} <= kinds
    ctr = a["6849b837237cb508af58861a"]  # TMA -> CTR
    assert ctr.kind == AreaKind.CTR
    assert ctr.floor == Alt(pytest.approx(6500 * FT), "MSL")
    efut = next(x for x in a.values() if x.name == "EFUT CTR")
    assert efut.floor == Alt(0, "SFC")
    assert efut.ceiling == Alt(pytest.approx(1800 * FT), "MSL")
    assert efut.activation == "permanent"
    efr = next(x for x in a.values() if x.name == "EFR43 HÄSTÖ-BUSÖ")
    assert efr.kind == AreaKind.R and efr.activation == "unknown"
    assert efr.source == "openaip"
    assert next(x for x in a.values() if x.name == "EFP25 OLKILUOTO").activation == "permanent"


def _feature(**props):
    base = {
        "_id": "x1",
        "name": "T",
        "type": 1,
        "upperLimit": {"value": 100, "unit": 1, "referenceDatum": 0},
        "lowerLimit": {"value": 0, "unit": 1, "referenceDatum": 0},
    }
    base.update(props)
    return {
        "type": "Feature",
        "properties": base,
        "geometry": {"type": "Polygon", "coordinates": [[[24, 60], [25, 60], [25, 61], [24, 60]]]},
    }


def _fc(*features):
    return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode()


def test_flight_level_and_unl_ceiling():
    a = parse_openaip(
        _fc(
            _feature(
                upperLimit={"value": 95, "unit": 6, "referenceDatum": 2},
                lowerLimit={"value": 100, "unit": 1, "referenceDatum": 0},
            )
        )
    )[0]
    assert a.ceiling.ref == "MSL"
    assert a.ceiling.value_m == pytest.approx(9500 * FT)
    assert a.floor == Alt(pytest.approx(100 * FT), "AGL")


def test_unknown_type_skipped_not_crash():
    out = parse_openaip(_fc(_feature(type=999), _feature(type=1, _id="ok")))
    assert [x.id for x in out] == ["ok"]


def test_openaip_skips_uas_zone_entries():
    # 12 (ADIZ), 29 (low-altitude overflight) and a UAS-style type are not mapped
    out = parse_openaip(_fc(_feature(type=12), _feature(type=29), _feature(type=33, _id="uas")))
    assert out == []


def test_openaip_invalid_geometry_skipped_and_garbage_raises():
    bad = _feature()
    bad["geometry"] = {"type": "Polygon", "coordinates": []}
    assert parse_openaip(_fc(bad)) == []
    with pytest.raises(ValueError):
        parse_openaip(b"<html>")


@respx.mock
def test_fetchers():
    respx.get(ED269_URL).mock(return_value=httpx.Response(200, content=b"ed"))
    respx.get(OPENAIP_URL).mock(return_value=httpx.Response(200, content=b"oa"))
    with httpx.Client() as c:
        assert fetch_ed269(c) == b"ed"
        assert fetch_openaip(c) == b"oa"
