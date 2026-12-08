"""Fetch one sample from each upstream source into tests/fixtures (one request each, no loops).

Flyk personal data (name, phonenumber, names/phones in description) is redacted
in memory BEFORE anything is written to disk.
"""
import io
import json
import sys
import zipfile
from xml.etree import ElementTree as ET
from pathlib import Path

import httpx

FIX = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
HOME = (61.4978000, 23.7610000)
LAKE = (61.60, 25.50)  # Päijänne
UA = {"User-Agent": "lennatys-fixture-fetch/0.1"}

URLS = {
    "wfs": "https://geo.stat.fi/geoserver/vaestoruutu/wfs?service=WFS&version=2.0.0&request=GetFeature"
    "&typeNames=vaestoruutu:vaki2025_1km&outputFormat=application/json&srsName=EPSG:4326"
    "&bbox={a},{b},{c},{d},urn:ogc:def:crs:EPSG::4326",
    "elevation": "https://api.open-meteo.com/v1/elevation?latitude={lat}&longitude={lon}",
    "adsb": "https://api.adsb.lol/v2/point/{lat}/{lon}/{r}",
    "flyk": "https://flyk.com/api/announcements/announcements.geojson",
    "reservations": "https://flyk.com/api/reservations.geojson",
    "supplements": "https://flyk.com/api/supplements.geojson",
    "aerial_page": "https://puolustusvoimat.fi/en/instructions-for-aerial-photographers",
    "obstacles_page": "https://www.ais.fi/obstacles-suomi-finland",
    "aerodromes": "https://s3.openaip.net/openaip-system-exports/fi_apt.geojson",
    "openaip": "https://s3.openaip.net/openaip-system-exports/fi_asp.geojson",
    "eaip": "https://www.ais.fi/eaip/006-2026_2026_11_26/eAIP/EF-ENR%205.1-en-GB.html",
    "ed269": "https://eservices.traficom.fi/Ilmatilasovellus/api/uas-reservations/json?lang=fi",
}


DESCRIPTIONS = ("Ilmakuvaus", "Testikuvaus", "Kuvauslento")
SAFE_KEYS = {"_id", "start", "end", "latitude", "longitude", "maxAltitude", "radius", "type",
             "art16Flight", "active", "becomingActive", "radiusImperial", "maxAltitudeImperial"}


def redact_flyk(data: dict) -> dict:
    """Unconditional: only whitelisted non-personal keys survive; free text is replaced."""
    for n, feat in enumerate(data.get("features", []), 1):
        p = feat.get("properties", {})
        for k in list(p):
            if k not in SAFE_KEYS:
                del p[k]
        p["user"] = None
        p["name"] = f"Testi Lentäjä {n}"
        p["phonenumber"] = f"04000000{n % 100:02d}"
        p["description"] = DESCRIPTIONS[n % len(DESCRIPTIONS)]
    return data


def bbox(lat, lon, e=0.0001):
    return dict(a=lat - e, b=lon - e, c=lat + e, d=lon + e)


def get(client, url):
    r = client.get(url, headers=UA, timeout=60)
    r.raise_for_status()
    return r.json()


def save(name, data):
    (FIX / name).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def sample_ed269(data, ids=("EFETUASA", "FIN400", "FIN345")):
    keep = [f for f in data["features"] if f["identifier"] in ids]
    return {"title": "sample from " + data["title"], "description": "", "features": keep}


def sample_openaip(data):
    """One smallest-geometry feature per type: CTR, P, R, D, TSA, RMZ, TMA, CTA."""
    sel = []
    for t in (4, 3, 1, 2, 9, 6, 7, 26):
        c = sorted((x for x in data["features"] if x["properties"]["type"] == t),
                   key=lambda x: len(json.dumps(x["geometry"])))
        if c:
            for k in ("createdBy", "updatedBy", "createdAt", "updatedAt"):
                c[0]["properties"].pop(k, None)
            sel.append(c[0])
    return {"type": "FeatureCollection", "features": sel}


