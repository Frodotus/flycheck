import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from lennatys.config import Settings
from lennatys.models import Alt, AreaKind, Context, DensityCell, Profile, Reservation
from lennatys.sources.reservations import normalise_name, parse_reservations
from lennatys.store import Store
from lennatys.verdict import evaluate
from tests.test_verdict import LAT, LON, RC, area
from tests.test_store import Upstream, Clock, T0

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


def test_parse_reservations_fixture():
    r = parse_reservations((FIX / "reservations_sample.json").read_bytes())
    assert r["EFTSAH51"] == Reservation(active=True, becoming_active=False, always_active=False)
    assert r["EFTSAA07"] == Reservation(False, False, False)
    assert r["EFTRAJY41"] == Reservation(False, True, False)
    assert r["EFTSAM58"] == Reservation(False, False, True)


def test_parse_reservations_rejects_html():
    with pytest.raises(ValueError):
        parse_reservations(b"<html><body>Service unavailable</body></html>")
    with pytest.raises(ValueError):
        parse_reservations(b'{"type":"FeatureCollection","features":[{"properties":{}}]}')
    with pytest.raises(ValueError):
        parse_reservations(b'{"type":"FeatureCollection"}')


def make():
    up, clk = Upstream(), Clock()
    up.reservations_body = (FIX / "reservations_sample.json").read_bytes()

    def handler(request):
        if "reservations" in str(request.url):
            if "reservations" in up.fail:
                return httpx.Response(503)
            return httpx.Response(200, content=up.reservations_body)
        return up(request)

    store = Store(Settings(token="t"), httpx.Client(transport=httpx.MockTransport(handler)), clk)
    return store, up, clk


def test_store_reservations_stale_gives_none():
    store, up, clk = make()
    assert store.reservations(clk.now) is None  # never fetched
    assert store.refresh("reservations") is True
    assert store.reservations(clk.now)["EFTSAH51"].active is True
    clk.now = T0 + timedelta(seconds=3 * 120 + 1)
    assert store.reservations(clk.now) is None
    assert "reservations" not in store.stale(clk.now)  # optional source: never reported stale


def test_store_reservations_failed_refresh_keeps_last_good():
    store, up, clk = make()
    store.refresh("reservations")
    t_ok = store.ages(clk.now)["reservations"]
    clk.now = T0 + timedelta(seconds=60)
    up.fail.add("reservations")
    assert store.refresh("reservations") is False
    assert store.reservations(clk.now)["EFTSAH51"].active is True
    assert store.ages(clk.now)["reservations"] == t_ok + 60
    up.fail.clear()
    up.reservations_body = b"<html>oops</html>"
    assert store.refresh("reservations") is False
    assert store.reservations(clk.now)["EFTSAH51"].active is True
    up.reservations_body = b'{"type":"FeatureCollection","features":[{"properties":{"x":1}}]}'
    assert store.refresh("reservations") is False
    assert store.reservations(clk.now)["EFTSAH51"].active is True


def tsa(name="EFTSAM58", res=None, reservations=...):
    a = area(AreaKind.TSA, name, floor=Alt(0, "SFC"))
    if reservations is ...:
        reservations = {} if res is None else {normalise_name(name): res}
    ctx = Context([a], DensityCell("g", 10), 100.0, [], [], set(), NOW, reservations)
    return evaluate(LAT, LON, RC, ctx)


def test_inactive_tsa_ignored():
    r = tsa(res=Reservation(False, False, False))
    assert r.verdict == "voit" and r.max_agl_m == 300
    assert not any("TSA" in x for x in r.reasons)


def test_active_tsa_unchanged_rule():
    r = tsa(res=Reservation(True, False, False))
    assert r.verdict == "tarkista" and r.max_agl_m == 0


def test_always_active_tsa_unchanged_rule():
    r = tsa(res=Reservation(False, False, True))
    assert r.verdict == "tarkista" and r.max_agl_m == 0


def test_becoming_active_tsa_info_only():
    r = tsa(res=Reservation(False, True, False))
    assert r.verdict == "tarkista" and r.max_agl_m == 0
    assert "TSA EFTSAM58 aktivoitumassa – tarkista ennen lentoa" in r.reasons


def test_unmatched_tsa_conservative():
    r = tsa(reservations={"EFTSAA07": Reservation(False, False, False)})
    assert r.verdict == "tarkista" and r.max_agl_m == 0


