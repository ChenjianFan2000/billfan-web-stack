#!/usr/bin/env python3
"""Prepare browser-compatible stage media without modifying original uploads.

Run once before deploying (also invoked by deploy_vote.sh). ffmpeg/ffprobe are
deployment tools only; the running FastAPI service does not invoke either one.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile


PREPARATION_VERSION = 1
VIDEO_FILES = (("opening.mp4", "opening.web.mp4"), ("ending.mov", "ending.mp4"))


def run(command: list[str]) -> str:
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode:
        raise RuntimeError(f"{command[0]} failed: {result.stderr[-3000:].strip()}")
    return result.stdout


def probe(path: Path) -> dict:
    return json.loads(run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)]))


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def av_streams(metadata: dict) -> tuple[dict, dict]:
    video = next((stream for stream in metadata["streams"] if stream["codec_type"] == "video"), None)
    audio = next((stream for stream in metadata["streams"] if stream["codec_type"] == "audio"), None)
    if not video or not audio:
        raise RuntimeError("MV 必须同时包含视频和声音轨道；请安装完整原始素材后再部署。")
    return video, audio


def compatible_video(stream: dict) -> bool:
    return (stream.get("codec_name") == "h264" and stream.get("pix_fmt") == "yuv420p"
            and stream.get("profile") in {"Constrained Baseline", "Baseline", "Main", "High"}
            and 0 < stream.get("width", 0) <= 1920 and 0 < stream.get("height", 0) <= 1080
            and stream.get("level", 999) <= 42)


def compatible_audio(stream: dict) -> bool:
    return (stream.get("codec_name") == "aac" and stream.get("profile") == "LC"
            and 0 < stream.get("channels", 0) <= 2 and stream.get("sample_rate") in {"44100", "48000"})


def has_faststart(path: Path) -> bool:
    """The moov index must precede media data; do not read large mdat bodies."""
    length = path.stat().st_size
    with path.open("rb") as stream:
        while stream.tell() + 8 <= length:
            start = stream.tell()
            size, kind = struct.unpack(">I4s", stream.read(8))
            if size == 1:
                raw = stream.read(8)
                if len(raw) != 8:
                    return False
                size = struct.unpack(">Q", raw)[0]
            if kind == b"moov":
                return True
            if kind == b"mdat" or size < 8 or start + size > length:
                return False
            stream.seek(start + size)
    return False


def verify_video(path: Path, source: dict) -> dict:
    result = probe(path)
    video, audio = av_streams(result)
    if not compatible_video(video) or not compatible_audio(audio) or not has_faststart(path):
        raise RuntimeError(f"{path.name} 不是可用的 H.264 / AAC / faststart MP4。")
    if abs(float(result["format"]["duration"]) - float(source["format"]["duration"])) > 0.25:
        raise RuntimeError(f"{path.name} 转换后时长变化过大，会破坏手机节奏同步。")
    # A container/codec header alone does not establish that the full clip works.
    run(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode", "-i", str(path),
         "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"])
    return {"videoCodec": video["codec_name"], "audioCodec": audio["codec_name"],
            "duration": float(result["format"]["duration"]), "bytes": path.stat().st_size}


def prepare(directory: Path, check_only: bool = False) -> dict:
    for binary in ("ffmpeg", "ffprobe"):
        if not shutil.which(binary):
            raise RuntimeError(f"缺少 {binary}；请先安装 ffmpeg，再运行媒体准备与部署。")
    if not directory.is_dir():
        raise RuntimeError("媒体目录不存在，请先安装原始片头、片尾与开场音乐。")
    for name in ("opening.mp4", "ending.mov", "opening.mp3"):
        source = directory / name
        if source.is_symlink() or not source.is_file() or source.stat().st_size == 0:
            raise RuntimeError(f"原始媒体缺失、为空或为符号链接：{name}")
    state_path = directory / ".prepared-media.json"
    try:
        previous = json.loads(state_path.read_text())
    except (OSError, ValueError):
        previous = {}
    report = {"version": PREPARATION_VERSION, "files": {}}
    for source_name, target_name in VIDEO_FILES:
        source, target = directory / source_name, directory / target_name
        print(f"[stage-media] 检查 {source_name} → {target_name}", flush=True)
        source_hash = digest(source)
        source_info = probe(source)
        video, audio = av_streams(source_info)
        previous_file = previous.get("files", {}).get(target_name, {})
        unchanged = (previous.get("version") == PREPARATION_VERSION and previous_file.get("sourceSha256") == source_hash
                     and target.is_file() and not target.is_symlink() and previous_file.get("sha256") == digest(target))
        if unchanged:
            report["files"][target_name] = previous_file
            print(f"[stage-media] {target_name} 已校验，无需重复转换。", flush=True)
            continue
        if check_only:
            raise RuntimeError(f"{target_name} 尚未准备，或源素材已更新；请先运行媒体准备命令。")
        if target.is_symlink():
            raise RuntimeError(f"拒绝覆盖符号链接：{target_name}")
        descriptor, temporary_name = tempfile.mkstemp(prefix=".stage-", suffix=".mp4", dir=directory)
        os.close(descriptor)
        temporary = Path(temporary_name)
        try:
            command = ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", str(source), "-map", "0:v:0", "-map", "0:a:0"]
            if compatible_video(video):
                command += ["-c:v", "copy"]
            else:
                command += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                            "-profile:v", "high", "-level:v", "4.2", "-vf",
                            "scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"]
            command += ["-c:a", "copy"] if compatible_audio(audio) else ["-c:a", "aac", "-profile:a", "aac_low", "-b:a", "192k", "-ac", "2", "-ar", "48000"]
            command += ["-movflags", "+faststart", "-f", "mp4", "-y", str(temporary)]
            run(command)
            details = verify_video(temporary, source_info)
            details.update(source=source_name, sourceSha256=source_hash, sha256=digest(temporary))
            temporary.chmod(0o644)
            temporary.replace(target)
            report["files"][target_name] = details
            print(f"[stage-media] {target_name} 完整解码通过：H.264 + AAC，{details['duration']:.3f}s。", flush=True)
        finally:
            temporary.unlink(missing_ok=True)

    audio_path = directory / "opening.mp3"
    audio_info = probe(audio_path)
    audio = next((item for item in audio_info["streams"] if item["codec_type"] == "audio"), {})
    if audio.get("codec_name") != "mp3" or not 0 < audio.get("channels", 0) <= 2:
        raise RuntimeError("opening.mp3 需为有效的单声道或双声道 MP3，不能只修改文件后缀。")
    run(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", str(audio_path), "-map", "0:a:0", "-f", "null", "-"])
    report["files"]["opening.mp3"] = {"sha256": digest(audio_path), "audioCodec": "mp3",
                                      "duration": float(audio_info["format"]["duration"]), "bytes": audio_path.stat().st_size}
    if not check_only:
        descriptor, temporary_name = tempfile.mkstemp(prefix=".prepared-", suffix=".json", dir=directory)
        with os.fdopen(descriptor, "w") as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        os.replace(temporary_name, state_path)
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--media-dir", type=Path, default=Path("/var/lib/dankou-vote/media"))
    parser.add_argument("--check", action="store_true", help="Read-only verification of prepared files and their originals.")
    args = parser.parse_args()
    try:
        prepare(args.media_dir, args.check)
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        parser.exit(1, f"[stage-media] ERROR: {error}\n")


if __name__ == "__main__":
    main()
