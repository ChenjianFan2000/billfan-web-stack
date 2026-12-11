#!/usr/bin/env python3
"""Preview/apply a shipped actor pack over the authenticated admin API.

Default: dry-run. --apply requires a verified private ZIP backup before the
single atomic admin mutation. No database or token is written to the repository.
Uses only Python's standard library; the service may remain online.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import http.cookiejar
import io
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path


class ImportFailed(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Credentials and backups must stay on the explicitly selected origin.
        return None


class AdminAPI:
    def __init__(self, base_url: str):
        parsed = urllib.parse.urlsplit(base_url)
        if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password or parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
            raise ImportFailed("--base-url 只能是完整站点源，例如 https://vote.billfan.cn。")
        if parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise ImportFailed("远程管理请求必须使用 HTTPS。")
        self.base_url = base_url.rstrip("/")
        self.opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(self, path: str, payload=None, *, binary=False, method=None):
        content = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        headers = {"Accept": "application/zip" if binary else "application/json"}
        if content is not None:
            headers.update({"Content-Type": "application/json", "Origin": self.base_url})
        request = urllib.request.Request(self.base_url + path, data=content, headers=headers,
                                         method=method or ("POST" if content is not None else "GET"))
        try:
            with self.opener.open(request, timeout=120) as response:
                result = response.read()
        except urllib.error.HTTPError as error:
            try:
                detail = json.loads(error.read()).get("error", {})
                message = detail.get("message", "服务器拒绝了请求。")
            except (ValueError, AttributeError):
                message = "服务器返回了无法解析的错误。"
            raise ImportFailed(f"HTTP {error.code}：{message}") from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise ImportFailed("无法连接管理接口，请检查地址、服务和网络。") from None
        if binary:
            return result
        try:
            return json.loads(result)
        except ValueError:
            raise ImportFailed("管理接口未返回 JSON，请先部署包含演员素材包的新版本。") from None


def save_verified_backup(content: bytes, preview: dict, directory: Path) -> Path:
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            if archive.testzip() is not None or not {"all-data.json", "actors.csv", "votes.csv"} <= set(archive.namelist()):
                raise ImportFailed("备份 ZIP 不完整，已中止导入。")
    except (OSError, ValueError, KeyError, zipfile.BadZipFile):
        raise ImportFailed("无法校验本场完整 ZIP 备份，已中止导入。") from None
    if manifest.get("slug") != preview["showSlug"] or manifest.get("revision") != preview["revision"]:
        raise ImportFailed("备份期间场次或管理状态已变化；未修改演员，请重新预检。")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    filename = f'{preview["showSlug"]}-before-{preview["packId"]}-{stamp}-{uuid.uuid4().hex[:8]}.zip'
    target = directory / filename
    descriptor = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    if hashlib.sha256(target.read_bytes()).digest() != hashlib.sha256(content).digest():
        raise ImportFailed("备份文件写入校验失败，已中止导入。")
    return target


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="决赛演员海报包导入；默认仅预检，不更改演员。")
    parser.add_argument("--base-url", default="https://vote.billfan.cn", help="已部署投票服务的源地址")
    parser.add_argument("--show", default="show-e13d592d", help="明确指定目标场次；须与素材包绑定场次一致")
    parser.add_argument("--pack", default="finals-2026", help="已随服务器发布的素材包编号")
    parser.add_argument("--apply", action="store_true", help="校验并保存完整备份后应用素材包")
    parser.add_argument("--migrate-roles", action="store_true", help="明确同意将匹配演员改为导师，保留历史票数和记录")
    parser.add_argument("--backup-dir", type=Path, default=Path("backups/vote/actor-packs"), help="应用前的私密完整 ZIP 备份目录")
    parser.add_argument("--password-env", default="VOTE_ADMIN_PASSWORD", help="读取密码的环境变量名；未设置则隐藏输入")
    args = parser.parse_args(argv)
    api, logged_in = None, False
    try:
        api = AdminAPI(args.base_url)
        password = os.environ.get(args.password_env) or getpass.getpass("管理员密码（不回显）：")
        api.request("/api/admin/session", {"password": password, "remember": False})
        del password
        logged_in = True
        query = urllib.parse.urlencode({"show": args.show})
        pack_path = urllib.parse.quote(args.pack, safe="")
        preview = api.request(f"/api/admin/actor-packs/{pack_path}?{query}")
        print(f'{preview["title"]} · {preview["showSlug"]}')
        for actor in preview["actors"]:
            print(f'  {actor["name"]} ← {actor["posterName"]} · {actor["currentRole"]} → mentor · {actor["variantCount"]} 档状态图')
        thresholds = preview.get("eggThresholds")
        if thresholds:
            before, after = (",".join(map(str, thresholds[key])) for key in ("before", "after"))
            print(f'  鸡蛋梯度：{before} → {after}' if thresholds["changed"] else f'  保留当前鸡蛋梯度：{before}')
        for issue in preview["issues"]:
            print(f'  无法匹配：{issue["name"]}（{issue["message"]}）')
        if not preview["ready"]:
            raise ImportFailed("素材包没有逐一匹配成功，未修改任何演员。")
        if not args.apply:
            print("预检通过。当前为 dry-run，未修改演员；确认后加 --apply --migrate-roles。")
            return 0
        if preview["needsRoleMigration"] and not args.migrate_roles:
            raise ImportFailed("需要 --migrate-roles 明确同意角色转换；未修改演员。")
        backup = api.request(f"/api/admin/export-all?{query}", binary=True)
        path = save_verified_backup(backup, preview, args.backup_dir)
        print("已校验完整备份：" + str(path.resolve()))
        response = api.request(f"/api/admin/action?{query}", {
            "action": "apply_actor_pack", "packId": args.pack, "migrateRoles": args.migrate_roles,
            "expectedRevision": preview["revision"], "requestId": "actor-pack-" + str(uuid.uuid4()),
        })
        actors = {actor["id"]: actor for actor in response["state"]["contestants"]}
        if any(actors.get(actor["id"], {}).get("role") != "mentor" or
               len(actors[actor["id"]].get("eggVariants", [])) != actor["variantCount"] for actor in preview["actors"]):
            raise ImportFailed("服务已响应，但返回结果未通过校验；请检查管理端，不要重复重置数据。")
        if thresholds and response["state"]["live"]["eggThresholds"] != thresholds["after"]:
            raise ImportFailed("服务已响应，但鸡蛋梯度未通过校验；请检查管理端，不要重复重置数据。")
        print(f'导入完成：{preview["matchedCount"]} 位导师，原海报及完整状态图已保存。')
        return 0
    except (ImportFailed, OSError) as error:
        print("导入中止：" + str(error), file=sys.stderr)
        return 1
    except (KeyboardInterrupt, EOFError):
        print("已取消。", file=sys.stderr)
        return 130
    finally:
        if api and logged_in:
            try:
                api.request("/api/admin/logout", {})
            except ImportFailed:
                print("提示：未能退出本次临时管理会话；会话将按服务器设置到期。", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
