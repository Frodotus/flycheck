#!/usr/bin/env python3
"""Export the public FlyCheck tree: `python scripts/export_public.py --out DIR [--commit] [--force]`.

Copies the allow-listed paths of this repo into DIR, adds LICENSE (AGPL-3.0) and CLA.md from
scripts/public/, and scans the result. Nothing is rewritten: personal data is cleaned at the source,
and the scan FAILS (exit 1, file:line + category, never the value) on any hit. With --commit the
tree gets `git init` plus one commit (fresh history). It never pushes and never adds a remote.

The deny-list is built at run time (never committed) from the owner's local files:
  ./config.toml (token, keys), $EXPORT_EXTRA_CONFIG (a private TOML with places lat/lon, names, topics),
  `git config user.email|user.name`, every value of ~/.cloudflare (name=value lines), and optional
  extra lines from a git-ignored ./.export-denylist; plus generic token / private-key patterns and
  the presence of config.toml files.
"""

import argparse
import gzip
import io
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

ALLOW_DIRS = ("engine", "frontend", "lennatys", "tests", "worker", "scripts", ".github", "docs", "apps", "store")
ALLOW_FILES = ("pyproject.toml", "config.example.toml", "README.md", ".gitignore")
EXCLUDE_PREFIXES = ("docs/superpowers", "docs/plans", "docs/mockups", "scripts/public",
                    "apps/tauri/src-tauri/target", "apps/tauri/src-tauri/gen/android/app/build", "apps/tauri/src-tauri/gen/android/build",
                    "apps/tauri/src-tauri/gen/apple/build")
# Public aviation data (Traficom obstacle/aerial open data) kept as fixtures: a point of it near
# home is reported as a warning, not a failure. Home coordinates and deny-list hits stay fatal.
PUBLIC_DATA_FIXTURES = ("engine/test/fixtures/build/obstacles.json", "engine/test/fixtures/build-v2/blobs/",
                        "tests/fixtures/obstacles_sample.zip", "tests/fixtures/aerial_sample.kmz")
EXCLUDE_PARTS = {"node_modules", "dist", "__pycache__", ".wrangler", ".pytest_cache", ".cache", ".venv",
                 ".svelte-kit", ".git", ".gradle"}
FORBIDDEN_NAMES = {"config.toml", ".export-denylist", ".cloudflare", ".env"}
FORBIDDEN_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".p8", ".jks", ".keystore", ".mobileprovision")

NEAR_KM = 5.0   # a coordinate pair this close to home is a finding
WARN_KM = 30.0  # ... and this close a (non-fatal) warning
MAX_UNPACK = 400 * 1024 * 1024
EXACT_TOL = 0.0006  # a number with >= 3 decimals within this of a home coordinate is a hit


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    category: str


@dataclass
class Denylist:
    values: list[tuple[str, str]] = field(default_factory=list)  # (label, secret/personal value)
    homes: list[tuple[float, float]] = field(default_factory=list)


@dataclass
class ScanReport:
    findings: list[Finding] = field(default_factory=list)
    warnings: list[Finding] = field(default_factory=list)
    unscanned: int = 0  # binary files that could not be inspected (images etc.)


@dataclass
class Result:
    files: int
    findings: list[Finding]
    warnings: list[Finding] = field(default_factory=list)
    unscanned: int = 0


def format_findings(findings: list[Finding]) -> str:
    return "\n".join(f"{f.path}:{f.line}: {f.category}" for f in findings)


# ---- deny-list -------------------------------------------------------------------------------

def _toml(path: Path) -> dict:
    try:
        return tomllib.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _walk(node, key: str, label: str, out: list, homes: list, pick, skip: set[str]) -> None:
    if isinstance(node, dict):
        if {"lat", "lon"} <= node.keys() and all(isinstance(node[k], (int, float)) for k in ("lat", "lon")):
            homes.append((float(node["lat"]), float(node["lon"])))
        for k, v in node.items():
            _walk(v, k, f"{label}.{k}", out, homes, pick, skip)
    elif isinstance(node, list):
        for v in node:
            _walk(v, key, label, out, homes, pick, skip)
    elif isinstance(node, str) and key not in skip and pick(key) and len(node.strip()) >= 4:
        out.append((label, node.strip()))


