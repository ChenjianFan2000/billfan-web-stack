"""Projection pre-cache inventory, fixed-media serving and codec preparation."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import uuid

import pytest
from fastapi.testclient import TestClient

from services.vote.app import create_app
from services.vote.core import Config
from scripts.vote.prepare_media import digest, prepare, probe, run


@pytest.fixture
def client(tmp_path):
    config = Config(db_path=str(tmp_path / "vote.sqlite3"), admin_password="media-test-password",
                    secret_key="media-test-secret-" * 4, secure_cookie=False,
                    allowed_origins=("http://testserver",))
    with TestClient(create_app(config)) as active:
        yield active


def manifest(client, show="default"):
    response = client.get("/api/screen/assets", params={"show": show})
    response.raise_for_status()
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def test_manifest_is_public_read_only_complete_and_explicit_about_missing_media(client):
    before = client.app.state.store.db.execute("SELECT count(*) FROM users").fetchone()[0]
    first = manifest(client)
    assert first["show"] == {"slug": "default", "title": "旦口喜剧大赛"}
    assert set(first["stage"]) == {"opening", "finale", "audio"}
    assert {item["url"] for item in first["missing"]} == set(first["stage"].values())
    urls = {item["url"] for item in first["assets"]}
    assert {"/assets/brand-logo.jpg", "/assets/mascot-jump.jpg", "/assets/finale-cues.json",
            "/assets/finals-2026/fan-jian.webp", "/assets/finals-2026/fan-jian-egg-3.webp"} <= urls
    assert len(urls) == len(first["assets"])
    assert first["totalBytes"] == sum(item["bytes"] for item in first["assets"])
    assert manifest(client)["version"] == first["version"]
    client.app.state.store.meta["revision"] += 1
    assert manifest(client)["version"] == first["version"]  # live votes do not redownload a playlist
    assert client.app.state.store.db.execute("SELECT count(*) FROM users").fetchone()[0] == before
    assert client.get("/api/screen/assets?show=not-a-show").status_code == 404


def test_prepared_sources_and_legacy_fallback_track_file_replacements(client):
    directory = client.app.state.registry.media_directory
    directory.mkdir()
    for name in ("opening.mp4", "ending.mov", "opening.mp3"):
        (directory / name).write_bytes(b"first media")
    original = manifest(client)
    assert original["stage"]["finale"] == "/media/ending.mov"
    assert not original["missing"]
    for name in ("opening.web.mp4", "ending.mp4"):
        (directory / name).write_bytes(b"prepared media")
    prepared = manifest(client)
    assert prepared["stage"]["opening"] == "/media/opening.web.mp4"
    assert prepared["stage"]["finale"] == "/media/ending.mp4"
    live = client.app.state.store.live.view()
    assert live["opening"]["asset"] == prepared["stage"]["opening"]
    assert live["finale"]["asset"] == prepared["stage"]["finale"]
    (directory / "ending.mp4").write_bytes(b"replaced media")  # same byte length, different file version
    replaced = manifest(client)
    before = {item["url"]: item for item in prepared["assets"]}
    after = {item["url"]: item for item in replaced["assets"]}
    assert before["/media/ending.mp4"]["bytes"] == after["/media/ending.mp4"]["bytes"]
    assert before["/media/ending.mp4"]["version"] != after["/media/ending.mp4"]["version"]
    assert prepared["version"] != replaced["version"]
    (directory / "opening.mp3").write_bytes(b"")
    assert any(item["url"] == "/media/opening.mp3" for item in manifest(client)["missing"])


def test_media_head_range_mime_and_path_allowlist(client, tmp_path):
    directory = client.app.state.registry.media_directory
    directory.mkdir()
    data = bytes(range(128))
    for name, content_type in (("opening.mp4", "video/mp4"), ("opening.web.mp4", "video/mp4"),
                               ("ending.mp4", "video/mp4"), ("ending.mov", "video/quicktime"), ("opening.mp3", "audio/mpeg")):
        (directory / name).write_bytes(data)
        head = client.head("/media/" + name)
        assert head.status_code == 200 and head.content == b""
        assert head.headers["content-type"] == content_type
        assert head.headers["content-length"] == str(len(data))
        assert head.headers["accept-ranges"] == "bytes"
        ranged = client.get("/media/" + name, headers={"Range": "bytes=4-11"})
        assert ranged.status_code == 206 and ranged.content == data[4:12]
        assert ranged.headers["content-range"] == f"bytes 4-11/{len(data)}"
        assert client.get("/media/" + name, headers={"Range": "bytes=200-300"}).status_code == 416
    (directory / "private.sqlite3").write_text("not public")
    assert client.get("/media/private.sqlite3").status_code == 404
    (directory / "ending.mp4").unlink()
    (directory / "ending.mp4").symlink_to(tmp_path / "vote.sqlite3")
    assert client.get("/media/ending.mp4").status_code == 404
    assert any(item["url"] == "/media/ending.mp4" for item in manifest(client)["missing"])


def test_show_manifest_isolates_uploaded_actor_assets_and_shares_stage_directory(client):
    client.post("/api/admin/session", json={"password": "media-test-password"}).raise_for_status()
    catalog = client.get("/api/admin/shows").json()
    client.post("/api/admin/shows", json={"action": "create", "slug": "finals", "title": "旦口喜剧大赛决赛",
                "expectedRevision": catalog["revision"], "requestId": str(uuid.uuid4())}).raise_for_status()
    posters = client.app.state.registry.poster_directory
    posters.mkdir()
    urls = []
    for index in range(4):
        filename = hashlib.sha256(f"poster{index}".encode()).hexdigest() + ".webp"
        (posters / filename).write_bytes(b"poster")
        urls.append("/media/posters/" + filename)
    current = client.get("/api/admin/state?show=finals").json()
    client.post("/api/admin/action?show=finals", json={"action": "upsert_contestant", "requestId": str(uuid.uuid4()),
                "expectedRevision": current["revision"], "contestant": {"name": "决赛导师", "role": "mentor",
                "posterUrl": urls[0], "portraitUrl": urls[1], "eggVariants": urls}}).raise_for_status()
    final_manifest = manifest(client, "finals")
    assert set(urls) <= {item["url"] for item in final_manifest["assets"]}
    assert not set(urls) & {item["url"] for item in manifest(client)["assets"]}
    assert final_manifest["show"]["title"] == "旦口喜剧大赛决赛"
    assert client.app.state.registry.runtimes["finals"].store.media_directory == client.app.state.registry.media_directory


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="ffmpeg deployment tools unavailable")
def test_preparation_transcodes_hevc_preserves_originals_and_checks_sound(tmp_path):
    for filename, codec in (("opening.mp4", "libx264"), ("ending.mov", "libx265")):
        command = ["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=128x72:rate=25",
                   "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "0.6", "-c:v", codec,
                   "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2"]
        if codec == "libx265":
            command += ["-x265-params", "pools=1:frame-threads=1:log-level=error"]
        run(command + [str(tmp_path / filename)])
    run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100",
         "-t", "0.6", "-c:a", "libmp3lame", "-ac", "2", str(tmp_path / "opening.mp3")])
    originals = {name: digest(tmp_path / name) for name in ("opening.mp4", "ending.mov", "opening.mp3")}
    report = prepare(tmp_path)
    assert report["files"]["ending.mp4"]["videoCodec"] == "h264"
    assert report["files"]["ending.mp4"]["audioCodec"] == "aac"
    assert {name: digest(tmp_path / name) for name in originals} == originals
    old_mtime = (tmp_path / "ending.mp4").stat().st_mtime_ns
    prepare(tmp_path, check_only=True)
    assert (tmp_path / "ending.mp4").stat().st_mtime_ns == old_mtime
    assert json.loads((tmp_path / ".prepared-media.json").read_text())["version"] == report["version"]
    assert next(item for item in probe(tmp_path / "ending.mov")["streams"] if item["codec_type"] == "video")["codec_name"] == "hevc"
    # A missing soundtrack must fail preparation rather than produce a silently
    # playable clip and leave the operator believing sound was verified.
    run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=size=128x72:rate=25", "-t", "0.6",
         "-c:v", "libx264", "-y", str(tmp_path / "opening.mp4")])
    with pytest.raises(RuntimeError, match="声音轨道"):
        prepare(tmp_path)
