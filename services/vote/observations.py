"""场次内的可观测记录；新入场按持久观众身份去重，不以 IP 判定真人。"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from typing import Any

from .core import compact, now_ms


SCHEMA = """
CREATE TABLE IF NOT EXISTS observation_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stage_windows (
 id TEXT PRIMARY KEY, contestant_id TEXT NOT NULL, contestant_name TEXT NOT NULL,
 started_at INTEGER NOT NULL, ended_at INTEGER, source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS stage_time ON stage_windows(started_at);
CREATE TABLE IF NOT EXISTS event_members (
 user_id TEXT PRIMARY KEY REFERENCES users(id), first_seen_at INTEGER NOT NULL,
 last_seen_at INTEGER NOT NULL, first_stage_id TEXT, identity_created_at INTEGER NOT NULL,
 entry_count INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL,
 first_network_hash TEXT NOT NULL DEFAULT '', first_user_agent TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS observations (
 id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, user_id TEXT,
 contestant_id TEXT, stage_id TEXT, created_at INTEGER NOT NULL,
 network_hash TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '',
 detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS observation_time ON observations(created_at,id);
CREATE INDEX IF NOT EXISTS observation_user ON observations(user_id,created_at);
CREATE INDEX IF NOT EXISTS observation_stage ON observations(stage_id,kind);
CREATE INDEX IF NOT EXISTS members_stage ON event_members(first_stage_id,source);
"""


def initialize(store, *, legacy: bool = False) -> None:
    store.db.executescript(SCHEMA)
    with store.transaction():
        found = store.db.execute("SELECT value FROM observation_meta WHERE key='started_at'").fetchone()
        if found:
            return
        stamp = now_ms()
        store.db.execute("INSERT INTO observation_meta VALUES ('started_at',?)", (str(stamp),))
        # Existing people are retained, but past arrival/stage times are unknown.
        if legacy:
            store.db.execute("INSERT OR IGNORE INTO event_members(user_id,first_seen_at,last_seen_at,identity_created_at,entry_count,source) SELECT id,created_at,last_seen_at,created_at,0,'legacy_unknown' FROM users")
        current = store.meta.get("current_id")
        if current and current in store.contestants:
            open_stage(store, current, store.contestants[current]["name"], "observation_started")


def current_stage(store):
    return store.db.execute("SELECT * FROM stage_windows WHERE ended_at IS NULL ORDER BY started_at DESC,rowid DESC LIMIT 1").fetchone()


def open_stage(store, contestant_id: str | None, name: str = "", source: str = "admin_select") -> None:
    current = current_stage(store)
    if current and current["contestant_id"] == contestant_id:
        return
    stamp = now_ms()
    store.db.execute("UPDATE stage_windows SET ended_at=? WHERE ended_at IS NULL", (stamp,))
    if contestant_id:
        store.db.execute("INSERT INTO stage_windows(id,contestant_id,contestant_name,started_at,source) VALUES (?,?,?,?,?)", ("w_" + secrets.token_urlsafe(10), contestant_id, name, stamp, source))


def record(store, kind: str, user_id: str | None = None, *, contestant_id: str | None = None, detail: dict[str, Any] | None = None, address: str = "", user_agent: str = "") -> None:
    stage = current_stage(store)
    network = hmac.new(store.config.secret_key.encode(), address.encode(), hashlib.sha256).hexdigest() if address else ""
    store.db.execute("INSERT INTO observations(kind,user_id,contestant_id,stage_id,created_at,network_hash,user_agent,detail) VALUES (?,?,?,?,?,?,?,?)", (kind, user_id, contestant_id, stage["id"] if stage else None, now_ms(), network, user_agent[:500], compact(detail or {})))
    if user_id:
        store.db.execute("UPDATE event_members SET last_seen_at=? WHERE user_id=?", (now_ms(), user_id))


def enter(store, user_id: str, *, address: str = "", user_agent: str = "", source: str = "session", restored: str = "") -> None:
    with store.transaction():
        stamp = now_ms()
        user = store.db.execute("SELECT created_at FROM users WHERE id=?", (user_id,)).fetchone()
        if user is None:
            return
        stage = current_stage(store)
        network = hmac.new(store.config.secret_key.encode(), address.encode(), hashlib.sha256).hexdigest() if address else ""
        old = store.db.execute("SELECT user_id FROM event_members WHERE user_id=?", (user_id,)).fetchone()
        if old:
            store.db.execute("UPDATE event_members SET last_seen_at=?,entry_count=entry_count+? WHERE user_id=?", (stamp, int(source == "session"), user_id))
        else:
            store.db.execute("INSERT INTO event_members(user_id,first_seen_at,last_seen_at,first_stage_id,identity_created_at,source,first_network_hash,first_user_agent) VALUES (?,?,?,?,?,?,?,?)", (user_id, stamp, stamp, stage["id"] if stage else None, user["created_at"], "observed", network, user_agent[:500]))
        record(store, "entry" if source == "session" else source, user_id, detail={"firstInShow": not bool(old), "source": source, "restored": restored}, address=address, user_agent=user_agent)


def summary(store) -> dict[str, Any]:
    total = store.db.execute("SELECT COUNT(*) FROM event_members").fetchone()[0]
    stage = current_stage(store)
    count = store.db.execute("SELECT COUNT(*) FROM event_members WHERE first_stage_id=? AND source='observed'", (stage["id"],)).fetchone()[0] if stage else 0
    return {"audienceCount": total, "currentStageNewAudience": count, "currentStageId": stage["id"] if stage else None}
