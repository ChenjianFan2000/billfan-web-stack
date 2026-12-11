"""现场模式、节流抽奖与媒体时钟；动画与运动传感器数据留在客户端。"""
from __future__ import annotations

import copy
import hashlib
import io
import json
import math
import re
import secrets
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError

from .core import DomainError, compact, now_ms
from .media import stage_sources

MODES = {"vote", "standby", "opening", "mentor_result", "raffle", "awards", "finale"}
ACTIONS = {
    "live_mode": {"mode", "contestantId"},
    "live_settings": {"eggThresholds"},
    "raffle_prize": {"prize"},
    "raffle_delete_prize": {"prizeId"},
    "raffle_start": {"prizeId"},
    "raffle_select": {"userIds"},
    "raffle_finish": {"userIds"},
    "award_save": {"award"},
    "award_delete": {"awardId"},
    "award_reorder": {"awardIds"},
    "award_select": {"awardId"},
    "award_next": set(),
    "award_standby": set(),
    "finale_settings": {"settings"},
    "finale_transport": {"command", "position"},
    "audio_transport": {"command", "volume"},
    "nickname_review": {"userId", "decision", "reason"},
}
POSTER_LIMIT = 3 * 1024 * 1024
PROGRESS_INTERVAL_MS = 700
PROGRESS_PER_SECOND = 6
PROGRESS_BURST = 6
ACTIVE_MS = 25000
MAX_RACERS = 5000
MAX_AWARDS = 100
MAX_AWARD_WINNERS = 50

SCHEMA = """
CREATE TABLE IF NOT EXISTS raffle_rounds (
 id TEXT PRIMARY KEY, prize_id TEXT NOT NULL, prize TEXT NOT NULL,
 started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
 status TEXT NOT NULL, selected_ids TEXT NOT NULL DEFAULT '[]',
 winners TEXT NOT NULL DEFAULT '[]', finished_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS raffle_entries (
 round_id TEXT NOT NULL REFERENCES raffle_rounds(id), user_id TEXT NOT NULL REFERENCES users(id),
 joined_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 progress INTEGER NOT NULL DEFAULT 0, sequence INTEGER NOT NULL DEFAULT 0,
 claimed INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(round_id,user_id)
);
"""


def valid_nickname(value: str) -> bool:
    parts = value.split("的")
    return len(parts) >= 2 and bool(parts[0].strip()) and bool("的".join(parts[1:]).strip())


def display_name(row: Any) -> str:
    if row["nickname_status"] == "rejected":
        return "待改名的观众"
    return row["username"] or "现场的观众"


DEFAULT_EGG_THRESHOLDS = (10, 30, 60, 80, 100)
LEGACY_EGG_THRESHOLDS = (10, 30, 60)


def defaults() -> dict[str, Any]:
    return {
        "mode": "vote", "resultContestantId": None, "eggThresholds": list(DEFAULT_EGG_THRESHOLDS),
        "prizes": [], "roundId": None,
        "awards": {"items": [], "currentId": None},
        "opening": {"asset": "/media/opening.mp4", "loop": True},
        "audio": {"asset": "/media/opening.mp3", "playing": False,
                   "requestedPlaying": False, "volume": 0.8, "position": 0,
                   "startedAt": 0, "revision": 0, "fadeUntil": 0,
                   "sourceId": "", "screenSeenAt": 0},
        "finale": {"asset": "/media/ending.mp4", "bpm": 140.95, "rhythm": "straight", "hue": 225, "saturation": 78,
                   "density": 70, "speed": 1, "auto": True, "offsetMs": 0,
                   "playing": False, "requestedPlaying": False, "position": 0,
                   "startedAt": 0, "revision": 0, "clockSource": "server", "screenSeenAt": 0},
    }


def migrate(store) -> None:
    """Only additive migrations; existing vote and identity rows are untouched."""
    with store.transaction():
        fields = {
            "users": {"nickname_status": "TEXT NOT NULL DEFAULT 'unset'", "nickname_reason": "TEXT NOT NULL DEFAULT ''"},
            "contestants": {"role": "TEXT NOT NULL DEFAULT 'contestant'", "poster_url": "TEXT NOT NULL DEFAULT ''", "poster_face": "TEXT NOT NULL DEFAULT '{\"x\":50,\"y\":28,\"scale\":1.5}'", "portrait_url": "TEXT NOT NULL DEFAULT ''", "egg_variants": "TEXT NOT NULL DEFAULT '[]'"},
        }
        for table, additions in fields.items():
            columns = {row["name"] for row in store.db.execute(f"PRAGMA table_info({table})")}
            for column, specification in additions.items():
                if column not in columns:
                    store.db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {specification}")
                    if table == "users" and column == "nickname_status":
                        for row in store.db.execute("SELECT id,username FROM users WHERE username!=''").fetchall():
                            status = "active" if valid_nickname(row["username"]) else "legacy"
                            store.db.execute("UPDATE users SET nickname_status=? WHERE id=?", (status, row["id"]))
        store.db.execute("INSERT OR IGNORE INTO meta(key,value) VALUES ('live',?)", (compact(defaults()),))
    store.db.executescript(SCHEMA)


def number(value: Any, minimum: float, maximum: float, label: str) -> float:
    # Check bounds before float conversion: an arbitrarily large JSON integer is
    # invalid input, not an OverflowError from math.isfinite(int).
    if type(value) not in (int, float) or not minimum <= value <= maximum or not math.isfinite(value):
        raise DomainError(422, "invalid_input", f"{label}需在 {minimum} 至 {maximum} 之间。")
    return value


