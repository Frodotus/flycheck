"""Store listing texts (store/) and the privacy page: store field limits and the privacy facts."""

import importlib.util
import plistlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STORE = ROOT / "store"
PRIVACY = ROOT / "frontend" / "public" / "privacy" / "index.html"
ISSUES = "https://github.com/Frodotus/flycheck/issues"

# (heading in the listing file, max chars)
FIELDS = {
    "Play: title": 30,
    "Play: short description": 80,
    "Play: full description": 4000,
    "App Store: name": 30,
    "App Store: subtitle": 30,
    "App Store: keywords": 100,
    "App Store: description": 4000,
    "App Store: promotional text": 170,
}


def fields(lang):
    """{heading: text} from `## heading` sections of store/listing-<lang>.md."""
    text = (STORE / f"listing-{lang}.md").read_text(encoding="utf-8")
    parts = re.split(r"^## (.+)$", text, flags=re.M)
    return {h.strip(): b.strip() for h, b in zip(parts[1::2], parts[2::2])}


def page_text(lang):
    html = PRIVACY.read_text(encoding="utf-8")
    m = re.search(rf'<section id="{lang}"[^>]*>(.*?)</section>', html, flags=re.S)
    assert m, f"section #{lang} missing"
    return re.sub(r"<[^>]+>", " ", re.sub(r"<!--.*?-->", "", m.group(1), flags=re.S))


def test_listing_fields_present_and_within_limits():
    for lang in ("fi", "en"):
        f = fields(lang)
        for name, limit in FIELDS.items():
            assert name in f, f"{lang}: {name}"
            assert 0 < len(f[name]) <= limit, f"{lang}: {name} is {len(f[name])} chars (max {limit})"


def test_listings_state_the_privacy_facts():
    need = {
        "fi": [r"ei käyttäjätil", r"ei analytiikkaa", r"Open-Meteo", r"api\.flycheck\.fi|FlyCheck-välittäjä",
               r"0,01", r"ei Flykille|Flykille ei|ei lähetetä Flykille", r"FlyCheck itse ei tallenna", r"ei ole virallinen|ei virallinen",
               r"lennättäjä|lentäjä|ilma-aluksen kuljettaja", re.escape(ISSUES)],
        "en": [r"no accounts", r"no analytics", r"Open-Meteo", r"api\.flycheck\.fi|FlyCheck relay",
               r"0\.01", r"never to Flyk|not to Flyk|never sent to Flyk", r"FlyCheck itself stores", r"not an official authori[sz]ation",
               r"pilot is responsible|pilot remains responsible", re.escape(ISSUES)],
    }
    for lang, pats in need.items():
        f = fields(lang)
        text = f["Play: full description"] + "\n" + f["App Store: description"]
        for p in pats:
            assert re.search(p, text, re.I), f"{lang} listing: {p}"
        assert "Privacy policy" in text or "Tietosuoja" in text or "Yksityisyyskäytäntö" in text
        assert "https://flycheck.fi/privacy/" in text


def test_privacy_page_standalone_and_states_the_facts():
    html = PRIVACY.read_text(encoding="utf-8")
    assert "<script" not in html.lower() and "http-equiv=\"refresh\"" not in html
    assert 'id="fi"' in html and 'id="en"' in html
    # no external resources: only links, no stylesheets, images or fonts from elsewhere
    assert not re.search(r'<(link|img|iframe)\b', html, re.I)
    pats = {
        "fi": [r"ei käyttäjätil", r"Cloudflare Web Analytics", r"ei evästeitä", r"sovelluksissa ei ole analytiikkaa",
               r"Open-Meteo", r"api\.flycheck\.fi", r"0,01",
               r"ei Flykille|Flykille ei|ilman sijaintiasi", r"ei tallenna", r"ei ole virallinen",
               r"vastuu on lennättäjällä|lennättäjä", r"OpenFreeMap", r"Maanmittauslaitos", r"data\.flycheck\.fi", r"IndexedDB"],
        "en": [r"no accounts", r"Cloudflare Web Analytics", r"no cookies", r"apps have no analytics",
               r"Open-Meteo", r"api\.flycheck\.fi", r"0\.01",
               r"never.*Flyk|not.*Flyk", r"FlyCheck itself stores", r"not an official authori[sz]ation",
               r"pilot is responsible", r"OpenFreeMap", r"National Land Survey|Maanmittauslaitos", r"data\.flycheck\.fi", r"IndexedDB"],
    }
    for lang, ps in pats.items():
        t = page_text(lang)
        for p in ps:
            assert re.search(p, t, re.I | re.S), f"{lang} page: {p}"
        assert ISSUES in PRIVACY.read_text(encoding="utf-8")


