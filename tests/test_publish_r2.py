"""R2 publisher (FlyCheck Stage 6 Task 2): content-addressed layout -> S3 (moto), blobs -> indexes
-> current.json last, only missing objects, gates against the remote pointer, no secrets printed."""

import gzip
import hashlib
import json
import shutil
from pathlib import Path

import boto3
import httpx
import pytest
from moto import mock_aws

from lennatys.build import BuildRejected, layout
from lennatys.build import publish as pub
from lennatys.build.manifest import SetInfo

BUCKET = "flycheck-data"
CACHE_IMMUTABLE = "public, max-age=31536000, immutable"


def _make_set(out: Path, name: str, n_features: int, gen: str, tag: str = "") -> tuple[str, SetInfo]:
    data = json.dumps({"type": "FeatureCollection", "features": [{"i": i, "t": tag, "n": name} for i in range(n_features)]}).encode()
    sha = layout.sha256_bytes(data)
    layout.write_blob(out, sha, data)
    info = SetInfo(generated_at=gen, count=n_features, files=[f"{name}.json"], sha256={f"{name}.json": sha},
                   licence="L", source_url="https://example.invalid/")
    isha, _ = layout.write_index(out, name, layout.index_bytes(name, info))
    return isha, info


def _write_pointer(out: Path, sets: dict, gen: str, version: str | None = None) -> None:
    doc = layout.pointer_doc(gen, sets, version)
    (out / "current.json").write_text(json.dumps(doc))


def make_out(out: Path, counts: dict[str, int], gen="2026-01-01T00:00:00Z", tags: dict | None = None,
             version: str | None = "20260101T000000Z") -> Path:
    out.mkdir(parents=True, exist_ok=True)
    sets = {n: _make_set(out, n, c, gen, (tags or {}).get(n, "")) for n, c in counts.items()}
    _write_pointer(out, sets, gen, version)
    return out


COUNTS = {"airspace": 20, "uas": 20, "aerial": 10}


class Spy:
    """Wraps a boto3 client: records put_object (key, kwargs) and optionally fails the n-th PUT."""

    def __init__(self, inner, fail_at: int | None = None):
        self.inner, self.puts, self.fail_at = inner, [], fail_at

    def put_object(self, **kw):
        if self.fail_at is not None and len(self.puts) == self.fail_at:
            raise RuntimeError("boom")
        self.puts.append(kw)
        return self.inner.put_object(**kw)

    def __getattr__(self, name):
        return getattr(self.inner, name)


@pytest.fixture
def s3():
    with mock_aws():
        c = boto3.client("s3", region_name="us-east-1", aws_access_key_id="x", aws_secret_access_key="y")
        c.create_bucket(Bucket=BUCKET)
        yield c


def keys(c) -> set[str]:
    return {o["Key"] for o in c.list_objects_v2(Bucket=BUCKET).get("Contents", [])}


def remote_pointer(c) -> dict:
    return json.loads(c.get_object(Bucket=BUCKET, Key="current.json")["Body"].read())


