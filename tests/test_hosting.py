import logging

from fastapi.testclient import TestClient

from lennatys.api import create_app
from lennatys.config import Settings
from tests.test_api import clock


def make(peer: str, trusted=("127.0.0.1",), **kw):
    app = create_app(Settings(**kw), clock, trusted_proxies=list(trusted))
    return TestClient(app, client=(peer, 40000))


def test_no_query_string_in_logs(caplog):
    c = make("127.0.0.1")
    with caplog.at_level(logging.DEBUG):
        c.get("/?k=secret-ish", follow_redirects=False)
        c.get("/api/health", params={"lat": 61.4978000, "lon": 23.7610000})
    text = "\n".join(r.getMessage() for r in caplog.records
                     if r.name != "httpx")  # httpx = TestClient itself, not the app
    assert "secret-ish" not in text and "61.4978" not in text and "k=" not in text


# --- store/api warnings must not leak positions, URLs or keys -------------------

def _leak_store(mode):
    import httpx
    from datetime import UTC, datetime
    from lennatys.store import Store

    def handler(request):
        if mode == "connect":
            raise httpx.ConnectError("boom", request=request)
        resp = httpx.Response(503, request=request)
        return resp

    def raising(request):
        r = handler(request)
        r.raise_for_status() if mode == "status" else None
        return r

    client = httpx.Client(transport=httpx.MockTransport(raising))
    s = Settings(adsb_key="SECRETADSBKEY")
    return Store(s, client, lambda: datetime(2026, 12, 7, tzinfo=UTC))


import pytest  # noqa: E402


@pytest.mark.parametrize("mode", ["status", "connect", "plain503"])
def test_store_warnings_leak_no_position_url_or_key(mode, caplog):
    store = _leak_store(mode)
    with caplog.at_level(logging.DEBUG):
        store.density(61.4978000, 23.7610000)
        store.terrain(61.4978000, 23.7610000)
        store.traffic(61.4978000, 23.7610000)
        try:
            store.density_cells((25.5, 60.1, 25.1, 62.6))
        except Exception:
            pass
    msgs = [r for r in caplog.records if r.name.startswith("lennatys")]
    assert msgs  # warnings were emitted
    text = "\n".join(r.getMessage() + (repr(r.exc_info) if r.exc_info else "")
                     for r in caplog.records if r.name != "httpx")
    for bad in ("60.1", "24.9", "60.2", "latitude=", "bbox=", "SECRETADSBKEY", "?", "http"):
        assert bad not in text, bad
    assert all(r.exc_info is None for r in msgs)