def load_denylist(*, lennatys_config: Path, flyk_config: Path, cloudflare: Path, extra: Path,
                  git_identity: list[tuple[str, str]], extra_homes: list[tuple[float, float]] = ()) -> Denylist:
    dl = Denylist()
    dl.homes.extend(extra_homes)
    secretish = re.compile(r"token|key|secret|pass|email|name", re.I)
    _walk(_toml(lennatys_config), "", "lennatys-config", dl.values, [], secretish.search, {"data_dir"})
    _walk(_toml(flyk_config), "", "flyk-config", dl.values, dl.homes, lambda k: True, {"types", "data_dir"})
    try:
        for line in Path(cloudflare).read_text(encoding="utf-8").splitlines():
            name, sep, val = line.partition("=")
            if sep and len(val.strip()) >= 6:
                dl.values.append((f"cloudflare:{name.strip()}", val.strip()))
    except OSError:
        pass
    try:
        for line in Path(extra).read_text(encoding="utf-8").splitlines():
            if line.strip() and not line.lstrip().startswith("#") and len(line.strip()) >= 3:
                dl.values.append(("extra-denylist", line.strip()))
    except OSError:
        pass
    for label, v in git_identity:
        if len(v) >= 3:
            dl.values.append((label, v))
    for gid in sorted(_grid_ids(dl.homes)):
        dl.values.append(("home-grid-cell", gid))
    return dl


def _grid_ids(homes: list[tuple[float, float]]) -> set[str]:
    """1 km grid ids (`1kmN####E####`) of the home cells and their neighbours."""
    try:
        from lennatys.geo import to_xy
    except ImportError:  # pragma: no cover
        return set()
    ids = set()
    for lat, lon in homes:
        e, n = to_xy(lat, lon)
        for de in (-1000, 0, 1000):
            for dn in (-1000, 0, 1000):
                ids.add(f"1kmN{math.floor((n + dn) / 1000):04d}E{math.floor((e + de) / 1000):04d}")
    return ids


def _git_config(key: str, cwd: Path) -> str:
    try:
        return subprocess.run(["git", "config", key], cwd=cwd, capture_output=True, text=True,
                              timeout=10).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _extra_config(root: Path, home: Path) -> Path:
    """Private TOML (places lat/lon, names): $EXPORT_EXTRA_CONFIG, else `extra_config` of the
    git-ignored ./.export-local.toml (a path, `~` allowed)."""
    env = os.environ.get("EXPORT_EXTRA_CONFIG")
    if env:
        return Path(env).expanduser()
    local = _toml(Path(root) / ".export-local.toml").get("extra_config")
    return Path(local).expanduser() if isinstance(local, str) and local else home / ".config/flycheck-export/private.toml"


def default_denylist(root: Path) -> Denylist:
    ident = []
    for key in ("user.email", "user.name"):
        v = _git_config(key, root)
        if v:
            ident.append((f"git-{key.replace('.', '-')}", v))
            if key == "user.email" and "@" in v and len(v.split("@")[0]) >= 4:
                ident.append(("git-user-email-local", v.split("@")[0]))
    home = Path.home()
    return load_denylist(lennatys_config=root / "config.toml", flyk_config=_extra_config(root, home),
                         cloudflare=home / ".cloudflare", extra=root / ".export-denylist", git_identity=ident)


# ---- scanner ---------------------------------------------------------------------------------

TOKEN_PATTERNS = [
    ("token:github", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})")),
    ("token:aws-key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("private-key", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("token:assignment", re.compile(
        r"(?i)\b(?:[a-z_]*token|secret(?:_access_key)?|api[_-]?key|password|passwd)[\"']?\s*[:=]\s*[\"']?"
        r"[A-Za-z0-9_\-]{32,}")),
]
NUM = re.compile(r"(?<![\d.])-?\d{1,3}\.\d+")
GAP = re.compile(r"[\s,;:=&/\[\](){}\"'a-zA-Z_]{0,24}")
TM_E = re.compile(r"(?<![\d.])\d{6}(?:\.\d+)?(?![\d.])")
TM_N = re.compile(r"(?<![\d.])\d{7}(?:\.\d+)?(?![\d.])")


