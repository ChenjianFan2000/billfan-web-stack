"""独立场次数据库、首页默认入口与管理员完整导出。"""
from __future__ import annotations

import csv
import io
import json
import re
import secrets
import zipfile
from collections import defaultdict
from dataclasses import replace
from pathlib import Path

from .core import DomainError, VoteStore, compact, now_ms
from . import observations as obs

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
RESERVED = {"admin", "api", "players", "assets", "shows", "s", "screen", "media"}


class ShowRegistry:
    def __init__(self, root: VoteStore, runtime_factory):
        self.root = root
        self.poster_directory = Path(root.config.db_path).resolve().parent / "posters"
        self.media_directory = Path(root.config.db_path).resolve().parent / "media"
        root.poster_directory = self.poster_directory
        root.media_directory = self.media_directory
        self.factory = runtime_factory
        root.show_slug = "default"
        self.runtimes = {"default": runtime_factory(root)}
        root.db.executescript("""
        CREATE TABLE IF NOT EXISTS show_registry (slug TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS show_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS show_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, admin_session TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL);
        """)
        with root.transaction():
            root.db.execute("INSERT OR IGNORE INTO show_registry VALUES ('default',?,?)", (root.meta["title"], now_ms()))
            root.db.execute("INSERT OR IGNORE INTO show_settings VALUES ('active','default')")
            root.db.execute("INSERT OR IGNORE INTO show_settings VALUES ('revision','0')")

    @property
    def active(self):
        return self.root.db.execute("SELECT value FROM show_settings WHERE key='active'").fetchone()[0]

    def get(self, slug: str | None):
        slug = slug or self.active
        if not self.root.db.execute("SELECT 1 FROM show_registry WHERE slug=?", (slug,)).fetchone():
            raise DomainError(404, "show_not_found", "场次不存在，请检查场次链接。")
        if slug not in self.runtimes:
            path = Path(self.root.config.db_path).resolve().parent / "shows" / (slug + ".sqlite3")
            config = replace(self.root.config, db_path=str(path))
            store = VoteStore(config)
            store.show_slug = slug
            store.poster_directory = self.poster_directory
            store.media_directory = self.media_directory
            # A dormant show's old messages must also honor a global nickname review.
            for row in store.db.execute("SELECT id FROM users").fetchall():
                self.ensure_user(store, row["id"])
            self.runtimes[slug] = self.factory(store)
        return slug, self.runtimes[slug]

    def ensure_user(self, store, user_id):
        if store is self.root:
            return
        identity = self.root.db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not identity:
            raise DomainError(401, "session_required", "观众身份已失效，请重新进入。")
        existing = store.db.execute("SELECT username,fingerprint,nickname_status,nickname_reason FROM users WHERE id=?", (user_id,)).fetchone()
        if existing and existing["username"] == identity["username"] and existing["fingerprint"] == identity["fingerprint"] and existing["nickname_status"] == identity["nickname_status"] and existing["nickname_reason"] == identity["nickname_reason"]:
            return
        with store.transaction():
            store.db.execute("INSERT OR IGNORE INTO users(id,created_at,last_seen_at,username,fingerprint,fingerprint_version) VALUES (?,?,?,?,?,?)", (user_id, identity["created_at"], now_ms(), identity["username"], identity["fingerprint"], identity["fingerprint_version"]))
            store.db.execute("UPDATE users SET username=?,nickname_status=?,nickname_reason=?,version=version+1 WHERE id=?", (identity["username"], identity["nickname_status"], identity["nickname_reason"], user_id))
            from .live import display_name
            store.db.execute("UPDATE messages SET username=? WHERE user_id=?", (display_name(identity), user_id))
            store.db.execute("UPDATE users SET fingerprint=?,fingerprint_version=? WHERE id=?", (identity["fingerprint"], identity["fingerprint_version"], user_id))
        store.user_cache.pop(user_id, None)
        for message in store.messages:
            if message["user_id"] == user_id:
                message["username"] = display_name(identity)
        store.invalidate()
        store.live.invalidate_names()

    def propagate_review(self, source, user_id):
        """The root identity is authoritative, so review survives lazily reopened shows."""
        row = source.db.execute("SELECT nickname_status,nickname_reason,username FROM users WHERE id=?", (user_id,)).fetchone()
        if source is not self.root:
            with self.root.transaction():
                self.root.db.execute("UPDATE users SET nickname_status=?,nickname_reason=?,version=version+1 WHERE id=?", (row["nickname_status"], row["nickname_reason"], user_id))
                from .live import display_name
                self.root.db.execute("UPDATE messages SET username=? WHERE user_id=?", (display_name(row), user_id))
            self.root.user_cache.pop(user_id, None)
            self.root.live.invalidate_names()
            self.root.reload()
        for runtime in self.runtimes.values():
            store = runtime.store
            if store is not self.root and store.db.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
                self.ensure_user(store, user_id)

    def catalog(self):
        rows = self.root.db.execute("SELECT * FROM show_registry ORDER BY created_at,slug").fetchall()
        result = []
        for row in rows:
            runtime = self.runtimes.get(row["slug"])
            result.append({"slug": row["slug"], "title": runtime.store.meta["title"] if runtime else row["title"], "createdAt": row["created_at"], "url": "/s/" + row["slug"]})
        return {"shows": result, "activeSlug": self.active, "revision": int(self.root.db.execute("SELECT value FROM show_settings WHERE key='revision'").fetchone()[0])}

    def manage(self, admin_session, payload):
        action = payload.get("action")
        if action not in {"create", "activate"} or set(payload) - {"action", "slug", "title", "expectedRevision", "requestId"}:
            raise DomainError(422, "invalid_input", "场次操作格式不正确。")
        slug = payload.get("slug")
        automatic = action == "create" and (slug is None or isinstance(slug, str) and not slug.strip())
        if isinstance(slug, str):
            slug = slug.strip()
        if not automatic and (not isinstance(slug, str) or not SLUG.fullmatch(slug) or slug in RESERVED):
            raise DomainError(422, "invalid_slug", "场次路径需为 1 至 48 位小写字母、数字或短横线。")
        title = self.root.clean_text(payload.get("title"), 80, "场次名称") if action == "create" else None
        normalized = {k: v for k, v in payload.items() if k != "requestId"}
        normalized["slug"] = "" if automatic else slug
        with self.root.transaction():
            prior = self.root._dedupe("show-admin", payload.get("requestId", ""), normalized)
            if prior is not None:
                return {**self.catalog(), "managedSlug": prior.get("slug", slug)}
            if payload.get("expectedRevision") != self.catalog()["revision"] or type(payload.get("expectedRevision")) is not int:
                raise DomainError(409, "show_revision_conflict", "另一位管理员已修改场次，请刷新后重试。")
            if automatic:
                for _ in range(20):
                    slug = "show-" + secrets.token_hex(4)
                    path = Path(self.root.config.db_path).resolve().parent / "shows" / (slug + ".sqlite3")
                    if not path.exists() and not self.root.db.execute("SELECT 1 FROM show_registry WHERE slug=?", (slug,)).fetchone():
                        break
                else:
                    raise DomainError(503, "slug_unavailable", "暂时无法生成场次路径，请重试。")
            exists = self.root.db.execute("SELECT 1 FROM show_registry WHERE slug=?", (slug,)).fetchone()
            if action == "create":
                if exists:
                    raise DomainError(409, "show_exists", "这个场次路径已被使用。")
                if self.root.db.execute("SELECT COUNT(*) FROM show_registry").fetchone()[0] >= 200:
                    raise DomainError(422, "show_limit", "最多支持 200 个场次。")
                # Initialize before registry commit; a failure never exposes an incomplete show.
                path = Path(self.root.config.db_path).resolve().parent / "shows" / (slug + ".sqlite3")
                if path.exists():
                    raise DomainError(409, "show_exists", "场次数据文件已存在，请使用其他路径。")
                store = VoteStore(replace(self.root.config, db_path=str(path), title=title))
                store.show_slug = slug
                store.poster_directory = self.poster_directory
                store.media_directory = self.media_directory
                self.runtimes[slug] = self.factory(store)
                self.root.db.execute("INSERT INTO show_registry VALUES (?,?,?)", (slug, title, now_ms()))
            elif not exists:
                raise DomainError(404, "show_not_found", "场次不存在。")
            else:
                self.root.db.execute("UPDATE show_settings SET value=? WHERE key='active'", (slug,))
            self.root.db.execute("UPDATE show_settings SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")
            self.root.db.execute("INSERT INTO show_audit(action,admin_session,detail,created_at) VALUES (?,?,?,?)", (action, admin_session, compact({"slug": slug, "title": title}), now_ms()))
            self.root._record_request("show-admin", payload["requestId"], normalized, {"ok": True, "slug": slug})
        return {**self.catalog(), "managedSlug": slug}

    def close(self):
        for runtime in self.runtimes.values():
            runtime.hub.shutdown()
            runtime.store.close()

    def export(self, slug):
        slug, runtime = self.get(slug)
        store = runtime.store
        store.live.checkpoint()
        with store.lock:
            store.db.execute("BEGIN")
            try:
                rows = lambda table: [dict(r) for r in store.db.execute("SELECT * FROM " + table)]
                stamp = now_ms()
                members = rows("event_members")
                users = rows("users")
                people = {u["id"]: u for u in users}
                audience = []
                for member in members:
                    user = people[member["user_id"]]
                    audience.append({**member, "username": user["username"], "banned_until": user["banned_until"], "fingerprint_hmac": user["fingerprint"], "fingerprint_version": user["fingerprint_version"]})
                data = {"actors": rows("contestants"), "audience": audience, "messages": rows("messages"), "votes": rows("votes"), "adjustments": rows("adjustments"), "audit": rows("audit"), "observations": rows("observations"), "stage_windows": rows("stage_windows")}
                data["raffle_rounds"] = rows("raffle_rounds")
                data["raffle_entries"] = rows("raffle_entries")
                data["live_settings"] = [{"settings": compact(store.live.config)}]
                data["nickname_reviews"] = [{"user_id": u["id"], "username": u["username"], "status": u["nickname_status"], "reason": u["nickname_reason"]} for u in users]
                data["show_audit"] = [dict(r) for r in self.root.db.execute("SELECT * FROM show_audit WHERE json_extract(detail,'$.slug')=?", (slug,))]
                started = int(store.db.execute("SELECT value FROM observation_meta WHERE key='started_at'").fetchone()[0])
                members_by_stage = defaultdict(list)
                events_by_stage = defaultdict(list)
                selected_by_actor = defaultdict(set)
                for member in audience:
                    if member["source"] == "observed":
                        members_by_stage[member["first_stage_id"]].append(member)
                for event in data["observations"]:
                    events_by_stage[event["stage_id"]].append(event)
                for vote in data["votes"]:
                    if vote["selected"]:
                        selected_by_actor[vote["contestant_id"]].add(vote["user_id"])
                stage_rows = []
                for stage in data["stage_windows"]:
                    new = members_by_stage[stage["id"]]
                    events = events_by_stage[stage["id"]]
                    voting = [o for o in events if o["kind"] == "vote"]
                    changed = [v for v in voting if json.loads(v["detail"]).get("changed")]
                    stage_rows.append({**stage, "as_of": stamp, "new_audience": len(new), "new_identity_audience": sum(p["identity_created_at"] >= stage["started_at"] for p in new), "unique_voters_during_stage": len({v["user_id"] for v in voting}), "vote_actions": len(voting), "cast_actions": sum(bool(json.loads(v["detail"]).get("selected")) for v in changed), "cancel_actions": sum(not json.loads(v["detail"]).get("selected") for v in changed), "new_audience_who_voted_for_actor": sum(p["user_id"] in selected_by_actor[stage["contestant_id"]] for p in new), "messages_during_stage": sum(o["kind"] == "message" for o in events)})
                data["stage_summary"] = stage_rows
                actor_summary = {}
                for stage in stage_rows:
                    group = actor_summary.setdefault(stage["contestant_id"], {"contestant_id": stage["contestant_id"], "name": stage["contestant_name"], "stage_appearances": 0, "new_audience": 0, "vote_actions": 0, "cast_actions": 0, "cancel_actions": 0})
                    group["stage_appearances"] += 1
                    for key in ("new_audience", "vote_actions", "cast_actions", "cancel_actions"):
                        group[key] += stage[key]
                data["actor_summary"] = list(actor_summary.values())
                member_by_id = {p["user_id"]: p for p in audience}
                stage_by_id = {p["id"]: p for p in data["stage_windows"]}
                timing = []
                for entry in data["observations"]:
                    if entry["kind"] not in {"vote", "vote_rejected"}:
                        continue
                    detail = json.loads(entry["detail"])
                    member = member_by_id.get(entry["user_id"], {})
                    stage = stage_by_id.get(entry["stage_id"], {})
                    timing.append({**entry, "selected": detail.get("selected"), "changed": detail.get("changed"), "error_code": detail.get("code", ""), "ms_since_first_entry": entry["created_at"] - member["first_seen_at"] if member.get("source") == "observed" else None, "ms_since_identity_created": entry["created_at"] - member["identity_created_at"] if member else None, "ms_since_stage_started": entry["created_at"] - stage["started_at"] if stage else None})
                data["vote_timing"] = timing
                minute = {}
                for entry in data["observations"]:
                    key = (entry["created_at"] // 60000 * 60000, entry["kind"], entry["contestant_id"] or "")
                    group = minute.setdefault(key, {"minute_utc_ms": key[0], "kind": key[1], "contestant_id": key[2], "actions": 0, "users": set()})
                    group["actions"] += 1
                    if entry["user_id"]: group["users"].add(entry["user_id"])
                data["minute_summary"] = [{k: v for k, v in r.items() if k != "users"} | {"unique_audience": len(r["users"])} for r in minute.values()]
                networks = {}
                for entry in data["observations"]:
                    key = entry["network_hash"]
                    if not key: continue
                    group = networks.setdefault(key, {"network_hmac": key, "users": set(), "vote_actions": 0, "first_seen": entry["created_at"], "last_seen": entry["created_at"]})
                    if entry["user_id"]: group["users"].add(entry["user_id"])
                    group["vote_actions"] += entry["kind"] == "vote"
                    group["last_seen"] = max(group["last_seen"], entry["created_at"])
                data["network_summary"] = [{k: v for k, v in r.items() if k != "users"} | {"unique_audience": len(r["users"])} for r in networks.values()]
                fingerprints = defaultdict(set)
                for person in audience:
                    if person["fingerprint_hmac"]:
                        fingerprints[person["fingerprint_hmac"]].add(person["user_id"])
                data["fingerprint_summary"] = [{"fingerprint_hmac": value, "unique_audience": len(people)} for value, people in fingerprints.items()]
                manifest = {"schemaVersion": 1, "slug": slug, "title": store.meta["title"], "exportedAt": stamp, "observationStartedAt": started, "currentId": store.meta["current_id"], "revision": store.meta["revision"], "counts": {k: len(v) for k, v in data.items()}, "notes": ["新入场按本场首次出现的持久观众身份去重，刷新不重复计算；不等于实名人数。", "stage_windows 为实际前台选手切换区间；同一演员再次上台会另建区间。", "升级之前的入场和投票过程不可回溯；legacy_unknown 观众不计入新入场，历史窗口可能不完整。", "网络为服务端 HMAC，浏览器信息可能伪造；共用 Wi-Fi 可有大量正常观众，统计仅供人工调查。", "votes 是当前选择，observations 含本次升级后投票/取消/拒绝、入场、昵称等时间线；弹幕含已删除内容，audit/调整包含后台记录。", "导出不含观众 token、恢复链接、管理员 Cookie、密码或签名密钥。", "所有时间为 UTC Unix 毫秒；CSV 文本公式前缀已转义，完整原值见 JSON。"]}
            finally:
                store.db.execute("ROLLBACK")
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            archive.writestr("all-data.json", json.dumps({"manifest": manifest, **data}, ensure_ascii=False, indent=2))
            for name, values in data.items():
                stream = io.StringIO(newline="")
                if values:
                    writer = csv.DictWriter(stream, fieldnames=list(values[0]))
                    writer.writeheader()
                    for row in values:
                        writer.writerow({k: "'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")) else v for k, v in row.items()})
                archive.writestr(name + ".csv", "\ufeff" + stream.getvalue())
        return output.getvalue()
