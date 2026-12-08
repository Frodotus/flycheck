"""Final review: the built frontend is served only when the build is complete."""
from lennatys import api


def test_frontend_dist_requires_index_html(tmp_path):
    dist = tmp_path / "dist"
    assert api.frontend_dist(dist) is None  # missing
    dist.mkdir()
    assert api.frontend_dist(dist) is None  # empty dir (e.g. half-finished build)
    (dist / "index.html").write_text("x")
    assert api.frontend_dist(dist) == dist
