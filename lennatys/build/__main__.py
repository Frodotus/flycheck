"""CLI: python -m lennatys.build --out DIR [--previous DIR] [--only airspace,uas,...] [--no-legacy]"""

import argparse
import logging
import sys
from pathlib import Path

import httpx

from . import USER_AGENT, BuildRejected, build


def main(argv=None, client: httpx.Client | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m lennatys.build")
    ap.add_argument("--out", required=True, type=Path,
                    help="output root: OUT/blobs/, OUT/index/, OUT/current.json (written last; see "
                         "lennatys.build.layout), plus the legacy OUT/<version>/ and OUT/current")
    ap.add_argument("--previous", type=Path,
                    help="previous output root (its `current` is used) or a dir with manifest.json; default: --out; "
                         "gates count drops and supplies sets not rebuilt with --only (verified by sha256)")
    ap.add_argument("--only", help="comma-separated sets to rebuild; the others are carried over from --previous")
    ap.add_argument("--pbf", type=Path, help="local OSM extract (.pbf/.osm) for landuse and powerlines")
    ap.add_argument("--population", action="store_true", help="also build the population grid (WFS)")
    ap.add_argument("--no-legacy", action="store_true",
                    help="write only the content-addressed layout (blobs/, index/, current.json), "
                         "not the schema-1 version dir and `current` symlink")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO)
    only = {s.strip() for s in args.only.split(",") if s.strip()} if args.only else None
    own = client is None
    client = client or httpx.Client(timeout=30, follow_redirects=True, headers={"User-Agent": USER_AGENT})
    try:
        m = build(args.out, args.previous, client, only, args.pbf, args.population,
                  legacy=not args.no_legacy)
    except BuildRejected as e:
        print(f"build rejected: {e.reason}", file=sys.stderr)
        return 2
    finally:
        if own:
            client.close()
    print(f"built {', '.join(f'{k}={v.count}' for k, v in m.sets.items())}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
