"""Aerial photography restriction areas (Puolustusvoimat KMZ), scraped from the instructions page.

Only name + polygon geometry are kept: the KML description holds organisation / contact fields
(POC, email) that are dropped at parse time and never stored or logged."""

import html
import io
import re
import zipfile
from urllib.parse import urljoin
from xml.etree import ElementTree as ET

import httpx
import shapely
from shapely.geometry import Polygon

from lennatys.geo import repair_polygonal
from lennatys.models import AerialArea

PAGE_URL = "https://puolustusvoimat.fi/en/instructions-for-aerial-photographers"
USER_AGENT = "lennatys/0.1"
MAX_KML_BYTES = 20 * 1024 * 1024
LAT_RANGE = (58.5, 70.5)
LON_RANGE = (18.5, 32.5)
_HREF = re.compile(r"""href\s*=\s*["']([^"']*?\.kmz(?:[/?#][^"']*)?)["']""", re.I)


def find_kmz_link(page: str, base: str = PAGE_URL) -> str:
    """First .kmz href on the page (may carry /uuid?t=… suffix and non-ASCII), absolute."""
    m = _HREF.search(page)
    if not m:
        raise ValueError("aerial: no .kmz link on the instructions page")
    return urljoin(base, html.unescape(m.group(1)))


def fetch_aerial(client: httpx.Client) -> bytes:
    """Two requests: the page (to find the current KMZ link) and the KMZ itself."""
    headers = {"User-Agent": USER_AGENT}
    page = client.get(PAGE_URL, timeout=30, headers=headers)
    page.raise_for_status()
    resp = client.get(find_kmz_link(page.text, str(page.url)), timeout=60, headers=headers)
    resp.raise_for_status()
    return resp.content


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _ring(el: ET.Element) -> list[tuple[float, float]]:
    coords = next((c for c in el.iter() if _local(c.tag) == "coordinates"), None)
    pts = []
    for tok in (coords.text or "").split() if coords is not None else ():
        lon, lat = (float(v) for v in tok.split(",")[:2])
        pts.append((lon, lat))
    return pts


def _polygon(el: ET.Element) -> Polygon | None:
    outer, holes = None, []
    for child in el:
        kind = _local(child.tag)
        if kind == "outerBoundaryIs":
            outer = _ring(child)
        elif kind == "innerBoundaryIs":
            holes.append(_ring(child))
    if not outer or len(outer) < 3:
        return None
    return Polygon(outer, [h for h in holes if len(h) >= 3])


def read_kml(data: bytes) -> bytes:
    """doc.kml (or the first .kml) from a KMZ; refuses entries over 20 MB uncompressed."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        infos = [i for i in z.infolist() if i.filename.lower().endswith(".kml")]
        if not infos:
            raise ValueError("aerial: no .kml in KMZ")
        info = next((i for i in infos if i.filename.lower() == "doc.kml"), infos[0])
        if info.file_size > MAX_KML_BYTES:
            raise ValueError("aerial: KML too large")
        with z.open(info) as f:
            kml = f.read(MAX_KML_BYTES + 1)
    if len(kml) > MAX_KML_BYTES:
        raise ValueError("aerial: KML too large")
    return kml


def parse_aerial(data: bytes) -> list[AerialArea]:
    """Restriction areas from a KMZ. Raises ValueError/BadZipFile on a broken body.
    Placemarks without a name or a usable polygon, or outside Finland, are skipped."""
    kml = read_kml(data)
    if re.search(rb"<!(DOCTYPE|ENTITY)", kml, re.I):  # no entity tricks in a plain KML
        raise ValueError("aerial: DTD/entities not allowed in KML")
    root = ET.fromstring(kml)
    out: list[AerialArea] = []
    for pm in root.iter():
        if _local(pm.tag) != "Placemark":
            continue
        name, polys = None, []
        for el in pm.iter():
            tag = _local(el.tag)
            if tag == "name" and name is None:
                name = (el.text or "").strip()
            elif tag == "Polygon":
                try:
                    p = _polygon(el)
                except ValueError:
                    p = None
                if p is not None:
                    polys.append(p)
        if not name or not polys:
            continue
        geom = repair_polygonal(shapely.union_all(polys) if len(polys) > 1 else polys[0])
        if geom.is_empty:
            continue
        min_lon, min_lat, max_lon, max_lat = geom.bounds
        if not (LAT_RANGE[0] <= min_lat and max_lat <= LAT_RANGE[1]
                and LON_RANGE[0] <= min_lon and max_lon <= LON_RANGE[1]):
            continue
        out.append(AerialArea(name=name, geom=geom))
    return out
