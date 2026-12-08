import math

import numpy as np

from pyproj import Transformer
import shapely
from shapely import Geometry, Point
from shapely.ops import nearest_points

from .models import Area

_T = Transformer.from_crs("EPSG:4326", "EPSG:3067", always_xy=True)
_LABELS = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")


def to_3067(geom: Geometry) -> Geometry:
    return shapely.transform(geom, lambda c: np.column_stack(_T.transform(c[:, 0], c[:, 1])))


def _pt(lat: float, lon: float) -> Point:
    return Point(*_T.transform(lon, lat))


def distance_to_boundary_m(area: Area, lat: float, lon: float) -> float:
    """Metres from point to the area (0 when inside)."""
    return float(to_3067(area.geom).distance(_pt(lat, lon)))


def contains(area: Area, lat: float, lon: float, tolerance_m: float = 10) -> bool:
    return distance_to_boundary_m(area, lat, lon) <= tolerance_m


def _bearing8_xy(x1: float, y1: float, x2: float, y2: float) -> str:
    deg = math.degrees(math.atan2(x2 - x1, y2 - y1)) % 360
    return _LABELS[int((deg + 22.5) // 45) % 8]


def bearing8(lat1: float, lon1: float, lat2: float, lon2: float) -> str:
    x1, y1 = _T.transform(lon1, lat1)
    x2, y2 = _T.transform(lon2, lat2)
    return _bearing8_xy(x1, y1, x2, y2)


def nearest_point_bearing(area: Area, lat: float, lon: float) -> str:
    p = _pt(lat, lon)
    near = nearest_points(to_3067(area.geom), p)[0]
    if near.distance(p) == 0:
        return "N"
    return _bearing8_xy(p.x, p.y, near.x, near.y)


_BACK = Transformer.from_crs("EPSG:3067", "EPSG:4326", always_xy=True)


def to_wgs84(geom: Geometry) -> Geometry:
    """EPSG:3067 geometry → lon/lat (6 decimals)."""
    out = shapely.transform(geom, lambda c: np.column_stack(_BACK.transform(c[:, 0], c[:, 1])))
    return shapely.set_precision(out, 1e-6)


def to_lonlat(x: float, y: float) -> tuple[float, float]:
    """EPSG:3067 metres → (lon, lat), rounded to ~0.1 m."""
    lon, lat = _BACK.transform(x, y)
    return round(lon, 6), round(lat, 6)


def to_xy(lat: float, lon: float) -> tuple[float, float]:
    """WGS84 position as EPSG:3067 (ETRS-TM35FIN) easting, northing in metres."""
    x, y = _T.transform(lon, lat)
    return float(x), float(y)


def repair_polygonal(geom: Geometry) -> Geometry:
    """Make an area geometry valid (shapely.make_valid) and keep only its polygonal
    parts. Returns an empty geometry if nothing polygonal remains."""
    if not geom.is_valid:
        geom = shapely.make_valid(geom)
    if geom.geom_type in ("Polygon", "MultiPolygon"):
        return geom
    polys = [p for p in shapely.get_parts(geom) if p.geom_type in ("Polygon", "MultiPolygon")]
    return shapely.union_all(polys) if polys else shapely.Polygon()
