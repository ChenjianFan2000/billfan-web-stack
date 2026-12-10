"""场次隔离、首页切换、观测时间线与完整导出的集成回归。"""
import io
import asyncio
import json
import socket
import threading
import time
import uuid
import zipfile
from dataclasses import replace

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient

from services.vote.app import create_app
from services.vote.core import Config


PASSWORD = "show-test-admin-password"


@pytest.fixture
def config(tmp_path):
    return Config(db_path=str(tmp_path / "vote.sqlite3"), admin_password=PASSWORD, secret_key="test-shows-secret-" * 4, secure_cookie=False, allowed_origins=("http://testserver",), vote_interval_ms=0, message_interval_ms=0)


@pytest.fixture
def client(config):
    with TestClient(create_app(config)) as client:
        assert client.post("/api/admin/session", json={"password": PASSWORD}).status_code == 200
        yield client


def rid():
    return str(uuid.uuid4())


def manage(client, action, slug, **values):
    catalog = client.get("/api/admin/shows").json()
    return client.post("/api/admin/shows", json={"action": action, "slug": slug, "expectedRevision": catalog["revision"], "requestId": rid(), **values})


def act(client, slug, action, **values):
    state = client.get("/api/admin/state", params={"show": slug}).json()
    response = client.post("/api/admin/action", params={"show": slug}, json={"action": action, "expectedRevision": state["revision"], "requestId": rid(), **values})
    assert response.status_code == 200, response.text
    return response.json()["state"]


def join(client, slug, viewer=None):
    response = client.post("/api/session", params={"show": slug}, json={"tokens": [viewer["token"]]} if viewer else {}, headers={"Cookie": "", "User-Agent": "ShowTest/1"})
    assert response.status_code == 200, response.text
    return response.json()


def auth(viewer):
    return {"Authorization": "Bearer " + viewer["token"]}


def export(client, slug):
    response = client.get("/api/admin/export-all", params={"show": slug})
    assert response.status_code == 200, response.text
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert {"manifest.json", "all-data.json", "actors.csv", "audience.csv", "stage_summary.csv", "observations.csv", "network_summary.csv"} <= set(archive.namelist())
        return json.loads(archive.read("all-data.json"))


def test_show_creation_default_switch_and_direct_urls(client):
    assert client.get("/api/entry").json()["slug"] == "default"
    assert manage(client, "create", "friday-1106", title="周五场").status_code == 200
    assert client.get("/api/entry").json()["slug"] == "default"
    assert client.get("/s/friday-1106").status_code == 200
    assert client.get("/s/friday-1106/").status_code == 200
    assert client.get("/s/friday-1106/players").status_code == 200
    assert client.get("/s/not-exist").status_code == 404
    assert manage(client, "activate", "friday-1106").status_code == 200
    assert client.get("/api/entry").json()["slug"] == "friday-1106"
    assert client.get("/api/entry?show=default").json()["slug"] == "default"
    assert join(client, "friday-1106")["snapshot"]["show"]["slug"] == "friday-1106"


def test_vote_message_ban_and_audience_isolation(client):
    manage(client, "create", "second", title="第二场").raise_for_status()
    actor = act(client, "default", "upsert_contestant", contestant={"name": "第一场演员", "group": "A"})["contestants"][0]
    actor = act(client, "default", "open", contestantId=actor["id"])["contestants"][0]
    first = join(client, "default")
    second = join(client, "second", first)
    assert first["userId"] == second["userId"]
    client.put("/api/profile?show=default", json={"username": "现场的观众"}, headers=auth(first)).raise_for_status()
    body = {"voted": True, "epoch": actor["epoch"], "requestId": rid()}
    assert client.put("/api/votes/" + actor["id"] + "?show=second", json=body, headers=auth(first)).status_code == 404
    assert client.put("/api/votes/" + actor["id"] + "?show=default", json=body, headers=auth(first)).status_code == 200
    client.post("/api/messages?show=default", json={"text": "第一场弹幕", "requestId": rid()}, headers=auth(first)).raise_for_status()
    snapshot = client.get("/api/snapshot?show=second", headers=auth(first)).json()
    assert snapshot["contestants"] == [] and snapshot["messages"] == [] and snapshot["me"]["votes"] == []
    act(client, "default", "ban", userId=first["userId"], seconds=300)
    assert client.post("/api/messages?show=default", json={"text": "禁言", "requestId": rid()}, headers=auth(first)).status_code == 403
    assert client.post("/api/messages?show=second", json={"text": "第二场可以发", "requestId": rid()}, headers=auth(first)).status_code == 200
    isolated = export(client, "second")
    assert isolated["actors"] == [] and isolated["votes"] == []
    assert len(isolated["audience"]) == 1
    assert all(m["text"] != "第一场弹幕" for m in isolated["messages"])


