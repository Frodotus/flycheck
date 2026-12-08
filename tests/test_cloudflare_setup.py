"""Cloudflare setup script (Stage 6 Task 3): mocked transport only, no real API calls."""

import importlib.util
import json
from pathlib import Path

import httpx
import pytest

spec = importlib.util.spec_from_file_location("cloudflare_setup", Path(__file__).parent.parent / "scripts" / "cloudflare_setup.py")
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)

FAKE = "FAKE-TOKEN-zq81xk"
ACCT, ZONE = "acct123", "zone456"
B = f"/client/v4/accounts/{ACCT}/r2/buckets/flycheck-data"
P = f"/client/v4/accounts/{ACCT}/pages/projects"


class FakeCf:
    def __init__(self, configured: bool, zone: bool = True, dns=None, r2dom=None):
        self.configured, self.zone, self.writes, self.auth = configured, zone, [], set()
        self.dns = dns if dns is not None else ([{"type": "CNAME", "content": "flycheck.pages.dev", "proxied": True}] if configured else [])
        self.r2dom = r2dom

    def _r2(self):
        return self.r2dom or {"domain": "data.flycheck.fi", "enabled": True, "minTLS": "1.2", "zoneId": ZONE}

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.auth.add(req.headers.get("authorization"))
        path, m = req.url.path, req.method
        body = json.loads(req.content) if req.content else None

        def ok(result):
            return httpx.Response(200, json={"success": True, "errors": [], "result": result})

        def nf():
            return httpx.Response(404, json={"success": False, "errors": [{"code": 10006, "message": "not found"}]})

        if m != "GET":
            self.writes.append((m, path.removeprefix("/client/v4"), body))
            return ok({})
        if path == "/client/v4/zones":
            return ok([{"id": ZONE, "account": {"id": ACCT}}] if self.zone else [])
        c = self.configured
        if path == B:
            return ok({"name": "flycheck-data"}) if c else nf()
        if path == B + "/domains/custom":
            return ok({"domains": [self._r2()]}) if c else ok({"domains": []})
        if path == B + "/domains/custom/data.flycheck.fi":
            return ok({**self._r2(), "status": {"ownership": "active", "ssl": "pending"}}) if c else nf()
        if path == f"/client/v4/zones/{ZONE}/dns_records":
            return ok(self.dns)
        if path == P + "/flycheck/domains/flycheck.fi":
            return ok({"name": "flycheck.fi", "status": "pending", "validation_data": {"error_message": "CNAME missing"}}) if c else nf()
        if path == B + "/cors":
            return ok({"rules": cs.CORS_RULES}) if c else nf()
        if path == P + "/flycheck":
            return ok({"name": "flycheck"}) if c else nf()
        if path == P + "/flycheck/domains":
            return ok([{"name": "flycheck.fi"}]) if c else ok([])
        raise AssertionError(f"unexpected {m} {path}")


@pytest.fixture
def tokfile(tmp_path):
    p = tmp_path / ".cloudflare"
    p.write_text(f"dns=other\ndev={FAKE}\n")
    return p


def run(fake, tokfile, capsys, *args):
    rc = cs.main(list(args), transport=httpx.MockTransport(fake), token_path=tokfile)
    out, err = capsys.readouterr()
    return rc, out, err


def test_plan_empty_account_lists_all_creates_and_writes_nothing(tokfile, capsys):
    f = FakeCf(False)
    rc, out, _ = run(f, tokfile, capsys)
    assert rc == 0 and f.writes == []
    for s in ("create flycheck-data", "attach data.flycheck.fi", "6 origins", "create flycheck (", "attach flycheck.fi"):
        assert s in out
    assert "planned changes: 6" in out


def test_plan_configured_account_is_empty(tokfile, capsys):
    f = FakeCf(True)
    rc, out, _ = run(f, tokfile, capsys)
    assert rc == 0 and f.writes == [] and "planned changes: 0" in out


