"""Explicit, audited import of a bundled actor pack into its existing show.

Loading or previewing a pack never alters the show. Applying a pack reuses existing
actor IDs; it never creates actors or rewrites votes, adjustments or stage state.
"""
from __future__ import annotations

import copy
import hashlib
import io
import json
import unicodedata
from pathlib import Path
from typing import Any

from PIL import Image, UnidentifiedImageError

from .core import DomainError
from .live import DEFAULT_EGG_THRESHOLDS, LEGACY_EGG_THRESHOLDS, POSTER_LIMIT, number, save_poster


PACKS = {
    "finals-2026": {
        "directory": Path(__file__).with_name("static") / "assets" / "finals-2026",
        "showSlug": "show-e13d592d",
    },
}


def normalized_name(value: str) -> str:
    return unicodedata.normalize("NFKC", value).strip().casefold()


def invalid(message: str) -> DomainError:
    return DomainError(422, "invalid_actor_pack", message)


def load_actor_pack(pack_id: Any) -> dict[str, Any]:
    """Validate the shipped manifest and all assets without writing media or a DB."""
    if not isinstance(pack_id, str) or pack_id not in PACKS:
        raise DomainError(404, "actor_pack_not_found", "这组演员海报不存在。")
    specification = PACKS[pack_id]
    directory = specification["directory"].resolve()
    try:
        raw = (directory / "manifest.json").read_bytes()
        if len(raw) > 65536:
            raise invalid("演员海报清单过大。")
        manifest = json.loads(raw)
    except (OSError, ValueError):
        raise invalid("演员海报清单尚未安装完整。") from None
    if not isinstance(manifest, dict) or type(manifest.get("schemaVersion")) is not int or manifest["schemaVersion"] != 1 or manifest.get("id") != pack_id or manifest.get("showSlug") != specification["showSlug"]:
        raise invalid("演员海报清单的版本、编号或目标场次不正确。")
    actors = manifest.get("actors")
    if not isinstance(actors, list) or not 1 <= len(actors) <= 200:
        raise invalid("演员海报清单需包含 1 至 200 位演员。")
    thresholds = manifest.get("defaultEggThresholds")
    if thresholds is not None and (not isinstance(thresholds, list) or not 1 <= len(thresholds) <= 8 or
            any(type(value) is not int or not 1 <= value <= 1000000 for value in thresholds) or
            thresholds != sorted(set(thresholds))):
        raise invalid("素材包鸡蛋梯度需为 1 至 8 个严格递增的正整数。")
    assets: dict[str, bytes] = {}
    digest = hashlib.sha256(raw)

    def asset(relative: Any) -> str:
        if not isinstance(relative, str) or not relative or "\\" in relative or "\0" in relative:
            raise invalid("海报文件路径不正确。")
        path = Path(relative)
        if path.is_absolute() or ".." in path.parts or path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
            raise invalid("海报文件必须位于当前素材包内。")
        target = (directory / path).resolve()
        if not target.is_relative_to(directory):
            raise invalid("海报文件必须位于当前素材包内。")
        if relative not in assets:
            try:
                if target.stat().st_size > POSTER_LIMIT:
                    raise invalid("素材包中每张图片需控制在 3 MB 以内。")
                content = target.read_bytes()
                with Image.open(io.BytesIO(content)) as picture:
                    if picture.format not in {"JPEG", "PNG", "WEBP"} or picture.width * picture.height > 24000000:
                        raise invalid("素材包图片格式或像素数不符合要求。")
                    picture.verify()
            except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError):
                raise invalid("素材包图片缺失或无法读取：" + relative) from None
            assets[relative] = content
            digest.update(relative.encode("utf-8"))
            digest.update(hashlib.sha256(content).digest())
        return relative

    used_names: set[str] = set()
    clean_actors = []
    for entry in actors:
        if not isinstance(entry, dict) or not isinstance(entry.get("name"), str) or not entry["name"].strip() or len(entry["name"]) > 60:
            raise invalid("演员名称不正确。")
        aliases = entry.get("aliases", [])
        if not isinstance(aliases, list) or any(not isinstance(alias, str) or not alias.strip() or len(alias) > 60 for alias in aliases):
            raise invalid("演员别名需为明确填写的姓名列表。")
        names = {normalized_name(name) for name in [entry["name"], *aliases]}
        if used_names & names:
            raise invalid("素材包中演员姓名或别名重复，无法安全匹配。")
        used_names.update(names)
        variants = entry.get("eggVariants")
        if not isinstance(variants, list) or len(variants) not in {4, 6}:
            raise invalid("每位演员需提供原有四张或完整六张鸡蛋状态图，按原貌至最高档依次排列。")
        face = entry.get("posterFace")
        if face is not None:
            if not isinstance(face, dict) or set(face) != {"x", "y", "scale"}:
                raise invalid("演员头像裁切信息不正确。")
            number(face["x"], 0, 100, "头像横坐标")
            number(face["y"], 0, 100, "头像纵坐标")
            number(face["scale"], 1, 8, "头像缩放")
        clean_actors.append({
            "name": entry["name"].strip(), "aliases": aliases,
            "poster": asset(entry.get("poster")), "portrait": asset(entry["portrait"]) if entry.get("portrait") else "",
            "eggVariants": [asset(path) for path in variants], "posterFace": face,
        })
    return {"id": pack_id, "showSlug": specification["showSlug"],
            "title": str(manifest.get("title", "决赛演员海报"))[:120],
            "digest": digest.hexdigest(), "actors": clean_actors, "assets": assets,
            "defaultEggThresholds": thresholds}