def sample_reservations(data, n=5):
    """Pick active / becomingActive / alwaysActive / inactive features, trimmed to a few keys.

    If the live feed has no feature with a flag set, real inactive ones are kept and the flag is
    set on copies (documented in docs/sources.md)."""
    feats = data["features"]
    keep = ("name", "airspaceclass", "activity", "upper", "lower", "upperMeters", "lowerMeters",
            "notams", "alwaysActive", "active", "becomingActive")
    sel, seen = [], set()
    for f in feats:
        p = f["properties"]
        for flag in ("active", "becomingActive", "alwaysActive"):
            if p.get(flag) and flag not in seen:
                seen.add(flag)
                sel.append(f)
                break
    for f in feats:
        p = f["properties"]
        if len(sel) < n and not (p.get("active") or p.get("becomingActive") or p.get("alwaysActive")) \
                and f not in sel and p.get("airspaceclass") in ("TSA", "TRA") and "inactive" not in seen:
            sel.append(f)
            seen.add("inactive")
    out = []
    for f in sel:
        g = f["geometry"]
        if g.get("type") == "Polygon":  # trim geometry to a small ring
            g = {"type": "Polygon", "coordinates": [g["coordinates"][0][:4] + g["coordinates"][0][:1]]}
        out.append({"type": "Feature", "geometry": g,
                    "properties": {k: f["properties"].get(k) for k in keep}})
    return {"type": "FeatureCollection", "features": out}


SUPPLEMENT_KEYS = ("code", "name", "airspaceclass", "lower", "upper", "lowerMeters", "upperMeters",
                   "start", "end", "active", "becomingActive")


def sample_supplements(data, per_class=2):
    """A few features per airspaceclass (prefer active / becomingActive ones), reduced to the
    fields we use: notams[], activity text and urls are never kept."""
    by: dict = {}
    for f in data["features"]:
        by.setdefault(f["properties"].get("airspaceclass"), []).append(f)
    sel = []
    for feats in by.values():
        feats = sorted(feats, key=lambda f: -(bool(f["properties"].get("active")) * 2
                                              + bool(f["properties"].get("becomingActive"))))
        sel.extend(feats[:per_class])
    out = []
    for f in sel:
        g = f["geometry"]
        if g.get("type") == "Polygon" and len(g["coordinates"][0]) > 12:  # trim big rings
            ring = g["coordinates"][0][:11]
            g = {"type": "Polygon", "coordinates": [ring + ring[:1]]}
        out.append({"type": "Feature", "geometry": g,
                    "properties": {k: f["properties"].get(k) for k in SUPPLEMENT_KEYS}})
    return {"type": "FeatureCollection", "features": out}


def sample_aerodromes(data, n=12):
    """First n features (plus one without icaoCode), reduced to name / icaoCode / type + point."""
    feats = [f for f in data["features"] if f["properties"].get("icaoCode")][:n - 1]
    feats += [f for f in data["features"] if not f["properties"].get("icaoCode")][:1]
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": f["geometry"],
         "properties": {k: f["properties"][k] for k in ("name", "icaoCode", "type") if k in f["properties"]}}
        for f in feats]}


def sample_aerial_page(page_html, link):
    """Only the anchor that carries the KMZ link, in a minimal page."""
    return f'<!doctype html><html><body><a href="{link}">Ilmakuvausrajoitusalueet (KMZ)</a></body></html>'


def sample_aerial_kmz(kmz, n=5):
    """KMZ reduced to the first n placemarks + the multi-polygon one, name and geometry only:
    descriptions (org / POC / email) are never written to disk."""
    with zipfile.ZipFile(io.BytesIO(kmz)) as z:
        root = ET.fromstring(z.read("doc.kml"))
    ns = "{http://www.opengis.net/kml/2.2}"
    out = ET.Element(ns + "kml")
    doc = ET.SubElement(out, ns + "Document")
    pms = [e for e in root.iter(ns + "Placemark")]
    multi = [p for p in pms if len(list(p.iter(ns + "Polygon"))) > 1][:1]
    for p in pms[:n] + multi:
        new = ET.SubElement(doc, ns + "Placemark")
        ET.SubElement(new, ns + "name").text = p.findtext(ns + "name")
        new.append(p.find(ns + "MultiGeometry") if p.find(ns + "MultiGeometry") is not None
                   else p.find(ns + "Polygon"))
    ET.register_namespace("", ns[1:-1])
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("doc.kml", ET.tostring(out, encoding="utf-8", xml_declaration=True))
    return buf.getvalue()