def _km(a: tuple[float, float], b: tuple[float, float]) -> float:
    (la1, lo1), (la2, lo2) = a, b
    p1, p2 = math.radians(la1), math.radians(la2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


def _is_text(data: bytes) -> bool:
    return b"\0" not in data[:8192]


def _tm35(homes):
    from lennatys.geo import to_xy
    return [to_xy(la, lo) for la, lo in homes]


def scan_text(rel: str, text: str, dl: Denylist, warn: list[Finding] | None = None) -> list[Finding]:
    """Findings (and, into `warn`, non-fatal warnings) of one text; never contains values."""
    import bisect
    found: set[tuple[int, str]] = set()
    warned: set[int] = set()
    starts = [0] + [m.end() for m in re.finditer("\n", text)]

    def line_of(pos: int) -> int:
        return bisect.bisect_right(starts, pos)

    for label, val in dl.values:
        for m in re.finditer(r"(?<!\w)" + re.escape(val) + r"(?!\w)", text, re.I):
            found.add((line_of(m.start()), f"denylist:{label}"))
    for cat, rx in TOKEN_PATTERNS:
        for m in rx.finditer(text):
            found.add((line_of(m.start()), cat))
    if dl.homes:
        nums = [(m.start(), m.end(), float(m.group()), len(m.group().split(".")[1])) for m in NUM.finditer(text)]
        for s, _e, x, dec in nums:
            if dec >= 3 and any(abs(x - la) < EXACT_TOL or abs(x - lo) < EXACT_TOL for la, lo in dl.homes):
                found.add((line_of(s), "home-coordinates"))
        for (s1, e1, a, _), (s2, _e2, b, _) in zip(nums, nums[1:]):
            if not GAP.fullmatch(text[e1:s2]):
                continue
            d = min(min(_km(h, (a, b)), _km(h, (b, a))) for h in dl.homes)
            if d < NEAR_KM:
                found.add((line_of(s1), "home-coordinates-nearby"))
            elif d < WARN_KM:
                warned.add(line_of(s1))
        tms = _tm35(dl.homes)
        es = [(m.start(), m.end(), float(m.group())) for m in TM_E.finditer(text)]
        ns = [(m.start(), m.end(), float(m.group())) for m in TM_N.finditer(text)]
        for s1, e1, x1 in es:
            for s2, e2, x2 in ns:
                lo_, hi_ = (e1, s2) if e1 <= s2 else (e2, s1)
                if (e1 <= s2 or e2 <= s1) and GAP.fullmatch(text[lo_:hi_]) \
                        and any(math.hypot(x1 - he, x2 - hn) < NEAR_KM * 1000 for he, hn in tms):
                    found.add((line_of(min(s1, s2)), "home-coordinates-tm35fin"))
    if warn is not None:
        warn.extend(Finding(rel, ln, "coordinates-within-30km") for ln in sorted(warned))
    return [Finding(rel, ln, cat) for ln, cat in sorted(found)]


def _members(rel: str, data: bytes):
    """(name, bytes) views of `data`: gzip stream or zip/kmz members; None when plain."""
    if data[:2] == b"\x1f\x8b":
        try:
            with gzip.GzipFile(fileobj=io.BytesIO(data)) as g:
                return [(f"{rel}!gz", g.read(MAX_UNPACK + 1)[:MAX_UNPACK])]
        except (OSError, EOFError):
            return []
    if data[:4] == b"PK\x03\x04":
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                return [(f"{rel}!{i.filename}", z.read(i)) for i in z.infolist()
                        if not i.is_dir() and i.file_size <= MAX_UNPACK]
        except (zipfile.BadZipFile, OSError):
            return []
    return None


def _scan_bytes(rel: str, data: bytes, dl: Denylist, rep: ScanReport, depth: int = 0) -> None:
    sub = _members(rel, data) if depth < 3 else None
    if sub is not None:
        for name, d in sub:
            _scan_bytes(name, d, dl, rep, depth + 1)
        if not sub:
            rep.unscanned += 1
    elif _is_text(data):
        fs = scan_text(rel, data.decode("utf-8", "replace"), dl, rep.warnings)
        if rel.startswith(PUBLIC_DATA_FIXTURES):
            rep.warnings += [f for f in fs if f.category == "home-coordinates-nearby"]
            fs = [f for f in fs if f.category != "home-coordinates-nearby"]
        rep.findings += fs
    else:
        rep.unscanned += 1


def scan(root: Path, dl: Denylist) -> ScanReport:
    root = Path(root)
    rep = ScanReport()
    for f in sorted(p for p in root.rglob("*") if p.is_file() and ".git" not in p.relative_to(root).parts):
        rel = f.relative_to(root).as_posix()
        if f.name in FORBIDDEN_NAMES or f.name.endswith(FORBIDDEN_SUFFIXES):
            rep.findings.append(Finding(rel, 0, "forbidden-file"))
            continue
        rep.findings += [Finding(rel, 0, c) for _, c in
                         {(0, f"denylist:{lab}") for lab, v in dl.values if re.search(
                             r"(?<!\w)" + re.escape(v) + r"(?!\w)", rel, re.I)}]
        _scan_bytes(rel, f.read_bytes(), dl, rep)
    return rep


def scan_tree(root: Path, dl: Denylist) -> list[Finding]:
    return scan(root, dl).findings


# ---- export ----------------------------------------------------------------------------------

def _candidates(src: Path) -> list[str]:
    if (src / ".git").exists():
        r = subprocess.run(["git", "ls-files", "-z"], cwd=src, capture_output=True, check=True)
        names = [n for n in r.stdout.decode().split("\0") if n]
        return [n for n in names if (src / n).is_file()]
    return [p.relative_to(src).as_posix() for p in src.rglob("*") if p.is_file()]


def allowed(rel: str) -> bool:
    parts = Path(rel).parts
    if any(p in EXCLUDE_PARTS or p.endswith(".egg-info") for p in parts):
        return False
    if any(rel == x or rel.startswith(x + "/") for x in EXCLUDE_PREFIXES):
        return False
    return rel in ALLOW_FILES or parts[0] in ALLOW_DIRS


def export(src: Path, out: Path, dl: Denylist, force: bool = False) -> Result:
    """Stage the allow-listed tree + LICENSE/CLA.md, scan it, and only then write it to `out`."""
    src, out = Path(src), Path(out)
    with tempfile.TemporaryDirectory(prefix="flycheck-export-") as td:
        stage = Path(td) / "tree"
        stage.mkdir()
        for rel in sorted(_candidates(src)):
            if allowed(rel):
                dst = stage / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src / rel, dst)
        for name in ("LICENSE", "CLA.md"):
            shutil.copy2(src / "scripts" / "public" / name, stage / name)
        rep = scan(stage, dl)
        n = sum(1 for p in stage.rglob("*") if p.is_file())
        if rep.findings:
            return Result(n, rep.findings, rep.warnings, rep.unscanned)
        if out.exists() and force:
            for child in out.iterdir():
                shutil.rmtree(child) if child.is_dir() and not child.is_symlink() else child.unlink()
        out.mkdir(parents=True, exist_ok=True)
        shutil.copytree(stage, out, dirs_exist_ok=True)
        return Result(n, [], rep.warnings, rep.unscanned)


