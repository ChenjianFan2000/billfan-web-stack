#!/usr/bin/env bash
# Read-only deployment checks. Does not create users, cast votes, or mutate state.
set -euo pipefail
DOMAIN=vote.billfan.cn
ROOT=/opt/dankou-vote/current

log() { printf '[dankou-vote/verify] %s\n' "$*"; }
check_health() {
    curl --fail --silent --show-error "$@" | python3 -c 'import json,sys; value=json.load(sys.stdin); sys.exit(0 if value.get("ok") is True and value.get("service")=="dankou-vote" else 1)'
}
for cmd in curl nginx systemctl python3 ffmpeg ffprobe; do
    command -v "$cmd" >/dev/null || { log "Missing command: $cmd"; exit 1; }
done
[[ "$(id -u)" == 0 ]] || { log 'Run with sudo to inspect configuration and service status.'; exit 1; }

nginx -t
systemctl is-active --quiet dankou-vote
systemctl is-enabled --quiet dankou-vote
[[ -L "$ROOT" ]]
[[ -f "$ROOT/services/vote/static/index.html" ]]
[[ -f "$ROOT/services/vote/static/admin.html" ]]
[[ -f "$ROOT/services/vote/static/players.html" ]]
[[ -f "$ROOT/services/vote/static/screen.html" ]]
[[ -s "$ROOT/services/vote/static/assets/finale-cues.json" ]]
[[ -s /etc/letsencrypt/live/vote.billfan.cn/fullchain.pem ]]
[[ -s /etc/letsencrypt/live/vote.billfan.cn/privkey.pem ]]
[[ -s /etc/dankou-vote/vote.env ]]
[[ -s /etc/dankou-vote/admin-url.txt ]]

python3 - <<'PY'
import os, stat
from pathlib import Path
for name in ('/etc/dankou-vote/vote.env', '/etc/dankou-vote/admin-url.txt'):
    p = Path(name)
    mode = stat.S_IMODE(p.stat().st_mode)
    if mode & 0o077:
        raise SystemExit(f'Credentials are readable outside root: {p}')
    if p.stat().st_uid != 0:
        raise SystemExit(f'Credentials should be owned by root: {p}')
PY

log 'Checking backend health.'
check_health --max-time 5 http://127.0.0.1:8020/api/health
python3 "$ROOT/scripts/vote/prepare_media.py" --media-dir /var/lib/dankou-vote/media --check
log 'Checking HTTPS on this machine (DNS-independent).'
check_health --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/health"
for route in / /players /admin /screen /s/default/screen /assets/finale-cues.json /api/clock; do
    curl --fail --silent --show-error --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN$route" >/dev/null
    log "OK $route"
done
log 'Checking pre-cache manifest and complete browser media availability.'
curl --fail --silent --show-error --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/screen/assets" | python3 -c 'import json,sys; v=json.load(sys.stdin); assert not v["missing"], v["missing"]; assert v["stage"]["finale"]=="/media/ending.mp4"; assert v["stage"]["opening"]=="/media/opening.web.mp4"'
for media in opening.web.mp4 ending.mp4 opening.mp3; do
    media_headers="$(curl --fail --silent --show-error --max-time 10 --range 0-31 --resolve "$DOMAIN:443:127.0.0.1" --dump-header - --output /dev/null "https://$DOMAIN/media/$media")"
    printf '%s' "$media_headers" | python3 -c 'import sys; s=sys.stdin.read().lower(); assert " 206 " in s and "content-range: bytes 0-31/" in s and ("content-type: video/mp4" in s or "content-type: audio/mpeg" in s)'
    log "OK Range /media/$media"
done
screen_headers="$(curl --fail --silent --show-error --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" --dump-header - --output /dev/null "https://$DOMAIN/screen")"
printf '%s' "$screen_headers" | python3 -c 'import sys; s=sys.stdin.read().lower(); sys.exit(0 if "media-src" in s and "blob:" in s and "gyroscope=(self)" in s and "accelerometer=(self)" in s else 1)'
log 'Checking API image requests are proxied and require administrator authentication.'
qr_status="$(curl --silent --show-error --max-time 10 --resolve "$DOMAIN:443:127.0.0.1" --output /dev/null --write-out '%{http_code}' "https://$DOMAIN/api/admin/shows/default/qr.png")"
[[ "$qr_status" == 401 ]] || { log "Expected protected QR API to return 401, got $qr_status"; exit 1; }
log 'Checking public DNS route and TLS.'
check_health --max-time 15 "https://$DOMAIN/api/health"
log 'Checking HTTP redirects to HTTPS.'
headers="$(curl --silent --show-error --max-time 10 --resolve "$DOMAIN:80:127.0.0.1" --dump-header - --output /dev/null "http://$DOMAIN/")"
if ! printf '%s' "$headers" | python3 -c 'import sys; s=sys.stdin.read().lower(); sys.exit(0 if "location: https://vote.billfan.cn/" in s and (" 308 " in s or " 301 " in s) else 1)'; then
    log 'HTTP redirect check failed.'
    exit 1
fi
log 'HTTP, HTTPS, static routes, service, and credential file permissions passed.'
log 'Use two separate phones for event rehearsal; this check does not simulate a live lock or cast votes.'
