"""Actor-pack imports are explicit, scoped, atomic, replayable and vote-preserving."""
from __future__ import annotations

import importlib.util
import io
import json
import stat
import uuid
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from services.vote import actor_packs
from services.vote.app import create_app
from services.vote.core import Config


SLUG = "show-e13d592d"
PASSWORD = "actor-pack-test-password"


@pytest.fixture
def config(tmp_path):
    return Config(db_path=str(tmp_path / "vote.sqlite3"), admin_password=PASSWORD,
                  secret_key="actor-pack-test-secret-" * 3, secure_cookie=False,
                  allowed_origins=("http://testserver",), vote_interval_ms=0)


@pytest.fixture
def client(config):
    with TestClient(create_app(config)) as active:
        active.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        catalog = active.get("/api/admin/shows").json()
        active.post("/api/admin/shows", json={"action": "create", "slug": SLUG, "title": "旦口喜剧大赛决赛",
                    "expectedRevision": catalog["revision"], "requestId": str(uuid.uuid4())}).raise_for_status()
        yield active


@pytest.fixture
def pack(tmp_path, monkeypatch):
    directory = tmp_path / "pack"
    directory.mkdir()
    for level, color in enumerate(("red", "orange", "yellow", "white")):
        Image.new("RGB", (40, 60), color).save(directory / f"level-{level}.png")
    value = {"schemaVersion": 1, "id": "finals-2026", "showSlug": SLUG, "title": "决赛海报",
             "actors": [{"name": name, "aliases": aliases, "poster": "level-0.png",
                         "eggVariants": [f"level-{level}.png" for level in range(4)],
                         "posterFace": {"x": 52, "y": 48, "scale": 1.2}}
                        for name, aliases in (("张玮", []), ("小心地滑", ["小心地滑组合"]))]}
    (directory / "manifest.json").write_text(json.dumps(value, ensure_ascii=False))
    monkeypatch.setitem(actor_packs.PACKS, "finals-2026", {"directory": directory, "showSlug": SLUG})
    return directory, value


def state(client, slug=SLUG):
    return client.get("/api/admin/state", params={"show": slug}).json()


def action(client, name, slug=SLUG, **values):
    return client.post("/api/admin/action", params={"show": slug}, json={"action": name,
                       "requestId": str(uuid.uuid4()), "expectedRevision": state(client, slug)["revision"], **values})


def roster(client):
    for name in ("张玮", "小心地滑组合"):
        action(client, "upsert_contestant", contestant={"name": name, "group": "原组别"}).raise_for_status()
    return state(client)["contestants"]


def update_manifest(pack, edit):
    directory, value = pack
    edit(value)
    (directory / "manifest.json").write_text(json.dumps(value, ensure_ascii=False))


def test_pack_preview_is_authenticated_scoped_and_read_only(client, pack):
    roster(client)
    before = state(client)
    assert client.get("/api/admin/actor-packs/finals-2026", params={"show": SLUG}, headers={"Cookie": ""}).status_code == 401
    assert client.get("/api/admin/actor-packs/missing", params={"show": SLUG}).status_code == 404
    assert client.get("/api/admin/actor-packs/finals-2026", params={"show": "default"}).status_code == 409
    response = client.get("/api/admin/actor-packs/finals-2026", params={"show": SLUG})
    response.raise_for_status()
    result = response.json()
    assert result["ready"] and result["needsRoleMigration"] and result["matchedCount"] == 2
    assert result["actors"][1]["name"] == "小心地滑组合" and result["actors"][1]["posterName"] == "小心地滑"
    after = state(client)
    assert before["revision"] == after["revision"] and before["contestants"] == after["contestants"]
    assert not client.app.state.registry.poster_directory.exists()


