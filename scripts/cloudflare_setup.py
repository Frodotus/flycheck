#!/usr/bin/env python3
"""Idempotent Cloudflare setup for FlyCheck: R2 bucket + custom domain + CORS, Pages project + domain.

Default is a dry run (GET requests only). `--apply` performs the planned writes.
Token: ~/.cloudflare line `dev=<token>` (never printed).

API references (developers.cloudflare.com/api):
  R2 buckets          POST accounts/{a}/r2/buckets            {name, locationHint}
  R2 custom domains   GET/POST accounts/{a}/r2/buckets/{b}/domains/custom   {domain, zoneId, enabled, minTLS}
  R2 CORS             GET/PUT accounts/{a}/r2/buckets/{b}/cors  {rules: [...]}
  Pages project       GET accounts/{a}/pages/projects/{p}; POST accounts/{a}/pages/projects {name, production_branch}
  Pages domains       GET/POST accounts/{a}/pages/projects/{p}/domains  {name}
The apex DNS record (proxied CNAME flycheck.fi -> flycheck.pages.dev) is ensured explicitly via zones/{z}/dns_records;
a conflicting existing record is reported, never overwritten. Domain status is printed after the plan.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import httpx

API = "https://api.cloudflare.com/client/v4"
ZONE = "flycheck.fi"
BUCKET = "flycheck-data"
LOCATION_HINT = "eeur"
R2_DOMAIN = "data.flycheck.fi"
PAGES_PROJECT = "flycheck"
PAGES_DOMAIN = "flycheck.fi"
MIN_TLS = "1.2"
DEFAULT_MIN_TLS = "1.0"  # Cloudflare default when minTLS is unset
PAGES_TARGET = f"{PAGES_PROJECT}.pages.dev"
ORIGINS = ["https://flycheck.fi", "https://flycheck.pages.dev", "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:5173"]
CORS_RULES = [{
    "allowed": {"methods": ["GET", "HEAD"], "origins": ORIGINS, "headers": []},
    "exposeHeaders": ["ETag", "Content-Encoding"],
    "maxAgeSeconds": 3600,
}]


class SetupError(Exception):
    """Error message is safe to print (never contains the token)."""


def read_token(name: str, path: Path | None = None) -> str:
    path = path or Path.home() / ".cloudflare"
    try:
        lines = path.read_text().splitlines()
    except OSError:
        raise SetupError(f"cannot read {path}") from None
    for line in lines:
        key, sep, val = line.partition("=")
        if sep and key.strip() == name and val.strip():
            return val.strip()
    raise SetupError(f"no '{name}=' entry in {path}")


class Cf:
    def __init__(self, token: str, transport: httpx.BaseTransport | None = None):
        self.c = httpx.Client(base_url=API, headers={"Authorization": f"Bearer {token}"}, timeout=30, transport=transport)

    def call(self, method: str, path: str, body: dict | None = None, ok404: bool = False):
        try:
            r = self.c.request(method, path, json=body)
        except httpx.HTTPError as e:
            raise SetupError(f"{method} {path}: {type(e).__name__}") from None
        if r.status_code == 404 and ok404:
            return None
        try:
            data = r.json()
        except ValueError:
            data = {}
        if r.status_code >= 400 or not data.get("success", False):
            errs = "; ".join(f"{e.get('code')}: {e.get('message')}" for e in data.get("errors", [])[:3])
            raise SetupError(f"{method} {path}: HTTP {r.status_code} {errs}".strip())
        return data.get("result")


def list_all(cf: Cf, path: str, ok404: bool = False) -> list:
    out, page = [], 1
    while True:
        res = cf.call("GET", f"{path}?per_page=25&page={page}", ok404=ok404) or []
        out += res
        if len(res) < 25:
            return out
        page += 1


def plan_and_apply(cf: Cf, apply: bool) -> tuple[list[tuple[str, str, str]], list[str]]:
    zones = cf.call("GET", f"/zones?name={ZONE}")
    if not zones:
        raise SetupError(f"zone {ZONE} not found (or token cannot see it)")
    zone_id, acct = zones[0]["id"], zones[0]["account"]["id"]
    rows: list[tuple[str, str, str]] = []
    notes: list[str] = []

    def step(name: str, current: str, action: str | None, write=None):
        rows.append((name, current, action or "-"))
        if apply and action and write:
            write()

    # 1. bucket
    bpath = f"/accounts/{acct}/r2/buckets/{BUCKET}"
    exists = cf.call("GET", bpath, ok404=True) is not None
    step("r2 bucket", "exists" if exists else "missing", None if exists else f"create {BUCKET} ({LOCATION_HINT})",
         lambda: cf.call("POST", f"/accounts/{acct}/r2/buckets", {"name": BUCKET, "locationHint": LOCATION_HINT}))

    # 2. custom domain
    doms = (cf.call("GET", f"{bpath}/domains/custom", ok404=True) or {}).get("domains", []) if exists else []
    cur = next((d for d in doms if d.get("domain") == R2_DOMAIN), None)
    body = {"domain": R2_DOMAIN, "zoneId": zone_id, "enabled": True, "minTLS": MIN_TLS}
    if cur is None:
        step("r2 custom domain", "missing", f"attach {R2_DOMAIN}", lambda: cf.call("POST", f"{bpath}/domains/custom", body))
    elif not cur.get("enabled", True) or cur.get("minTLS", DEFAULT_MIN_TLS) != MIN_TLS or cur.get("zoneId", zone_id) != zone_id:
        step("r2 custom domain", "attached, differs", f"update {R2_DOMAIN}",
             lambda: cf.call("PUT", f"{bpath}/domains/custom/{R2_DOMAIN}", {"enabled": True, "minTLS": MIN_TLS}))
        # zoneId cannot be changed by update; a zone mismatch is reported only
        if cur.get("zoneId", zone_id) != zone_id:
            notes.append(f"warning: {R2_DOMAIN} is attached to a different zoneId (not changed)")
    else:
        step("r2 custom domain", "attached", None)

    # 3. CORS
    cors = (cf.call("GET", f"{bpath}/cors", ok404=True) or {}).get("rules") if exists else None
    if cors is None:
        step("r2 cors", "missing", f"set {len(ORIGINS)} origins GET/HEAD", lambda: cf.call("PUT", f"{bpath}/cors", {"rules": CORS_RULES}))
    elif _cors_norm(cors) != _cors_norm(CORS_RULES):
        step("r2 cors", "differs", "replace rules", lambda: cf.call("PUT", f"{bpath}/cors", {"rules": CORS_RULES}))
    else:
        step("r2 cors", "ok", None)

    # 4. Pages project + domain
    ppath = f"/accounts/{acct}/pages/projects/{PAGES_PROJECT}"
    proj = cf.call("GET", ppath, ok404=True)
    if proj is None:
        step("pages project", "missing", f"create {PAGES_PROJECT} (branch main, direct upload)",
             lambda: cf.call("POST", f"/accounts/{acct}/pages/projects", {"name": PAGES_PROJECT, "production_branch": "main"}))
    else:
        step("pages project", "exists", None)
    pdoms = list_all(cf, f"{ppath}/domains", ok404=True) if proj is not None else []
    if any(d.get("name") == PAGES_DOMAIN for d in pdoms):
        step("pages domain", "attached", None)
    else:
        step("pages domain", "missing", f"attach {PAGES_DOMAIN}", lambda: cf.call("POST", f"{ppath}/domains", {"name": PAGES_DOMAIN}))

    # 5. apex DNS: proxied CNAME -> <project>.pages.dev
    recs = cf.call("GET", f"/zones/{zone_id}/dns_records?name={PAGES_DOMAIN}") or []
    want = {"type": "CNAME", "name": PAGES_DOMAIN, "content": PAGES_TARGET, "proxied": True, "ttl": 1}
    if not recs:
        step("dns apex", "missing", f"create CNAME {PAGES_DOMAIN} -> {PAGES_TARGET} (proxied)",
             lambda: cf.call("POST", f"/zones/{zone_id}/dns_records", want))
    elif any(r.get("type") == "CNAME" and r.get("content") == PAGES_TARGET and r.get("proxied") for r in recs):
        step("dns apex", "ok", None)
    else:
        found = ", ".join(f"{r.get('type')} {r.get('content')}{'' if r.get('proxied') else ' (dns-only)'}" for r in recs)
        step("dns apex", "CONFLICT", None)
        notes.append(f"warning: {PAGES_DOMAIN} has existing record(s) [{found}]; not changed, resolve manually")

    # status of the domains (read back; after apply this reflects the new state)
    if exists:
        d = cf.call("GET", f"{bpath}/domains/custom/{R2_DOMAIN}", ok404=True)
        if d:
            st = d.get("status") or {}
            notes.append(f"status r2 domain {R2_DOMAIN}: ownership={st.get('ownership')} ssl={st.get('ssl')}")
    if proj is not None or apply:
        d = cf.call("GET", f"{ppath}/domains/{PAGES_DOMAIN}", ok404=True)
        if d:
            vd, ve = d.get("validation_data") or {}, d.get("verification_data") or {}
            errs = "; ".join(str(x) for x in (vd.get("error_message"), ve.get("error_message")) if x)
            notes.append(f"status pages domain {PAGES_DOMAIN}: {d.get('status')}" + (f" ({errs})" if errs else ""))
            if d.get("status") != "active":
                notes.append("note: Pages domain goes active only once the project has a production deployment")
    return rows, notes


def _cors_norm(rules):
    out = []
    for r in rules:
        a = r.get("allowed", {})
        out.append((sorted(a.get("methods", [])), sorted(a.get("origins", [])), sorted(a.get("headers", []) or []),
                    sorted(r.get("exposeHeaders", []) or []), r.get("maxAgeSeconds")))
    return sorted(out, key=repr)


def render(rows, apply: bool, notes=()) -> str:
    head = ("step", "current", "planned action" if not apply else "action (applied)")
    allr = [head, *rows]
    w = [max(len(r[i]) for r in allr) for i in range(3)]
    lines = [("  ".join(c.ljust(w[i]) for i, c in enumerate(r))).rstrip() for r in allr]
    changes = sum(1 for r in rows if r[2] != "-")
    lines.append(f"{'applied' if apply else 'planned'} changes: {changes}" + ("" if apply or not changes else " (dry run; use --apply)"))
    return "\n".join(lines + list(notes))


def main(argv=None, transport: httpx.BaseTransport | None = None, token_path: Path | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--apply", action="store_true", help="perform the planned changes (default: dry run, GET only)")
    ap.add_argument("--token-name", default="dev")
    args = ap.parse_args(argv)
    try:
        cf = Cf(read_token(args.token_name, token_path), transport)
        rows, notes = plan_and_apply(cf, args.apply)
    except SetupError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    print(render(rows, args.apply, notes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
