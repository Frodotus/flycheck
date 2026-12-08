"""Dump the reason renderer test table (code, params, fi, en) for the TS engine tests.

Run from the repo root: .venv/bin/python scripts/dump_reason_cases.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from lennatys.reasons import render
from tests.test_reasons import CASES

OUT = Path(__file__).resolve().parent.parent / "engine" / "test" / "fixtures" / "reason_cases.json"


def main() -> None:
    rows = [{"code": r.code, "params": r.params, "fi": fi, "en": render(r, "en")} for r, fi in CASES]
    assert all(render(r, "fi") == fi for r, fi in CASES)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(rows)} cases to {OUT}")


if __name__ == "__main__":
    main()
