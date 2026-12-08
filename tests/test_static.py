from fastapi.testclient import TestClient

from lennatys.api import create_app
from lennatys.config import Settings
from tests.test_api import clock

INDEX = "<!doctype html><html><body>Lennätys</body></html>"


def static_client(tmp_path, with_dir=True):
    """The public app: no cookie."""
    (tmp_path / "index.html").write_text(INDEX, encoding="utf-8")
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "app.js").write_text("console.log(1)")
    app = create_app(Settings(), clock, static_dir=tmp_path if with_dir else None)
    return TestClient(app)


def test_static_index_served_without_cookie(tmp_path):
    c = static_client(tmp_path)
    r = c.get("/")
    assert r.status_code == 200
    assert "text/html" in r.headers["content-type"]
    assert "Lennätys" in r.text
    assert c.get("/assets/app.js").status_code == 200
    assert "set-cookie" not in r.headers


def test_old_club_link_just_opens_the_app(tmp_path):
    r = static_client(tmp_path).get("/?k=anything", follow_redirects=False)
    assert r.status_code == 200 and "Lennätys" in r.text
    assert "set-cookie" not in r.headers


def test_spa_fallback(tmp_path):
    r = static_client(tmp_path).get("/foo/bar")
    assert r.status_code == 200 and "Lennätys" in r.text


def test_api_not_shadowed(tmp_path):
    c = static_client(tmp_path)
    r = c.get("/api/health")
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/json")
    assert c.get("/api/nope").status_code == 404
    assert "Lennätys" not in c.get("/api/nope").text
    assert c.get("/api/check/multi?lat=60&lon=24&categories=fpv_1_5").status_code == 404


def test_no_static_dir_no_mount(tmp_path):
    assert static_client(tmp_path, with_dir=False).get("/").status_code == 404
