import json
import re
from pathlib import Path

FIX = Path(__file__).parent / "fixtures"
JSON_FILES = ["ed269_sample.json", "openaip_fi_sample.json", "wfs_cell.json",
              "wfs_empty.json", "elevation.json", "flyk_announcements.json", "adsb_point.json"]


def test_fixtures_present_and_redacted():
    for name in JSON_FILES:
        json.loads((FIX / name).read_text(encoding="utf-8"))
    assert "<html" in (FIX / "eaip_enr51_sample.html").read_text(encoding="utf-8").lower()
    flyk = json.loads((FIX / "flyk_announcements.json").read_text(encoding="utf-8"))
    assert flyk["features"]
    for f in flyk["features"]:
        p = f["properties"]
        assert re.fullmatch(r"0400000\d{3}", p["phonenumber"])
        assert p["name"].startswith("Testi Lentäjä")
        assert not re.search(r"(\+358|\b0\d{2})[\d \-]{6,}", p.get("description") or "")


def test_fixture_contents():
    cell = json.loads((FIX / "wfs_cell.json").read_text())
    assert cell["features"][0]["properties"]["vaesto"] == 1200
    assert json.loads((FIX / "wfs_empty.json").read_text())["features"] == []
    ed = json.loads((FIX / "ed269_sample.json").read_text())
    assert {f["restriction"] for f in ed["features"]} == {"PROHIBITED", "REQ_AUTHORISATION", "NO_RESTRICTION"}


def _load_fetch():
    import importlib.util
    spec = importlib.util.spec_from_file_location(
        "fetch_fixtures", Path(__file__).parent.parent / "scripts" / "fetch_fixtures.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def test_redact_flyk_is_unconditional():
    m = _load_fetch()
    secret_desc = ("Matti meikalainen, soita 0401234567 tai +358 40 123 4567 "
                   "tai matti@example.com")
    data = {"type": "FeatureCollection", "features": [{
        "type": "Feature", "geometry": {"type": "Point", "coordinates": [25, 60]},
        "properties": {"_id": "x", "name": "Matti Meikalainen", "phonenumber": "0401234567",
                       "description": secret_desc, "user": "abc123realuser", "maxAltitude": 120,
                       "email": "matti@example.com"}}]}
    out = json.dumps(m.redact_flyk(data), ensure_ascii=False)
    for leak in ("Matti", "meikalainen", "0401234567", "123 4567", "example.com", "abc123realuser"):
        assert leak not in out
    p = json.loads(out)["features"][0]["properties"]
    assert p["maxAltitude"] == 120 and p["user"] is None
