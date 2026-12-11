"""颁奖配置、舞台切换、按奖种显票与场次持久化的 API 回归。"""
from __future__ import annotations

import copy
import io
import json
import uuid
import zipfile

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from services.vote.app import create_app
from services.vote.core import Config, VoteStore


PASSWORD = "awards-test-password"


@pytest.fixture
def config(tmp_path):
    return Config(db_path=str(tmp_path / "vote.sqlite3"), admin_password=PASSWORD,
                  secret_key="awards-test-secret-" * 4, secure_cookie=False,
                  allowed_origins=("http://testserver",), vote_interval_ms=0, message_interval_ms=0)


@pytest.fixture
def client(config):
    with TestClient(create_app(config)) as active:
        active.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        yield active


def rid():
    return str(uuid.uuid4())


def state(client, show="default"):
    response = client.get("/api/admin/state", params={"show": show})
    response.raise_for_status()
    return response.json()


def action(client, name, show="default", **fields):
    return client.post("/api/admin/action", params={"show": show},
                       json={"action": name, "requestId": rid(),
                             "expectedRevision": state(client, show)["revision"], **fields})


def actor(client, name="获奖演员", show="default", **fields):
    response = action(client, "upsert_contestant", show, contestant={"name": name, **fields})
    response.raise_for_status()
    return response.json()["state"]["contestants"][-1]


def award(client, name, actors=(), show="default", show_votes=False):
    response = action(client, "award_save", show,
                      award={"name": name, "contestantIds": list(actors), "showVotes": show_votes})
    response.raise_for_status()
    return response.json()["state"]["live"]["awards"]["items"][-1]


def public_state(client, show="default"):
    response = client.post("/api/session", params={"show": show}, json={})
    response.raise_for_status()
    return response.json()["snapshot"]


def test_awards_follow_reordered_sequence_and_do_not_advance_into_finale(client):
    winner = actor(client)
    items = [award(client, name, [winner["id"]]) for name in ("季军", "亚军", "冠军")]
    ids = [item["id"] for item in items]
    changed = action(client, "award_reorder", awardIds=[ids[1], ids[0], ids[2]]).json()["state"]
    assert [item["id"] for item in changed["live"]["awards"]["items"]] == [ids[1], ids[0], ids[2]]
    assert changed["live"]["mode"] == "vote"
    action(client, "live_mode", mode="awards").raise_for_status()
    assert public_state(client)["live"]["awards"] == {"currentId": None, "currentAward": None}
    first = action(client, "award_next").json()["state"]
    assert first["live"]["mode"] == "awards"
    assert first["live"]["awards"]["currentId"] == ids[1]
    # Reordering while presenting keeps the same award; next uses the new order.
    reordered = action(client, "award_reorder", awardIds=[ids[1], ids[2], ids[0]]).json()["state"]
    assert reordered["live"]["awards"]["currentId"] == ids[1]
    assert action(client, "award_next").json()["state"]["live"]["awards"]["currentId"] == ids[2]
    assert action(client, "award_select", awardId=ids[0]).json()["state"]["live"]["awards"]["currentId"] == ids[0]
    before = state(client)
    end = action(client, "award_next")
    assert end.status_code == 409 and end.json()["error"]["code"] == "award_end"
    assert state(client)["revision"] == before["revision"]
    assert state(client)["live"]["mode"] == "awards"
    assert not state(client)["live"]["finale"]["requestedPlaying"]
    assert action(client, "award_standby").json()["state"]["live"]["awards"]["currentId"] is None
    assert action(client, "award_next").json()["state"]["live"]["awards"]["currentId"] == ids[1]
    assert state(client)["contestants"] == before["contestants"]