def test_pack_import_requires_role_consent_and_preserves_every_vote_and_stage_field(client, pack):
    actors = roster(client)
    first = actors[0]
    action(client, "select", contestantId=first["id"]).raise_for_status()
    action(client, "open", contestantId=first["id"]).raise_for_status()
    user = client.post("/api/session", params={"show": SLUG}, json={}, headers={"Cookie": ""}).json()
    auth = {"Authorization": "Bearer " + user["token"]}
    old_epoch = state(client)["contestants"][0]["epoch"]
    client.put("/api/votes/" + first["id"], params={"show": SLUG}, headers=auth,
               json={"voted": True, "epoch": old_epoch, "requestId": str(uuid.uuid4())}).raise_for_status()
    action(client, "adjust", contestantId=first["id"], delta=2, reason="已有裁定", public=True).raise_for_status()
    action(client, "publish", contestantIds=[first["id"]], visible=True).raise_for_status()
    store = client.app.state.registry.get(SLUG)[1].store
    votes = [tuple(row) for row in store.db.execute("SELECT * FROM votes")]
    adjustments = [tuple(row) for row in store.db.execute("SELECT * FROM adjustments")]
    before = state(client)
    denied = action(client, "apply_actor_pack", packId="finals-2026")
    assert denied.status_code == 409 and denied.json()["error"]["code"] == "role_migration_required"
    assert action(client, "upsert_contestant", contestant={"id": first["id"], "name": first["name"], "role": "mentor"}).status_code == 409
    payload = {"action": "apply_actor_pack", "packId": "finals-2026", "migrateRoles": True,
               "expectedRevision": before["revision"], "requestId": str(uuid.uuid4())}
    imported = client.post("/api/admin/action", params={"show": SLUG}, json=payload)
    imported.raise_for_status()
    after = imported.json()["state"]
    assert before["currentId"] == after["currentId"] and before["live"] == after["live"]
    unchanged_fields = ("id", "name", "group", "order", "status", "voting", "published", "votes", "rawVotes", "adjustmentTotal", "adjustments")
    for old, new in zip(before["contestants"], after["contestants"]):
        assert all(old[field] == new[field] for field in unchanged_fields)
        assert new["role"] == "mentor" and new["epoch"] == old["epoch"] + 1
        assert len(new["eggVariants"]) == 4 and new["posterUrl"] == new["eggVariants"][0]
        assert all(client.get(url).status_code == 200 for url in new["eggVariants"])
    assert [tuple(row) for row in store.db.execute("SELECT * FROM votes")] == votes
    assert [tuple(row) for row in store.db.execute("SELECT * FROM adjustments")] == adjustments
    assert after["audit"][0]["action"] == "apply_actor_pack"
    assert after["audit"][0]["detail"]["actors"][0]["rawVotesPreserved"] == 1
    assert after["audit"][0]["detail"]["actors"][0]["before"]["role"] == "contestant"
    assert client.put("/api/votes/" + first["id"], params={"show": SLUG}, headers=auth,
                      json={"voted": False, "epoch": old_epoch, "requestId": str(uuid.uuid4())}).status_code == 409
    replay = client.post("/api/admin/action", params={"show": SLUG}, json=payload)
    replay.raise_for_status()
    assert replay.json()["replayed"] and replay.json()["state"]["revision"] == after["revision"]
    again = action(client, "apply_actor_pack", packId="finals-2026", migrateRoles=True).json()["state"]
    assert again["contestants"] == after["contestants"]
    assert again["audit"][0]["detail"]["changedCount"] == 0
    assert len(list(store.poster_directory.glob("*.webp"))) == 4
    assert state(client, "default")["contestants"] == []
    # A successful request remains replayable after a later rename or deployment.
    action(client, "upsert_contestant", contestant={"id": first["id"], "name": "已经改名"}).raise_for_status()
    pack[0].joinpath("manifest.json").unlink()
    revision = state(client)["revision"]
    replay = client.post("/api/admin/action", params={"show": SLUG}, json=payload)
    replay.raise_for_status()
    assert replay.json()["replayed"] and replay.json()["state"]["revision"] == revision


