from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from lennatys.api import create_app
from lennatys.config import Settings
from lennatys.context import build_context
from lennatys.jsonable import to_jsonable
from lennatys.models import DensityCell, Profile
from lennatys.rules import validate_profile
from lennatys.sources.flyk import parse_flyk
from lennatys.store import Store
from lennatys.verdict import evaluate

FIX = Path(__file__).parent / "fixtures"
NOW = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)
HOME = {"lat": 61.4978000, "lon": 23.7610000}
FPV = {**HOME, "rule_set": "sil16", "aircraft": "multirotor_fpv"}


def clock():
    return NOW


class FakeStore:
    """Duck-typed stand-in for lennatys.store.Store: no network."""

    def __init__(self, areas=(), density=DensityCell("1kmN6822E0327", 1200), terrain=140.0,
                 stale=(), traffic=None, flyk=None, cells=()):
        self._areas = list(areas)
        self._density = density
        self._terrain = terrain
        self._stale = set(stale)
        self._traffic = traffic
        self._anns, self._contacts = flyk if flyk is not None else ([], {})
        self._cells = list(cells)

    def areas(self, source=None):
        return [a for a in self._areas if source is None or a.source == source]

    def announcements(self):
        return list(self._anns)

    def contact(self, ann_id):
        return self._contacts.get(ann_id)

    def stale(self, now):
        return set(self._stale)

    def ages(self, now):
        return {"airspace": 0.0, "uas": 0.0, "flyk": 0.0, "reservations": 0.0}

    def reservations(self, now):
        return None

    def temporary_unreadable(self):
        return ()

    def aerial(self):
        return ()

    def aerodromes(self):
        return ()

    def density(self, lat, lon):
        return self._density

    def terrain(self, lat, lon):
        return self._terrain

    def traffic(self, lat, lon):
        return self._traffic

    def density_cells(self, bbox):
        return list(self._cells)


def client(**settings_kw):
    """The public app: no cookie, no token."""
    s = Settings(**settings_kw)
    return TestClient(create_app(s, clock))


def check(store, params) -> dict:
    """What the former /api/check returned (the rules are unchanged; the phone runs the engine)."""
    p = dict(params)
    profile = Profile(p.pop("rule_set"), p.pop("aircraft"), p.pop("subcategory", None),
                      p.pop("uas_class", None), p.pop("vlos_exception", False), p.pop("mass_kg", None))
    validate_profile(profile)
    lat, lon = p.pop("lat"), p.pop("lon")
    return to_jsonable(evaluate(lat, lon, profile, build_context(store, lat, lon, clock())))


# --- the public app ------------------------------------------------------------------------------

def test_health_needs_no_token():
    r = client().get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"
    assert "set-cookie" not in r.headers


@pytest.mark.parametrize("path", [
    "/api/check?lat=60.1&lon=24.9&rule_set=sil16&aircraft=multirotor_fpv",
    "/api/check/multi?lat=60.1&lon=24.9&categories=fpv_1_5",
    "/api/layers/uas.geojson", "/api/layers/airspace.geojson?bbox=25,62,26,63",
    "/api/traffic?lat=60.1&lon=24.9",
])
def test_old_server_api_is_gone(path):
    r = client().get(path)
    assert r.status_code == 404
    assert "set-cookie" not in r.headers


def test_announcement_contacts_are_not_reachable():
    flyk = parse_flyk((FIX / "flyk_announcements.json").read_bytes(), keep_contact=True)
    c = client()
    ann_id = flyk[0][0].id
    r = c.get(f"/api/announcements/{ann_id}/contact")
    assert r.status_code == 404
    for name, phone in flyk[1].values():
        assert not (name and name in r.text) and not (phone and phone in r.text)


def test_club_link_is_gone_no_redirect_no_cookie():
    r = client().get("/api/health", params={"k": "anything"}, follow_redirects=False)
    assert r.status_code == 200
    assert "set-cookie" not in r.headers


def test_responses_have_no_referrer_policy():
    c = client()
    for r in (c.get("/api/health"), c.get("/api/nope"), c.get("/data/current.json")):
        assert r.headers.get("referrer-policy") == "no-referrer", r.status_code


# --- the rules behind the former /api/check (the phone's engine mirrors them) ---------------------

def test_check_home_voit():
    j = check(FakeStore(), FPV)
    assert j["verdict"] == "voit"
    assert j["max_agl_m"] == 120
    assert j["max_kg"] == 1.5
    assert j["observer_above_m"] == 50
    assert j["density"] == {"grid_id": "1kmN6822E0327", "residents": 1200}
    assert j["stale"] == []
    assert j["traffic_available"] is False