def test_missing_reservations_conservative():
    r = tsa(reservations=None)
    assert r.verdict == "tarkista" and r.max_agl_m == 0


def test_name_normalisation_matches():
    assert normalise_name("EFTSA M58") == "EFTSAM58" == normalise_name("eftsam58")
    feed = parse_reservations((FIX / "reservations_sample.json").read_bytes())
    for n in ("EFTSA M58", "eftsam58"):
        assert tsa(name=n, reservations=feed).max_agl_m == 0  # always active -> matched
    feed_inactive = {"EFTSAM58": Reservation(False, False, False)}
    assert tsa(name="EFTSA M58", reservations=feed_inactive).verdict == "voit"


def feed(*props):
    return json.dumps({"type": "FeatureCollection",
                       "features": [{"type": "Feature", "properties": p} for p in props]}).encode()


def feat(name, cls="TSA", **flags):
    base = {"name": name, "airspaceclass": cls, "active": False, "becomingActive": False,
            "alwaysActive": False}
    base.update(flags)
    return {k: v for k, v in base.items() if v is not ...}


GOOD = [feat(f"EFTSAX{n:02d}") for n in range(120)]  # keeps skip ratio of one bad feature < 1 %


def test_missing_flags_feature_unmatched():
    r = parse_reservations(feed(*GOOD, feat("EFTSAM58", active=...)))
    assert "EFTSAM58" not in r
    res = tsa(name="EFTSAM58", reservations=r)
    assert res.verdict == "tarkista" and res.max_agl_m == 0


def test_null_active_feature_unmatched():
    r = parse_reservations(feed(*GOOD, feat("EFTSAM58", active=None)))
    assert "EFTSAM58" not in r
    assert tsa(name="EFTSAM58", reservations=r).max_agl_m == 0


def test_feed_without_flags_refresh_fails():
    body = feed(*[{"name": f"EFTSAX{n}", "airspaceclass": "TSA"} for n in range(5)])
    with pytest.raises(ValueError):
        parse_reservations(body)
    store, up, clk = make()
    store.refresh("reservations")
    up.reservations_body = body
    assert store.refresh("reservations") is False
    assert store.reservations(clk.now)["EFTSAH51"].active is True


def test_too_many_skipped_fails():
    with pytest.raises(ValueError):
        parse_reservations(feed(*GOOD[:50], feat("EFTSAM58", active=None),
                                feat("EFTSAM59", active=None)))


def test_skipped_duplicate_name_not_inactive():
    r = parse_reservations(feed(*GOOD, feat("EFTSAM58"), feat("EFTSA M58", active=None)))
    assert "EFTSAM58" not in r
    assert tsa(name="EFTSAM58", reservations=r).max_agl_m == 0


def test_becoming_active_high_floor_no_info():
    a = area(AreaKind.TSA, "EFTSAM58", floor=Alt(5000, "AGL"))
    ctx = Context([a], DensityCell("g", 10), 100.0, [], [], set(), NOW,
                  {"EFTSAM58": Reservation(False, True, False)})
    r = evaluate(LAT, LON, RC, ctx)
    assert r.verdict == "voit"
    assert not any("aktivoitumassa" in x for x in r.reasons)


def test_only_tsa_tra_classes_used():
    r = parse_reservations(feed(*GOOD, feat("FBZ1", cls="FBZ", active=True),
                                feat("CBA1", cls="CBA"), feat("EFTRAL", cls="Local TRA"),
                                feat("EFTRAX", cls="TRA")))
    assert "FBZ1" not in r and "CBA1" not in r
    assert "EFTRAL" in r and "EFTRAX" in r


def test_same_name_other_class_active_wins():
    r = parse_reservations(feed(*GOOD, feat("EFTSA X"), feat("EFTSAX", cls="FBZ", active=True)))
    assert r["EFTSAX"].active is True
    r = parse_reservations(feed(*GOOD, feat("EFTSAX", cls="FBZ", active=True), feat("EFTSA X")))
    assert r["EFTSAX"].active is True


def test_same_name_unknown_class_active_wins():
    for odd in ("tsa ", None, ...):
        r = parse_reservations(feed(*GOOD, feat("EFTSAX"), feat("EFTSA X", cls=odd, active=True)))
        assert r["EFTSAX"].active is True, odd
