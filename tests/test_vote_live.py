"""现场模式服务端边界：身份审核、不可撤销鸡蛋、抽奖裁决与本地 MV 时钟。"""
from __future__ import annotations

import io
import json
import sqlite3
import time
import uuid
import zipfile

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from services.vote.app import create_app
from services.vote.core import Config, VoteStore, DomainError, SCHEMA
from services.vote.live import ACTIVE_MS

PASSWORD = "live-test-password"


def rid():
    return str(uuid.uuid4())


@pytest.fixture
def config(tmp_path):
    return Config(db_path=str(tmp_path / "vote.sqlite3"), admin_password=PASSWORD,
                  secret_key="test-only-secret-" * 4, secure_cookie=False,
                  allowed_origins=("http://testserver",), vote_interval_ms=0, message_interval_ms=0)


@pytest.fixture
def client(config):
    with TestClient(create_app(config)) as active:
        active.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        yield active


def headers(user):
    return {"Authorization": "Bearer " + user["token"]}


def register(client, name="爱笑的小鱼"):
    user = client.post("/api/session", json={}, headers={"Cookie": ""}).json()
    if name:
        client.put("/api/profile", json={"username": name}, headers=headers(user)).raise_for_status()
    return user


def state(client, show=None):
    return client.get("/api/admin/state" + ("?show=" + show if show else "")).json()


def action(client, name, show=None, **fields):
    path = "/api/admin/action" + ("?show=" + show if show else "")
    return client.post(path, json={"action": name, "requestId": rid(), "expectedRevision": state(client, show)["revision"], **fields})


def prize(client, winner_count=2):
    response = action(client, "raffle_prize", prize={"name": "快乐奖", "description": "旦口玩偶", "duration": 20,
                      "winnerCount": winner_count, "weights": [{"minProgress": 0, "weight": 1}, {"minProgress": 40, "weight": 4}]})
    response.raise_for_status()
    return response.json()["state"]["live"]["prizes"][-1]


def start(client, winner_count=2):
    value = prize(client, winner_count)
    response = action(client, "raffle_start", prizeId=value["id"])
    response.raise_for_status()
    return response.json()["state"]["live"]["raffle"]


def join(client, user, round_id):
    response = client.post("/api/live/raffle/join", json={"roundId": round_id}, headers=headers(user))
    response.raise_for_status()
    return response.json()


def test_additive_migration_keeps_votes_and_marks_legacy_names(config):
    with sqlite3.connect(config.db_path) as db:
        db.executescript(SCHEMA)
        db.execute("INSERT INTO users(id,created_at,last_seen_at,username) VALUES ('old',1,1,'旧昵称')")
        db.execute("INSERT INTO contestants(id,name,group_name,sort_order,raw_votes,created_at) VALUES ('actor','演员','',0,1,1)")
        db.execute("INSERT INTO votes VALUES ('old','actor',1,1)")
    store = VoteStore(config)
    try:
        assert store.me("old")["votes"] == ["actor"]
        assert store.me("old")["nicknameStatus"] == "legacy"
        assert store.me("old")["needsNickname"] is True
        assert store.state()["contestants"][0]["role"] == "contestant"
    finally:
        store.close()


