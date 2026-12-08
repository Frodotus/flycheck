"""Terrain elevation (Open-Meteo)."""

import json

import httpx

ELEVATION_URL = "https://api.open-meteo.com/v1/elevation"


def fetch_elevation(client: httpx.Client, lat: float, lon: float) -> bytes:
    resp = client.get(f"{ELEVATION_URL}?latitude={lat}&longitude={lon}", timeout=15)
    resp.raise_for_status()
    return resp.content


def parse_elevation(data: bytes) -> float:
    try:
        v = json.loads(data)["elevation"][0]
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise TypeError(v)
        return float(v)
    except (ValueError, KeyError, IndexError, TypeError) as e:
        raise ValueError(f"malformed elevation response: {e}") from e
