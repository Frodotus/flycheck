"""Fixed lon/lat grid for the per-cell sets: 0.1 deg lon x 0.05 deg lat, origin (19.0 E, 59.0 N)."""

import json
import math
from pathlib import Path

import shapely
from shapely.geometry import shape

ORIGIN_LON = 19.0
ORIGIN_LAT = 59.0
CELL_LON = 0.1
CELL_LAT = 0.05


def cell_of(lon: float, lat: float) -> tuple[int, int]:
    return math.floor((lon - ORIGIN_LON) / CELL_LON), math.floor((lat - ORIGIN_LAT) / CELL_LAT)


def cells_for_bbox(bbox: tuple[float, float, float, float]) -> list[tuple[int, int]]:
    """Every cell the bbox (min_lon, min_lat, max_lon, max_lat) touches."""
    x0, y0 = cell_of(bbox[0], bbox[1])
    x1, y1 = cell_of(bbox[2], bbox[3])
    return [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]


def _dump(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def write_grid(set_dir: Path, features: list[dict]) -> int:
    """Write each feature into every cell its bbox touches as `{ix}_{iy}.json` plus `index.json`
    (`{"cells": ["ix_iy", ...]}`). Features without an `id` get their list position. Returns the
    number of cells written; empty cells are not written."""
    set_dir = Path(set_dir)
    set_dir.mkdir(parents=True, exist_ok=True)
    cells: dict[tuple[int, int], list[dict]] = {}
    for i, f in enumerate(features):
        g = shape(f["geometry"])
        if g.is_empty:
            continue
        f = {**f, "id": f.get("id", i)}
        for c in cells_for_bbox(shapely.bounds(g).tolist()):
            cells.setdefault(c, []).append(f)
    names = []
    for (ix, iy), feats in sorted(cells.items()):
        name = f"{ix}_{iy}"
        (set_dir / f"{name}.json").write_bytes(_dump({"type": "FeatureCollection", "features": feats}))
        names.append(name)
    (set_dir / "index.json").write_bytes(_dump({"cells": names}))
    return len(names)