def test_first_publish_uploads_everything_in_order_with_headers(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    spy = Spy(s3)
    res = pub.publish(out, spy, BUCKET)
    ks = [p["Key"] for p in spy.puts]
    # PUTs within a phase run in parallel: order is guaranteed only between phases
    assert len(ks) == 3 + 3 + 1 and ks[-1] == "current.json" and sorted(res.uploaded) == sorted(ks)
    kinds = ["blobs" if k.startswith("blobs/") else "index" if k.startswith("index/") else "ptr" for k in ks]
    assert kinds == ["blobs"] * 3 + ["index"] * 3 + ["ptr"]
    for p in spy.puts:
        if p["Key"].startswith("blobs/"):
            assert p["ContentEncoding"] == "gzip" and p["ContentType"] == "application/json"
            assert p["CacheControl"] == CACHE_IMMUTABLE
            assert layout.sha256_bytes(gzip.decompress(p["Body"])) == p["Key"].split("/")[1]
        elif p["Key"].startswith("index/"):
            assert "ContentEncoding" not in p and p["ContentType"] == "application/json"
            assert p["CacheControl"] == CACHE_IMMUTABLE
            assert layout.sha256_bytes(p["Body"]) == p["Key"].split("/")[2].removesuffix(".json")
        else:
            assert p["ContentType"] == "application/json" and p["CacheControl"] == "no-cache"
            assert "ContentEncoding" not in p
    ptr = remote_pointer(s3)
    assert ptr["schema"] == 2 and "version" not in ptr and set(ptr["sets"]) == set(COUNTS)
    head = s3.head_object(Bucket=BUCKET, Key=ks[0])
    assert head["ContentEncoding"] == "gzip" and head["CacheControl"] == CACHE_IMMUTABLE


def test_hourly_second_publish_uploads_only_uas_blob_index_pointer(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    pub.publish(out, s3, BUCKET)
    # hourly: only uas changed
    sets = {n: (e["index"], None) for n, e in json.loads((out / "current.json").read_text())["sets"].items()}
    m, ptr = layout.load(out)
    sets = {n: (ptr["sets"][n]["index"], m.sets[n]) for n in m.sets}
    sets["uas"] = _make_set(out, "uas", 20, "2026-01-01T01:00:00Z", tag="B")
    _write_pointer(out, sets, "2026-01-01T01:00:00Z")
    spy = Spy(s3)
    pub.publish(out, spy, BUCKET)
    ks = [p["Key"] for p in spy.puts]
    assert len(ks) == 3
    assert ks[0].startswith("blobs/") and ks[1].startswith("index/uas/") and ks[2] == "current.json"
    assert remote_pointer(s3)["sets"]["uas"]["generated_at"] == "2026-01-01T01:00:00Z"
    # republishing the same thing: nothing changed, so not even the pointer is written
    spy = Spy(s3)
    res = pub.publish(out, spy, BUCKET)
    assert spy.puts == [] and res.unchanged and res.uploaded == []


def test_failure_midway_leaves_old_pointer(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    pub.publish(out, s3, BUCKET)
    old = s3.get_object(Bucket=BUCKET, Key="current.json")["Body"].read()
    m, ptr = layout.load(out)
    sets = {n: (ptr["sets"][n]["index"], m.sets[n]) for n in m.sets}
    sets["uas"] = _make_set(out, "uas", 20, "2026-01-01T01:00:00Z", tag="B")
    _write_pointer(out, sets, "2026-01-01T01:00:00Z")
    for fail_at in (0, 1, 1):  # dies on the blob; then (blob kept) on the index; then on the pointer itself
        with pytest.raises(RuntimeError):
            pub.publish(out, Spy(s3, fail_at=fail_at), BUCKET)
        assert s3.get_object(Bucket=BUCKET, Key="current.json")["Body"].read() == old
    spy = Spy(s3)
    pub.publish(out, spy, BUCKET)  # a retry completes (blob and index are there)
    assert [p["Key"] for p in spy.puts] == ["current.json"]


@pytest.mark.parametrize("new,ok", [(0, False), (17, False), (18, True), (20, True)])
def test_gate_against_remote_pointer(s3, tmp_path, new, ok):
    pub.publish(make_out(tmp_path / "a", {"uas": 20, "aerial": 20}), s3, BUCKET)  # remote
    bad = make_out(tmp_path / "b", {"uas": new, "aerial": 20}, gen="2026-01-02T00:00:00Z", tags={"uas": "N"})
    before = keys(s3)
    spy = Spy(s3)
    if ok:
        pub.publish(bad, spy, BUCKET)
        assert spy.puts
    else:
        with pytest.raises(BuildRejected):
            pub.publish(bad, spy, BUCKET)
        assert spy.puts == [] and keys(s3) == before


def test_gate_other_sets_allow_20_percent(s3, tmp_path):
    pub.publish(make_out(tmp_path / "a", {"aerial": 10}), s3, BUCKET)
    pub.publish(make_out(tmp_path / "b", {"aerial": 8}, gen="2026-01-02T00:00:00Z"), s3, BUCKET)
    with pytest.raises(BuildRejected):
        pub.publish(make_out(tmp_path / "c", {"aerial": 6}, gen="2026-01-03T00:00:00Z"), Spy(s3), BUCKET)


def test_unparseable_remote_pointer_rejects(s3, tmp_path):
    s3.put_object(Bucket=BUCKET, Key="current.json", Body=b"{not json")
    spy = Spy(s3)
    with pytest.raises(BuildRejected):
        pub.publish(make_out(tmp_path / "a", COUNTS), spy, BUCKET)
    assert spy.puts == []


def test_unreadable_local_build_rejects_without_uploading(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    next((out / "blobs").iterdir()).write_bytes(b"corrupt")
    spy = Spy(s3)
    with pytest.raises(BuildRejected):
        pub.publish(out, spy, BUCKET)
    assert spy.puts == [] and keys(s3) == set()


def test_dry_run_uploads_nothing_and_lists(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    spy = Spy(s3)
    res = pub.publish(out, spy, BUCKET, dry_run=True)
    assert spy.puts == [] and keys(s3) == set()
    assert len(res.would_upload) == 7 and res.would_upload[-1] == "current.json" and res.uploaded == []


def test_publish_takes_the_build_lock(s3, tmp_path):
    import fcntl
    import os

    from lennatys.build import LOCK_NAME
    out = make_out(tmp_path / "out", COUNTS)
    fd = os.open(out / LOCK_NAME, os.O_RDWR | os.O_CREAT)
    fcntl.flock(fd, fcntl.LOCK_EX)
    try:
        spy = Spy(s3)
        with pytest.raises(BuildRejected, match="another build"):
            pub.publish(out, spy, BUCKET)
        assert spy.puts == []
    finally:
        os.close(fd)
    pub.publish(out, spy, BUCKET)  # lock released


def test_credentials_from_env():
    c = pub.credentials_from_env({"R2_ACCOUNT_ID": "acc", "R2_ACCESS_KEY_ID": "k", "R2_SECRET_ACCESS_KEY": "s"})
    assert c == pub.Credentials("acc", "k", "s") and c.endpoint == "https://acc.r2.cloudflarestorage.com"
    with pytest.raises(pub.CredentialsError) as e:
        pub.credentials_from_env({"R2_ACCOUNT_ID": "acc", "R2_ACCESS_KEY_ID": "k"})
    assert "R2_SECRET_ACCESS_KEY" in str(e.value)


def test_credentials_derived_from_token_without_printing(tmp_path, capsys):
    token = "tok-SECRET-value"
    f = tmp_path / "cf"
    f.write_text(f"other=nope\ndev={token}\n")
    seen = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.url.path, req.headers["authorization"]))
        return httpx.Response(200, json={"success": True, "result": {"id": "tokid123", "status": "active"}})

    c = pub.credentials_from_token_file(f, "dev", "acc", httpx.Client(transport=httpx.MockTransport(handler)))
    assert c.access_key_id == "tokid123"
    assert c.secret_access_key == hashlib.sha256(token.encode()).hexdigest()
    assert seen == [("/client/v4/accounts/acc/tokens/verify", f"Bearer {token}")]
    out = capsys.readouterr()
    assert token not in out.out + out.err and c.secret_access_key not in out.out + out.err
    assert token not in repr(c) and c.secret_access_key not in repr(c)


def test_token_errors_do_not_leak(tmp_path):
    f = tmp_path / "cf"
    f.write_text("dev=tok-SECRET\n")
    bad = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(403, json={"success": False})))
    with pytest.raises(pub.CredentialsError) as e:
        pub.credentials_from_token_file(f, "dev", "acc", bad)
    assert "tok-SECRET" not in str(e.value)
    with pytest.raises(pub.CredentialsError):
        pub.credentials_from_token_file(f, "missing", "acc", bad)


def test_cli_dry_run_and_rejection(s3, tmp_path, monkeypatch, capsys):
    out = make_out(tmp_path / "out", COUNTS)
    env = {"R2_ACCOUNT_ID": "acc", "R2_ACCESS_KEY_ID": "k", "R2_SECRET_ACCESS_KEY": "s"}
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(pub, "make_client", lambda creds: s3)
    assert pub.main(["--data", str(out), "--target", "r2", "--dry-run"]) == 0
    assert keys(s3) == set() and "current.json" in capsys.readouterr().out
    assert pub.main(["--data", str(out), "--target", "r2"]) == 0
    assert "current.json" in keys(s3)
    bad = make_out(tmp_path / "bad", {"uas": 0, "airspace": 20, "aerial": 10}, gen="2026-01-02T00:00:00Z")
    assert pub.main(["--data", str(bad), "--target", "r2"]) == 2
    assert "rejected" in capsys.readouterr().err


def test_cli_missing_credentials(tmp_path, monkeypatch, capsys):
    for k in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(k, raising=False)
    assert pub.main(["--data", str(tmp_path), "--target", "r2"]) == 2
    assert "R2_ACCOUNT_ID" in capsys.readouterr().err


# ---- fix round 1: merge-safe publish --only -------------------------------------------------------

def _bump(out: Path, name: str, gen: str, tag: str) -> None:
    m, ptr = layout.load(out)
    sets = {n: (ptr["sets"][n]["index"], m.sets[n]) for n in m.sets}
    sets[name] = _make_set(out, name, COUNTS[name], gen, tag)
    _write_pointer(out, sets, gen)


def test_only_keeps_remote_entries_of_other_sets(s3, tmp_path):
    daily = make_out(tmp_path / "daily", COUNTS)              # the daily job pulled this early
    pub.publish(daily, s3, BUCKET)
    hourly = tmp_path / "hourly"
    shutil.copytree(daily, hourly)
    _bump(hourly, "uas", "2026-01-01T05:00:00Z", "NEWUAS")
    pub.publish(hourly, s3, BUCKET, only={"uas"})
    newest_uas = remote_pointer(s3)["sets"]["uas"]
    _bump(daily, "airspace", "2026-01-01T06:00:00Z", "NEWAIR")  # daily still carries the OLD uas
    spy = Spy(s3)
    res = pub.publish(daily, spy, BUCKET, only={"airspace"})
    ptr = remote_pointer(s3)
    assert ptr["sets"]["uas"] == newest_uas                     # not rolled back
    assert ptr["sets"]["airspace"]["generated_at"] == "2026-01-01T06:00:00Z"
    ks = [p["Key"] for p in spy.puts]
    assert len(ks) == 3 and ks[0].startswith("blobs/") and ks[1].startswith("index/airspace/") and ks[-1] == "current.json"
    assert res.uploaded == ks


def test_only_refetches_the_remote_pointer_right_before_writing_it(s3, tmp_path):
    daily = make_out(tmp_path / "daily", COUNTS)
    pub.publish(daily, s3, BUCKET)
    hourly = tmp_path / "hourly"
    shutil.copytree(daily, hourly)
    _bump(hourly, "uas", "2026-01-01T05:00:00Z", "NEWUAS")
    _bump(daily, "airspace", "2026-01-01T06:00:00Z", "NEWAIR")

    class Racer(Spy):
        done = False

        def put_object(self, **kw):
            if not self.done and kw["Key"].startswith("index/airspace/"):
                self.done = True                                  # another publisher wins mid-upload
                pub.publish(hourly, self.inner, BUCKET, only={"uas"})
            return super().put_object(**kw)

    pub.publish(daily, Racer(s3), BUCKET, only={"airspace"})
    ptr = remote_pointer(s3)
    assert ptr["sets"]["uas"]["generated_at"] == "2026-01-01T05:00:00Z"
    assert ptr["sets"]["airspace"]["generated_at"] == "2026-01-01T06:00:00Z"


def test_only_rejects_unknown_set_or_empty_remote_and_full_publish_replaces_all(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    with pytest.raises(BuildRejected, match="needs a published"):
        pub.publish(out, s3, BUCKET, only={"uas"})
    pub.publish(out, s3, BUCKET)
    with pytest.raises(BuildRejected, match="not in the build"):
        pub.publish(out, s3, BUCKET, only={"nope"})
    _bump(out, "uas", "2026-01-01T07:00:00Z", "X")
    pub.publish(out, s3, BUCKET)  # full: every entry from the local build
    assert remote_pointer(s3)["sets"]["uas"]["generated_at"] == "2026-01-01T07:00:00Z"


def test_cli_only_flag(s3, tmp_path, monkeypatch):
    out = make_out(tmp_path / "out", COUNTS)
    for k, v in {"R2_ACCOUNT_ID": "acc", "R2_ACCESS_KEY_ID": "k", "R2_SECRET_ACCESS_KEY": "s"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(pub, "make_client", lambda creds: s3)
    assert pub.main(["--data", str(out), "--target", "r2"]) == 0
    _bump(out, "uas", "2026-01-01T08:00:00Z", "Y")
    assert pub.main(["--data", str(out), "--target", "r2", "--only", "uas"]) == 0
    assert remote_pointer(s3)["sets"]["uas"]["generated_at"] == "2026-01-01T08:00:00Z"


def test_unchanged_publish_writes_no_pointer_even_with_a_new_generated_at(s3, tmp_path):
    out = make_out(tmp_path / "out", COUNTS)
    pub.publish(out, s3, BUCKET)
    m, ptr = layout.load(out)
    sets = {n: (ptr["sets"][n]["index"], m.sets[n]) for n in m.sets}
    _write_pointer(out, sets, "2026-01-01T09:00:00Z")       # only the top-level timestamp moved
    spy = Spy(s3)
    res = pub.publish(out, spy, BUCKET)
    assert [p for p in spy.puts if p["Key"] == "current.json"] == [] and res.unchanged
    spy = Spy(s3)
    assert pub.publish(out, spy, BUCKET, only={"uas"}).unchanged and spy.puts == []


def test_cli_unchanged_logs_and_exits_zero(s3, tmp_path, monkeypatch, capsys):
    out = make_out(tmp_path / "out", COUNTS)
    for k, v in {"R2_ACCOUNT_ID": "acc", "R2_ACCESS_KEY_ID": "k", "R2_SECRET_ACCESS_KEY": "s"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setattr(pub, "make_client", lambda creds: s3)
    assert pub.main(["--data", str(out), "--target", "r2"]) == 0
    assert pub.main(["--data", str(out), "--target", "r2"]) == 0
    assert "unchanged" in capsys.readouterr().out


def test_only_rejects_when_the_pointer_vanishes_between_reads(s3, tmp_path):
    daily = make_out(tmp_path / "daily", COUNTS)
    pub.publish(daily, s3, BUCKET)
    _bump(daily, "airspace", "2026-01-01T06:00:00Z", "NEWAIR")

    class Deleter(Spy):
        def put_object(self, **kw):
            if kw["Key"].startswith("index/airspace/"):
                self.inner.delete_object(Bucket=BUCKET, Key="current.json")
            return super().put_object(**kw)

    with pytest.raises(BuildRejected, match="vanished"):
        pub.publish(daily, Deleter(s3), BUCKET, only={"airspace"})