def _fixture_transport(request: httpx.Request) -> httpx.Response:
    url = str(request.url)
    if "geo.stat.fi" in url:
        return httpx.Response(200, content=(FIX / "wfs_cell.json").read_bytes())
    if "open-meteo" in url:
        return httpx.Response(200, content=(FIX / "elevation.json").read_bytes())
    return httpx.Response(503)


def test_empty_cache_never_voit():
    # Real store right after a restart: nothing refreshed yet (Review Focus 5).
    http = httpx.Client(transport=httpx.MockTransport(_fixture_transport))
    store = Store(Settings(), http, clock)
    j = check(store, FPV)
    assert j["verdict"] == "tarkista"
    assert {"airspace", "uas"} <= set(j["stale"])
    assert any("airspace" in r for r in j["reasons"])
    assert j["density"]["residents"] == 1200


@pytest.mark.parametrize("params", [
    {**HOME, "rule_set": "open", "aircraft": "rocket"},
    {**HOME, "rule_set": "open", "aircraft": "drone", "subcategory": "A1", "uas_class": "C3"},
    {**HOME, "rule_set": "sil16", "aircraft": "jet"},
    {**HOME, "rule_set": "bogus", "aircraft": "rc"},
    {**HOME, "rule_set": "sil16", "aircraft": "rc", "vlos_exception": True},
])
def test_invalid_profile_rejected(params):
    with pytest.raises(ValueError):
        check(FakeStore(), params)


def test_check_never_carries_announcement_contacts():
    flyk = parse_flyk((FIX / "flyk_announcements.json").read_bytes(), keep_contact=True)
    near = check(FakeStore(flyk=flyk), {"lat": 60.2167, "lon": 25.1875, "rule_set": "sil16", "aircraft": "rc"})
    assert near["announcements_near"]
    text = str(near)
    assert "Testi Lentäjä" not in text and "0400000001" not in text


def test_population_failure_marks_stale():
    j = check(FakeStore(density=None), FPV)
    assert j["verdict"] == "tarkista"
    assert "population" in j["stale"]


def test_check_fpv_vlos_exception_caps_at_50():
    j = check(FakeStore(), {**FPV, "vlos_exception": True})
    assert j["max_agl_m"] == 50
    assert j["observer_above_m"] is None
    assert "VLOS-poikkeus: FPV ilman tarkkailijaa enintään 50 m" in j["reasons"]


def test_check_has_reason_codes():
    j = check(FakeStore(), FPV)
    assert j["reason_codes"] and len(j["reason_codes"]) == len(j["reasons"])
    assert all({"code", "params"} == set(c) for c in j["reason_codes"])


# --- health: the static data version/age, no refresher ages --------------------------------------

def test_health_without_data_dir():
    j = client().get("/api/health").json()
    assert j["data"] is None and "ages_s" not in j and "stale" not in j


def test_health_reports_static_data_version_and_age(tmp_path):
    import hashlib
    import json
    raw = json.dumps({"schema": 2, "generated_at": "2026-12-07T10:00:00+00:00", "sets": {}}).encode()
    (tmp_path / "current.json").write_bytes(raw)
    j = client(data_dir=tmp_path).get("/api/health").json()
    assert j["status"] == "ok"
    assert j["data"]["version"] == hashlib.sha256(raw).hexdigest()
    assert j["data"]["age_s"] == 2 * 3600
    assert j["data"]["generated_at"].startswith("2026-12-07T10:00:00")


def test_health_unreadable_pointer_is_none(tmp_path):
    (tmp_path / "current.json").write_text("{nope")
    assert client(data_dir=tmp_path).get("/api/health").json()["data"] is None


def test_no_background_work_and_no_outgoing_http(tmp_path, monkeypatch):
    """Starting (lifespan), serving and stopping the app makes no request and starts no task."""
    def boom(*a, **k):
        raise AssertionError("outgoing HTTP / background task")

    # the real transports (the TestClient has its own); any request leaving the process fails
    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", boom)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", boom)
    cfg = tmp_path / "c.toml"
    cfg.write_text("")
    from lennatys.api import build_app
    with TestClient(build_app(str(cfg))) as c:
        assert c.get("/api/health").status_code == 200
    import lennatys.api as api
    for gone in ("_refresh_loop", "_powerlines_loop", "asyncio", "httpx"):
        assert not hasattr(api, gone)


def test_old_config_with_unused_keys_still_loads(tmp_path):
    from lennatys.config import load_settings
    cfg = tmp_path / "config.toml"
    cfg.write_text('token = "x"\nadsb_key = "k"\ncell_ttl_s = 100\ndata_dir = "out"\n'
                   '[intervals]\nflyk = 120\nairspace = 86400\n')
    s = load_settings(cfg)
    assert s.data_dir == tmp_path / "out" and s.intervals["flyk"] == 120