APPLE = ROOT / "apps" / "tauri" / "src-tauri" / "gen" / "apple"
# claims that are untrue: Open-Meteo keeps request logs (coordinates, IP) for up to 90 days
FALSE_CLAIMS = (r"not stored on any server|nothing is stored on a server|ei tallenneta millekään palvelimelle|"
                r"Sijaintia ei tallenneta|ei tallenna mikään palvelin|processed ephemerally|\bnot stored\b|"
                r"Sijaintia ei tallenneta|\bweather\b|\bsään\b")
POLICY_LINKS = ("https://open-meteo.com/en/terms", "https://openfreemap.org/privacy/",
                "https://www.cloudflare.com/privacypolicy/")


def all_texts():
    files = list(STORE.glob("*.md")) + [PRIVACY]
    files += [APPLE / "flycheck-app_iOS/Info.plist", APPLE / "fi.lproj/InfoPlist.strings", APPLE / "en.lproj/InfoPlist.strings"]
    return {p.name: re.sub(r"<!--.*?-->", "", p.read_text(encoding="utf-8"), flags=re.S) for p in files}


def test_no_false_storage_or_weather_claims_anywhere():
    for name, t in all_texts().items():
        if name == "play-data-safety.md":  # states the negative answer explicitly: checked in its own test
            t = re.sub(r"Processed ephemerally[^\n]*", "", t)
        m = re.search(FALSE_CLAIMS, t, re.I)
        assert not m, f"{name}: {m.group(0)!r}"


def test_truthful_storage_and_third_party_logging_statements():
    for lang, own, logs in (("fi", r"FlyCheck itse ei tallenna", r"palvelinlok"), ("en", r"FlyCheck itself stores", r"server logs")):
        t = page_text(lang)
        assert re.search(own, t), lang
        assert re.search(logs, t) and re.search(r"IP", t) and re.search(r"90", t), lang
        f = fields(lang)
        full = f["Play: full description"] + f["App Store: description"]
        assert re.search(own, full) and re.search(logs, full), f"{lang} listing"
    html = PRIVACY.read_text(encoding="utf-8")
    for link in POLICY_LINKS:
        assert f'href="{link}"' in html, link


def test_privacy_page_gdpr_sections():
    html = PRIVACY.read_text(encoding="utf-8")
    assert "OWNER:" not in html
    assert html.count('href="mailto:privacy@flycheck.fi"') == 2
    vis = re.sub(r"<!--.*?-->", "", html, flags=re.S)
    assert not re.search(r"pending|TODO|placeholder|tbd", vis, re.I)
    for lang, pats in {
        "fi": [r"Rekisterinpitäjä", r"Käsittelyn tarkoitus", r"oikeusperuste", r"Vastaanottajat",
               r"Säilytysaika", r"Oikeutesi", r"Tietosuojavaltuutetun toimisto", r"tietosuoja\.fi", r"30 vuorokauden"],
        "en": [r"Controller", r"Purpose", r"Legal basis", r"Recipients", r"Retention", r"Your rights",
               r"Data Protection Ombudsman", r"tietosuoja\.fi", r"30 days"],
    }.items():
        t = page_text(lang)
        for p in pats:
            assert re.search(p, t, re.I), f"{lang}: {p}"
        assert ISSUES in html


def test_review_followups_wording_and_adsb_ip_claim():
    html = PRIVACY.read_text(encoding="utf-8")
    for bad in ("karttaaineisto", "(Käsittelyn peruste)", "30 vuorokauden (30", "(Säilytysaika:", "(Retention:"):
        assert bad not in html, bad
    assert "ilmatila-, este- ja väestöaineistot" in page_text("fi")  # the stored data is check data, not map data
    # adsb.lol never receives the user's IP or request directly: only the relay (Cloudflare) does
    assert not re.search(r"\(Open-Meteo, adsb\.lol", html)
    assert "ei IP-osoitettasi" in page_text("fi") and "never your IP address" in page_text("en")
    for lang, ok in (("fi", "ei IP-osoitettasi"), ("en", "never your IP address")):
        f = fields(lang)
        for name in ("Play: full description", "App Store: description"):
            assert not re.search(r"\(Open-Meteo, adsb\.lol", f[name]), f"{lang} {name}"
            assert ok in f[name], f"{lang} {name}"
    for name, t in all_texts().items():
        assert not re.search(r"adsb\.lol (receives|saa) (the |your )?(request|IP|pyynnön)", t), name
        assert "karttaaineisto" not in t, name
        assert not re.search(r"server of its own|ei ole omaa palvelinta", t), name