def test_stage_arrival_dedup_and_complete_export(client):
    before = join(client, "default")
    actor = act(client, "default", "upsert_contestant", contestant={"name": "=演员甲", "group": "A"})["contestants"][0]
    act(client, "default", "select", contestantId=actor["id"])
    actor = act(client, "default", "open", contestantId=actor["id"])["contestants"][0]
    newcomer = join(client, "default")
    join(client, "default", newcomer)
    join(client, "default", before)
    client.put("/api/profile?show=default", json={"username": "新来的观众"}, headers=auth(newcomer)).raise_for_status()
    request_id = rid()
    for _ in range(2):
        client.put("/api/votes/" + actor["id"] + "?show=default", json={"voted": True, "epoch": actor["epoch"], "requestId": request_id}, headers=auth(newcomer)).raise_for_status()
    client.put("/api/votes/" + actor["id"] + "?show=default", json={"voted": False, "epoch": actor["epoch"], "requestId": rid()}, headers=auth(newcomer)).raise_for_status()
    message = client.post("/api/messages?show=default", json={"text": "之后删除的弹幕", "requestId": rid()}, headers=auth(newcomer)).json()["message"]
    act(client, "default", "delete_message", messageId=message["id"])
    act(client, "default", "lock", contestantId=actor["id"])
    assert client.put("/api/votes/" + actor["id"] + "?show=default", json={"voted": True, "epoch": actor["epoch"], "requestId": rid()}, headers=auth(newcomer)).status_code == 409
    info = export(client, "default")
    summary = info["stage_summary"][0]
    assert summary["new_audience"] == 1 and summary["vote_actions"] == 2
    assert summary["cast_actions"] == 1 and summary["cancel_actions"] == 1
    assert summary["messages_during_stage"] == 1
    assert any(m["deleted_at"] and m["username"] == "新来的观众" for m in info["messages"])
    assert len(info["audience"]) == 2
    assert any(o["kind"] == "vote_rejected" for o in info["observations"])
    assert info["network_summary"][0]["unique_audience"] == 2
    serialized = json.dumps(info)
    assert newcomer["token"] not in serialized and PASSWORD not in serialized
    response = client.get("/api/admin/export-all?show=default")
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert "'=演员甲" in archive.read("actors.csv").decode("utf-8-sig")


def test_homepage_stale_requests_rejected_but_direct_entry_stays(client):
    viewer = join(client, "default")
    manage(client, "create", "night", title="夜场").raise_for_status()
    manage(client, "activate", "night").raise_for_status()
    stale = client.get("/api/snapshot?show=default&entry=root", headers=auth(viewer))
    assert stale.status_code == 409 and stale.json()["error"]["activeSlug"] == "night"
    assert client.get("/api/snapshot?show=default&entry=direct", headers=auth(viewer)).status_code == 200
    assert client.get("/api/snapshot?show=night", headers=auth(viewer)).json()["me"]["votes"] == []


