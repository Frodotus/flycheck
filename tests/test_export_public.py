"""scripts/export_public.py: allow-listed tree + LICENSE/CLA, scanned for personal data and secrets.
Only synthetic values here (never the owner's)."""

import importlib.util
import subprocess
import tempfile
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("export_public", Path(__file__).parent.parent / "scripts" / "export_public.py")
ex = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ex)

HOME_LAT, HOME_LON = 61.12345, 24.54321  # synthetic


def deny(**kw):
    return ex.Denylist(values=kw.get("values", []), homes=kw.get("homes", []))


def scan_text(tmp_path, text, name="a.md", dl=None, rel=None):
    d = Path(tempfile.mkdtemp(dir=tmp_path))
    f = d / (rel or name)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(text, encoding="utf-8")
    return ex.scan_tree(d, dl or deny())


def test_clean_text_has_no_findings(tmp_path):
    assert scan_text(tmp_path, "Helsinki 60.1699, 24.9384 is the station\nhash " + "ab" * 32) == []


def test_denylist_value_hit_reports_location_and_category_not_value(tmp_path):
    dl = deny(values=[("git-user-email", "zed@secret.example")])
    hits = scan_text(tmp_path, "x\ncontact Zed@Secret.example now\n", dl=dl)
    assert [(h.path, h.line, h.category) for h in hits] == [("a.md", 2, "denylist:git-user-email")]
    assert "secret.example" not in repr(hits) and "secret.example" not in ex.format_findings(hits)


def test_word_values_match_on_word_boundaries(tmp_path):
    dl = deny(values=[("git-user-name", "Zed")])
    assert scan_text(tmp_path, "Zedding and Zeds\n", dl=dl) == []
    assert len(scan_text(tmp_path, "by zed.\n", name="b.md", dl=dl)) == 1


def test_home_coordinate_numbers_and_nearby_pairs(tmp_path):
    dl = deny(homes=[(HOME_LAT, HOME_LON)])
    hit_exact = scan_text(tmp_path, f"lat {HOME_LAT:.5f}\n", dl=dl)
    assert [h.category for h in hit_exact] == ["home-coordinates"]
    near = scan_text(tmp_path, "pt [61.1300, 24.5500]\n", name="n.md", dl=dl)  # ~1.2 km away
    assert [h.category for h in near] == ["home-coordinates-nearby"]
    far = scan_text(tmp_path, "pt [60.1699, 24.9384]\n", name="f.md", dl=dl)
    assert far == []


def test_token_shapes_and_private_keys(tmp_path):
    gh = "ghp_" + "A1b2" * 9
    assert [h.category for h in scan_text(tmp_path, f"t={gh}\n", name="g.txt")] == ["token:github"]
    pk = "-----BEGIN " + "RSA PRIVATE KEY-----"
    assert [h.category for h in scan_text(tmp_path, pk + "\n", name="k.txt")] == ["private-key"]
    cf = "api_token = " + "Zq9" * 14
    assert [h.category for h in scan_text(tmp_path, cf + "\n", name="c.txt")] == ["token:assignment"]


def test_forbidden_file_names(tmp_path):
    hits = scan_text(tmp_path, "x = 1\n", rel="sub/config.toml")
    assert [(h.path, h.category) for h in hits] == [("sub/config.toml", "forbidden-file")]
    assert scan_text(tmp_path, "x\n", rel="config.example.toml") == []


def test_load_denylist_from_files(tmp_path):
    lc = tmp_path / "l.toml"
    lc.write_text('token = "tok-123456-abcdef"\nadsb_key = ""\ndata_dir = "/x"\n')
    fw = tmp_path / "f.toml"
    fw.write_text('types = ["a"]\n[ntfy]\ntopic = "my-private-topic"\n[[places]]\nname = "Home Sweet"\nlat = 61.12345\nlon = 24.54321\nradius_m = 5\n')
    cf = tmp_path / "cf"
    cf.write_text("dev=cfval-0123456789\napi_token=cfval-9876543210\n")
    extra = tmp_path / "extra"
    extra.write_text("# c\nsomething secret\n\n")
    dl = ex.load_denylist(lennatys_config=lc, flyk_config=fw, cloudflare=cf, extra=extra, git_identity=[("git-user-name", "Zed")])
    vals = {v for _, v in dl.values}
    assert {"tok-123456-abcdef", "my-private-topic", "Home Sweet", "cfval-0123456789", "cfval-9876543210",
            "something secret", "Zed"} <= vals
    assert "a" not in vals and "/x" not in vals
    assert dl.homes == [(61.12345, 24.54321)]


