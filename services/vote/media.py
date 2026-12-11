"""Public stage files and the read-only, show-scoped preflight asset manifest."""
from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import re
from pathlib import Path
from typing import Any


STAGE_TYPES = {
    "opening.mp4": "video/mp4",
    "opening.web.mp4": "video/mp4",
    "ending.mov": "video/quicktime",
    "ending.mp4": "video/mp4",
    "opening.mp3": "audio/mpeg",
}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".svg", ".ico"}


def stage_sources(directory: Path) -> dict[str, str]:
    """Use prepared browser media, retaining an explicit legacy fallback."""
    return {
        "opening": "/media/" + ("opening.web.mp4" if (directory / "opening.web.mp4").is_file() else "opening.mp4"),
        "finale": "/media/" + ("ending.mov" if not (directory / "ending.mp4").is_file() and (directory / "ending.mov").is_file() else "ending.mp4"),
        "audio": "/media/opening.mp3",
    }


def public_file(directory: Path, filename: str) -> Path | None:
    """Never turn the public media endpoint into a generic filesystem reader."""
    path = directory / filename
    try:
        if path.is_file() and os.access(path, os.R_OK) and path.resolve().is_relative_to(directory.resolve()):
            return path
    except OSError:
        pass
    return None


def screen_assets(store: Any, poster_directory: Path, media_directory: Path, static_directory: Path) -> dict[str, Any]:
    sources = stage_sources(media_directory)
    assets: dict[str, dict[str, Any]] = {}

    def add(url: str, path: Path | None, label: str, kind: str, content_type: str, role: str = "") -> None:
        if url in assets:
            return
        item: dict[str, Any] = {"url": url, "label": label, "kind": kind, "contentType": content_type,
                                "bytes": 0, "version": "missing", "available": False}
        if role:
            item["role"] = role
        try:
            if path is not None and path.is_file():
                stat = path.stat()
                if stat.st_size > 0:
                    # The tuple also notices same-size replacements. Avoid reading
                    # hundreds of MB on the event loop just to check the playlist.
                    stamp = f"{url}:{stat.st_size}:{stat.st_mtime_ns}:{stat.st_ctime_ns}"
                    item.update(bytes=stat.st_size, available=True,
                                version=hashlib.sha256(stamp.encode()).hexdigest())
        except OSError:
            pass
        if not item["available"]:
            item["reason"] = "服务器素材缺失、为空或不可读取，请先完成媒体部署。"
        assets[url] = item

    for role, label, kind in (("opening", "片头 MV", "video"), ("finale", "片尾 MV", "video"), ("audio", "开场音乐", "audio")):
        url = sources[role]
        filename = url.rsplit("/", 1)[-1]
        add(url, public_file(media_directory, filename), label, kind, STAGE_TYPES[filename], role)

    # Include the complete packaged artwork, even actors not yet selected on
    # stage, so switching scenes/actors never starts a new image download.
    directory = static_directory / "assets"
    for path in sorted(directory.rglob("*")):
        if path.suffix.lower() not in IMAGE_EXTENSIONS and path.name != "finale-cues.json":
            continue
        relative = path.relative_to(static_directory).as_posix()
        kind = "data" if path.suffix.lower() == ".json" else "image"
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        add("/" + relative, public_file(static_directory, relative), path.stem, kind, content_type)

    for actor in store.contestants.values():
        candidates = [actor.get("poster_url", ""), actor.get("portrait_url", "")]
        candidates.extend(json.loads(actor.get("egg_variants", "[]")))
        for url in candidates:
            if not url:
                continue
            filename = url.rsplit("/", 1)[-1]
            path = public_file(poster_directory, filename) if re.fullmatch(r"/media/posters/[a-f0-9]{64}\.webp", url) else None
            add(url, path, actor["name"] + " · 演员素材", "image", "image/webp")

    values = list(assets.values())
    show = {"slug": store.show_slug, "title": store.meta["title"]}
    fingerprint = json.dumps({"show": show, "assets": values}, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return {"version": hashlib.sha256(fingerprint.encode()).hexdigest(), "show": show,
            "stage": sources, "assets": values, "totalBytes": sum(item["bytes"] for item in values),
            "missing": [{"url": item["url"], "label": item["label"], "reason": item["reason"]}
                        for item in values if not item["available"]]}
