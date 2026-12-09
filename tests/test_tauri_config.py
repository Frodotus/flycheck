"""The Tauri shell's config, read as plain JSON/XML/TOML/text (no build)."""
import json
import plistlib
import re
import tomllib
import xml.etree.ElementTree as ET
from pathlib import Path

TAURI = Path(__file__).resolve().parent.parent / "apps" / "tauri"
SRC = TAURI / "src-tauri"
ANDROID = SRC / "gen" / "android"
APPLE = SRC / "gen" / "apple"
A = "{http://schemas.android.com/apk/res/android}"


def conf():
    return json.loads((SRC / "tauri.conf.json").read_text())


def csp():
    out = {}
    for part in conf()["app"]["security"]["csp"].split(";"):
        bits = part.split()
        if bits:
            out[bits[0]] = bits[1:]
    return out


def test_identity():
    c = conf()
    assert c["identifier"] == "fi.flycheck.app"
    assert c["productName"] == "FlyCheck"
    assert c["version"] == "0.1.0"
    assert c["app"]["windows"][0]["useHttpsScheme"] is True
    assert c["app"]["security"]["capabilities"] == ["main"]
    assert "externalBin" not in c["bundle"]
    assert c["bundle"]["iOS"]["developmentTeam"] == "FD3HR66A69"


def test_build_commands():
    c = conf()["build"]
    assert c["frontendDist"] == "../../../frontend/dist-app"
    for key in ("beforeBuildCommand", "beforeDevCommand"):
        assert c[key]["script"] == "npm run build:app && npm run snapshot:app"
        assert c[key]["cwd"] == "../../../frontend"


def test_csp():
    p = csp()
    assert sorted(p["connect-src"]) == sorted([
        "'self'", "https://data.flycheck.fi", "https://api.flycheck.fi",
        "https://api.open-meteo.com", "https://flyk.com",
        "https://tiles.openfreemap.org", "https://avoin-karttakuva.maanmittauslaitos.fi",
        "ipc:", "https://ipc.localhost",
    ])
    # raster base-map tiles (MML maastokartta / ortokuva) are fetched, then drawn from blobs
    assert sorted(p["img-src"]) == sorted(["'self'", "data:", "blob:", "https://tiles.openfreemap.org",
                                           "https://avoin-karttakuva.maanmittauslaitos.fi"])
    # MapLibre's worker is a same-origin module (setWorkerUrl); blob: is its cross-origin fallback.
    assert sorted(p["worker-src"]) == ["'self'", "blob:"]
    assert p["style-src"] == ["'self'"]
    assert p["default-src"] == ["'none'"]
    assert "'unsafe-inline'" not in p["script-src"]
    assert "'unsafe-eval'" not in p["script-src"]


def test_capability_minimal():
    cap = json.loads((SRC / "capabilities" / "main.json").read_text())
    assert cap["windows"] == ["main"]
    assert sorted(cap["permissions"], key=json.dumps) == sorted([
        "core:default",
        "geolocation:allow-watch-position",
        "geolocation:allow-get-current-position",
        "geolocation:allow-clear-watch",
        "geolocation:allow-check-permissions",
        "geolocation:allow-request-permissions",
        {"identifier": "opener:allow-open-url", "allow": [{"url": "https://*"}, {"url": "tel:*"}, {"url": "mailto:*"}]},
    ], key=json.dumps)


def test_cargo():
    cargo = tomllib.loads((SRC / "Cargo.toml").read_text())
    assert cargo["package"]["version"] == "0.1.0"
    assert "tauri-plugin-geolocation" in str(cargo)
    assert "voultti" not in (SRC / "Cargo.toml").read_text().lower()
    lib = (SRC / "src" / "lib.rs").read_text()
    assert "tauri_plugin_geolocation::init" in lib
    assert "voultti" not in lib.lower()


def test_opener_plugin():
    assert "tauri-plugin-opener" in (SRC / "Cargo.toml").read_text()
    lib = (SRC / "src" / "lib.rs").read_text()
    assert "tauri_plugin_opener" in lib
    assert "open_js_links_on_click(false)" in lib  # one route: the client's handler


def test_android_manifest():
    root = ET.parse(ANDROID / "app/src/main/AndroidManifest.xml").getroot()
    perms = {p.get(A + "name") for p in root.iter("uses-permission")}
    assert perms == {
        "android.permission.INTERNET",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_COARSE_LOCATION",
    }
    assert not any("BACKGROUND" in p for p in perms)
    text = (ANDROID / "app/src/main/AndroidManifest.xml").read_text()
    assert "LEANBACK" not in text and "leanback" not in text


def test_android_identity_and_signing():
    gradle = (ANDROID / "app/build.gradle.kts").read_text()
    assert 'applicationId = "fi.flycheck.app"' in gradle
    assert 'namespace = "fi.flycheck.app"' in gradle
    assert "FLYCHECK_ANDROID_KEYSTORE_PASSWORD" in gradle
    assert "voultti" not in gradle.lower()
    assert (ANDROID / "app/src/main/java/fi/flycheck/app/MainActivity.kt").exists()
    assert "FlyCheck" in (ANDROID / "app/src/main/res/values/strings.xml").read_text()


def test_ios_location_strings():
    plist = plistlib.loads((APPLE / "flycheck-app_iOS/Info.plist").read_bytes())
    assert plist["NSLocationWhenInUseUsageDescription"].strip()
    assert not [k for k in plist if "Always" in k]
    for lang in ("en", "fi"):
        strings = (APPLE / f"{lang}.lproj/InfoPlist.strings").read_text()
        m = re.search(r'"NSLocationWhenInUseUsageDescription"\s*=\s*"(.+)";', strings)
        assert m and m.group(1).strip(), lang
    shipped = {plist["NSLocationWhenInUseUsageDescription"]}
    for lang in ("en", "fi"):
        strings = (APPLE / f"{lang}.lproj/InfoPlist.strings").read_text()
        shipped.add(re.search(r'"NSLocationWhenInUseUsageDescription"\s*=\s*"(.+)";', strings).group(1))
    for text in shipped:  # no weather feature; and nothing here may claim the location is not stored
        assert not re.search(r"weather|sää|not stored|ei tallenneta", text, re.I), text
        assert re.search(r"terrain|maaston", text) and re.search(r"air traffic|lentoliikentee", text), text
    project = (APPLE / "project.yml").read_text()
    assert plist["NSLocationWhenInUseUsageDescription"] in project
    assert "Always" not in project
    assert "NSLocationWhenInUseUsageDescription" in project
    assert "PRODUCT_BUNDLE_IDENTIFIER: fi.flycheck.app" in project
    assert "PRODUCT_NAME: FlyCheck" in project
    assert "voultti" not in project.lower()


def test_no_secrets_or_voultti_leftovers():
    ignore = (TAURI / ".gitignore").read_text()
    for needle in ("node_modules", "src-tauri/target", "gen/android", "gen/apple", "keystore"):
        assert needle in ignore or needle in (ANDROID / ".gitignore").read_text() + (APPLE / ".gitignore").read_text() + ignore
    for f in TAURI.rglob("*"):
        if f.is_file() and "node_modules" not in f.parts and "target" not in f.parts:
            assert f.suffix not in {".p12", ".jks", ".keystore", ".p8", ".mobileprovision"}, f