def test_missing_source_files_are_skipped(tmp_path):
    dl = ex.load_denylist(lennatys_config=tmp_path / "no", flyk_config=tmp_path / "no", cloudflare=tmp_path / "no",
                          extra=tmp_path / "no", git_identity=[])
    assert dl.values == [] and dl.homes == []


def make_src(root: Path):
    for rel, text in {
        "pyproject.toml": "[project]\n", "README.md": "# FlyCheck\n", ".gitignore": "x\n", "config.example.toml": "# e\n",
        "lennatys/__init__.py": "", "lennatys/__pycache__/a.pyc": "x", "lennatys.egg-info/PKG-INFO": "x",
        "engine/src/a.ts": "", "engine/node_modules/m/i.js": "", "frontend/dist/i.html": "", "frontend/src/a.ts": "",
        "frontend/node_modules/m/i.js": "", "tests/test_a.py": "", "worker/src/i.ts": "", "worker/node_modules/x": "",
        "worker/.wrangler/s": "", "scripts/a.py": "", "scripts/public/LICENSE": "LICENSE TEXT\n",
        "scripts/public/CLA.md": "CLA\n", ".github/workflows/ci.yml": "on: push\n", "docs/design.md": "d\n",
        "docs/superpowers/plans/p.md": "p\n", ".superpowers/s.md": "s\n", "systemd/u.service": "u\n",
        "config.toml": "token = 'x'\n", ".venv/bin/python": "",
    }.items():
        f = root / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text)


def test_export_copies_only_allow_listed_and_adds_license_cla(tmp_path):
    src, out = tmp_path / "src", tmp_path / "out"
    make_src(src)
    res = ex.export(src, out, deny())
    files = {str(p.relative_to(out)) for p in out.rglob("*") if p.is_file()}
    assert {"LICENSE", "CLA.md", "pyproject.toml", "README.md", ".gitignore", "config.example.toml",
            "lennatys/__init__.py", "engine/src/a.ts", "frontend/src/a.ts", "tests/test_a.py", "worker/src/i.ts",
            "scripts/a.py", ".github/workflows/ci.yml", "docs/design.md"} <= files
    assert (out / "LICENSE").read_text() == "LICENSE TEXT\n"
    assert not any(f.startswith(("docs/superpowers", ".superpowers", "systemd", ".venv", "scripts/public")) for f in files)
    assert not any(("node_modules" in f or "dist/" in f or "__pycache__" in f or "egg-info" in f or ".wrangler" in f)
                   for f in files)
    assert "config.toml" not in files
    assert res.findings == [] and res.files == len(files)


def test_export_fails_on_findings_and_cli_exits_nonzero(tmp_path, capsys, monkeypatch):
    src, out = tmp_path / "src", tmp_path / "out"
    make_src(src)
    (src / "docs/design.md").write_text(f"home {HOME_LAT}\n")
    monkeypatch.setattr(ex, "default_denylist", lambda root: deny(homes=[(HOME_LAT, HOME_LON)]))
    rc = ex.main(["--src", str(src), "--out", str(out)])
    err = capsys.readouterr().err
    assert rc == 1 and "docs/design.md:1" in err and "home-coordinates" in err and str(HOME_LAT) not in err


def test_refuses_nonempty_out_unless_force(tmp_path, monkeypatch):
    src, out = tmp_path / "src", tmp_path / "out"
    make_src(src)
    out.mkdir()
    (out / "old.txt").write_text("x")
    monkeypatch.setattr(ex, "default_denylist", lambda root: deny(homes=[(HOME_LAT, HOME_LON)]))
    assert ex.main(["--src", str(src), "--out", str(out)]) == 2
    assert (out / "old.txt").exists()
    assert ex.main(["--src", str(src), "--out", str(out), "--force"]) == 0
    assert not (out / "old.txt").exists() and (out / "LICENSE").exists()


def test_commit_makes_fresh_single_commit_history(tmp_path, monkeypatch):
    src, out = tmp_path / "src", tmp_path / "out"
    make_src(src)
    monkeypatch.setattr(ex, "default_denylist", lambda root: deny(homes=[(HOME_LAT, HOME_LON)]))
    assert ex.main(["--src", str(src), "--out", str(out), "--commit"]) == 0
    n = subprocess.run(["git", "-C", str(out), "rev-list", "--count", "HEAD"], capture_output=True, text=True).stdout
    assert n.strip() == "1"
    remotes = subprocess.run(["git", "-C", str(out), "remote"], capture_output=True, text=True).stdout
    assert remotes.strip() == ""


