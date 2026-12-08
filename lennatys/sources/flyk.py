"""Flyk drone flight announcements."""

import json
from datetime import UTC, datetime

import httpx

from lennatys.models import Announcement

FLYK_URL = "https://flyk.com/api/announcements/announcements.geojson"


def fetch_flyk(client: httpx.Client) -> bytes:
    resp = client.get(FLYK_URL, timeout=15)
    resp.raise_for_status()
    return resp.content


def _dt(s: str) -> datetime:
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d.replace(tzinfo=UTC) if d.tzinfo is None else d.astimezone(UTC)


def parse_flyk(
    data: bytes, keep_contact: bool = False
) -> tuple[list[Announcement], dict[str, tuple[str, str]]]:
    anns: list[Announcement] = []
    contacts: dict[str, tuple[str, str]] = {}
    for f in json.loads(data).get("features", []):
        try:
            p = f["properties"]
            a = Announcement(
                id=str(p["_id"]),
                start=_dt(p["start"]),
                end=_dt(p["end"]),
                lat=float(p["latitude"]),
                lon=float(p["longitude"]),
                max_alt_m=float(p["maxAltitude"]),
                radius_m=float(p.get("radius") or 0),
                type=str(p["type"]),
                description=p.get("description") or "",
            )
            contact = (str(p.get("name") or ""), str(p.get("phonenumber") or ""))
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        anns.append(a)
        if keep_contact:
            contacts[a.id] = contact
    return anns, contacts