def test_nickname_review_redacts_messages_and_rejected_name_cannot_resubmit(client):
    user = register(client)
    msg = client.post("/api/messages", headers=headers(user), json={"text": "快乐", "requestId": rid()})
    msg.raise_for_status()
    action(client, "nickname_review", userId=user["userId"], decision="reject", reason="请换一个公开昵称").raise_for_status()
    view = client.get("/api/snapshot", headers=headers(user)).json()
    assert view["me"]["needsNickname"] and view["me"]["nicknameReason"] == "请换一个公开昵称"
    assert view["messages"][-1]["username"] == "待改名的观众"
    assert client.app.state.vote.pending_messages[-1]["username"] == "待改名的观众"
    assert client.put("/api/profile", json={"username": "爱笑的小鱼"}, headers=headers(user)).status_code == 409
    assert client.post("/api/messages", json={"text": "还要发", "requestId": rid()}, headers=headers(user)).status_code == 409
    client.put("/api/profile", json={"username": "快乐的小鸟"}, headers=headers(user)).raise_for_status()
    view = client.get("/api/snapshot", headers=headers(user)).json()
    assert not view["me"]["needsNickname"] and view["messages"][-1]["username"] == "快乐的小鸟"
    audience = client.get("/api/admin/audience?q=小鸟&limit=1").json()
    assert audience["total"] == 1 and audience["users"][0]["id"] == user["userId"]
    assert client.get("/api/admin/audience", headers={"Cookie": ""}).status_code == 401


@pytest.mark.parametrize("name", ["", "小鱼", "的鱼", "鱼的", "的", "a" * 21, "快乐\u202e的小鱼"])
def test_new_nickname_format_validation(client, name):
    user = register(client, None)
    assert client.put("/api/profile", json={"username": name}, headers=headers(user)).status_code == 422


def test_mentor_votes_are_current_only_idempotent_irrevocable_and_paused_in_modes(client):
    user = register(client)
    created = action(client, "upsert_contestant", contestant={"name": "导师", "role": "mentor"}).json()["state"]["contestants"][0]
    actor_id = created["id"]
    actor = action(client, "open", contestantId=actor_id).json()["state"]["contestants"][0]
    body = {"voted": True, "epoch": actor["epoch"], "requestId": rid()}
    path = "/api/votes/" + actor_id
    assert client.put(path, json=body, headers=headers(user)).json()["error"]["code"] == "mentor_not_current"
    action(client, "select", contestantId=actor_id).raise_for_status()
    client.put(path, json=body, headers=headers(user)).raise_for_status()
    assert client.put(path, json=body, headers=headers(user)).json()["replayed"] is True
    cancelled = client.put(path, json={**body, "voted": False, "requestId": rid()}, headers=headers(user))
    assert cancelled.status_code == 409 and cancelled.json()["error"]["code"] == "egg_irrevocable"
    action(client, "live_mode", mode="standby").raise_for_status()
    second = register(client)
    assert client.put(path, json={**body, "requestId": rid()}, headers=headers(second)).json()["error"]["code"] == "vote_mode_inactive"
    # Successful request replay remains safe after a mode change; no second vote.
    assert client.put(path, json=body, headers=headers(user)).status_code == 200
    assert state(client)["contestants"][0]["rawVotes"] == 1
    assert action(client, "live_mode", mode="mentor_result", contestantId=actor_id).status_code == 409
    action(client, "lock", contestantId=actor_id).raise_for_status()
    action(client, "publish", contestantIds=[actor_id], visible=True).raise_for_status()
    result = action(client, "live_mode", mode="mentor_result", contestantId=actor_id)
    result.raise_for_status()
    assert result.json()["state"]["live"]["resultContestantId"] == actor_id
    assert action(client, "upsert_contestant", contestant={"id": actor_id, "name": "导师", "role": "contestant"}).status_code == 409


def test_raffle_progress_batches_cap_replay_and_snapshot_recovery(client, monkeypatch):
    user = register(client)
    race = start(client)
    assert join(client, user, race["id"])["me"]["joined"]
    assert join(client, user, race["id"])["raffle"]["participants"] == 1
    payload = {"roundId": race["id"], "sequence": 1, "progress": 9999}
    accepted = client.put("/api/live/raffle/progress", json=payload, headers=headers(user))
    accepted.raise_for_status()
    progress = accepted.json()["me"]["progress"]
    assert 0 < progress <= 6
    assert client.put("/api/live/raffle/progress", json=payload, headers=headers(user)).json()["me"]["progress"] == progress
    conflicting = client.put("/api/live/raffle/progress", json={**payload, "progress": 1}, headers=headers(user))
    assert conflicting.status_code == 409
    assert client.put("/api/live/raffle/progress", json={**payload, "sequence": 2}, headers=headers(user)).status_code == 429
    # Accepted progress remains in memory until a single checkpoint transaction.
    store = client.app.state.store
    assert store.db.execute("SELECT progress FROM raffle_entries").fetchone()[0] == 0
    store.live.checkpoint()
    assert store.db.execute("SELECT progress FROM raffle_entries").fetchone()[0] == progress
    snapshot = client.get("/api/snapshot", headers=headers(user)).json()
    assert snapshot["me"]["raffle"]["progress"] == progress
    assert len(snapshot["live"]["raffle"]["peers"]) <= 12
    assert action(client, "live_mode", mode="vote").status_code == 409


