"""Dump categories and profile limits (all categories x dense/sparse) for the TS engine tests."""
import json
from dataclasses import asdict
from pathlib import Path

from lennatys.categories import CATEGORIES, nominal_max_m, profile_of
from lennatys.rules import profile_limits

OUT = Path(__file__).resolve().parent.parent / "engine" / "test" / "fixtures" / "rule_cases.json"


def main() -> None:
    cats = []
    for cid, (label, p) in CATEGORIES.items():
        row = {"id": cid, "label": label, "profile": asdict(p), "variants": []}
        for spotter in (True, False):
            pr = profile_of(cid, spotter)
            lims = {}
            for dense in (True, False):
                l = profile_limits(pr, dense)
                lims["dense" if dense else "sparse"] = {
                    "allowed": l.allowed, "max_agl_m": l.max_agl_m, "max_kg": l.max_kg,
                    "observer_above_m": l.observer_above_m, "line_m": l.line_m,
                    "note_reasons": [r.to_json() for r in l.note_reasons],
                    "not_allowed_reason": l.not_allowed_reason.to_json() if l.not_allowed_reason else None,
                }
            row["variants"].append({"spotter": spotter, "profile": asdict(pr),
                                    "nominal_max_m": nominal_max_m(pr), "limits": lims})
        cats.append(row)
    OUT.write_text(json.dumps(cats, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(cats)} categories to {OUT}")


if __name__ == "__main__":
    main()
