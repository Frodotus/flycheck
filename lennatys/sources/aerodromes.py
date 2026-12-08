"""Aerodromes / heliports from the OpenAIP keyless airport export. Only name, icao, type kept."""

import json

import httpx

from lennatys.models import Aerodrome

AERODROMES_URL = "https://s3.openaip.net/openaip-system-exports/fi_apt.geojson"
USER_AGENT = "lennatys/0.1"


def fetch_aerodromes(client: httpx.Client) -> bytes:
    resp = client.get(AERODROMES_URL, timeout=60, headers={"User-Agent": USER_AGENT})
    resp.raise_for_status()
    return resp.content


def parse_aerodromes(data: bytes) -> list[Aerodrome]:
    """Raises ValueError if the body is not a FeatureCollection; malformed features are skipped."""
    try:
        doc = json.loads(data)
        features = doc.get("features") if doc.get("type") == "FeatureCollection" else None
    except (ValueError, AttributeError):
        features = None
    if not isinstance(features, list):
        raise ValueError("aerodromes: not a GeoJSON FeatureCollection")
    out = []
    for f in features:
        try:
            p = f["properties"]
            lon, lat = (float(v) for v in f["geometry"]["coordinates"][:2])
            name = p["name"].strip()
            icao = p.get("icaoCode")
            typ = p.get("type")
            if (not name or f["geometry"]["type"] != "Point"
                    or not (-90 <= lat <= 90 and -180 <= lon <= 180)):
                continue
            out.append(Aerodrome(
                name=name, icao=icao.strip() if isinstance(icao, str) and icao.strip() else None,
                type=typ if isinstance(typ, int) and not isinstance(typ, bool) else None,
                lat=lat, lon=lon))
        except (KeyError, TypeError, ValueError, AttributeError, IndexError):
            continue
    return out
