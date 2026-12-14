"""Relay copy of the aerial restriction areas, for builds the source refuses (puolustusvoimat.fi answers GitHub's
runners with 403). The owner's machine fetches the source, keeps only each area's name and polygons (never the
source's contact fields) and uploads this cleaned KMZ plus its fetch time to the public repo's `aerial-relay` release
(scripts/aerial_relay.py). The build reads it through the same parser and gates as the source itself."""

import io
import zipfile
from datetime import UTC, datetime, timedelta
from xml.sax.saxutils import escape

import httpx
from shapely.geometry import MultiPolygon, Polygon

from lennatys.models import AerialArea

RELAY_URL = "https://github.com/Frodotus/flycheck/releases/download/aerial-relay/aerial.kmz"
STAMP = "fetched_at.txt"
MAX_RELAY_BYTES = 20 * 1024 * 1024
CLOCK_SKEW = timedelta(minutes=10)


def _ring(coords) -> str:
    return " ".join(f"{x!r},{y!r}" for x, y, *_ in coords)


def _polygon(p: Polygon) -> str:
    inner = "".join(f"<innerBoundaryIs><LinearRing><coordinates>{_ring(h.coords)}</coordinates></LinearRing>"
                    f"</innerBoundaryIs>" for h in p.interiors)
    return (f"<Polygon><outerBoundaryIs><LinearRing><coordinates>{_ring(p.exterior.coords)}</coordinates>"
            f"</LinearRing></outerBoundaryIs>{inner}</Polygon>")


def relay_kmz(areas: list[AerialArea], fetched_at: datetime) -> bytes:
    """A KMZ with only names and polygons, and the time the source was fetched (UTC)."""
    if fetched_at.tzinfo is None:
        raise ValueError("aerial relay: fetched_at must be timezone-aware")
    marks = []
    for a in areas:
        polys = list(a.geom.geoms) if isinstance(a.geom, MultiPolygon) else [a.geom]
        body = "".join(_polygon(p) for p in polys if isinstance(p, Polygon) and not p.is_empty)
        if body:
            marks.append(f"<Placemark><name>{escape(a.name)}</name><MultiGeometry>{body}</MultiGeometry></Placemark>")
    kml = ('<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
           + "".join(marks) + "</Document></kml>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("doc.kml", kml)
        z.writestr(STAMP, fetched_at.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"))
    return buf.getvalue()


def relay_fetched_at(data: bytes) -> datetime:
    """When the relay fetched the source. Raises ValueError if missing, naive or in the future."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        try:
            raw = z.read(STAMP)[:64].decode("ascii").strip()
        except KeyError:
            raise ValueError("aerial relay: no fetch time") from None
    try:
        at = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError("aerial relay: unreadable fetch time") from None
    if at.tzinfo is None:
        raise ValueError("aerial relay: fetch time without a zone")
    if at > datetime.now(UTC) + CLOCK_SKEW:
        raise ValueError("aerial relay: fetch time in the future")
    return at.astimezone(UTC)


def fetch_relay(client: httpx.Client) -> bytes:
    resp = client.get(RELAY_URL, timeout=60)
    resp.raise_for_status()
    if len(resp.content) > MAX_RELAY_BYTES:
        raise ValueError("aerial relay: too large")
    return resp.content