def test_raffle_manual_selection_private_and_winners_unique_exported(client):
    users = [register(client, f"快乐的观众{i}") for i in range(18)]
    race = start(client, 4)
    for user in users:
        join(client, user, race["id"])
    target = users[5]["userId"]
    action(client, "raffle_select", userIds=[target]).raise_for_status()
    public = client.get("/api/snapshot", headers=headers(users[0])).json()
    assert public["live"]["raffle"]["participants"] == 18
    assert len(public["live"]["raffle"]["peers"]) <= 12
    assert "selectedUserIds" not in public["live"]["raffle"]
    assert "activePlayers" not in public["live"]["raffle"]
    admin_players = client.get("/api/admin/raffle/players").json()
    assert len(admin_players["activePlayers"]) == 18 and admin_players["selectedUserIds"] == [target]
    done = action(client, "raffle_finish").json()["state"]["live"]["raffle"]
    winners = [winner["id"] for winner in done["winners"]]
    assert done["status"] == "finished" and len(set(winners)) == 4 and target in winners
    assert all("manual" not in winner for winner in done["winners"])
    assert client.post("/api/live/raffle/join", json={"roundId": race["id"]}, headers=headers(users[0])).status_code == 409
    with zipfile.ZipFile(io.BytesIO(client.get("/api/admin/export-all").content)) as archive:
        exported = json.loads(archive.read("all-data.json"))
    assert len(exported["raffle_entries"]) == 18
    assert exported["raffle_rounds"][0]["status"] == "finished"
    draw = next(row for row in exported["audit"] if row["action"] == "raffle_draw")
    assert json.loads(draw["detail"])["selectedUserIds"] == [target]


def test_deadline_finalizes_without_client_and_rejects_late_packets(client, monkeypatch):
    user = register(client)
    race = start(client)
    join(client, user, race["id"])
    import services.vote.live as module
    monkeypatch.setattr(module, "now_ms", lambda: race["endsAt"] + 1)
    response = client.put("/api/live/raffle/progress", headers=headers(user), json={"roundId": race["id"], "sequence": 1, "progress": 4})
    assert response.status_code == 409
    live = client.app.state.store.live
    live.tick()
    assert live.round["status"] == "finished"
    assert len(json.loads(live.round["winners"])) == 1
    revision = client.app.state.store.meta["revision"]
    assert not live.tick()
    assert client.app.state.store.meta["revision"] == revision


def test_restart_restores_raffle_progress_and_deadline(config, monkeypatch):
    with TestClient(create_app(config)) as client:
        client.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        user = register(client)
        race = start(client)
        join(client, user, race["id"])
        client.put("/api/live/raffle/progress", json={"roundId": race["id"], "sequence": 1, "progress": 4}, headers=headers(user)).raise_for_status()
    with TestClient(create_app(config)) as restarted:
        view = restarted.get("/api/snapshot", headers=headers(user)).json()
        assert view["me"]["raffle"]["progress"] == 4
        import services.vote.live as module
        monkeypatch.setattr(module, "now_ms", lambda: race["endsAt"] + 1)
        restarted.app.state.store.live.tick()
        assert restarted.get("/api/snapshot", headers=headers(user)).json()["live"]["raffle"]["status"] == "finished"