class LiveState:
    def __init__(self, store):
        self.store = store
        self.entries: dict[str, dict[str, Any]] = {}
        self.dirty: set[str] = set()
        self.last_flush = now_ms()
        self.clock_dirty = False
        self.audio_dirty = False
        self.clock_source_id = ""
        self.clock_lease_at = 0
        self._names_cache = None
        self._names_at = 0
        self._peers_cache = []
        self._peers_at = 0
        self.reload()

    def reload(self):
        saved = self.store.meta.get("live", {})
        base = defaults()
        base.update(saved)
        base["opening"] = {**defaults()["opening"], **saved.get("opening", {})}
        base["awards"] = {**defaults()["awards"], **saved.get("awards", {})}
        base["audio"] = {**defaults()["audio"], **saved.get("audio", {})}
        base["finale"] = {**defaults()["finale"], **saved.get("finale", {})}
        self.config = copy.deepcopy(base)
        rid = self.config.get("roundId")
        old_id = self.round["id"] if getattr(self, "round", None) else None
        row = self.store.db.execute("SELECT * FROM raffle_rounds WHERE id=?", (rid,)).fetchone() if rid else None
        self.round = dict(row) if row else None
        if rid != old_id:
            self.entries = {}
            self.dirty.clear()
            self._peers_at = 0
            if self.round:
                self.entries = {r["user_id"]: dict(r) for r in self.store.db.execute("SELECT * FROM raffle_entries WHERE round_id=?", (rid,))}
        # A normal admin action must not rewind the media reports received since the last checkpoint.
        if not hasattr(self, "finale") or self.finale["revision"] != self.config["finale"]["revision"]:
            self.finale = copy.deepcopy(self.config["finale"])
            self.clock_dirty = False
        if not hasattr(self, "audio") or self.audio["revision"] != self.config["audio"]["revision"]:
            self.audio = copy.deepcopy(self.config["audio"])
            self.audio_dirty = False

    def save_config(self, value):
        self.store._set_meta("live", value)

    def envelope(self):
        return {"revision": self.store.meta["revision"], "streamId": self.store.stream_id, "serverTime": now_ms()}

    def finale_view(self):
        result = dict(self.finale)
        result["asset"] = self.stage_sources()["finale"]
        stamp = now_ms()
        if result["clockSource"] == "screen" and stamp - result["screenSeenAt"] > 8000:
            # Never keep phones racing ahead of a stalled/disconnected projection.
            if result["playing"]:
                result["position"] += min(8, max(0, (stamp - result["startedAt"]) / 1000))
            result["playing"] = False
            result["startedAt"] = stamp
            result["clockStale"] = True
        else:
            result["clockStale"] = False
        return result

    def audio_view(self):
        result = dict(self.audio)
        result["asset"] = self.stage_sources()["audio"]
        stamp = now_ms()
        if result.get("playing") and result.get("startedAt"):
            result["position"] = min(14400, max(0, result.get("position", 0) + (stamp - result["startedAt"]) / 1000))
        if result.get("fadeUntil") and stamp >= result["fadeUntil"]:
            result["playing"] = False
            result["requestedPlaying"] = False
            result["fadeUntil"] = 0
        result["volume"] = min(1, max(0, float(result.get("volume", 0.8))))
        return result

    def invalidate_names(self):
        self._names_cache = None
        self._peers_at = 0

    def names(self):
        stamp = now_ms()
        if self._names_cache is None or stamp - self._names_at >= 1000:
            self._names_cache = {row["id"]: display_name(row) for row in self.store.db.execute("SELECT id,username,nickname_status FROM users")}
            self._names_at = stamp
        return self._names_cache

    def own(self, user_id):
        row = self.entries.get(user_id)
        return {"roundId": self.round["id"] if self.round else None, "joined": bool(row),
                "progress": row["progress"] if row else 0, "sequence": row["sequence"] if row else 0}

    def raffle_view(self, admin=False):
        if not self.round:
            return None
        names = self.names()
        stamp = now_ms()
        if stamp - self._peers_at >= 900:
            ranked = sorted(self.entries.values(), key=lambda row: (-row["progress"], row["joined_at"], row["user_id"]))
            # Keep leaders and evenly spaced runners; serialization stays O(12), not O(audience).
            indexes = set(range(min(4, len(ranked))))
            if len(ranked) > 4:
                indexes.update(round(i * (len(ranked) - 1) / 7) for i in range(8))
            self._peers_cache = [{"id": ranked[i]["user_id"], "username": names.get(ranked[i]["user_id"], "现场的观众"),
                                "progress": ranked[i]["progress"]} for i in sorted(indexes)][:12]
            self._peers_at = stamp
        winners = [{**winner, "username": names.get(winner["id"], winner["username"])} for winner in json.loads(self.round["winners"])]
        result = {"id": self.round["id"], "roundId": self.round["id"], "prizeId": self.round["prize_id"],
                  "prize": json.loads(self.round["prize"]), "status": self.round["status"],
                  "startedAt": self.round["started_at"], "endsAt": self.round["ends_at"],
                  "participants": len(self.entries), "peers": self._peers_cache, "winners": winners,
                  "finishedAt": self.round["finished_at"]}
        if admin:
            result["selectedUserIds"] = json.loads(self.round["selected_ids"])
        return result

    def stage_sources(self):
        directory = getattr(self.store, "media_directory", Path(self.store.config.db_path).resolve().parent / "media")
        return stage_sources(directory)

    def awards_view(self, admin=False):
        """Only the award on stage is public; future winners stay in the admin view."""
        awards = self.config["awards"]
        on_stage = self.config["mode"] == "awards"
        current_id = awards["currentId"] if on_stage or admin else None
        current = next((item for item in awards["items"] if item["id"] == current_id), None) if on_stage else None
        result = {"currentId": current_id, "currentAward": None}
        if current:
            winners = []
            for identifier in current["contestantIds"]:
                row = self.store.contestants.get(identifier)
                if row is None:
                    continue
                winners.append({
                    "id": row["id"], "name": row["name"], "group": row["group_name"],
                    "role": row.get("role", "contestant"), "posterUrl": row.get("poster_url", ""),
                    "portraitUrl": row.get("portrait_url", ""),
                    "posterFace": json.loads(row.get("poster_face", '{"x":50,"y":28,"scale":1.5}')),
                    "votes": max(0, row["raw_votes"] + row["adjustment_total"]) if current["showVotes"] else None,
                })
            result["currentAward"] = {"id": current["id"], "name": current["name"],
                                      "showVotes": current["showVotes"], "winners": winners}
        if admin:
            result["items"] = copy.deepcopy(awards["items"])
        return result

    def view(self, admin=False):
        return {"mode": self.config["mode"], "resultContestantId": self.config["resultContestantId"],
                "eggThresholds": self.config["eggThresholds"], "prizes": self.config["prizes"],
                "awards": self.awards_view(admin),
                "raffle": self.raffle_view(admin), "opening": {**self.config["opening"], "asset": self.stage_sources()["opening"]},
                "audio": self.audio_view(), "finale": self.finale_view()}

    def progress_event(self):
        result = self.raffle_view()
        return {**self.envelope(), **({key: result[key] for key in ("roundId", "participants", "peers", "status", "endsAt")} if result else {"roundId": None})}

    def players(self):
        names = self.names()
        stamp = now_ms()
        players = [{"id": row["user_id"], "username": names.get(row["user_id"], "现场的观众"),
                    "progress": row["progress"], "active": stamp - row["updated_at"] <= ACTIVE_MS,
                    "lastSeenAt": row["updated_at"]} for row in self.entries.values()]
        players.sort(key=lambda row: (-row["progress"], self.entries[row["id"]]["joined_at"], row["id"]))
        return {**self.envelope(), "roundId": self.round["id"] if self.round else None,
                "activePlayers": players, "selectedUserIds": json.loads(self.round["selected_ids"]) if self.round else []}

    def require_round(self, round_id):
        if not self.round or self.round["id"] != round_id:
            raise DomainError(409, "raffle_round_changed", "抽奖轮次已切换，请同步后参与。")
        if self.config["mode"] != "raffle" or self.round["status"] != "running" or now_ms() >= self.round["ends_at"]:
            raise DomainError(409, "raffle_closed", "本轮已结束，请等待揭晓。")

    def join(self, user_id, round_id):
        self.require_round(round_id)
        if self.store.me(user_id)["needsNickname"]:
            raise DomainError(409, "nickname_required", "请先设置“xxx的xxx”格式的昵称再参加抽奖。")
        if user_id not in self.entries:
            if len(self.entries) >= MAX_RACERS:
                raise DomainError(409, "raffle_capacity", "本轮参与人数已达上限。")
            stamp = now_ms()
            row = {"round_id": round_id, "user_id": user_id, "joined_at": stamp, "updated_at": stamp,
                   "progress": 0, "sequence": 0, "claimed": 0}
            with self.store.transaction():
                self.store.db.execute("INSERT INTO raffle_entries(round_id,user_id,joined_at,updated_at) VALUES (?,?,?,?)", (round_id, user_id, stamp, stamp))
            self.entries[user_id] = row
        return {"raffle": self.raffle_view(), "me": self.own(user_id), **self.envelope()}

    def progress(self, user_id, payload):
        self.require_round(payload["roundId"])
        row = self.entries.get(user_id)
        if row is None:
            raise DomainError(409, "raffle_join_required", "请先加入本轮抽奖。")
        sequence, claimed = payload["sequence"], payload["progress"]
        if sequence < row["sequence"]:
            return {"me": self.own(user_id), "endsAt": self.round["ends_at"], **self.envelope()}
        if sequence == row["sequence"]:
            if claimed != row["claimed"]:
                raise DomainError(409, "raffle_sequence_conflict", "同一进度编号不能携带不同进度。")
            return {"me": self.own(user_id), "endsAt": self.round["ends_at"], **self.envelope()}
        self.store.limits.check("raffle", user_id, PROGRESS_INTERVAL_MS)
        stamp = now_ms()
        allowance = PROGRESS_BURST + int(max(0, stamp - row["joined_at"]) / 1000 * PROGRESS_PER_SECOND)
        progress = max(row["progress"], min(claimed, allowance))
        row.update(sequence=sequence, claimed=claimed, progress=progress, updated_at=stamp)
        self.dirty.add(user_id)
        self.store.limits.mark("raffle", user_id)
        return {"me": self.own(user_id), "endsAt": self.round["ends_at"], **self.envelope()}

    def flush_entries(self):
        # Called inside a single transaction by periodic checkpoint or final draw.
        if self.dirty:
            self.store.db.executemany("UPDATE raffle_entries SET updated_at=?,progress=?,sequence=?,claimed=? WHERE round_id=? AND user_id=?",
                [(self.entries[uid]["updated_at"], self.entries[uid]["progress"], self.entries[uid]["sequence"], self.entries[uid]["claimed"], self.entries[uid]["round_id"], uid) for uid in self.dirty])

    def checkpoint(self):
        if not self.dirty and not self.clock_dirty and not self.audio_dirty:
            return
        config = copy.deepcopy(self.config)
        if self.clock_dirty:
            config["finale"] = dict(self.finale)
        if self.audio_dirty:
            config["audio"] = dict(self.audio)
        with self.store.transaction():
            self.flush_entries()
            if self.clock_dirty or self.audio_dirty:
                self.save_config(config)
        self.dirty.clear()
        if self.clock_dirty or self.audio_dirty:
            self.config = config
            self.store.meta["live"] = copy.deepcopy(config)
        self.clock_dirty = False
        self.audio_dirty = False
        self.last_flush = now_ms()

    @staticmethod
    def weight(progress, bands):
        value = bands[0]["weight"]
        for band in bands:
            if progress >= band["minProgress"]:
                value = band["weight"]
        return value

    @classmethod
    def rank_candidates(cls, rows, prize):
        """Return a draw order, keeping equal progress equally likely below 100%."""
        ranked = sorted(rows, key=lambda row: (-row["progress"], row["joined_at"], row["user_id"]))
        bias = prize.get("rankingBias")
        if bias == 100:
            # At the right endpoint no randomness is involved. Joining time breaks
            # progress ties; the identity is a stable fallback within one millisecond.
            return ranked
        strength = 4 * bias / (100 - bias) if bias is not None else None
        first_rank, ranks = {}, []
        for index, row in enumerate(ranked):
            first_rank.setdefault(row["progress"], index)
            # Compare exponential-race priorities in log space. This remains finite
            # even immediately below 100%, where materializing weights would overflow.
            uniform = (secrets.randbits(53) + 1) / (2 ** 53 + 1)
            priority = math.log(-math.log(uniform))
            if strength is None:
                # Already-saved prizes/rounds retain their original probability bands.
                priority -= math.log(cls.weight(row["progress"], prize["weights"]))
            else:
                percentile = first_rank[row["progress"]] / max(1, len(ranked) - 1)
                priority += strength * percentile
            ranks.append((priority, index, row))
        ranks.sort(key=lambda item: (item[0], item[1]))
        return [item[2] for item in ranks]

    def finish_in_transaction(self, actor):
        if not self.round or self.round["status"] != "running":
            raise DomainError(409, "raffle_closed", "没有正在进行的抽奖。")
        prize = json.loads(self.round["prize"])
        # A manual finish can save the selection in this same transaction. Read the
        # transaction's row rather than the pre-action in-memory snapshot.
        selected = json.loads(self.store.db.execute("SELECT selected_ids FROM raffle_rounds WHERE id=?", (self.round["id"],)).fetchone()[0])
        available = list(self.entries.values())
        selected_rows = [self.entries[uid] for uid in selected if uid in self.entries]
        selected_ids = {row["user_id"] for row in selected_rows}
        candidates = [row for row in available if row["user_id"] not in selected_ids]
        chosen = (selected_rows + self.rank_candidates(candidates, prize))[:prize["winnerCount"]]
        names = self.names()
        winners = [{"id": row["user_id"], "username": names.get(row["user_id"], "现场的观众"),
                    "progress": row["progress"], "rank": index + 1} for index, row in enumerate(chosen)]
        self.flush_entries()
        stamp = now_ms()
        self.store.db.execute("UPDATE raffle_rounds SET status='finished',winners=?,finished_at=? WHERE id=?", (compact(winners), stamp, self.round["id"]))
        self.store.db.execute("INSERT INTO audit(action,admin_session,detail,created_at) VALUES ('raffle_draw',?,?,?)",
            (actor, compact({"roundId": self.round["id"], "prizeId": prize["id"], "participants": len(available),
                             "rankingBias": prize.get("rankingBias"), "selectedUserIds": selected, "winners": winners}), stamp))

    def tick(self):
        """Returns True exactly when the server deadline has finalized a round."""
        if self.round and self.round["status"] == "running" and now_ms() >= self.round["ends_at"]:
            with self.store.transaction():
                self.finish_in_transaction("server-deadline")
                self.store._set_meta("revision", self.store.meta["revision"] + 1)
            self.dirty.clear()
            self.store.reload()
            return True
        if now_ms() - self.last_flush >= 3000:
            self.checkpoint()
        return False

    def paused_finale(self):
        finale = self.finale_view()
        if finale["playing"]:
            finale["position"] += max(0, (now_ms() - finale["startedAt"]) / 1000)
        finale.update(playing=False, requestedPlaying=False, startedAt=now_ms(), revision=finale["revision"] + 1, clockSource="server", screenSeenAt=0)
        return finale

    def select_in_transaction(self, identifiers):
        if not self.round or self.round["status"] != "running" or now_ms() >= self.round["ends_at"]:
            raise DomainError(409, "raffle_closed", "只能在抽奖过程中选择获奖者。")
        maximum = json.loads(self.round["prize"])["winnerCount"]
        if not isinstance(identifiers, list) or any(not isinstance(uid, str) for uid in identifiers) or len(identifiers) > maximum or len(set(identifiers)) != len(identifiers):
            raise DomainError(422, "invalid_input", "指定获奖者不能重复或超过本轮获奖人数。")
        existing_selected = set(json.loads(self.round["selected_ids"]))
        for uid in identifiers:
            if uid not in self.entries or (uid not in existing_selected and now_ms() - self.entries[uid]["updated_at"] > ACTIVE_MS):
                raise DomainError(409, "raffle_inactive", "新增指定获奖者须为本轮活跃观众，请刷新名单。")
        self.store.db.execute("UPDATE raffle_rounds SET selected_ids=? WHERE id=?", (compact(identifiers), self.round["id"]))

    @staticmethod
    def require_award(config, identifier):
        if not isinstance(identifier, str) or not identifier:
            raise DomainError(422, "invalid_input", "颁奖奖种编号格式不正确。")
        item = next((item for item in config["awards"]["items"] if item["id"] == identifier), None)
        if item is None:
            raise DomainError(404, "award_not_found", "这个颁奖奖种不存在。")
        return item

    def enter_awards(self, config, identifier):
        if self.round and self.round["status"] == "running":
            raise DomainError(409, "raffle_running", "请先结束本轮抽奖再切换模式。")
        if identifier is not None:
            item = self.require_award(config, identifier)
            if not item["contestantIds"]:
                raise DomainError(409, "award_incomplete", "请先为这个奖种选择获奖演员。")
            for contestant_id in item["contestantIds"]:
                self.store._require_contestant(contestant_id)
        config["awards"]["currentId"] = identifier
        config["mode"] = "awards"
        config["finale"] = self.paused_finale()

    def action(self, action, payload, effects):
        """Validate and write in the caller's admin transaction; reload only after commit."""
        config = copy.deepcopy(self.config)
        if action == "live_mode":
            mode = payload.get("mode")
            if not isinstance(mode, str) or mode not in MODES:
                raise DomainError(422, "invalid_input", "现场模式不正确。")
            if self.round and self.round["status"] == "running" and mode != "raffle":
                raise DomainError(409, "raffle_running", "请先结束本轮抽奖再切换模式。")
            if mode == "raffle" and not self.round:
                raise DomainError(409, "raffle_required", "请先选择奖种并开始抽奖。")
            if mode == "mentor_result":
                row = self.store._require_contestant(payload.get("contestantId"))
                if row["role"] != "mentor" or not row["published"] or row["voting"] != "locked":
                    raise DomainError(409, "mentor_result_unavailable", "请先锁定导师投票并公布鸡蛋数。")
                config["resultContestantId"] = row["id"]
            if mode != "finale":
                config["finale"] = self.paused_finale()
            if mode == "awards":
                config["awards"]["currentId"] = None
            config["mode"] = mode
        elif action == "live_settings":
            thresholds = payload.get("eggThresholds")
            if not isinstance(thresholds, list) or not 1 <= len(thresholds) <= 8:
                raise DomainError(422, "invalid_input", "请设置 1 至 8 个鸡蛋数量梯度。")
            for value in thresholds:
                self.store.require_int(value, 1, 1000000, "鸡蛋数量梯度")
            if thresholds != sorted(set(thresholds)):
                raise DomainError(422, "invalid_input", "鸡蛋数量梯度必须严格递增。")
            config["eggThresholds"] = thresholds
        elif action == "raffle_prize":
            value = payload.get("prize")
            if not isinstance(value, dict) or set(value) - {"id", "name", "description", "duration", "winnerCount", "weights", "rankingBias"}:
                raise DomainError(422, "invalid_input", "奖种信息格式不正确。")
            identifier = value.get("id")
            if identifier is not None and (not isinstance(identifier, str) or not identifier):
                raise DomainError(422, "invalid_input", "奖种编号格式不正确。")
            if identifier and not any(p["id"] == identifier for p in config["prizes"]):
                raise DomainError(404, "prize_not_found", "这个奖种不存在。")
            if identifier and self.round and self.round["status"] == "running" and identifier == self.round["prize_id"]:
                raise DomainError(409, "prize_in_use", "正在进行的奖种不可修改。")
            if not identifier and len(config["prizes"]) >= 100:
                raise DomainError(422, "prize_limit", "最多可设置 100 个奖种。")
            # A legacy client may still submit weights. Keep that format unchanged;
            # new editors submit one continuous rankingBias instead of approximating
            # old bands (which have no equivalent rank-bias percentage).
            bias = number(value["rankingBias"], 0, 100, "排名倾向") if "rankingBias" in value else None
            if bias is None and "weights" not in value:
                bias = 50
            bands = value.get("weights", [{"minProgress": 0, "weight": 1}])
            if not isinstance(bands, list) or not 1 <= len(bands) <= 12:
                raise DomainError(422, "invalid_input", "请设置 1 至 12 个概率梯度。")
            previous_min, previous_weight = -1, 0
            for band in bands:
                if not isinstance(band, dict) or set(band) != {"minProgress", "weight"}:
                    raise DomainError(422, "invalid_input", "概率梯度格式不正确。")
                threshold = self.store.require_int(band["minProgress"], 0, 100000, "进度阈值")
                weight = number(band["weight"], 0.01, 10000, "抽奖权重")
                if threshold <= previous_min or weight < previous_weight:
                    raise DomainError(422, "invalid_input", "进度阈值须递增，权重不能随进度降低。")
                previous_min, previous_weight = threshold, weight
            if bands[0]["minProgress"] != 0:
                raise DomainError(422, "invalid_input", "第一档进度必须为 0。")
            prize = {"id": identifier or "p_" + secrets.token_urlsafe(8), "name": self.store.clean_text(value.get("name"), 60, "奖种名称"),
                     "description": self.store.clean_text(value.get("description", ""), 200, "奖品说明", allow_empty=True),
                     "duration": self.store.require_int(value.get("duration", 30), 10, 600, "游玩时长"),
                     "winnerCount": self.store.require_int(value.get("winnerCount", 1), 1, 50, "获奖人数"), "weights": bands}
            if bias is not None:
                prize["rankingBias"] = bias
            config["prizes"] = [prize if p["id"] == identifier else p for p in config["prizes"]] if identifier else config["prizes"] + [prize]
            effects["prizeId"] = prize["id"]
        elif action == "raffle_delete_prize":
            identifier = payload.get("prizeId")
            if not isinstance(identifier, str) or not any(p["id"] == identifier for p in config["prizes"]):
                raise DomainError(404, "prize_not_found", "这个奖种不存在。")
            if self.round and self.round["status"] == "running" and self.round["prize_id"] == identifier:
                raise DomainError(409, "prize_in_use", "正在进行的奖种不可删除。")
            config["prizes"] = [p for p in config["prizes"] if p["id"] != identifier]
        elif action == "raffle_start":
            if self.round and self.round["status"] == "running":
                raise DomainError(409, "raffle_running", "请先结束当前轮次。")
            prize = next((p for p in config["prizes"] if p["id"] == payload.get("prizeId")), None)
            if not prize:
                raise DomainError(404, "prize_not_found", "请先创建奖种。")
            stamp, identifier = now_ms(), "r_" + secrets.token_urlsafe(10)
            self.store.db.execute("INSERT INTO raffle_rounds(id,prize_id,prize,started_at,ends_at,status) VALUES (?,?,?,?,?,'running')",
                (identifier, prize["id"], compact(prize), stamp, stamp + prize["duration"] * 1000))
            config.update(mode="raffle", roundId=identifier)
            config["finale"] = self.paused_finale()
            effects["roundId"] = identifier
        elif action == "raffle_select":
            self.select_in_transaction(payload.get("userIds"))
        elif action == "raffle_finish":
            if "userIds" in payload:
                self.select_in_transaction(payload["userIds"])
                self.store.db.execute("INSERT INTO audit(action,admin_session,detail,created_at) VALUES ('raffle_select',?,?,?)",
                    (effects["adminSession"], compact({"roundId": self.round["id"], "userIds": payload["userIds"], "atFinish": True}), now_ms()))
            self.finish_in_transaction(effects["adminSession"])
        elif action == "award_save":
            value = payload.get("award")
            if not isinstance(value, dict) or set(value) - {"id", "name", "contestantIds", "showVotes"}:
                raise DomainError(422, "invalid_input", "颁奖奖种信息格式不正确。")
            identifier = value.get("id")
            if identifier is not None:
                self.require_award(config, identifier)
            elif len(config["awards"]["items"]) >= MAX_AWARDS:
                raise DomainError(422, "award_limit", "最多可设置 100 个颁奖奖种。")
            identifiers = value.get("contestantIds", [])
            if (not isinstance(identifiers, list) or len(identifiers) > MAX_AWARD_WINNERS
                    or any(not isinstance(item, str) or not item for item in identifiers)
                    or len(set(identifiers)) != len(identifiers)):
                raise DomainError(422, "invalid_input", "每个奖种最多选择 50 位获奖演员，且不能重复。")
            for contestant_id in identifiers:
                self.store._require_contestant(contestant_id)
            show_votes = value.get("showVotes", False)
            if type(show_votes) is not bool:
                raise DomainError(422, "invalid_input", "是否展示颁奖票数需为布尔值。")
            if identifier is not None and identifier == config["awards"]["currentId"] and config["mode"] == "awards" and not identifiers:
                raise DomainError(409, "award_incomplete", "正在颁发的奖种须保留获奖演员，请先切回颁奖待机。")
            award = {"id": identifier or "award_" + secrets.token_urlsafe(8),
                     "name": self.store.clean_text(value.get("name"), 60, "颁奖奖种名称"),
                     "contestantIds": identifiers, "showVotes": show_votes}
            config["awards"]["items"] = ([award if item["id"] == identifier else item for item in config["awards"]["items"]]
                                           if identifier else config["awards"]["items"] + [award])
            effects["awardId"] = award["id"]
        elif action == "award_delete":
            item = self.require_award(config, payload.get("awardId"))
            config["awards"]["items"] = [entry for entry in config["awards"]["items"] if entry["id"] != item["id"]]
            if config["awards"]["currentId"] == item["id"]:
                config["awards"]["currentId"] = None
        elif action == "award_reorder":
            identifiers = payload.get("awardIds")
            items = {item["id"]: item for item in config["awards"]["items"]}
            if (not isinstance(identifiers, list) or any(not isinstance(item, str) for item in identifiers)
                    or len(identifiers) != len(items) or set(identifiers) != set(items)):
                raise DomainError(422, "invalid_input", "颁奖顺序必须包含全部奖种，且每个奖种只出现一次。")
            config["awards"]["items"] = [items[identifier] for identifier in identifiers]
        elif action == "award_select":
            item = self.require_award(config, payload.get("awardId"))
            self.enter_awards(config, item["id"])
        elif action == "award_next":
            if self.round and self.round["status"] == "running":
                raise DomainError(409, "raffle_running", "请先结束本轮抽奖再切换模式。")
            identifiers = [item["id"] for item in config["awards"]["items"]]
            if not identifiers:
                raise DomainError(409, "award_required", "请先配置颁奖奖种。")
            current = config["awards"]["currentId"]
            next_index = identifiers.index(current) + 1 if current in identifiers else 0
            if next_index >= len(identifiers):
                raise DomainError(409, "award_end", "已是最后一个奖种，可返回颁奖待机或切换片尾曲。")
            self.enter_awards(config, identifiers[next_index])
        elif action == "award_standby":
            self.enter_awards(config, None)
        elif action == "finale_settings":
            values = payload.get("settings")
            allowed = {"bpm", "rhythm", "hue", "saturation", "density", "speed", "auto", "offsetMs"}
            if not isinstance(values, dict) or not values or set(values) - allowed:
                raise DomainError(422, "invalid_input", "片尾曲参数格式不正确。")
            limits = {"bpm": (40, 240), "hue": (0, 360), "saturation": (0, 100), "density": (10, 180), "speed": (0.1, 4), "offsetMs": (-60000, 60000)}
            for key, value in values.items():
                if key in limits:
                    number(value, *limits[key], key)
                elif key == "auto" and type(value) is not bool:
                    raise DomainError(422, "invalid_input", "自动模式需为布尔值。")
                elif key == "rhythm" and (not isinstance(value, str) or value not in {"straight", "half", "double", "swing"}):
                    raise DomainError(422, "invalid_input", "节奏型不正确。")
            finale = self.finale_view()
            if finale["playing"]:
                finale["position"] += max(0, (now_ms() - finale["startedAt"]) / 1000)
            finale.update(values)
            finale.update(startedAt=now_ms(), revision=finale["revision"] + 1)
            config["finale"] = finale
        elif action == "finale_transport":
            if config["mode"] != "finale":
                raise DomainError(409, "finale_inactive", "请先切换到片尾曲模式。")
            command = payload.get("command")
            if not isinstance(command, str) or command not in {"play", "pause", "seek", "reset"}:
                raise DomainError(422, "invalid_input", "播放操作不正确。")
            stamp = now_ms()
            screen_prepared = bool(self.clock_source_id)
            finale = self.finale_view()
            if finale["playing"]:
                finale["position"] += max(0, (stamp - finale["startedAt"]) / 1000)
            if "position" in payload:
                finale["position"] = number(payload["position"], 0, 14400, "播放位置")
            elif command == "seek":
                raise DomainError(422, "invalid_input", "请提供跳转位置。")
            if command in {"play", "pause", "reset"}:
                finale["requestedPlaying"] = command == "play"
            # A prepared projection owns the actual media clock. Do not start the
            # phones during network delivery, autoplay checks or seek/buffer time.
            # A hidden browser tab can lose its short ownership lease while the
            # operator uses the admin tab. Keep waiting until that prepared screen
            # reports playback or explicitly releases; lease expiry only allows
            # another screen to claim ownership. With no prepared projection, the
            # server remains the standalone clock.
            finale["playing"] = finale["requestedPlaying"] and not screen_prepared
            if command == "reset":
                finale["position"] = 0
            finale.update(startedAt=stamp, revision=finale["revision"] + 1,
                          clockSource="screen" if screen_prepared else "server",
                          screenSeenAt=stamp if screen_prepared else 0, clockStale=False)
            config["finale"] = finale
        elif action == "audio_transport":
            command = payload.get("command")
            if command not in {"start", "fade_stop", "stop", "volume"}:
                raise DomainError(422, "invalid_input", "音频控制指令不正确。")
            audio = self.audio_view()
            stamp = now_ms()
            if command == "volume":
                audio["volume"] = number(payload.get("volume"), 0, 1, "音量")
            elif command == "start":
                audio.update(playing=False, requestedPlaying=True, position=0, startedAt=stamp, fadeUntil=0)
            elif command == "fade_stop":
                audio.update(requestedPlaying=False, playing=bool(audio.get("playing")), startedAt=stamp,
                             fadeUntil=stamp + 3000)
            else:
                audio.update(playing=False, requestedPlaying=False, position=0, startedAt=stamp, fadeUntil=0,
                             sourceId="", screenSeenAt=0)
            audio["revision"] = int(audio.get("revision", 0)) + 1
            config["audio"] = audio

        elif action == "nickname_review":
            uid = payload.get("userId")
            decision = payload.get("decision")
            if not isinstance(uid, str) or not self.store.db.execute("SELECT id FROM users WHERE id=?", (uid,)).fetchone():
                raise DomainError(404, "user_not_found", "这位观众不存在。")
            if not isinstance(decision, str) or decision not in {"approve", "reject"}:
                raise DomainError(422, "invalid_input", "昵称审核操作不正确。")
            reason = self.store.clean_text(payload.get("reason", "请使用友善、适合公开展示的昵称。") if decision == "reject" else "", 160, "退回原因", allow_empty=decision == "approve")
            current = self.store.db.execute("SELECT username FROM users WHERE id=?", (uid,)).fetchone()[0]
            if decision == "approve" and not valid_nickname(current):
                raise DomainError(422, "invalid_input", "请让观众先设置“xxx的xxx”格式昵称。")
            self.store.db.execute("UPDATE users SET nickname_status=?,nickname_reason=?,version=version+1 WHERE id=?", ("rejected" if decision == "reject" else "active", reason, uid))
            effects["profileUserId"] = uid
        self.save_config(config)

    def claim_clock(self, source_id, admin_session, *, takeover=False, release=False):
        stamp = now_ms()
        if release:
            if takeover:
                raise DomainError(422, "invalid_input", "不能同时接管和释放同步时钟。")
            if self.clock_source_id and self.clock_source_id != source_id:
                raise DomainError(409, "clock_in_use", "只有当前同步大屏可以释放时钟。")
            if self.clock_source_id:
                finale = self.finale_view()
                if finale["playing"]:
                    finale["position"] += max(0, (stamp - finale["startedAt"]) / 1000)
                finale.update(startedAt=stamp, playing=finale["requestedPlaying"], clockSource="server", screenSeenAt=0, clockStale=False)
                self.finale = finale
                self.clock_source_id, self.clock_lease_at = "", 0
                self.clock_dirty = True
                with self.store.transaction():
                    self.store.db.execute("INSERT INTO audit(action,admin_session,detail,created_at) VALUES ('finale_clock_release',?,?,?)",
                        (admin_session, compact({"sourceId": source_id}), stamp))
            return {"ok": True, "released": True, "finale": self.finale_view(), **self.envelope()}
        occupied = self.clock_source_id and self.clock_source_id != source_id and stamp - self.clock_lease_at <= 10000
        if occupied and not takeover:
            raise DomainError(409, "clock_in_use", "另一台大屏正在同步播放。如需切换，请明确选择接管同步时钟。", retryAfterMs=10000)
        changed = self.clock_source_id != source_id
        self.clock_source_id, self.clock_lease_at = source_id, stamp
        if changed:
            with self.store.transaction():
                self.store.db.execute("INSERT INTO audit(action,admin_session,detail,created_at) VALUES ('finale_clock_claim',?,?,?)",
                    (admin_session, compact({"sourceId": source_id, "takeover": bool(takeover and occupied)}), stamp))
        return {"ok": True, "leaseMs": 10000, **self.envelope()}

    def report_clock(self, payload, admin_session):
        if self.config["mode"] != "finale" or payload["revision"] != self.finale["revision"]:
            raise DomainError(409, "stale_finale", "播放指令已更新，请同步后重试。")
        playing = payload["playing"] and self.finale["requestedPlaying"] and not payload.get("ended", False)
        transport_changed = playing != self.finale["playing"] or (payload.get("ended", False) and self.finale["requestedPlaying"])
        # Media transport changes must not wait behind a recent periodic report;
        # otherwise phones can drift ahead through a buffer or remain frozen on play.
        limit_key, interval = ("screen-clock-transport", 100) if transport_changed else ("screen-clock", 700)
        self.store.limits.check(limit_key, payload["sourceId"], interval)
        self.claim_clock(payload["sourceId"], admin_session)
        stamp = now_ms()
        position = payload["position"]
        sampled_at = payload.get("sampledAt")
        # A projector samples currentTime before its request travels to the server.
        # Advance that sample by measured transit time, not by a whole RTT. Ignore
        # uncalibrated/old timestamps rather than extrapolating a large clock error.
        if playing and sampled_at is not None and -250 <= stamp - sampled_at <= 2000:
            position = min(14400, position + max(0, stamp - sampled_at) / 1000)
        self.finale.update(position=position, startedAt=stamp,
                           playing=playing,
                           clockSource="screen", screenSeenAt=stamp)
        if payload.get("ended", False):
            self.finale["requestedPlaying"] = False
        self.clock_dirty = True
        self.store.limits.mark("screen-clock", payload["sourceId"])
        if transport_changed:
            self.store.limits.mark("screen-clock-transport", payload["sourceId"])
        return {"ok": True, "finale": self.finale_view(), **self.envelope()}

    def report_audio(self, payload, admin_session):
        if payload["revision"] != self.audio["revision"]:
            raise DomainError(409, "stale_audio", "音频控制已更新，请同步后重试。")
        stamp = now_ms()
        source_id = payload["sourceId"]
        self.store.limits.check("audio-clock", source_id, 700)
        current_source = self.audio.get("sourceId", "")
        if current_source and current_source != source_id and stamp - self.audio.get("screenSeenAt", 0) <= 10000:
            raise DomainError(409, "audio_in_use", "另一台大屏正在播放音频。")
        fade_until = int(self.audio.get("fadeUntil", 0) or 0)
        fade_active = bool(fade_until and stamp < fade_until)
        playing = bool(payload["playing"] and (self.audio["requestedPlaying"] or fade_active) and not payload.get("ended", False))
        if fade_until and stamp >= fade_until:
            playing = False
        position = payload["position"]
        sampled_at = payload.get("sampledAt")
        if playing and sampled_at is not None and -250 <= stamp - sampled_at <= 2000:
            position = min(14400, position + max(0, stamp - sampled_at) / 1000)
        self.audio.update(sourceId=source_id, position=position, playing=playing,
                         startedAt=stamp, screenSeenAt=stamp)
        if payload.get("ended", False) or (fade_until and stamp >= fade_until):
            self.audio.update(requestedPlaying=False, fadeUntil=0, sourceId="", screenSeenAt=0)
        self.audio_dirty = True
        self.store.limits.mark("audio-clock", source_id)
        return {"ok": True, "audio": self.audio_view(), **self.envelope()}


