"""Build manifest: schema 1, one entry per published set."""

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

SCHEMA = 1


@dataclass
class SetInfo:
    generated_at: str
    count: int
    files: list[str]
    sha256: dict[str, str]  # file name (relative to the output dir) -> hex digest
    licence: str
    source_url: str


@dataclass
class Manifest:
    generated_at: str
    sets: dict[str, SetInfo] = field(default_factory=dict)
    schema: int = SCHEMA

    def to_dict(self) -> dict:
        return {"schema": self.schema, "generated_at": self.generated_at,
                "sets": {k: vars(v) for k, v in self.sets.items()}}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(path: Path) -> Manifest:
    """Read manifest.json (a file, or a directory holding one)."""
    path = Path(path)
    if path.is_dir():
        path = path / "manifest.json"
    d = json.loads(path.read_text(encoding="utf-8"))
    return Manifest(schema=d["schema"], generated_at=d["generated_at"],
                    sets={k: SetInfo(**v) for k, v in d["sets"].items()})


def write_manifest(path: Path, manifest: Manifest) -> None:
    Path(path).write_text(json.dumps(manifest.to_dict(), indent=1, ensure_ascii=False), encoding="utf-8")