def dirty_paths(src: Path) -> list[str]:
    """Allow-listed paths with uncommitted changes (only when `src` is a git checkout)."""
    if not (Path(src) / ".git").exists():
        return []
    r = subprocess.run(["git", "status", "--porcelain", "-z"], cwd=src, capture_output=True, check=True)
    out: list[str] = []
    fields = iter(r.stdout.decode().split("\0"))
    for e in fields:
        if len(e) <= 3:
            continue
        if e[3:] and allowed(e[3:]):
            out.append(e[3:])
        if e[0] in "RC" or e[1] in "RC":  # rename/copy: the next field is the original path, no XY prefix
            orig = next(fields, "")
            if orig and allowed(orig):
                out.append(orig)
    return out


def commit_fresh(out: Path) -> None:
    git = ["git", "-C", str(out), "-c", "user.name=FlyCheck", "-c", "user.email=noreply@flycheck.invalid",
           "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]
    subprocess.run(["git", "-C", str(out), "init", "-q", "-b", "main"], check=True)
    subprocess.run(git + ["add", "-A"], check=True)
    subprocess.run(git + ["commit", "-q", "-m", "FlyCheck: initial public release"], check=True)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--src", type=Path, default=ROOT, help=argparse.SUPPRESS)
    ap.add_argument("--commit", action="store_true", help="git init + one commit in OUT (never pushes)")
    ap.add_argument("--force", action="store_true", help="replace a non-empty OUT")
    ap.add_argument("--no-home-check", action="store_true",
                    help="proceed although no home coordinates are known (the home-coordinate scan is then off)")
    ap.add_argument("--allow-dirty", action="store_true", help="export even with uncommitted changes")
    ap.add_argument("--list-warnings", action="store_true", help="list file:line of the 30 km warnings")
    args = ap.parse_args(argv)
    if args.out.exists() and any(args.out.iterdir()) and not args.force:
        print(f"{args.out} is not empty (use --force to replace it)", file=sys.stderr)
        return 2
    if not args.allow_dirty and (dirty := dirty_paths(args.src)):
        print(f"{len(dirty)} allow-listed path(s) have uncommitted changes; commit them or use --allow-dirty",
              file=sys.stderr)
        return 2
    dl = default_denylist(args.src)
    if not dl.homes and not args.no_home_check:
        print("no home coordinates found in any deny-list source (set EXPORT_EXTRA_CONFIG or extra_config in .export-local.toml to a TOML with "
              "places lat/lon); refusing to export without the home-coordinate scan (--no-home-check overrides)",
              file=sys.stderr)
        return 2
    res = export(args.src, args.out, dl, args.force)
    if res.findings:
        if args.list_warnings and res.warnings:
            print(format_findings(res.warnings), file=sys.stderr)
        print(f"export FAILED: {len(res.findings)} finding(s) in {res.files} files; nothing written\n"
              f"{format_findings(res.findings)}", file=sys.stderr)
        return 1
    if res.warnings:
        print(f"WARNING: {len(res.warnings)} coordinate pair(s) within 30 km of home in "
              f"{len({w.path for w in res.warnings})} file(s)", file=sys.stderr)
        if args.list_warnings:
            print(format_findings(res.warnings), file=sys.stderr)
    if res.unscanned:
        print(f"note: {res.unscanned} unscanned binary file(s) (images etc.)", file=sys.stderr)
    if args.commit:
        commit_fresh(args.out)
    print(f"exported {res.files} files to {args.out}; scan clean"
          + ("; committed (no remote, not pushed)" if args.commit else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