@pytest.mark.parametrize("fields", [
    {"weights": [{"minProgress": 1, "weight": 1}]},
    {"weights": [{"minProgress": 0, "weight": 4}, {"minProgress": 1, "weight": 2}]},
    {"weights": [{"minProgress": 0, "weight": 0}]},
    {"weights": [{"minProgress": 0, "weight": 1}, {"minProgress": 0, "weight": 3}]},
    {"duration": 0}, {"duration": True}, {"winnerCount": 51},
])
def test_raffle_configuration_bounds_and_monotonic_weights(client, fields):
    response = action(client, "raffle_prize", prize={"name": "测试奖", **fields})
    assert response.status_code == 422
    assert state(client)["live"]["prizes"] == []


def test_manual_winners_must_be_active_joined_not_duplicate_or_excessive(client, monkeypatch):
    user = register(client)
    race = start(client, 1)
    assert action(client, "raffle_select", userIds=[user["userId"]]).status_code == 409
    join(client, user, race["id"])
    assert action(client, "raffle_select", userIds=[user["userId"], user["userId"]]).status_code == 422
    client.app.state.store.live.entries[user["userId"]]["updated_at"] -= ACTIVE_MS + 1
    assert action(client, "raffle_select", userIds=[user["userId"]]).status_code == 409


def test_new_users_require_nickname_before_raffle_but_can_vote_legacy(client):
    user = register(client, None)
    race = start(client)
    response = client.post("/api/live/raffle/join", json={"roundId": race["id"]}, headers=headers(user))
    assert response.status_code == 409 and response.json()["error"]["code"] == "nickname_required"
    assert client.post("/api/live/raffle/join", json={"roundId": race["id"]}, headers={"Cookie": ""}).status_code == 401
    assert client.get("/api/admin/raffle/players", headers={"Cookie": ""}).status_code == 401


def test_finale_transport_clock_and_stale_screen_cannot_override_new_commands(client, monkeypatch):
    action(client, "live_mode", mode="finale").raise_for_status()
    configured = action(client, "finale_settings", settings={"bpm": 140.95, "rhythm": "swing", "hue": 280, "offsetMs": 300}).json()
    assert configured["state"]["live"]["finale"]["offsetMs"] == 300
    playing = action(client, "finale_transport", command="play", position=12).json()["state"]["live"]["finale"]
    report = {"sourceId": "test-screen-one", "revision": playing["revision"], "position": 12.2, "playing": False}
    assert client.post("/api/admin/finale/clock", json=report, headers={"Cookie": ""}).status_code == 401
    clock = client.post("/api/admin/finale/clock", json=report)
    clock.raise_for_status()
    finale = clock.json()["finale"]
    assert finale["requestedPlaying"] and not finale["playing"] and finale["clockSource"] == "screen"
    paused = action(client, "finale_transport", command="pause").json()["state"]["live"]["finale"]
    assert not paused["requestedPlaying"] and paused["revision"] > playing["revision"]
    assert client.post("/api/admin/finale/clock", json=report).status_code == 409
    assert action(client, "finale_settings", settings={"bpm": -1}).status_code == 422
    assert action(client, "finale_settings", settings={"rhythm": []}).status_code == 422
    reset = action(client, "finale_transport", command="reset").json()["state"]["live"]["finale"]
    assert reset["position"] == 0 and not reset["playing"]
    assert "serverTime" in client.get("/api/clock", headers={"Cookie": ""}).json()


