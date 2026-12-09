from datetime import UTC, datetime
from pathlib import Path

import httpx

from lennatys.sources.population import fetch_cells, parse_wfs_cells

FIX = Path(__file__).parent / "fixtures"
T0 = datetime(2026, 12, 7, 12, 0, tzinfo=UTC)


class Clock:
    def __init__(self):
        self.now = T0

    def __call__(self):
        return self.now


class Upstream:
    """MockTransport handler serving fixtures; flip `fail` to simulate outages."""

    def __init__(self):
        self.fail: set[str] = set()
        self.calls: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.calls.append(url)
        for key, fixture in [("supplements", "supplements_sample.json"), ("traficom", "ed269_sample.json"), ("openaip", "openaip_fi_sample.json"),
                             ("flyk", "flyk_announcements.json"), ("geo.stat.fi", "wfs_cell.json"),
                             ("open-meteo", "elevation.json"), ("adsb.lol", "adsb_point.json")]:
            if key in url:
                if key in self.fail:
                    return httpx.Response(503)
                return httpx.Response(200, content=(FIX / fixture).read_bytes())
        return httpx.Response(404)


def test_parse_wfs_cells():
    cells = parse_wfs_cells((FIX / "wfs_cell.json").read_bytes())
    assert len(cells) == 1
    gid, residents, geom = cells[0]
    assert (gid, residents) == ("1kmN6822E0327", 1200)
    assert geom.contains(__import__("shapely").Point(23.7610, 61.4978))
    assert parse_wfs_cells((FIX / "wfs_empty.json").read_bytes()) == []


def test_fetch_cells_bbox_axis_order():
    seen = []
    http = httpx.Client(transport=httpx.MockTransport(
        lambda r: seen.append(str(r.url)) or httpx.Response(200, content=b"{}")))
    fetch_cells(http, (24.8, 60.1, 25.0, 60.2))
    assert "bbox=60.1%2C24.8%2C60.2%2C25.0" in seen[0] or "bbox=60.1,24.8,60.2,25.0" in seen[0]


