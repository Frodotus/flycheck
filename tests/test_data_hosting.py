"""Static data hosting (FlyCheck Stage 4 Task 5): the published build served at /data/ (public,
gzipped) for local hosting (production: data.flycheck.fi). current.json is revalidated on every read;
versioned files never change, so they are cached for a year."""

import json
import os

import pytest
from fastapi.testclient import TestClient

from lennatys.api import create_app
from lennatys.config import Settings, load_settings
from tests.test_api import clock

V = "20261208T130829Z"


@pytest.fixture
def data(tmp_path):
    root = tmp_path / "out"
    (root / V / "population").mkdir(parents=True)
    (root / V / "manifest.json").write_text('{"sets": {}}')
    (root / V / "airspace.json").write_text('{"type": "FeatureCollection", "features": []}')
    (root / V / "population" / "100_103.json").write_text('{"cells": []}')
    (root / "current.json").write_text(json.dumps({"version": V}))
    (root / "current.json.tmp").write_text("{}")
    os.symlink(V, root / "current")
    (tmp_path / "secret.txt").write_text("outside")
    return root


def make(data_dir=None, static_dir=None):
    """The public app: no cookie."""
    app = create_app(Settings(data_dir=data_dir), clock, static_dir=static_dir)
    return TestClient(app)


def test_current_json_is_revalidated_every_time(data):
    r = make(data).get("/data/current.json")
    assert r.status_code == 200
    assert r.json() == {"version": V}
    assert r.headers["cache-control"] == "no-cache"
    assert r.headers["content-type"].startswith("application/json")


@pytest.mark.parametrize("path", [f"{V}/manifest.json", f"{V}/airspace.json", f"{V}/population/100_103.json"])
def test_versioned_files_are_immutable(data, path):
    r = make(data).get(f"/data/{path}")
    assert r.status_code == 200
    assert r.content == (data / path).read_bytes()
    cc = r.headers["cache-control"]
    assert "immutable" in cc and "max-age=31536000" in cc
    assert "public" in cc  # public data: a shared cache (CDN) may keep it


@pytest.mark.parametrize("path", [
    "current/manifest.json",  # the mutable symlink: the client never reads through it
    "current.json.tmp", f"{V}/missing.json", f"{V}", f"{V}/population", "nope.json",
    f"{V}/%2e%2e/%2e%2e/secret.txt", f"{V}/population/%2e%2e/%2e%2e/%2e%2e/secret.txt", "..%2fsecret.txt", "",
])
def test_anything_else_is_404_never_the_app(data, tmp_path, path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>app</html>")
    r = make(data, static_dir=dist).get(f"/data/{path}")
    assert r.status_code == 404
    assert "app" not in r.text and "outside" not in r.text


def test_symlink_out_of_the_version_dir_is_404(data, tmp_path):
    os.symlink(tmp_path / "secret.txt", data / V / "leak.json")
    assert make(data).get(f"/data/{V}/leak.json").status_code == 404


def test_without_data_dir_data_is_404_not_the_app(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<html>app</html>")
    r = make(None, static_dir=dist).get("/data/current.json")
    assert r.status_code == 404 and "app" not in r.text


def test_data_is_public_no_cookie_no_club_link(data):
    c = make(data)
    r = c.get("/data/current.json")
    assert r.status_code == 200 and r.json() == {"version": V}
    assert c.get(f"/data/{V}/manifest.json").status_code == 200
    r = c.get("/?k=anything", follow_redirects=False)
    assert r.status_code != 303 and "set-cookie" not in r.headers


def test_config_without_token_loads_and_an_old_token_is_ignored(tmp_path):
    cfg = tmp_path / "config.toml"
    cfg.write_text('data_dir = "out"\n')
    assert load_settings(cfg).data_dir == tmp_path / "out"
    cfg.write_text('token = "old-club-token"\ndata_dir = "out"\n')
    assert load_settings(cfg).data_dir == tmp_path / "out"
    cfg.write_text("")
    assert load_settings(cfg).data_dir is None


def test_config_data_dir_relative_to_the_config_file(tmp_path):
    cfg = tmp_path / "config.toml"
    cfg.write_text('token = "t"\ndata_dir = "out"\n')
    assert load_settings(cfg).data_dir == tmp_path / "out"
    cfg.write_text('token = "t"\ndata_dir = "/srv/flycheck/out"\n')
    assert str(load_settings(cfg).data_dir) == "/srv/flycheck/out"
    cfg.write_text('token = "t"\n')
    assert load_settings(cfg).data_dir is None


def test_config_data_dir_must_be_a_string(tmp_path):
    cfg = tmp_path / "config.toml"
    cfg.write_text('token = "t"\ndata_dir = 5\n')
    with pytest.raises(ValueError, match="data_dir"):
        load_settings(cfg)


def test_data_is_gzipped_and_keeps_its_cache_headers(data):
    """The manifest (~3 MB) and uas.json compress about 3-10x: a slow field connection needs that."""
    body = json.dumps({"type": "FeatureCollection", "features": [{"n": i} for i in range(2000)]})
    (data / V / "airspace.json").write_text(body)
    r = make(data).get(f"/data/{V}/airspace.json", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers["content-encoding"] == "gzip"
    assert r.content == body.encode()  # decompressed by the client before the sha check
    cc = r.headers["cache-control"]
    assert "immutable" in cc and "max-age=31536000" in cc
    ptr = make(data).get("/data/current.json", headers={"Accept-Encoding": "gzip"})
    assert ptr.headers["cache-control"] == "no-cache"
    assert ptr.json() == {"version": V}