@pytest.mark.parametrize("sample_age,playing,ended,expected", [
    (350, True, False, 12.55),
    (2000, True, False, 14.2),
    (-200, True, False, 12.2),
    (2001, True, False, 12.2),
    (-251, True, False, 12.2),
    (None, True, False, 12.2),
    (350, False, False, 12.2),
    (350, True, True, 12.2),
])
def test_projector_transit_compensation_is_bounded_and_never_advances_paused_media(
        client, monkeypatch, sample_age, playing, ended, expected):
    action(client, "live_mode", mode="finale").raise_for_status()
    finale = action(client, "finale_transport", command="play").json()["state"]["live"]["finale"]
    import services.vote.live as module
    received_at = module.now_ms()
    monkeypatch.setattr(module, "now_ms", lambda: received_at)
    payload = {"sourceId": "screen-transit-test", "revision": finale["revision"],
               "position": 12.2, "playing": playing, "ended": ended}
    if sample_age is not None:
        payload["sampledAt"] = received_at - sample_age
    response = client.post("/api/admin/finale/clock", json=payload)
    response.raise_for_status()
    view = response.json()["finale"]
    assert view["position"] == pytest.approx(expected)
    assert view["startedAt"] == received_at
    assert view["playing"] is (playing and not ended)
    if ended:
        assert not view["requestedPlaying"]


def test_projector_compensation_respects_admin_pause_and_position_limit(client, monkeypatch):
    action(client, "live_mode", mode="finale").raise_for_status()
    finale = action(client, "finale_transport", command="pause").json()["state"]["live"]["finale"]
    import services.vote.live as module
    received_at = module.now_ms()
    monkeypatch.setattr(module, "now_ms", lambda: received_at)
    payload = {"sourceId": "screen-paused-transit", "revision": finale["revision"],
               "position": 12.0, "playing": True, "sampledAt": received_at - 500}
    response = client.post("/api/admin/finale/clock", json=payload)
    response.raise_for_status()
    assert response.json()["finale"]["position"] == 12
    assert not response.json()["finale"]["playing"]
    finale = action(client, "finale_transport", command="play").json()["state"]["live"]["finale"]
    received_at += 1000
    payload.update(revision=finale["revision"], position=14399.9, sampledAt=received_at - 500)
    # Separate source with explicit takeover avoids the independent per-source rate limit.
    client.post("/api/admin/finale/clock-claim", json={"sourceId": "screen-bounded-transit", "takeover": True}).raise_for_status()
    payload["sourceId"] = "screen-bounded-transit"
    response = client.post("/api/admin/finale/clock", json=payload)
    response.raise_for_status()
    assert response.json()["finale"]["position"] == 14400


@pytest.mark.parametrize("sampled_at", [-1, True, "123456789"])
def test_projector_sample_timestamp_requires_a_nonnegative_number(client, sampled_at):
    action(client, "live_mode", mode="finale").raise_for_status()
    finale = action(client, "finale_transport", command="play").json()["state"]["live"]["finale"]
    payload = {"sourceId": "screen-invalid-sample", "revision": finale["revision"],
               "position": 12.0, "playing": True, "sampledAt": sampled_at}
    assert client.post("/api/admin/finale/clock", json=payload).status_code == 422


def test_poster_upload_reencodes_and_static_media_supports_persistent_hash_url(client):
    image = Image.new("RGB", (160, 240), "orange")
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    raw = buffer.getvalue()
    assert client.post("/api/admin/posters", content=raw, headers={"Content-Type": "image/png", "Cookie": ""}).status_code == 401
    result = client.post("/api/admin/posters", content=raw, headers={"Content-Type": "image/png"})
    result.raise_for_status()
    url = result.json()["url"]
    assert url.startswith("/media/posters/") and url.endswith(".webp")
    media = client.get(url)
    assert media.status_code == 200 and media.headers["content-type"] == "image/webp"
    assert "immutable" in media.headers["cache-control"]
    assert b"RIFF" == media.content[:4]
    saved = action(client, "upsert_contestant", contestant={"name": "海报导师", "role": "mentor", "posterUrl": url, "posterFace": {"x": 45, "y": 20, "scale": 2}})
    saved.raise_for_status()
    assert saved.json()["state"]["contestants"][0]["posterUrl"] == url
    assert client.post("/api/admin/posters", content=b"not really a png", headers={"Content-Type": "image/png"}).status_code == 422
    assert client.post("/api/admin/posters", content=b"x" * (3 * 1024 * 1024 + 1), headers={"Content-Type": "image/jpeg"}).status_code == 413
    assert action(client, "upsert_contestant", contestant={"name": "坏链接", "posterUrl": "https://bad.invalid/x.svg"}).status_code == 422
    csp = client.get("/").headers["content-security-policy"]
    assert "media-src 'self' blob:" in csp
    assert "accelerometer=(self)" in client.get("/").headers["permissions-policy"]