@pytest.mark.parametrize("problem", ["missing", "ambiguous"])
def test_pack_matching_failure_is_atomic_and_never_creates_actors(client, pack, problem):
    if problem == "missing":
        action(client, "upsert_contestant", contestant={"name": "张玮"}).raise_for_status()
    else:
        roster(client)
        action(client, "upsert_contestant", contestant={"name": "小心地滑"}).raise_for_status()
    before = state(client)
    preview = client.get("/api/admin/actor-packs/finals-2026", params={"show": SLUG}).json()
    assert not preview["ready"] and preview["issues"][0]["code"] == problem
    result = action(client, "apply_actor_pack", packId="finals-2026", migrateRoles=True)
    assert result.status_code == 409
    assert state(client)["contestants"] == before["contestants"] and state(client)["revision"] == before["revision"]
    assert not client.app.state.registry.poster_directory.exists()


def test_stale_revision_cannot_apply_a_pack(client, pack):
    roster(client)
    stale = state(client)["revision"]
    action(client, "settings", title="已被另一管理员改名").raise_for_status()
    response = client.post("/api/admin/action", params={"show": SLUG}, json={"action": "apply_actor_pack",
                          "packId": "finals-2026", "migrateRoles": True, "expectedRevision": stale, "requestId": str(uuid.uuid4())})
    assert response.status_code == 409 and response.json()["error"]["code"] == "revision_conflict"
    assert all(actor["role"] == "contestant" and not actor["eggVariants"] for actor in state(client)["contestants"])


@pytest.mark.parametrize("kind", ["traversal", "short_variants", "duplicate_alias", "wrong_show", "missing_file", "invalid_image"])
def test_invalid_bundled_pack_is_rejected_without_writes(client, pack, kind):
    roster(client)
    directory, value = pack
    if kind == "traversal":
        value["actors"][0]["poster"] = "../secret.png"
    elif kind == "short_variants":
        value["actors"][0]["eggVariants"] = ["level-0.png"]
    elif kind == "duplicate_alias":
        value["actors"][1]["aliases"].append("张玮")
    elif kind == "wrong_show":
        value["showSlug"] = "default"
    elif kind == "missing_file":
        value["actors"][0]["poster"] = "missing.png"
    else:
        (directory / "level-0.png").write_text("not an image")
    (directory / "manifest.json").write_text(json.dumps(value))
    before = state(client)
    assert client.get("/api/admin/actor-packs/finals-2026", params={"show": SLUG}).status_code == 422
    assert action(client, "apply_actor_pack", packId="finals-2026", migrateRoles=True).status_code == 422
    assert state(client)["contestants"] == before["contestants"] and not client.app.state.registry.poster_directory.exists()


def test_actor_art_fields_validate_persist_and_keep_missing_fields(client, pack):
    roster(client)
    action(client, "apply_actor_pack", packId="finals-2026", migrateRoles=True).raise_for_status()
    actor = state(client)["contestants"][0]
    url = actor["posterUrl"]
    renamed = action(client, "upsert_contestant", contestant={"id": actor["id"], "name": actor["name"], "portraitUrl": url})
    renamed.raise_for_status()
    assert renamed.json()["state"]["contestants"][0]["eggVariants"] == actor["eggVariants"]
    assert renamed.json()["state"]["contestants"][0]["portraitUrl"] == url
    for invalid in ([url], [url] * 5, [url, url, url, ""], [url, url, url, "https://bad.invalid/a.webp"], None):
        assert action(client, "upsert_contestant", contestant={"id": actor["id"], "name": actor["name"], "eggVariants": invalid}).status_code == 422
    assert action(client, "upsert_contestant", contestant={"id": actor["id"], "name": actor["name"], "portraitUrl": "/media/posters/" + "0" * 64 + ".webp"}).status_code == 422
    public = client.app.state.registry.get(SLUG)[1].store.state()["contestants"][0]
    assert public["votes"] is None and public["eggVariants"] == actor["eggVariants"] and public["portraitUrl"] == url
    empty = action(client, "upsert_contestant", contestant={"id": actor["id"], "name": actor["name"], "eggVariants": [], "portraitUrl": ""})
    empty.raise_for_status()
    assert empty.json()["state"]["contestants"][0]["eggVariants"] == []