# ---- fix round 1: formats, radii, archives, grid ids --------------------------------------------

import gzip as _gzip
import io
import zipfile

from lennatys.geo import to_xy


def dl_home():
    return deny(homes=[(HOME_LAT, HOME_LON)])


def test_two_decimal_pairs_with_url_and_prefix_separators(tmp_path):
    for i, text in enumerate(["?lat=61.12&lon=24.54\n", "N61.12 E24.54\n", "pos=61.12/24.54\n", '{"lat":61.12,"lon":24.54}\n']):
        hits = scan_text(tmp_path, text, name=f"u{i}.txt", dl=dl_home())
        assert [h.category for h in hits] == ["home-coordinates-nearby"], text


def test_radius_5km_fatal_and_30km_is_warning_only(tmp_path):
    d = Path(tempfile.mkdtemp(dir=tmp_path))
    (d / "near.txt").write_text("p 61.1600, 24.5800\n")      # ~5 km north
    (d / "mid.txt").write_text("p 61.2500, 24.6000\n")       # ~14 km
    (d / "far.txt").write_text("p 62.0000, 24.6000\n")       # ~97 km
    rep = ex.scan(d, dl_home())
    assert [(f.path, f.category) for f in rep.findings] == [("near.txt", "home-coordinates-nearby")]
    assert [(f.path, f.category) for f in rep.warnings] == [("mid.txt", "coordinates-within-30km")]


def test_tm35fin_pairs_within_5km(tmp_path):
    e, n = to_xy(HOME_LAT, HOME_LON)
    near = scan_text(tmp_path, f"x {e + 1500:.0f} {n + 800:.0f}\n", name="a.txt", dl=dl_home())
    assert [h.category for h in near] == ["home-coordinates-tm35fin"]
    swapped = scan_text(tmp_path, f"[{n - 900:.1f}, {e + 100:.1f}]\n", name="b.txt", dl=dl_home())
    assert [h.category for h in swapped] == ["home-coordinates-tm35fin"]
    assert scan_text(tmp_path, f"x {e + 60000:.0f} {n:.0f}\n", name="c.txt", dl=dl_home()) == []


def test_grid_cell_ids_of_home_are_denied():
    dl = ex.load_denylist(lennatys_config=Path("/nonexistent"), flyk_config=Path("/nonexistent"),
                          cloudflare=Path("/nonexistent"), extra=Path("/nonexistent"), git_identity=[],
                          extra_homes=[(HOME_LAT, HOME_LON)])
    e, n = to_xy(HOME_LAT, HOME_LON)
    own = f"1kmN{int(n // 1000):04d}E{int(e // 1000):04d}"
    assert ("home-grid-cell", own) in dl.values and dl.homes == [(HOME_LAT, HOME_LON)]


def test_gzip_and_zip_members_are_scanned_and_images_listed(tmp_path):
    d = Path(tempfile.mkdtemp(dir=tmp_path))
    (d / "blob").write_bytes(_gzip.compress(f"lat {HOME_LAT}\n".encode()))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("doc.kml", f"<c>{HOME_LON},{HOME_LAT}</c>")
    (d / "a.kmz").write_bytes(buf.getvalue())
    (d / "p.png").write_bytes(b"\x89PNG\r\n\x1a\n\0\0")
    rep = ex.scan(d, dl_home())
    cats = {(f.path, f.category) for f in rep.findings}
    assert ("blob!gz", "home-coordinates") in cats and ("a.kmz!doc.kml", "home-coordinates") in cats
    assert rep.unscanned == 1


def test_denylist_values_are_matched_against_paths(tmp_path):
    hits = scan_text(tmp_path, "x\n", rel="zed-notes.md", dl=deny(values=[("git-user-name", "Zed")]))
    assert [(h.path, h.line, h.category) for h in hits] == [("zed-notes.md", 0, "denylist:git-user-name")]


def test_plans_and_mockups_not_exported():
    assert not ex.allowed("docs/plans/x.md") and not ex.allowed("docs/mockups/x.html") and ex.allowed("docs/design.md")