def save_poster(directory: Path, content: bytes) -> dict[str, Any]:
    """Decode into bounded pixels and re-encode, stripping metadata and active content."""
    if not content or len(content) > POSTER_LIMIT:
        raise DomainError(413, "poster_too_large", "海报请控制在 3 MB 以内。")
    try:
        with Image.open(io.BytesIO(content)) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"} or source.width * source.height > 24000000:
                raise DomainError(422, "invalid_poster", "请使用不超过 2400 万像素的 JPG、PNG 或 WebP 图片。")
            source.load()
            picture = ImageOps.exif_transpose(source).convert("RGB")
            picture.thumbnail((1200, 1600), Image.Resampling.LANCZOS)
            output = io.BytesIO()
            picture.save(output, format="WEBP", quality=84, method=4)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        raise DomainError(422, "invalid_poster", "无法读取这张海报，请使用 JPG、PNG 或 WebP。") from None
    encoded = output.getvalue()
    name = hashlib.sha256(encoded).hexdigest() + ".webp"
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / name
    if not target.exists():
        temp = directory / ("." + secrets.token_hex(8) + ".tmp")
        try:
            temp.write_bytes(encoded)
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)
    return {"url": "/media/posters/" + name, "width": picture.width, "height": picture.height}


def audience(store, *, offset=0, limit=100, query="", active=False):
    where, arguments = [], []
    if query:
        where.append("(u.username LIKE ? ESCAPE '\\' OR u.id LIKE ? ESCAPE '\\')")
        literal = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        arguments.extend(["%" + literal + "%"] * 2)
    if active:
        where.append("COALESCE(e.last_seen_at,u.last_seen_at)>=?")
        arguments.append(now_ms() - 60000)
    clause = " WHERE " + " AND ".join(where) if where else ""
    base = " FROM users u LEFT JOIN event_members e ON e.user_id=u.id"
    total = store.db.execute("SELECT COUNT(*)" + base + clause, arguments).fetchone()[0]
    rows = store.db.execute("SELECT u.id,u.username,u.nickname_status,u.nickname_reason,COALESCE(e.last_seen_at,u.last_seen_at) seen" + base + clause + " ORDER BY seen DESC,u.id LIMIT ? OFFSET ?", arguments + [limit, offset]).fetchall()
    stamp = now_ms()
    return {"users": [{"id": r["id"], "username": r["username"], "nicknameStatus": r["nickname_status"], "nicknameReason": r["nickname_reason"], "lastSeenAt": r["seen"], "active": stamp - r["seen"] <= 60000} for r in rows], "total": total, "offset": offset, "limit": limit, "serverTime": stamp}