def test_catalog_concurrency_validation_idempotency_and_auth(client):
    body = {"action": "create", "slug": "evening", "title": "晚场", "expectedRevision": 0, "requestId": rid()}
    assert client.post("/api/admin/shows", json=body).status_code == 200
    assert client.post("/api/admin/shows", json=body).status_code == 200
    assert client.post("/api/admin/shows", json={**body, "slug": "stale", "requestId": rid()}).status_code == 409
    for slug in ["../escape", "admin", "UPPER", "a/b", "x" * 49]:
        assert manage(client, "create", slug, title="错误路径").status_code == 422
    for endpoint in ["/api/admin/shows", "/api/admin/export-all?show=evening"]:
        assert client.get(endpoint, headers={"Cookie": ""}).status_code == 401
    assert client.post("/api/admin/shows", json=body, headers={"Origin": "https://evil.invalid"}).status_code == 403


def test_catalog_and_observations_persist_after_restart(config):
    with TestClient(create_app(config)) as client:
        client.post("/api/admin/session", json={"password": PASSWORD})
        manage(client, "create", "saved", title="持久场次").raise_for_status()
        viewer = join(client, "saved")
        manage(client, "activate", "saved").raise_for_status()
    with TestClient(create_app(config)) as client:
        client.post("/api/admin/session", json={"password": PASSWORD})
        assert client.get("/api/entry").json()["slug"] == "saved"
        assert join(client, "saved", viewer)["userId"] == viewer["userId"]
        assert len(export(client, "saved")["audience"]) == 1


def test_optional_random_slug_is_unique_and_idempotent(client, monkeypatch):
    import services.vote.shows as shows
    body = {"action": "create", "title": "随机路径场次", "expectedRevision": 0, "requestId": rid()}
    first = client.post("/api/admin/shows", json=body)
    first.raise_for_status()
    slug = first.json()["managedSlug"]
    assert slug.startswith("show-") and shows.SLUG.fullmatch(slug)
    replay = client.post("/api/admin/shows", json={**body, "slug": "   "})
    replay.raise_for_status()
    assert replay.json()["managedSlug"] == slug and len(replay.json()["shows"]) == 2
    generated = iter([slug.removeprefix("show-"), "cafefeed"])
    monkeypatch.setattr(shows.secrets, "token_hex", lambda count: next(generated))
    second = client.post("/api/admin/shows", json={**body, "slug": "", "requestId": rid(), "expectedRevision": 1})
    second.raise_for_status()
    assert second.json()["managedSlug"] == "show-cafefeed"
    assert client.get("/s/" + slug).status_code == 200
    assert client.get("/api/entry").json()["slug"] == "default"


def test_six_character_password_and_remembered_session(config, monkeypatch):
    import services.vote.core as core
    config = replace(config, admin_password="abcdef")
    with TestClient(create_app(config)) as browser:
        assert browser.post("/api/admin/session", json={"password": "wrong-password", "remember": True}).status_code == 401
        assert browser.post("/api/admin/session", json={"password": "abcdef", "remember": "yes"}).status_code == 422
        response = browser.post("/api/admin/session", json={"password": "abcdef", "remember": True})
        response.raise_for_status()
        assert "Max-Age=2592000" in response.headers["set-cookie"]
        assert "HttpOnly" in response.headers["set-cookie"] and "SameSite=strict" in response.headers["set-cookie"]
        token = browser.cookies.get("vote_admin")
        stamp = core.time.time()
        monkeypatch.setattr(core.time, "time", lambda: stamp + 13 * 3600)
        assert browser.get("/api/admin/shows").status_code == 200
        browser.post("/api/admin/logout", json={}).raise_for_status()
        assert browser.get("/api/admin/shows", headers={"Cookie": "vote_admin=" + token}).status_code == 401
        monkeypatch.setattr(core.time, "time", lambda: stamp)
        regular = browser.post("/api/admin/session", json={"password": "abcdef", "remember": False})
        assert "Max-Age=43200" in regular.headers["set-cookie"]
        monkeypatch.setattr(core.time, "time", lambda: stamp + 13 * 3600)
        assert browser.get("/api/admin/shows").status_code == 401