def sample_obstacles_page(page_html):
    """Only the obstdata anchors (Area 1 + CHG + one aerodrome-specific), in a minimal page."""
    import re
    links = re.findall(r'href="([^"]*obstdata[^"]*\.zip)"', page_html)
    keep = [l for l in links if "area1" in l][:4] + [l for l in links if "area1" not in l][:1]
    return "<!doctype html><html><body>" + "".join(f'<a href="{l}">{l.rsplit("/", 1)[-1]}</a>' for l in keep) \
        + "</body></html>"


def sample_obstacles_zip(data, n=50):
    """Zip reduced to the header + the first n rows (one CSV, CRLF kept)."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        name = z.namelist()[0]
        lines = z.read(name).decode("ascii").splitlines()[:n + 1]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(name, "\r\n".join(lines) + "\r\n")
    return buf.getvalue()


def sample_eaip(html):
    lines = html.splitlines()
    i = next(n for n, l in enumerate(lines) if "EFR122A" in l)
    return "\n".join(lines[:560] + ["<!-- ... trimmed ... -->"] + lines[max(i - 15, 560):i + 200]
                      + ["</table></body></html><!-- trimmed sample -->"])


ALL = ["wfs", "elevation", "adsb", "flyk", "reservations", "supplements", "aerial", "aerodromes", "obstacles", "ed269", "openaip", "eaip"]


def main(which):
    with httpx.Client() as c:
        if "wfs" in which:
            save("wfs_cell.json", get(c, URLS["wfs"].format(**bbox(*HOME))))
            save("wfs_empty.json", get(c, URLS["wfs"].format(**bbox(*LAKE))))
        if "elevation" in which:
            save("elevation.json", get(c, URLS["elevation"].format(lat=HOME[0], lon=HOME[1])))
        if "adsb" in which:
            save("adsb_point.json", get(c, URLS["adsb"].format(lat=HOME[0], lon=HOME[1], r=50)))
        if "flyk" in which:
            save("flyk_announcements.json", redact_flyk(get(c, URLS["flyk"])))
        if "reservations" in which:
            save("reservations_sample.json", sample_reservations(get(c, URLS["reservations"])))
        if "supplements" in which:
            save("supplements_sample.json", sample_supplements(get(c, URLS["supplements"])))
        if "aerodromes" in which:
            save("aerodromes_sample.json", sample_aerodromes(get(c, URLS["aerodromes"])))
        if "aerial" in which:
            from lennatys.sources.aerial import find_kmz_link
            page = c.get(URLS["aerial_page"], headers=UA, timeout=60)
            page.raise_for_status()
            link = find_kmz_link(page.text, str(page.url))
            (FIX / "aerial_page.html").write_text(sample_aerial_page(page.text, link), encoding="utf-8")
            kmz = c.get(link, headers=UA, timeout=120)
            kmz.raise_for_status()
            (FIX / "aerial_sample.kmz").write_bytes(sample_aerial_kmz(kmz.content))
        if "obstacles" in which:
            from lennatys.sources.obstacles import find_obstacle_zip
            from datetime import UTC, datetime
            page = c.get(URLS["obstacles_page"], headers=UA, timeout=60)
            page.raise_for_status()
            link = find_obstacle_zip(page.text, datetime.now(UTC).date(), str(page.url))
            (FIX / "obstacles_page.html").write_text(sample_obstacles_page(page.text), encoding="utf-8")
            z = c.get(link, headers=UA, timeout=120)
            z.raise_for_status()
            (FIX / "obstacles_sample.zip").write_bytes(sample_obstacles_zip(z.content))
        if "ed269" in which:
            save("ed269_sample.json", sample_ed269(get(c, URLS["ed269"])))
        if "openaip" in which:
            save("openaip_fi_sample.json", sample_openaip(get(c, URLS["openaip"])))
        if "eaip" in which:
            r = c.get(URLS["eaip"], headers=UA, timeout=120)
            r.raise_for_status()
            (FIX / "eaip_enr51_sample.html").write_text(sample_eaip(r.text), encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1:] or ALL)