def test_apply_sends_expected_writes_in_order(tokfile, capsys):
    f = FakeCf(False)
    rc, _, _ = run(f, tokfile, capsys, "--apply")
    assert rc == 0
    assert f.writes == [
        ("POST", f"/accounts/{ACCT}/r2/buckets", {"name": "flycheck-data", "locationHint": "eeur"}),
        ("POST", B.removeprefix("/client/v4") + "/domains/custom",
         {"domain": "data.flycheck.fi", "zoneId": ZONE, "enabled": True, "minTLS": "1.2"}),
        ("PUT", B.removeprefix("/client/v4") + "/cors", {"rules": cs.CORS_RULES}),
        ("POST", f"/accounts/{ACCT}/pages/projects", {"name": "flycheck", "production_branch": "main"}),
        ("POST", f"/accounts/{ACCT}/pages/projects/flycheck/domains", {"name": "flycheck.fi"}),
        ("POST", f"/zones/{ZONE}/dns_records",
         {"type": "CNAME", "name": "flycheck.fi", "content": "flycheck.pages.dev", "proxied": True, "ttl": 1}),
    ]
    o = cs.CORS_RULES[0]
    assert o["allowed"]["methods"] == ["GET", "HEAD"] and o["maxAgeSeconds"] == 3600
    assert set(o["allowed"]["origins"]) == {"https://flycheck.fi", "https://flycheck.pages.dev", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:5173"}


def test_apply_on_configured_account_is_idempotent(tokfile, capsys):
    f = FakeCf(True)
    rc, out, _ = run(f, tokfile, capsys, "--apply")
    assert rc == 0 and f.writes == [] and "applied changes: 0" in out


def test_token_never_printed_but_is_sent(tokfile, capsys):
    f = FakeCf(False)
    _, out, err = run(f, tokfile, capsys, "--apply")
    assert FAKE not in out + err and f.auth == {f"Bearer {FAKE}"}


def test_token_not_in_error_output(tokfile, capsys):
    def boom(req):
        raise httpx.ConnectError(f"failed {FAKE}")
    rc, out, err = run(boom, tokfile, capsys)
    assert rc == 1 and FAKE not in out + err

    def denied(req):
        return httpx.Response(403, json={"success": False, "errors": [{"code": 9109, "message": "Invalid token"}]})
    rc, out, err = run(denied, tokfile, capsys)
    assert rc == 1 and FAKE not in out + err and "9109" in err


def test_missing_zone_clear_error(tokfile, capsys):
    f = FakeCf(False, zone=False)
    rc, out, err = run(f, tokfile, capsys, "--apply")
    assert rc == 1 and "zone flycheck.fi not found" in err and f.writes == []


def test_missing_token_entry(tokfile, capsys):
    rc, _, err = run(FakeCf(True), tokfile, capsys, "--token-name", "nope")
    assert rc == 1 and "no 'nope=' entry" in err and FAKE not in err


def test_dns_identical_record_left_alone(tokfile, capsys):
    f = FakeCf(True)
    rc, out, _ = run(f, tokfile, capsys, "--apply")
    assert f.writes == [] and "dns apex" in out and "ok" in out


def test_dns_conflict_reported_not_changed(tokfile, capsys):
    f = FakeCf(True, dns=[{"type": "A", "content": "1.2.3.4", "proxied": True}])
    rc, out, _ = run(f, tokfile, capsys, "--apply")
    assert rc == 0 and f.writes == [] and "CONFLICT" in out and "A 1.2.3.4" in out


def test_dns_unproxied_cname_is_conflict(tokfile, capsys):
    f = FakeCf(True, dns=[{"type": "CNAME", "content": "flycheck.pages.dev", "proxied": False}])
    _, out, _ = run(f, tokfile, capsys, "--apply")
    assert f.writes == [] and "CONFLICT" in out and "dns-only" in out


def test_domain_status_printed(tokfile, capsys):
    _, out, _ = run(FakeCf(True), tokfile, capsys)
    assert "status pages domain flycheck.fi: pending (CNAME missing)" in out
    assert "status r2 domain data.flycheck.fi: ownership=active ssl=pending" in out


@pytest.mark.parametrize("dom,expect", [
    ({"domain": "data.flycheck.fi", "enabled": True, "zoneId": ZONE}, True),  # minTLS missing = 1.0
    ({"domain": "data.flycheck.fi", "enabled": True, "minTLS": "1.2", "zoneId": "other"}, True),
    ({"domain": "data.flycheck.fi", "enabled": True, "minTLS": "1.2", "zoneId": ZONE}, False),
])
def test_r2_domain_drift(tokfile, capsys, dom, expect):
    f = FakeCf(True, r2dom=dom)
    _, out, _ = run(f, tokfile, capsys, "--apply")
    puts = [w for w in f.writes if w[0] == "PUT"]
    assert bool(puts) == expect
    if puts:
        assert puts[0][2] == {"enabled": True, "minTLS": "1.2"}


def test_pages_domains_paginated(tokfile, capsys):
    f = FakeCf(True)
    inner, seen = f.__call__, []

    def h(req):
        if req.url.path == P + "/flycheck/domains":
            seen.append(req.url.params["page"])
            assert req.url.params["per_page"] == "25"
            names = [{"name": f"d{i}.x"} for i in range(25)] if req.url.params["page"] == "1" else [{"name": "flycheck.fi"}]
            return httpx.Response(200, json={"success": True, "result": names})
        return inner(req)
    _, out, _ = run(h, tokfile, capsys, "--apply")
    assert seen == ["1", "2"] and "pages domain" in out and f.writes == []