def test_dirty_allow_listed_tree_refused(tmp_path, monkeypatch):
    src = tmp_path / "src"
    make_src(src)
    for c in (["git", "init", "-q"], ["git", "add", "-A"], ["git", "-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-qm", "x"]):
        subprocess.run(c, cwd=src, check=True)
    (src / "README.md").write_text("changed\n")
    monkeypatch.setattr(ex, "default_denylist", lambda root: deny(homes=[(HOME_LAT, HOME_LON)]))
    assert ex.main(["--src", str(src), "--out", str(tmp_path / "o")]) == 2
    assert ex.main(["--src", str(src), "--out", str(tmp_path / "o"), "--allow-dirty"]) == 0


def test_dirty_paths_parses_renames_with_their_original_path(tmp_path):
    src = tmp_path / "src"
    make_src(src)
    (src / "tests").mkdir(exist_ok=True)
    (src / "tests" / "old_name.py").write_text("x = 1\n")
    (src / "scratch.txt").write_text("not allow-listed\n")
    for c in (["git", "init", "-q"], ["git", "add", "-A"], ["git", "-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-qm", "x"]):
        subprocess.run(c, cwd=src, check=True)
    subprocess.run(["git", "mv", "tests/old_name.py", "tests/new_name.py"], cwd=src, check=True)
    subprocess.run(["git", "mv", "scratch.txt", "tests/from_scratch.py"], cwd=src, check=True)
    (src / "README.md").write_text("changed\n")
    assert sorted(ex.dirty_paths(src)) == ["README.md", "tests/from_scratch.py", "tests/new_name.py", "tests/old_name.py"]


def test_fail_closed_without_home_coordinates(tmp_path, monkeypatch, capsys):
    src = tmp_path / "src"
    make_src(src)
    monkeypatch.setattr(ex, "default_denylist", lambda root: deny())
    assert ex.main(["--src", str(src), "--out", str(tmp_path / "o")]) == 2
    assert "no home coordinates" in capsys.readouterr().err and not (tmp_path / "o").exists()
    assert ex.main(["--src", str(src), "--out", str(tmp_path / "o"), "--no-home-check"]) == 0


def test_extra_config_from_git_ignored_local_file(tmp_path, monkeypatch):
    monkeypatch.delenv("EXPORT_EXTRA_CONFIG", raising=False)
    repo = tmp_path / "repo"
    repo.mkdir()
    cfg = tmp_path / "private.toml"
    cfg.write_text("[[places]]\nname = 'Somewhere'\nlat = 61.12345\nlon = 24.54321\n")
    (repo / ".export-local.toml").write_text(f'extra_config = "{cfg}"\n')
    assert ex.default_denylist(repo).homes == [(61.12345, 24.54321)]
    monkeypatch.setenv("EXPORT_EXTRA_CONFIG", str(tmp_path / "missing.toml"))
    assert ex.default_denylist(repo).homes == []  # env wins


def test_apps_exported_without_build_output():
    assert ex.allowed("apps/tauri/src-tauri/tauri.conf.json") and ex.allowed("apps/tauri/package.json")
    assert ex.allowed("apps/tauri/src-tauri/gen/android/app/build.gradle.kts")
    assert not ex.allowed("apps/tauri/node_modules/x/index.js")
    assert not ex.allowed("apps/tauri/src-tauri/target/debug/x")
    assert not ex.allowed("apps/tauri/src-tauri/gen/android/app/build/outputs/apk/x.apk")
    assert not ex.allowed("apps/tauri/src-tauri/gen/apple/build/x.ipa")


@pytest.mark.parametrize("suffix", [".jks", ".keystore", ".mobileprovision", ".p8", ".p12", ".pfx", ".pem", ".key"])
def test_signing_files_fail_the_scan(tmp_path, suffix):
    (tmp_path / "apps").mkdir()
    (tmp_path / "apps" / ("upload" + suffix)).write_bytes(b"\x00\x01 not text")
    rep = ex.scan(tmp_path, deny())
    assert [(f.path, f.category) for f in rep.findings] == [(f"apps/upload{suffix}", "forbidden-file")]


def test_signing_suffixes_in_root_gitignore():
    gi = (Path(__file__).parent.parent / ".gitignore").read_text().split()
    for suffix in ("jks", "keystore", "mobileprovision", "p8", "p12", "pfx"):
        assert "*." + suffix in gi


def test_gradle_top_level_build_not_exported():
    assert not ex.allowed("apps/tauri/src-tauri/gen/android/build/x")