def test_only_current_award_and_its_selected_vote_visibility_are_public(client, monkeypatch):
    image = io.BytesIO()
    Image.new("RGB", (40, 60), "yellow").save(image, format="PNG")
    uploaded = client.post("/api/admin/posters", content=image.getvalue(), headers={"Content-Type": "image/png"})
    uploaded.raise_for_status()
    winner = actor(client, "第一位", group="决赛组", posterUrl=uploaded.json()["url"])
    second = actor(client, "第二位", role="mentor")
    action(client, "adjust", contestantId=winner["id"], delta=12, reason="内部调整", public=False).raise_for_status()
    action(client, "adjust", contestantId=second["id"], delta=3, reason="公开说明", public=True).raise_for_status()
    shown = award(client, "冠军", [winner["id"], second["id"]], show_votes=True)
    hidden = award(client, "压轴惊喜奖", [winner["id"]])
    assert public_state(client)["live"]["awards"] == {"currentId": None, "currentAward": None}
    broadcasts = []
    original_publish = client.app.state.vote.hub.publish

    def publish(name, payload, **kwargs):
        broadcasts.append((name, copy.deepcopy(payload), kwargs))
        original_publish(name, payload, **kwargs)

    monkeypatch.setattr(client.app.state.vote.hub, "publish", publish)
    action(client, "award_select", awardId=shown["id"]).raise_for_status()
    public = next(payload for name, payload, _ in broadcasts if name == "state")
    admin = next(payload for name, payload, _ in broadcasts if name == "admin_state")
    assert "items" not in public["live"]["awards"]
    assert len(admin["live"]["awards"]["items"]) == 2
    assert "压轴惊喜奖" not in json.dumps(public, ensure_ascii=False)
    current = public["live"]["awards"]["currentAward"]
    assert [item["id"] for item in current["winners"]] == [winner["id"], second["id"]]
    assert [item["votes"] for item in current["winners"]] == [12, 3]
    assert current["winners"][0]["posterUrl"] == winner["posterUrl"]
    assert all("rawVotes" not in item and "adjustments" not in item for item in current["winners"])
    assert "内部调整" not in json.dumps(public, ensure_ascii=False)
    assert all(item["votes"] is None and not item["published"] for item in public["contestants"])
    # Publishing a performer separately must not override this award's switch.
    action(client, "publish", contestantIds=[winner["id"]], visible=True).raise_for_status()
    action(client, "award_select", awardId=hidden["id"]).raise_for_status()
    current = public_state(client)["live"]["awards"]["currentAward"]
    assert current["showVotes"] is False and current["winners"][0]["votes"] is None
    action(client, "live_mode", mode="finale").raise_for_status()
    assert public_state(client)["live"]["awards"] == {"currentId": None, "currentAward": None}
    assert state(client)["live"]["awards"]["currentId"] == hidden["id"]


def test_draft_edit_delete_and_referenced_actor_protection(client):
    winner = actor(client)
    draft = award(client, "待配置")
    for name, fields in (("award_next", {}), ("award_select", {"awardId": draft["id"]})):
        response = action(client, name, **fields)
        assert response.status_code == 409 and response.json()["error"]["code"] == "award_incomplete"
    filled = {**draft, "name": "最佳表现", "contestantIds": [winner["id"]]}
    action(client, "award_save", award=filled).raise_for_status()
    action(client, "award_select", awardId=draft["id"]).raise_for_status()
    clear = action(client, "award_save", award={**filled, "contestantIds": []})
    assert clear.status_code == 409 and clear.json()["error"]["code"] == "award_incomplete"
    response = action(client, "remove_contestant", contestantId=winner["id"])
    assert response.status_code == 409 and response.json()["error"]["code"] == "contestant_in_awards"
    updated = action(client, "award_save", award={**filled, "showVotes": True}).json()["state"]
    assert updated["live"]["awards"]["currentAward"]["showVotes"] is True
    deleted = action(client, "award_delete", awardId=draft["id"]).json()["state"]
    assert deleted["live"]["mode"] == "awards"
    assert deleted["live"]["awards"] == {"items": [], "currentId": None, "currentAward": None}
    action(client, "remove_contestant", contestantId=winner["id"]).raise_for_status()
    response = action(client, "award_next")
    assert response.status_code == 409 and response.json()["error"]["code"] == "award_required"
    # A new empty draft is valid even while displaying the awards standby screen.
    award(client, "新奖种草稿")


