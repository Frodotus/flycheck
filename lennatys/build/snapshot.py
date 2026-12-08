"""The data snapshot bundled into the Tauri apps, so they work offline from first start:
`python -m lennatys.build.snapshot --base https://data.flycheck.fi --out frontend/dist-app/snapshot`.

Tree: files.json (the list of the paths below) + current.json + every index/<set>/<sha>.json + the blobs of the country sets only (the lazy
grid sets landuse/powerlines/population are fetched on demand and stay "unavailable" until then).
Every object is sha256-verified (via pull). Blobs are written UNCOMPRESSED under blobs/<sha>: the
app serves them as plain static files (no Content-Encoding), so the client verifies the bytes it
reads against the same digest. Fails (exit 3) when the blobs total more than MAX_BYTES (APK size).
"""

import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

import httpx

from . import USER_AGENT, layout
from .pull import DEFAULT_BASE, WORKERS, PullError, pull

COUNTRY_SETS = ("airspace", "uas", "aerial", "aerodromes", "obstacles")
MAX_BYTES = 25 * 1024 * 1024


def main(argv=None, client: httpx.Client | None = None, sets=COUNTRY_SETS) -> int:
    ap = argparse.ArgumentParser(prog="python -m lennatys.build.snapshot")
    ap.add_argument("--base", default=DEFAULT_BASE)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--max-bytes", type=int, default=MAX_BYTES)
    args = ap.parse_args(argv)
    own = client is None
    http = client or httpx.Client(timeout=60, follow_redirects=True, headers={"User-Agent": USER_AGENT},
                                   limits=httpx.Limits(max_connections=WORKERS, max_keepalive_connections=WORKERS))
    try:
        with tempfile.TemporaryDirectory(prefix="snapshot-") as tmp:
            tmp = Path(tmp)
            pull(args.base, tmp, http, sets=set(sets))
            m, _ = layout.load(tmp)
            shas = sorted({s for n in sets if n in m.sets for s in m.sets[n].sha256.values()})
            blobs = {s: layout.read_blob(tmp, s) for s in shas}
            total = sum(len(b) for b in blobs.values())
            if total > args.max_bytes:
                print(f"snapshot blobs total {total} bytes: over the {args.max_bytes} byte cap", file=sys.stderr)
                return 3
            if args.out.exists():
                shutil.rmtree(args.out)
            (args.out / "blobs").mkdir(parents=True)
            for s, data in blobs.items():
                layout._write_new(args.out / "blobs" / s, data)
            shutil.copytree(tmp / "index", args.out / "index")
            layout._write_new(args.out / "current.json", (tmp / "current.json").read_bytes())  # pointer last
            # what the snapshot holds: the app answers 200 index.html for anything else, so the
            # client reads only these paths from it
            listed = sorted(f.relative_to(args.out).as_posix() for f in args.out.rglob("*") if f.is_file())
            layout._write_new(args.out / "files.json", json.dumps(listed).encode())
    except (PullError, layout.LayoutError, OSError) as e:
        print(f"snapshot failed: {e}", file=sys.stderr)
        return 2
    finally:
        if own:
            http.close()
    print(f"snapshot: {len(blobs)} blobs, {total} bytes (cap {args.max_bytes}) into {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
