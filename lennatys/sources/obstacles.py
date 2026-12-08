"""Obstacles (Fintraffic AIS, Area 1) for the map layer: id, type, position, heights, lit flag.

The page links several zips; the one named ef_efin_area1_obstdata_DD_mon_YYYY.zip with the latest
effective date <= today is used (CHG_ change lists and aerodrome-specific zips are ignored)."""

import csv
import html
import io
import re
import zipfile
from datetime import date
from urllib.parse import urljoin

import httpx

from lennatys.models import Obstacle

PAGE_URL = "https://www.ais.fi/obstacles-suomi-finland"
USER_AGENT = "lennatys/0.1"
MAX_ENTRY_BYTES = 20 * 1024 * 1024
FT = 0.3048
_HREF = re.compile(r"""href\s*=\s*["']([^"']*?\.zip)["']""", re.I)
_NAME = re.compile(r"ef_efin_area1_obstdata_(\d{1,2})_([a-z]{3})_(\d{4})\.zip", re.I)
_MONTHS = {m: i for i, m in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}


def find_obstacle_zip(page: str, today: date, base: str = PAGE_URL) -> str:
    """Absolute URL of the Area 1 zip effective on `today` (earliest if all are in the future)."""
    found = []
    for href in _HREF.findall(page):
        href = html.unescape(href)
        m = _NAME.fullmatch(href.rsplit("/", 1)[-1])  # fullmatch: CHG_ prefix does not qualify
        if not m or m.group(2).lower() not in _MONTHS:
            continue
        try:
            d = date(int(m.group(3)), _MONTHS[m.group(2).lower()], int(m.group(1)))
        except ValueError:
            continue
        found.append((d, href))
    if not found:
        raise ValueError("obstacles: no Area 1 obstacle zip on the page")
    past = [f for f in found if f[0] <= today]
    d, href = max(past) if past else min(found)
    return urljoin(base, href)


def fetch_obstacles(client: httpx.Client, today: date) -> bytes:
    """Two requests: the page (to pick the current zip) and the zip itself."""
    headers = {"User-Agent": USER_AGENT}
    page = client.get(PAGE_URL, timeout=30, headers=headers)
    page.raise_for_status()
    resp = client.get(find_obstacle_zip(page.text, today, str(page.url)), timeout=60, headers=headers)
    resp.raise_for_status()
    return resp.content


def _read_capped(z: zipfile.ZipFile, info: zipfile.ZipInfo) -> bytes:
    with z.open(info) as f:
        data = f.read(MAX_ENTRY_BYTES + 1)  # do not trust the header's file_size
    if len(data) > MAX_ENTRY_BYTES:
        raise ValueError(f"obstacles: zip entry larger than {MAX_ENTRY_BYTES} bytes")
    return data


def parse_obstacles(data: bytes) -> list[Obstacle]:
    """Unparseable rows are skipped. Raises ValueError for a bad / oversized zip."""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        info = next((i for i in z.infolist() if i.filename.lower().endswith(".csv")), None)
        if info is None:
            raise ValueError("obstacles: no CSV in zip")
        raw = _read_capped(z, info)
    except zipfile.BadZipFile as e:
        raise ValueError(f"obstacles: not a zip file: {e}") from None
    out = []
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8", errors="replace"), newline=""), delimiter=";")
    for r in reader:
        try:
            lat, lon = float(r["LAT"]), float(r["LONG"])
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            out.append(Obstacle(
                id=r["OBST ID"].strip(), type=(r["TYPE"] or "").strip(), lat=lat, lon=lon,
                height_agl_m=round(float(r["HGT AGL (FT)"]) * FT),
                elev_msl_m=round(float(r["ELEV MSL (FT)"]) * FT),
                lit=(r["LGT COLOR"] or "").strip().upper() not in ("", "NIL")))
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
    return out
