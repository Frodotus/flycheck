"""adsb.lol live traffic."""

import json

import httpx

from lennatys.models import Aircraft

ADSB_URL = "https://api.adsb.lol/v2/point"


class TrafficUnavailable(Exception):
    """adsb.lol could not be reached or refused the request."""


def fetch_adsb(
    client: httpx.Client, lat: float, lon: float, radius_nm: float, api_key: str | None
) -> bytes:
    headers = {"x-api-key": api_key} if api_key else {}
    try:
        resp = client.get(f"{ADSB_URL}/{lat}/{lon}/{radius_nm}", headers=headers, timeout=15)
        if resp.status_code == 429 or resp.status_code >= 500:
            raise TrafficUnavailable(f"adsb.lol HTTP {resp.status_code}")
        resp.raise_for_status()
    except httpx.TimeoutException as e:
        raise TrafficUnavailable("adsb.lol timeout") from e
    except httpx.HTTPError as e:
        raise TrafficUnavailable(f"adsb.lol error: {e}") from e
    return resp.content


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _first_num(*vs: object) -> float:
    for v in vs:
        n = _num(v)
        if n is not None:
            return n
    return 0.0


def parse_adsb(data: bytes) -> list[Aircraft]:
    out: list[Aircraft] = []
    for a in json.loads(data).get("ac") or []:
        if a.get("lat") is None or a.get("lon") is None:
            continue
        hex_ = str(a.get("hex", ""))
        callsign = (a.get("flight") or "").strip() or a.get("r") or hex_
        baro = a.get("alt_baro")
        if baro == "ground":
            alt = 0
        elif isinstance(baro, (int, float)) and not isinstance(baro, bool):
            alt = int(baro)
        elif isinstance(a.get("alt_geom"), (int, float)):
            alt = int(a["alt_geom"])
        else:
            alt = None
        out.append(
            Aircraft(
                hex=hex_,
                callsign=callsign,
                lat=float(a["lat"]),
                lon=float(a["lon"]),
                alt_ft=alt,
                gs_kt=_num(a.get("gs")),
                track=_num(a.get("track")),
                # age of the position (seen = any message, which is ~always 0)
                seen_s=_first_num(a.get("seen_pos"), a.get("seen")),
            )
        )
    return out