def test_two_screens_require_explicit_clock_takeover_and_release(client):
    action(client, "live_mode", mode="finale").raise_for_status()
    finale = action(client, "finale_transport", command="play").json()["state"]["live"]["finale"]
    payload = {"sourceId": "screen-source-one", "revision": finale["revision"], "position": 10.0, "playing": True}
    client.post("/api/admin/finale/clock", json=payload).raise_for_status()
    second = {**payload, "sourceId": "screen-source-two", "position": 90.0}
    denied = client.post("/api/admin/finale/clock", json=second)
    assert denied.status_code == 409 and denied.json()["error"]["code"] == "clock_in_use"
    assert client.app.state.store.live.finale["position"] == 10
    assert client.post("/api/admin/finale/clock-claim", json={"sourceId": second["sourceId"]}).status_code == 409
    client.post("/api/admin/finale/clock-claim", json={"sourceId": second["sourceId"], "takeover": True}).raise_for_status()
    client.post("/api/admin/finale/clock", json=second).raise_for_status()
    assert client.app.state.store.live.finale["position"] == 90
    assert client.post("/api/admin/finale/clock-claim", json={"sourceId": payload["sourceId"], "release": True}).status_code == 409
    released = client.post("/api/admin/finale/clock-claim", json={"sourceId": second["sourceId"], "release": True})
    released.raise_for_status()
    assert released.json()["finale"]["clockSource"] == "server" and released.json()["finale"]["playing"]
    audit = client.app.state.store.db.execute("SELECT detail FROM audit WHERE action='finale_clock_claim' ORDER BY id DESC LIMIT 1").fetchone()[0]
    assert json.loads(audit)["takeover"] is True


def test_video_ended_stops_requested_playback_and_stale_clock_freezes(client, monkeypatch):
    action(client, "live_mode", mode="finale").raise_for_status()
    finale = action(client, "finale_transport", command="play").json()["state"]["live"]["finale"]
    payload = {"sourceId": "screen-end-test", "revision": finale["revision"], "position": 12.0, "playing": True}
    client.post("/api/admin/finale/clock", json=payload).raise_for_status()
    live = client.app.state.store.live
    stamp = live.finale["startedAt"]
    import services.vote.live as module
    monkeypatch.setattr(module, "now_ms", lambda: stamp + 9000)
    frozen = live.finale_view()
    assert not frozen["playing"] and frozen["clockStale"] and frozen["position"] == 20
    monkeypatch.setattr(module, "now_ms", lambda: stamp + 40000)
    assert live.finale_view()["position"] == 20
    live.store.limits.last.clear()
    result = client.post("/api/admin/finale/clock", json={**payload, "position": 183.85, "playing": False, "ended": True})
    result.raise_for_status()
    assert not result.json()["finale"]["requestedPlaying"]


