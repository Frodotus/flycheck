"""Fetch the aerial restriction areas here (puolustusvoimat.fi refuses GitHub's runners) and write the cleaned relay
KMZ (names + polygons + fetch time; never the source's contact fields). The systemd timer then uploads it:

    .venv/bin/python scripts/aerial_relay.py --out ~/.cache/flycheck-relay/aerial.kmz
    gh release upload aerial-relay ~/.cache/flycheck-relay/aerial.kmz --clobber -R Frodotus/flycheck
"""

import argparse
import os
import sys
from datetime import UTC, datetime
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from lennatys.build import USER_AGENT  # noqa: E402
from lennatys.sources.aerial import fetch_aerial, parse_aerial  # noqa: E402
from lennatys.sources.aerial_relay import relay_kmz  # noqa: E402


def main(argv=None, client: httpx.Client | None = None) -> int:
    ap = argparse.ArgumentParser(description="write the aerial relay KMZ")
    ap.add_argument("--out", required=True, type=Path)
    args = ap.parse_args(argv)
    own = client is None
    client = client or httpx.Client(timeout=60, follow_redirects=True, headers={"User-Agent": USER_AGENT})
    try:
        fetched_at = datetime.now(UTC)
        areas = parse_aerial(fetch_aerial(client))
    except Exception as exc:  # never log the URL/message
        print(f"aerial relay: source failed ({type(exc).__name__})", file=sys.stderr)
        return 2
    finally:
        if own:
            client.close()
    if not areas:
        print("aerial relay: no areas in the source", file=sys.stderr)
        return 2
    args.out.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.out.with_name(args.out.name + ".tmp")
    tmp.write_bytes(relay_kmz(areas, fetched_at))
    os.replace(tmp, args.out)
    print(f"aerial relay: {len(areas)} areas")
    return 0


if __name__ == "__main__":
    sys.exit(main())
