"""FastAPI app: the public FlyCheck web app (open source, no sign-in).

Local hosting only: production is flycheck.fi (Cloudflare Pages) + data.flycheck.fi (R2). Serves
the built frontend (SPA), the published static data at /data/ (current.json revalidated on every
read; blobs/<sha256> passed through gzip-encoded as stored, index/<set>/<sha256>.json and the
legacy version dirs gzipped; all immutable), and /api/health. Every answer and map layer is
computed on the phone (frontend/src/lib/local), so there is no other API and no background work:
this process never makes an outgoing request.

Run: `LENNATYS_CONFIG=./config.toml uvicorn lennatys.api:app` (the module-level
`app` is built lazily on first access).
"""

import gzip
import hashlib
import json
import logging
import os
import re
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response
from starlette.middleware.gzip import GZipMiddleware
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from .config import Settings, load_settings
from .jsonable import to_jsonable

log = logging.getLogger(__name__)

# Static data hosting for local use (/data/; production is data.flycheck.fi): version dirs as the build names
# them (lennatys.build._VERSION); their files never change, current.json names the one in use.
DATA_VERSION = re.compile(r"\d{8}T\d{6}Z(-\d+)?")
DATA_IMMUTABLE = "public, max-age=31536000, immutable"
DATA_BLOB = re.compile(r"blobs/([0-9a-f]{64})")
DATA_INDEX = re.compile(r"index/([a-z][a-z0-9_-]*)/([0-9a-f]{64})\.json")
FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"


def create_app(settings: Settings, clock: Callable[[], datetime] = lambda: datetime.now(UTC),
               static_dir: Path | None = None, trusted_proxies: list[str] | None = None) -> FastAPI:
    app = FastAPI(title="Lennätys", docs_url=None, redoc_url=None,
                  openapi_url=None)

    @app.middleware("http")
    async def headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["Referrer-Policy"] = "no-referrer"  # keep URLs out of Referer
        return response

    @app.get("/api/health")
    def health():
        now = clock()
        return {"status": "ok", "now": to_jsonable(now), "data": _data_status(settings, now)}

    def data_file(path: str) -> Path | None:
        """The published file for /data/<path>: current.json, a blob or index of the schema-2
        layout, or a file inside a legacy version dir. Nothing else (the mutable `current/`
        symlink, temp files, anything outside those)."""
        if settings.data_dir is None:
            return None
        root = Path(settings.data_dir).resolve()
        if path == "current.json":
            f = (root / path).resolve()
            return f if f.is_file() and f.parent == root else None
        if DATA_BLOB.fullmatch(path) or DATA_INDEX.fullmatch(path):
            top = root / path.split("/", 1)[0]
            f = (root / path).resolve()
            return f if not top.is_symlink() and f.is_file() and f.is_relative_to(top.resolve()) else None
        parts = path.split("/")
        if len(parts) < 2 or not DATA_VERSION.fullmatch(parts[0]) or any(p in ("", ".", "..") for p in parts):
            return None
        vdir = root / parts[0]
        if vdir.is_symlink() or not vdir.is_dir():
            return None
        f = vdir.joinpath(*parts[1:]).resolve()
        return f if f.is_file() and f.is_relative_to(vdir.resolve()) else None

    @app.get("/data/{path:path}", include_in_schema=False)
    def data(path: str, request: Request):
        f = data_file(path)
        if f is None:
            raise HTTPException(404, "not found")
        if DATA_BLOB.fullmatch(path):
            # stored gzip: passed through as Content-Encoding (the client decodes, then checks the
            # sha256 of the plain bytes); plain only for a client that does not take gzip
            if _accepts_gzip(request.headers.get("accept-encoding", "")):
                return FileResponse(f, media_type="application/json", headers={
                    "Cache-Control": DATA_IMMUTABLE, "Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
            try:
                body = gzip.decompress(f.read_bytes())
            except (OSError, EOFError):  # not a valid stored blob
                raise HTTPException(404, "not found") from None
            return Response(body, media_type="application/json",
                            headers={"Cache-Control": DATA_IMMUTABLE, "Vary": "Accept-Encoding"})
        return FileResponse(f, headers={"Cache-Control": "no-cache" if path == "current.json"
                                        else DATA_IMMUTABLE})

    if static_dir is not None:
        root = Path(static_dir).resolve()
        index = root / "index.html"

        # Registered last, so every /api and /data route wins. Unknown /api/* and /data/* are a
        # 404, never the app.
        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path in ("api", "data") or path.startswith(("api/", "data/")):
                raise HTTPException(404, "not found")
            f = (root / path).resolve()
            if path and f.is_file() and f.is_relative_to(root):
                return FileResponse(f)
            return FileResponse(index)

    # /data/ only: the manifest (~3 MB) and uas.json shrink 3-10x; fetch decompresses before the
    # sha check. Other responses are left as they are.
    app.add_middleware(DataGZipMiddleware, minimum_size=1024)

    if trusted_proxies:
        # Outermost middleware: honour X-Forwarded-For/-Proto only from these peers,
        # so request.client / request.url.scheme reflect the real client.
        app.add_middleware(ProxyHeadersMiddleware, trusted_hosts=trusted_proxies)

    return app


def _accepts_gzip(header: str) -> bool:
    """Accept-Encoding allows gzip (q > 0)."""
    for part in header.split(","):
        name, _, params = part.strip().partition(";")
        if name.strip().lower() in ("gzip", "*"):
            q = params.strip()
            if q.startswith("q="):
                try:
                    return float(q[2:]) > 0
                except ValueError:
                    return False
            return True
    return False


class DataGZipMiddleware:
    """GZipMiddleware for /data/ requests only (headers such as Cache-Control are kept)."""

    def __init__(self, app, minimum_size: int = 1024):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope.get("path", "").startswith("/data/"):
            await self.gzip(scope, receive, send)
        else:
            await self.app(scope, receive, send)


def _data_status(settings: Settings, now: datetime) -> dict | None:
    """Version (sha256 of current.json) and age of the published static data, None if none is hosted
    or current.json is unreadable. Read from disk per call; nothing is fetched."""
    if settings.data_dir is None:
        return None
    f = Path(settings.data_dir) / "current.json"
    try:
        raw = f.read_bytes()
        doc = json.loads(raw)
        # schema 2 carries generated_at; the legacy pointer ({"version"}) only has the file time
        generated = (datetime.fromisoformat(doc["generated_at"]) if "generated_at" in doc
                     else datetime.fromtimestamp(f.stat().st_mtime, UTC))
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if generated.tzinfo is None:
        generated = generated.replace(tzinfo=UTC)
    return {"version": hashlib.sha256(raw).hexdigest(), "generated_at": to_jsonable(generated),
            "age_s": max(0.0, (now - generated).total_seconds())}


def frontend_dist(dist: Path = FRONTEND_DIST) -> Path | None:
    """The built frontend, only if the build is complete (has index.html)."""
    return dist if (dist / "index.html").is_file() else None


def build_app(config_path: str | None = None) -> FastAPI:
    settings = load_settings(config_path or os.environ.get("LENNATYS_CONFIG", "config.toml"))
    return create_app(settings, static_dir=frontend_dist(), trusted_proxies=["127.0.0.1"])


_app: FastAPI | None = None


def __getattr__(name: str):
    """Lazy module-level `app` for `uvicorn lennatys.api:app` (tests never build it)."""
    global _app
    if name == "app":
        if _app is None:
            logging.basicConfig(level=logging.INFO)
            _app = build_app()
        return _app
    raise AttributeError(name)