@pytest.mark.parametrize("value,status", [
    (None, 422), ([], 422), ({"name": ""}, 422), ({"name": "奖" * 61}, 422),
    ({"name": "奖", "extra": True}, 422), ({"name": "奖", "id": []}, 422),
    ({"name": "奖", "showVotes": 1}, 422), ({"name": "奖", "showVotes": "false"}, 422),
    ({"name": "奖", "contestantIds": {}}, 422), ({"name": "奖", "contestantIds": [None]}, 422),
    ({"name": "奖", "contestantIds": ["missing", "missing"]}, 422),
    ({"name": "奖", "contestantIds": ["missing"]}, 404),
    ({"name": "奖", "id": "missing"}, 404),
])
def test_invalid_award_save_is_atomic(client, value, status):
    before = state(client)
    response = action(client, "award_save", award=value)
    assert response.status_code == status, response.text
    after = state(client)
    assert after["revision"] == before["revision"]
    assert after["live"]["awards"] == before["live"]["awards"]
    assert after["audit"] == before["audit"]


def test_reorder_validation_duplicate_requests_and_revision_conflicts(client):
    items = [award(client, name) for name in ("甲", "乙", "丙")]
    ids = [item["id"] for item in items]
    revision = state(client)["revision"]
    for identifiers in (None, {}, [ids[0]], [ids[0], ids[0], ids[2]], [ids[0], ids[1], "missing"], [ids[0], ids[1], []]):
        response = action(client, "award_reorder", awardIds=identifiers)
        assert response.status_code == 422, response.text
        assert state(client)["revision"] == revision
    body = {"action": "award_reorder", "awardIds": list(reversed(ids)), "requestId": rid(), "expectedRevision": revision}
    result = client.post("/api/admin/action", json=body)
    result.raise_for_status()
    assert client.post("/api/admin/action", json=body).json()["replayed"] is True
    assert state(client)["revision"] == revision + 1
    conflict = client.post("/api/admin/action", json={**body, "awardIds": ids})
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "request_id_conflict"
    stale = client.post("/api/admin/action", json={**body, "requestId": rid(), "awardIds": ids})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "revision_conflict"
    assert [item["id"] for item in stale.json()["state"]["live"]["awards"]["items"]] == list(reversed(ids))
    audit = state(client)["audit"]
    assert sum(entry["action"] == "award_reorder" for entry in audit) == 1
    assert {entry["detail"]["awardId"] for entry in audit if entry["action"] == "award_save"} == set(ids)


def test_award_actions_require_admin_and_do_not_advance_twice_on_retry(client):
    winner = actor(client)
    first = award(client, "第一奖", [winner["id"]])
    award(client, "第二奖", [winner["id"]])
    body = {"action": "award_next", "requestId": rid(), "expectedRevision": state(client)["revision"]}
    assert client.post("/api/admin/action", headers={"Cookie": ""}, json=body).status_code == 401
    client.post("/api/admin/action", json=body).raise_for_status()
    replay = client.post("/api/admin/action", json=body)
    assert replay.json()["replayed"] is True
    assert replay.json()["state"]["live"]["awards"]["currentId"] == first["id"]
    action(client, "award_standby").raise_for_status()
    assert client.post("/api/admin/action", json=body).json()["state"]["live"]["awards"]["currentId"] is None


