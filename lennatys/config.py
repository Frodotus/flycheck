"""Settings loaded from a TOML file (see config.example.toml)."""

import tomllib
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_INTERVALS = {"flyk": 120, "reservations": 120, "temporary": 120, "uas": 86_400, "airspace": 86_400,
                     "aerial": 604_800, "aerodromes": 86_400,
                     "obstacles": 86_400, "powerlines": 30 * 86_400}
CELL_TTL_S = 30 * 86_400  # population / terrain per-cell cache
RATE_LIMIT_PER_MIN = 60  # accepted for old config files; nothing is rate limited any more


@dataclass(frozen=True)
class Settings:
    # The app is public: `token` (the former club link) is accepted in old config files and ignored.
    token: str | None = None
    adsb_key: str | None = None
    openaip_key: str | None = None  # unused: OpenAIP export is keyless
    intervals: dict[str, int] = field(default_factory=lambda: dict(DEFAULT_INTERVALS))
    cell_ttl_s: int = CELL_TTL_S
    rate_limit_per_min: int = RATE_LIMIT_PER_MIN
    # Published static data (build output root: current.json + version dirs), served at /data/
    data_dir: Path | None = None

    def __post_init__(self):
        unknown = set(self.intervals) - set(DEFAULT_INTERVALS)
        if unknown:
            raise ValueError(f"config: unknown intervals {sorted(unknown)}")
        for k, v in self.intervals.items():
            if isinstance(v, bool) or not isinstance(v, int) or v <= 0:
                raise ValueError(f"config: interval {k} must be a positive integer (seconds)")
        for name in ("cell_ttl_s", "rate_limit_per_min"):
            v = getattr(self, name)
            if isinstance(v, bool) or not isinstance(v, int) or v <= 0:
                raise ValueError(f"config: {name} must be a positive integer")
        if self.data_dir is not None and not isinstance(self.data_dir, Path):
            raise ValueError("config: data_dir must be a path")


def load_settings(path: str | Path) -> Settings:
    with open(path, "rb") as f:
        raw = tomllib.load(f)
    data_dir = raw.get("data_dir")
    if data_dir is not None:
        if not isinstance(data_dir, str) or not data_dir.strip():
            raise ValueError("config: data_dir must be a non-empty string (a directory)")
        # relative to the config file, so the service's working directory does not matter
        data_dir = Path(path).parent / Path(data_dir).expanduser()
    intervals = dict(DEFAULT_INTERVALS)
    intervals.update(raw.get("intervals") or {})
    return Settings(
        token=raw.get("token") or None,
        adsb_key=raw.get("adsb_key") or None,
        openaip_key=raw.get("openaip_key") or None,
        intervals=intervals,
        cell_ttl_s=raw.get("cell_ttl_s", CELL_TTL_S),
        rate_limit_per_min=raw.get("rate_limit_per_min", RATE_LIMIT_PER_MIN),
        data_dir=data_dir,
    )
