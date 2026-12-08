"""Category table: category id -> (label, base profile). Order is the canonical display order."""
from dataclasses import replace

from .models import Profile
from .rules import profile_limits
from .verdict import CONTROL_LINE_MAX_M

CATEGORIES: dict[str, tuple[str, Profile]] = {
    "fpv_1_5": ("FPV / monikopteri ≤ 1,5 kg", Profile("sil16", "multirotor_fpv", mass_kg=1.5)),
    "fpv_5": ("FPV / monikopteri 1,5–5 kg", Profile("sil16", "multirotor_fpv", mass_kg=5)),
    "wing_fpv_1_5": ("Kiinteäsiipinen FPV ≤ 1,5 kg", Profile("sil16", "fixed_wing_fpv", mass_kg=1.5)),
    "wing_fpv_5": ("Kiinteäsiipinen FPV 1,5–5 kg", Profile("sil16", "fixed_wing_fpv", mass_kg=5)),
    "rc_1_5": ("RC-lennokki / helikopteri ≤ 1,5 kg", Profile("sil16", "rc", mass_kg=1.5)),
    "rc_10": ("RC-lennokki / helikopteri 1,5–10 kg", Profile("sil16", "rc", mass_kg=10)),
    "free_1": ("Vapaasti lentävä ≤ 1 kg", Profile("sil16", "free_flight", mass_kg=1)),
    "line_3": ("Siimaohjattava ≤ 3 kg", Profile("sil16", "control_line", mass_kg=3)),
    "rocket_1": ("Pienoisraketti ≤ 1 kg", Profile("sil16", "rocket", mass_kg=1)),
    "a1_c0": ("Avoin A1 · C0 / < 250 g", Profile("open", "drone", "A1", "C0")),
    "a1_c1": ("Avoin A1 · C1", Profile("open", "drone", "A1", "C1")),
    "a2_c2": ("Avoin A2 · C2", Profile("open", "drone", "A2", "C2")),
    "a3_c3": ("Avoin A3 · C3 / C4 / < 25 kg", Profile("open", "drone", "A3", "C3")),
}
FPV_CATEGORIES = frozenset({"fpv_1_5", "fpv_5", "wing_fpv_1_5", "wing_fpv_5"})


def profile_of(category: str, spotter: bool) -> Profile:
    """Profile for a category id; FPV without a spotter gets the VLOS exception. KeyError if unknown."""
    profile = CATEGORIES[category][1]
    if category in FPV_CATEGORIES and not spotter:
        return replace(profile, vlos_exception=True)
    return profile


def nominal_max_m(profile: Profile) -> float | None:
    """Largest height the profile can reach (dense or sparse); None if never allowed."""
    best: float | None = None
    for dense in (True, False):
        limits = profile_limits(profile, dense)
        if not limits.allowed:
            continue
        m = float(limits.max_agl_m if limits.max_agl_m is not None
                  else (limits.line_m or CONTROL_LINE_MAX_M))
        best = m if best is None else max(best, m)
    return best