def test_password_change_invalidates_remembered_session(config):
    with TestClient(create_app(config)) as browser:
        browser.post("/api/admin/session", json={"password": PASSWORD, "remember": True}).raise_for_status()
        token = browser.cookies.get("vote_admin")
    with TestClient(create_app(replace(config, admin_password="abcdef"))) as browser:
        assert browser.get("/api/admin/shows", headers={"Cookie": "vote_admin=" + token}).status_code == 401
        assert browser.post("/api/admin/session", json={"password": PASSWORD}).status_code == 401
        browser.post("/api/admin/session", json={"password": "abcdef", "remember": True}).raise_for_status()
        token = browser.cookies.get("vote_admin")
    with TestClient(create_app(replace(config, admin_password="abcdef"))) as browser:
        assert browser.get("/api/admin/shows", headers={"Cookie": "vote_admin=" + token}).status_code == 200


def test_qr_card_auth_title_escaping_and_real_decoding(client):
    from PIL import Image, ImageFilter
    decoder = pytest.importorskip("zxingcpp")
    assert client.get("/api/admin/shows/default/qr.png", headers={"Cookie": ""}).status_code == 401
    assert client.get("/api/admin/shows/missing/qr.png").status_code == 404
    for slug, title in [("default", "旦口喜剧大赛"), ("x" * 48, "带有<svg>文字的长场次名称" * 5)]:
        if slug != "default":
            manage(client, "create", slug, title=title).raise_for_status()
        response = client.get("/api/admin/shows/" + slug + "/qr.png?title=untrusted")
        response.raise_for_status()
        assert response.headers["content-type"] == "image/png"
        assert response.content.startswith(b"\x89PNG")
        card = Image.open(io.BytesIO(response.content))
        assert card.size == (960, 1200)
        for width in (960, 360, 286, 240):
            scaled = card.resize((width, width * 1200 // 960), Image.Resampling.LANCZOS)
            found = decoder.read_barcode(scaled)
            assert found and found.text == "https://vote.billfan.cn/s/" + slug
        found = decoder.read_barcode(card.convert("L").filter(ImageFilter.GaussianBlur(.6)))
        assert found and found.text.endswith("/s/" + slug)


def test_repeated_stage_windows_count_first_arrivals_only(client, monkeypatch):
    from services.vote import observations
    clock = [1800000000000]
    monkeypatch.setattr(observations, "now_ms", lambda: clock[0])
    state = act(client, "default", "import_contestants", contestants=[{"name": "甲", "group": "A"}, {"name": "乙", "group": "A"}])
    first, second = [c["id"] for c in state["contestants"]]
    act(client, "default", "select", contestantId=first)
    one = join(client, "default")
    act(client, "default", "select", contestantId=first)
    clock[0] += 1000
    act(client, "default", "select", contestantId=second)
    two = join(client, "default")
    join(client, "default", one)
    clock[0] += 1000
    act(client, "default", "select", contestantId=first)
    join(client, "default", two)
    join(client, "default")
    clock[0] += 1000
    act(client, "default", "set_status", contestantId=first, status="performed")
    join(client, "default")
    data = export(client, "default")
    assert [s["contestant_id"] for s in data["stage_summary"]] == [first, second, first]
    assert [s["new_audience"] for s in data["stage_summary"]] == [1, 1, 1]
    assert all(s["ended_at"] - s["started_at"] == 1000 for s in data["stage_summary"])
    assert len(data["audience"]) == 4
    assert next(a for a in data["actor_summary"] if a["contestant_id"] == first)["new_audience"] == 2


def test_shared_nickname_and_private_events_do_not_create_default_members(client):
    manage(client, "create", "second", title="第二场").raise_for_status()
    viewer = join(client, "second")
    root = client.app.state.registry.root
    assert root.db.execute("SELECT COUNT(*) FROM event_members").fetchone()[0] == 0
    client.put("/api/profile?show=second", json={"username": "跨场的昵称"}, headers=auth(viewer)).raise_for_status()
    assert export(client, "default")["audience"] == []
    assert export(client, "default")["observations"] == []
    joined = join(client, "default", viewer)
    assert joined["snapshot"]["me"]["username"] == "跨场的昵称"
    registry = client.app.state.registry
    one = registry.get("default")[1].hub.subscribe(viewer["userId"])
    two = registry.get("second")[1].hub.subscribe(viewer["userId"])
    other = registry.get("second")[1].hub.subscribe("different-person")
    client.put("/api/profile?show=default", json={"username": "再次的修改"}, headers=auth(viewer)).raise_for_status()
    for channel in (one, two):
        frame = channel.queue.get_nowait()
        assert "event: me" in frame and "再次的修改" in frame
    assert other.queue.empty()
    assert client.get("/api/snapshot?show=second", headers=auth(viewer)).json()["me"]["username"] == "再次的修改"


def test_vote_noop_is_observed_but_retry_is_not_duplicated(client):
    actor = act(client, "default", "upsert_contestant", contestant={"name": "演员", "group": "A"})["contestants"][0]
    act(client, "default", "select", contestantId=actor["id"])
    actor = act(client, "default", "open", contestantId=actor["id"])["contestants"][0]
    viewer = join(client, "default")
    for _ in range(2):
        body = {"voted": True, "epoch": actor["epoch"], "requestId": rid()}
        for retry in range(2):
            response = client.put("/api/votes/" + actor["id"] + "?show=default", json=body, headers=auth(viewer))
            response.raise_for_status()
            assert response.json()["replayed"] == bool(retry)
    data = export(client, "default")
    assert len(data["vote_timing"]) == 2
    assert data["stage_summary"][0]["vote_actions"] == 2
    assert data["stage_summary"][0]["cast_actions"] == 1
    assert data["stage_summary"][0]["new_audience_who_voted_for_actor"] == 1


def test_real_sse_homepage_follows_switch_and_direct_link_stays(config):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(create_app(config), log_level="error", access_log=False, lifespan="on", timeout_graceful_shutdown=1))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
    thread.start()
    deadline = time.monotonic() + 5
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.01)

    async def scenario():
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=5, trust_env=False) as browser:
            (await browser.post("/api/admin/session", json={"password": PASSWORD})).raise_for_status()
            (await browser.post("/api/admin/shows", json={"action": "create", "slug": "night", "title": "夜场", "expectedRevision": 0, "requestId": rid()})).raise_for_status()
            viewer = (await browser.post("/api/session?show=default", json={})).json()

            async def next_event(lines):
                name = None
                data = None
                async for line in lines:
                    if line.startswith("event: "):
                        name = line[7:]
                    elif line.startswith("data: "):
                        data = json.loads(line[6:])
                    elif line == "" and name:
                        return name, data
                raise AssertionError("SSE ended before expected event")

            async with browser.stream("GET", "/api/events?show=default&entry=root", headers=auth(viewer)) as homepage:
                root_lines = homepage.aiter_lines()
                assert (await next_event(root_lines))[0] == "snapshot"
                async with browser.stream("GET", "/api/events?show=default&entry=direct", headers=auth(viewer)) as direct:
                    direct_lines = direct.aiter_lines()
                    assert (await next_event(direct_lines))[1]["show"]["slug"] == "default"
                    (await browser.post("/api/admin/shows", json={"action": "activate", "slug": "night", "expectedRevision": 1, "requestId": rid()})).raise_for_status()
                    event, data = await asyncio.wait_for(next_event(root_lines), timeout=2)
                    assert event == "show_changed" and data["activeSlug"] == "night"
                    (await browser.post("/api/admin/action?show=default", json={"action": "settings", "title": "原场保留", "expectedRevision": 0, "requestId": rid()})).raise_for_status()
                    event, data = await asyncio.wait_for(next_event(direct_lines), timeout=2)
                    assert event == "state" and data["show"]["slug"] == "default" and data["title"] == "原场保留"
    try:
        assert server.started
        asyncio.run(scenario())
    finally:
        server.should_exit = True
        thread.join(timeout=5)
        listener.close()
    assert not thread.is_alive()