def test_awards_respect_raffle_and_pause_finale_without_changing_votes(client):
    winner = actor(client)
    item = award(client, "冠军", [winner["id"]])
    action(client, "open", contestantId=winner["id"]).raise_for_status()
    user = client.post("/api/session", json={}).json()
    voting = state(client)["contestants"][0]
    vote = {"voted": True, "epoch": voting["epoch"], "requestId": rid()}
    client.put("/api/votes/" + winner["id"], json=vote).raise_for_status()
    before = state(client)["contestants"]
    action(client, "live_mode", mode="finale").raise_for_status()
    action(client, "finale_transport", command="play", position=25).raise_for_status()
    changed = action(client, "award_select", awardId=item["id"]).json()["state"]
    assert changed["contestants"] == before
    assert not changed["live"]["finale"]["playing"] and not changed["live"]["finale"]["requestedPlaying"]
    assert changed["live"]["finale"]["position"] >= 25
    assert changed["live"]["awards"]["currentId"] == item["id"]
    denied = client.put("/api/votes/" + winner["id"], json={**vote, "requestId": rid(), "voted": False})
    assert denied.status_code == 409 and denied.json()["error"]["code"] == "vote_mode_inactive"
    # A successful earlier vote retry still resolves without changing its count.
    assert client.put("/api/votes/" + winner["id"], json=vote).json()["replayed"] is True
    assert client.get("/api/snapshot", headers={"Authorization": "Bearer " + user["token"]}).json()["me"]["votes"] == [winner["id"]]
    raffle = action(client, "raffle_prize", prize={"name": "抽奖", "duration": 600}).json()["state"]["live"]["prizes"][0]
    action(client, "raffle_start", prizeId=raffle["id"]).raise_for_status()
    for name, fields in (("award_standby", {}), ("award_next", {}), ("award_select", {"awardId": item["id"]}), ("live_mode", {"mode": "awards"})):
        response = action(client, name, **fields)
        assert response.status_code == 409 and response.json()["error"]["code"] == "raffle_running"
    draft = award(client, "可在抽奖期间配置")
    action(client, "award_reorder", awardIds=[draft["id"], item["id"]]).raise_for_status()
    assert state(client)["live"]["mode"] == "raffle"
    assert state(client)["contestants"] == before


def test_old_live_settings_upgrade_preserves_existing_data_and_media(config):
    store = VoteStore(config)
    try:
        old_live = copy.deepcopy(store.live.config)
        old_live.pop("awards")
        old_live["mode"] = "finale"
        old_live["finale"].update(position=91, revision=7, hue=40)
        old_live["audio"].update(volume=0.25, position=18, revision=3)
        with store.transaction():
            store._set_meta("live", old_live)
            store.db.execute("INSERT INTO contestants(id,name,group_name,sort_order,created_at,raw_votes) VALUES ('old','老演员','',0,1,12)")
    finally:
        store.close()
    restored = VoteStore(config)
    try:
        assert restored.live.config["awards"] == {"items": [], "currentId": None}
        assert {key: value for key, value in restored.live.config.items() if key != "awards"} == old_live
        assert restored.state(admin=True)["contestants"][0]["rawVotes"] == 12
    finally:
        restored.close()


def test_award_state_is_persisted_exported_and_isolated_between_shows(config):
    with TestClient(create_app(config)) as client:
        client.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        winner = actor(client)
        first = award(client, "第一奖", [winner["id"]], show_votes=True)
        second = award(client, "第二奖", [winner["id"]])
        action(client, "award_reorder", awardIds=[second["id"], first["id"]]).raise_for_status()
        action(client, "award_select", awardId=second["id"]).raise_for_status()
        catalog = client.get("/api/admin/shows").json()
        client.post("/api/admin/shows", json={"action": "create", "slug": "other", "title": "另一场",
                    "requestId": rid(), "expectedRevision": catalog["revision"]}).raise_for_status()
        assert state(client, "other")["live"]["awards"]["items"] == []
        assert action(client, "award_select", "other", awardId=first["id"]).status_code == 404
        assert action(client, "award_save", "other", award={"name": "跨场演员", "contestantIds": [winner["id"]]}).status_code == 404
        other_winner = actor(client, "别场演员", "other")
        other_award = award(client, "别场奖", [other_winner["id"]], "other")
        action(client, "award_select", "other", awardId=other_award["id"]).raise_for_status()
        assert state(client)["live"]["awards"]["currentId"] == second["id"]
        saved = state(client)["live"]["awards"]
        exported = client.get("/api/admin/export-all")
        exported.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
            data = json.loads(archive.read("all-data.json"))
        settings = json.loads(data["live_settings"][0]["settings"])
        assert settings["awards"] == {"items": saved["items"], "currentId": saved["currentId"]}
    with TestClient(create_app(config)) as restarted:
        restarted.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        assert state(restarted)["live"]["awards"] == saved
        assert state(restarted)["live"]["mode"] == "awards"
        assert state(restarted, "other")["live"]["awards"]["currentId"] == other_award["id"]
