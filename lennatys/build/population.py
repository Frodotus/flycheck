"""Statistics Finland 1 km population grid, fetched from the WFS in 0.5 x 0.25 degree chunks."""

import json
import math
import time

import httpx
from shapely.geometry import mapping

from lennatys.sources.population import WFS_URL, fetch_cells, parse_wfs_cells

LICENCE = "CC BY 4.0"
SOURCE_URL = WFS_URL.split("?")[0]
_sleep = time.sleep  # replaced in tests
PAUSE_S = 0.2
BACKOFF_S = (1, 3)  # retries after a network error / 5xx
MIN_LON, MAX_LON = 19.0, 32.0
MIN_LAT, MAX_LAT = 59.0, 70.2
CHUNK_LON, CHUNK_LAT = 0.5, 0.25


def chunks():
    nx = math.ceil((MAX_LON - MIN_LON) / CHUNK_LON - 1e-9)
    ny = math.ceil((MAX_LAT - MIN_LAT) / CHUNK_LAT - 1e-9)
    for ix in range(nx):
        for iy in range(ny):
            lon, lat = MIN_LON + ix * CHUNK_LON, MIN_LAT + iy * CHUNK_LAT
            yield (lon, lat, min(lon + CHUNK_LON, MAX_LON), min(lat + CHUNK_LAT, MAX_LAT))


def _fetch(client: httpx.Client, bbox, page=None) -> bytes:
    for delay in (*BACKOFF_S, None):
        try:
            return fetch_cells(client, bbox, page)
        except (httpx.TransportError, httpx.HTTPStatusError) as exc:
            retryable = isinstance(exc, httpx.TransportError) or exc.response.status_code >= 500
            if delay is None or not retryable:
                raise
            _sleep(delay)


def _counts(data: bytes) -> tuple[int, int | None]:
    """(features returned, numberMatched or None when absent/unknown) of a WFS GeoJSON response."""
    doc = json.loads(data)
    n = len(doc.get("features") or [])
    matched = doc.get("numberMatched", doc.get("totalFeatures"))
    return n, matched if isinstance(matched, int) and not isinstance(matched, bool) else None


def _chunk_cells(client: httpx.Client, bbox) -> list:
    """All cells of a chunk. If the server returned fewer features than numberMatched (a silent
    server-side cap), fetch the whole chunk again with startIndex/count paging; reject if that cannot
    complete it (a missing cell would read as 0 residents)."""
    data = _fetch(client, bbox)
    n, matched = _counts(data)
    if matched is None or matched <= n:
        return parse_wfs_cells(data)
    size, got, start = max(n, 1), 0, 0
    cells: list = []
    while start < matched:
        page = _fetch(client, bbox, (start, size))
        k, _ = _counts(page)
        if k == 0:
            raise ValueError(f"WFS chunk truncated: {got} of {matched} features")
        cells += parse_wfs_cells(page)
        got += k
        start += k
    if got != matched or len({c[0] for c in cells}) != matched:
        raise ValueError(f"WFS chunk truncated: {got} of {matched} features")
    return cells


def population_features(client: httpx.Client) -> list[dict]:
    """One feature per 1 km cell {grid_id, residents}; chunks the WFS returns empty are skipped,
    cells seen in several chunks are kept once. Any failing chunk raises."""
    seen: dict[str, dict] = {}
    for bbox in chunks():
        _sleep(PAUSE_S)
        for grid_id, residents, geom in _chunk_cells(client, bbox):
            seen.setdefault(grid_id, {"type": "Feature", "id": grid_id, "geometry": mapping(geom),
                                      "properties": {"grid_id": grid_id, "residents": residents}})
    return list(seen.values())