def match_actor_pack(store, pack: dict[str, Any]) -> dict[str, Any]:
    if getattr(store, "show_slug", "default") != pack["showSlug"]:
        raise DomainError(409, "actor_pack_show_mismatch", "这组海报仅适用于指定的决赛场次。", expectedShow=pack["showSlug"])
    actors, issues, seen_ids = [], [], set()
    current = list(store.contestants.values())
    for entry in pack["actors"]:
        names = {normalized_name(name) for name in [entry["name"], *entry["aliases"]]}
        matches = [row for row in current if normalized_name(row["name"]) in names]
        if len(matches) != 1:
            issues.append({"name": entry["name"], "code": "missing" if not matches else "ambiguous",
                           "message": "本场没有同名演员" if not matches else "同名演员不唯一"})
            continue
        row = matches[0]
        if row["id"] in seen_ids:
            issues.append({"name": entry["name"], "code": "duplicate", "message": "同一演员匹配到多张海报"})
            continue
        seen_ids.add(row["id"])
        actors.append({"id": row["id"], "name": row["name"], "posterName": entry["name"],
                       "currentRole": row["role"], "targetRole": "mentor", "roleChanges": row["role"] != "mentor",
                       "rawVotes": row["raw_votes"], "adjustmentTotal": row["adjustment_total"],
                       "variantCount": len(entry["eggVariants"])})
    before = list(store.live.config["eggThresholds"])
    # Upgrade only the established defaults when explicitly importing this new
    # six-image pack. Starting the service never changes saved thresholds.
    upgrade = (before == list(LEGACY_EGG_THRESHOLDS) and
               pack.get("defaultEggThresholds") == list(DEFAULT_EGG_THRESHOLDS) and
               all(len(entry["eggVariants"]) == 6 for entry in pack["actors"]))
    after = list(pack["defaultEggThresholds"]) if upgrade else before[:]
    return {"packId": pack["id"], "title": pack["title"], "showSlug": pack["showSlug"],
            "digest": pack["digest"], "revision": store.meta["revision"], "actors": actors,
            "actorCount": len(pack["actors"]), "matchedCount": len(actors), "ready": not issues,
            "eggThresholds": {"before": before, "after": after, "changed": upgrade},
            "needsRoleMigration": any(actor["roleChanges"] for actor in actors), "issues": issues}


def materialize_actor_pack(pack: dict[str, Any], directory: Path) -> dict[str, Any]:
    """Stage immutable hash media before entering the short DB transaction."""
    urls = {path: save_poster(directory, content)["url"] for path, content in pack["assets"].items()}
    result = {key: copy.deepcopy(value) for key, value in pack.items() if key != "assets"}
    for entry in result["actors"]:
        entry["posterUrl"] = urls[entry.pop("poster")]
        portrait = entry.pop("portrait")
        entry["portraitUrl"] = urls[portrait] if portrait else ""
        entry["eggVariants"] = [urls[path] for path in entry["eggVariants"]]
    return result


def apply_actor_pack(store, payload: dict[str, Any], pack: dict[str, Any] | None) -> dict[str, Any]:
    """Called inside VoteStore's revision-checked, audited admin transaction."""
    if type(payload.get("migrateRoles", False)) is not bool:
        raise DomainError(422, "invalid_input", "migrateRoles 必须是布尔值。")
    if not pack or pack["id"] != payload.get("packId"):
        raise invalid("请通过管理员导入接口加载完整素材包。")
    preview = match_actor_pack(store, pack)
    if not preview["ready"]:
        raise DomainError(409, "actor_pack_match_failed", "海报与本场演员未能逐一匹配，未修改任何演员。", issues=preview["issues"])
    if preview["needsRoleMigration"] and payload.get("migrateRoles") is not True:
        raise DomainError(409, "role_migration_required", "请明确确认将本包演员转为导师，原有票数和历史记录会完整保留。")
    updates = []
    for entry, matched in zip(pack["actors"], preview["actors"]):
        row = store.contestants[matched["id"]]
        old = {"role": row["role"], "posterUrl": row["poster_url"], "posterFace": json.loads(row["poster_face"]),
               "portraitUrl": row["portrait_url"], "eggVariants": json.loads(row["egg_variants"])}
        new = {"role": "mentor", "posterUrl": entry["posterUrl"],
               "posterFace": entry["posterFace"] if entry["posterFace"] is not None else old["posterFace"],
               "portraitUrl": entry["portraitUrl"], "eggVariants": entry["eggVariants"]}
        if old != new:
            store._upsert_contestant({"id": row["id"], "name": row["name"], "group": row["group_name"],
                                      "order": row["sort_order"], **new}, migrate_role=True)
            if old["role"] != "mentor":
                # Reject in-flight votes authored under the previous role's rules.
                store.db.execute("UPDATE contestants SET epoch=epoch+1 WHERE id=?", (row["id"],))
        updates.append({"id": row["id"], "name": row["name"], "changed": old != new,
                        "before": old, "after": new, "rawVotesPreserved": row["raw_votes"],
                        "adjustmentTotalPreserved": row["adjustment_total"]})
    thresholds = preview["eggThresholds"]
    if thresholds["changed"]:
        config = copy.deepcopy(store.live.config)
        config["eggThresholds"] = thresholds["after"]
        store.live.save_config(config)
    return {"packId": pack["id"], "showSlug": pack["showSlug"], "digest": pack["digest"],
            "migrateRoles": payload.get("migrateRoles", False), "actors": updates,
            "eggThresholds": thresholds,
            "matchedCount": len(updates), "changedCount": sum(item["changed"] for item in updates)}
