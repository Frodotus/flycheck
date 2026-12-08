"""The /api/check/multi assembly as a pure function of a Context (shared with the TS engine's
multi.ts and the differential goldens): one row per category (canonical order) plus the reasons
shared by every row and the worst verdict among them.

Edges are returned as nearest_edges gives them (codes: land-use edges carry the area name and
land_kind); the API renders their Finnish label.
"""

from .categories import CATEGORIES, nominal_max_m, profile_of
from .models import Context
from .reasons import render
from .rules import profile_limits
from .verdict import DENSE_RESIDENTS, evaluate_ranked, nearest_edges

_RANK = {"voit": 0, "tarkista": 1, "ei": 2}


def check_multi(lat: float, lon: float, ids: list[str], spotter: bool, ctx: Context) -> dict:
    """`ids`: known category ids (validated by the caller), any order, no duplicates."""
    dense = ctx.density is None or ctx.density.residents >= DENSE_RESIDENTS
    rows, ranked, results = [], [], []
    for cid in (c for c in CATEGORIES if c in ids):  # canonical order
        profile = profile_of(cid, spotter)
        res, driving = evaluate_ranked(lat, lon, profile, ctx)
        results.append(res)
        ranked.append(driving)
        rows.append({
            "category": cid, "label": CATEGORIES[cid][0], "verdict": res.verdict,
            "reasons": res.reasons, "reason_codes": res.reason_codes,
            "reason": render(driving[0][1], "fi") if driving else None,
            "reason_code": driving[0][1] if driving else None,
            "max_agl_m": res.max_agl_m, "max_kg": res.max_kg,
            "observer_above_m": res.observer_above_m,
            "line_m": profile_limits(profile, dense).line_m,
            "nominal_max_m": nominal_max_m(profile), "zones": res.zones,
            "edges": nearest_edges(lat, lon, ctx, profile),
        })
    first = results[0]
    shared_pairs = [(t, c) for t, c in zip(first.reasons, first.reason_codes)
                    if all(t in x.reasons for x in results[1:])]
    shared = [t for t, _ in shared_pairs]
    worst = "voit"
    for r in shared:
        for driving in ranked:
            for v, rsn in driving:
                if render(rsn, "fi") == r and _RANK[v] > _RANK[worst]:
                    worst = v
    return {
        "place": {"density": first.density, "dense": dense},
        "shared": {"verdict": worst, "reasons": shared,
                   "reason_codes": [c for _, c in shared_pairs], "stale": first.stale},
        "rows": rows,
        "announcements_near": first.announcements_near,
        "traffic_near": first.traffic_near,
        "traffic_available": first.traffic_available,
    }
