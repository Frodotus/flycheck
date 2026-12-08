"""Statistics Finland 1 km population grid (WFS)."""

import json
import math

import httpx
import shapely
from shapely.geometry import shape

from lennatys.geo import to_xy
from lennatys.models import DensityCell

WFS_URL = (
    "https://geo.stat.fi/geoserver/vaestoruutu/wfs?service=WFS&version=2.0.0"
    "&request=GetFeature&typeNames=vaestoruutu:vaki2025_1km"
    "&outputFormat=application/json&srsName=EPSG:4326"
)
_D = 0.0001


def fetch_cell(client: httpx.Client, lat: float, lon: float) -> bytes:
    bbox = f"{lat - _D},{lon - _D},{lat + _D},{lon + _D},urn:ogc:def:crs:EPSG::4326"
    resp = client.get(f"{WFS_URL}&bbox={bbox}", timeout=15)
    resp.raise_for_status()
    return resp.content


def cell_id(lat: float, lon: float) -> str:
    """Statistics Finland 1 km grid id of the cell containing the point:
    `1kmN{floor(N/1000):04d}E{floor(E/1000):04d}` in EPSG:3067."""
    e, n = to_xy(lat, lon)
    return f"1kmN{math.floor(n / 1000):04d}E{math.floor(e / 1000):04d}"


def parse_wfs_cell(data: bytes, lat: float, lon: float) -> DensityCell:
    """The point's own cell. The query bbox may also return neighbouring cells
    (in any order); a missing own cell means no residents (unpublished = empty)."""
    own = cell_id(lat, lon)
    for f in json.loads(data).get("features") or []:
        props = f.get("properties") or {}
        if props.get("grd_id") != own:
            continue
        v = props.get("vaesto")
        residents = int(v) if isinstance(v, (int, float)) and v >= 0 else 0
        return DensityCell(own, residents)
    return DensityCell(own, 0)


def fetch_cells(client: httpx.Client, bbox: tuple[float, float, float, float], page: tuple[int, int] | None = None) -> bytes:
    """All 1 km cells intersecting bbox = (min_lon, min_lat, max_lon, max_lat).
    The WFS urn CRS uses lat,lon axis order."""
    min_lon, min_lat, max_lon, max_lat = bbox
    q = f"{min_lat},{min_lon},{max_lat},{max_lon},urn:ogc:def:crs:EPSG::4326"
    extra = f"&sortBy=grd_id&startIndex={page[0]}&count={page[1]}" if page else ""
    resp = client.get(f"{WFS_URL}&bbox={q}{extra}", timeout=30)
    resp.raise_for_status()
    return resp.content


def parse_wfs_cells(data: bytes) -> list[tuple[str, int, shapely.Geometry]]:
    """(grid_id, residents, EPSG:4326 geometry) per cell; hidden/negative counts → 0."""
    out = []
    for f in json.loads(data).get("features") or []:
        try:
            props = f.get("properties") or {}
            v = props.get("vaesto")
            residents = int(v) if isinstance(v, (int, float)) and v >= 0 else 0
            out.append((str(props.get("grd_id", "none")), residents, shape(f["geometry"])))
        except (KeyError, TypeError, ValueError, AttributeError, shapely.errors.ShapelyError):
            continue
    return out