def test_data_safety_lists_every_https_host():
    ds = (STORE / "play-data-safety.md").read_text(encoding="utf-8")
    line = re.search(r"Encrypted in transit:[^\n]*", ds).group(0)
    for host in ("Open-Meteo", "api.flycheck.fi", "data.flycheck.fi", "flycheck.fi", "flyk.com", "map tile",
                 "Maanmittauslaitos"):
        assert host in line, host


def test_data_safety_answers():
    ds = (STORE / "play-data-safety.md").read_text(encoding="utf-8")
    assert "Precise location" in ds and re.search(r"Collected: \*\*Yes\*\*", ds)
    assert re.search(r"Shared: \*\*Yes\*\*.*Open-Meteo.*adsb\.lol", ds, re.S)
    assert re.search(r"Purpose: App functionality", ds)
    assert re.search(r"Processed ephemerally: \*\*No\*\*", ds)
    assert re.search(r"Required or optional", ds, re.I) and re.search(r"no account", ds, re.I)
    assert re.search(r"Encrypted in transit: \*\*Yes\*\*", ds)
    assert not re.search(r"Collected\?\s*\*\*No", ds)
    ap = (STORE / "apple-privacy-labels.md").read_text(encoding="utf-8")
    assert "Precise Location" in ap and "App Functionality" in ap
    assert re.search(r"Not linked to (the user|identity)", ap, re.I) and re.search(r"Not used for tracking", ap, re.I)
    assert not re.search(r"Data Not Collected", ap)


def test_labels_file_quotes_the_shipped_location_strings():
    ap = (STORE / "apple-privacy-labels.md").read_text(encoding="utf-8")
    plist = plistlib.loads((APPLE / "flycheck-app_iOS/Info.plist").read_bytes())
    shipped = [plist["NSLocationWhenInUseUsageDescription"]]
    for lang in ("fi", "en"):
        m = re.search(r'"NSLocationWhenInUseUsageDescription"\s*=\s*"(.+)";', (APPLE / f"{lang}.lproj/InfoPlist.strings").read_text())
        shipped.append(m.group(1))
    assert shipped[0] == shipped[2]
    for text in shipped:
        assert text in ap


def test_location_justification_fi_en_and_screenshots_script():
    j = (STORE / "location-justification.md").read_text(encoding="utf-8")
    assert "## Suomi" in j and "## English" in j
    assert "terrain" in j and "maaston korkeu" in j


def test_privacy_page_not_swallowed_by_the_pwa_fallback():
    cfg = (ROOT / "frontend" / "vite.config.ts").read_text(encoding="utf-8")
    assert r"navigateFallbackDenylist: [/^\/privacy(\/|$)/]" in cfg


def test_screenshots_use_the_web_build_on_the_allowed_origin():
    s = (STORE / "screenshots.mjs").read_text(encoding="utf-8")
    assert "--port', '5173'" in s and "--strictPort" in s
    assert "build:app" not in s.replace("not build:app", "") and "dist-app" not in s
    assert "geolocation" in s and "permissions" in s


def test_no_personal_data_or_prices():
    files = list(STORE.glob("*.md")) + [PRIVACY]
    for p in files:
        t = p.read_text(encoding="utf-8")
        emails = set(re.findall(r"[\w.+-]+@[\w.-]+\.\w+", t))
        assert emails <= {"privacy@flycheck.fi"}, (p.name, emails)  # only the project address
        assert not re.search(r"€|\$\d|USD|EUR\b", t), p.name


def test_the_check_runs_on_the_device_not_only_a_phone():
    """The web app runs on computers too: privacy statements say device ("laitteellasi")."""
    i18n = (Path(__file__).parent.parent / "frontend" / "src" / "lib" / "i18n.ts").read_text(encoding="utf-8")
    texts = {"privacy": PRIVACY.read_text(encoding="utf-8"), "i18n": i18n,
             "listing-fi": (STORE / "listing-fi.md").read_text(encoding="utf-8"),
             "listing-en": (STORE / "listing-en.md").read_text(encoding="utf-8")}
    for name, t in texts.items():
        assert "Tarkistus tehdään puhelimessa" not in t, name
        assert "check runs on your phone" not in t, name
    for name in ("privacy", "i18n"):
        assert "Tarkistus tehdään laitteellasi" in texts[name] and "The check runs on your device" in texts[name], name
    assert "Tarkistus tehdään laitteellasi" in texts["listing-fi"]
    assert "The check runs on your device" in texts["listing-en"]