def test_review_propagates_to_root_and_dormant_shows_after_restart(config):
    with TestClient(create_app(config)) as client:
        client.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        catalog = client.get("/api/admin/shows").json()
        client.post("/api/admin/shows", json={"action": "create", "slug": "second", "title": "第二场", "expectedRevision": catalog["revision"], "requestId": rid()}).raise_for_status()
        user = register(client)
        client.post("/api/session?show=second", json={"tokens": [user["token"]]}, headers=headers(user)).raise_for_status()
        for show in ("default", "second"):
            client.post("/api/messages?show=" + show, headers=headers(user), json={"text": "两场都发", "requestId": rid()}).raise_for_status()
        action(client, "nickname_review", show="second", userId=user["userId"], decision="reject", reason="请修改").raise_for_status()
        assert client.get("/api/snapshot?show=default", headers=headers(user)).json()["me"]["nicknameStatus"] == "rejected"
    with TestClient(create_app(config)) as restarted:
        restarted.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        # Loading the previously dormant show must redact old text before that user re-enters it.
        view = state(restarted, "second")
        assert view["messages"][-1]["username"] == "待改名的观众"
        own = restarted.get("/api/snapshot?show=second", headers=headers(user)).json()["me"]
        assert own["nicknameStatus"] == "rejected" and own["nicknameReason"] == "请修改"


def test_starting_raffle_pauses_finale_and_preserves_playhead(client, monkeypatch):
    value = prize(client)
    action(client, "live_mode", mode="finale").raise_for_status()
    finale = action(client, "finale_transport", command="play", position=24).json()["state"]["live"]["finale"]
    import services.vote.live as module
    monkeypatch.setattr(module, "now_ms", lambda: finale["startedAt"] + 5000)
    switched = action(client, "raffle_start", prizeId=value["id"]).json()["state"]["live"]
    assert switched["mode"] == "raffle"
    assert switched["finale"]["position"] == 29
    assert not switched["finale"]["playing"] and not switched["finale"]["requestedPlaying"]
    assert switched["finale"]["revision"] > finale["revision"]


def test_manual_selection_retains_previously_selected_inactive_runner(client):
    first, second = register(client, "先来的观众"), register(client, "后来的观众")
    race = start(client, 2)
    for user in (first, second):
        join(client, user, race["id"])
    action(client, "raffle_select", userIds=[first["userId"]]).raise_for_status()
    client.app.state.store.live.entries[first["userId"]]["updated_at"] -= ACTIVE_MS + 1
    action(client, "raffle_select", userIds=[first["userId"], second["userId"]]).raise_for_status()
    action(client, "raffle_select", userIds=[second["userId"]]).raise_for_status()
    assert action(client, "raffle_select", userIds=[first["userId"], second["userId"]]).status_code == 409



def test_public_clock_probe_is_small_scoped_and_contains_no_identity_or_roster(client):
    viewer = register(client, "私密的观众")
    action(client, "live_mode", mode="standby").raise_for_status()
    catalog = client.get("/api/admin/shows").json()
    client.post("/api/admin/shows", json={"action": "create", "slug": "clock-show", "title": "时钟测试", "expectedRevision": catalog["revision"], "requestId": rid()}).raise_for_status()
    action(client, "live_mode", show="clock-show", mode="finale").raise_for_status()
    public = {"Cookie": ""}
    response = client.get("/api/clock?show=clock-show&entry=direct", headers=public)
    response.raise_for_status()
    probe = response.json()
    assert set(probe) == {"serverTime", "revision", "streamId", "mode", "activeSlug"}
    expected = state(client, "clock-show")
    assert probe["mode"] == "finale" and probe["revision"] == expected["revision"]
    assert probe["streamId"] == expected["streamId"] and probe["activeSlug"] == "default"
    assert viewer["userId"] not in response.text and "私密的观众" not in response.text
    assert response.headers["cache-control"] == "no-store"
    assert client.get("/api/clock", headers=public).json()["mode"] == "standby"
    assert client.get("/api/clock?show=unknown-show", headers=public).status_code == 404
    catalog = client.get("/api/admin/shows").json()
    client.post("/api/admin/shows", json={"action": "activate", "slug": "clock-show", "expectedRevision": catalog["revision"], "requestId": rid()}).raise_for_status()
    assert client.get("/api/clock", headers=public).json()["mode"] == "finale"
    former = client.get("/api/clock?show=default&entry=root", headers=public).json()
    assert former["mode"] == "standby" and former["activeSlug"] == "clock-show"