def test_pack_survives_service_restart(config, pack):
    with TestClient(create_app(config)) as active:
        active.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        catalog = active.get("/api/admin/shows").json()
        active.post("/api/admin/shows", json={"action": "create", "slug": SLUG, "title": "决赛",
                    "expectedRevision": catalog["revision"], "requestId": str(uuid.uuid4())}).raise_for_status()
        roster(active)
        action(active, "apply_actor_pack", packId="finals-2026", migrateRoles=True).raise_for_status()
        before = state(active)["contestants"]
    with TestClient(create_app(config)) as active:
        active.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
        assert state(active)["contestants"] == before
        assert all(active.get(url).status_code == 200 for actor in before for url in actor["eggVariants"])


def test_import_cli_backups_are_complete_revision_bound_and_private(tmp_path):
    path = Path(__file__).parents[1] / "scripts" / "vote" / "import_actor_pack.py"
    spec = importlib.util.spec_from_file_location("import_actor_pack_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    preview = {"showSlug": SLUG, "packId": "finals-2026", "revision": 4}
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        archive.writestr("manifest.json", json.dumps({"slug": SLUG, "revision": 4}))
        for name in ("all-data.json", "actors.csv", "votes.csv"):
            archive.writestr(name, "{}")
    target = module.save_verified_backup(content.getvalue(), preview, tmp_path / "private")
    assert target.read_bytes() == content.getvalue() and stat.S_IMODE(target.stat().st_mode) == 0o600
    with pytest.raises(module.ImportFailed):
        module.save_verified_backup(content.getvalue(), {**preview, "revision": 5}, tmp_path / "bad-revision")
    assert not (tmp_path / "bad-revision").exists()
    with pytest.raises(module.ImportFailed):
        module.save_verified_backup(b"corrupt", preview, tmp_path / "bad-zip")
    with pytest.raises(module.ImportFailed):
        module.AdminAPI("http://vote.billfan.cn")
    with pytest.raises(module.ImportFailed):
        module.AdminAPI("https://name:secret@vote.billfan.cn")


def test_import_cli_defaults_to_preview_and_applies_only_after_real_backup(client, pack, tmp_path, monkeypatch, capsys):
    roster(client)
    path = Path(__file__).parents[1] / "scripts" / "vote" / "import_actor_pack.py"
    spec = importlib.util.spec_from_file_location("import_actor_pack_api_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    class TestAPI:
        def __init__(self, base_url):
            pass

        def request(self, path, payload=None, *, binary=False, method=None):
            response = client.request(method or ("POST" if payload is not None else "GET"), path, json=payload)
            response.raise_for_status()
            return response.content if binary else response.json()

    monkeypatch.setattr(module, "AdminAPI", TestAPI)
    monkeypatch.setenv("VOTE_ADMIN_PASSWORD", PASSWORD)
    assert module.main([]) == 0
    client.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
    assert all(actor["role"] == "contestant" for actor in state(client)["contestants"])
    directory = tmp_path / "private-backup"
    assert module.main(["--apply", "--migrate-roles", "--backup-dir", str(directory)]) == 0
    client.post("/api/admin/session", json={"password": PASSWORD}).raise_for_status()
    assert all(actor["role"] == "mentor" and len(actor["eggVariants"]) == 4 for actor in state(client)["contestants"])
    backups = list(directory.glob("*.zip"))
    assert len(backups) == 1 and PASSWORD not in capsys.readouterr().out
