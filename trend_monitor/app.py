"""Run the dashboard and its scheduler. Python 3.11+; no package install."""
import argparse
import getpass
import hashlib
import hmac
import json
import logging
import mimetypes
import os
import re
import secrets
import stat
import threading
from collections import deque
from datetime import timedelta
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from time import monotonic
from urllib.parse import unquote, urlsplit

import demo
import monitor

STATIC = monitor.ROOT / "static"
POSIX = os.name == "posix"
# Windows 레지스트리 설정에 따라 .js가 text/plain으로 판별되면 nosniff 때문에 화면이 뜨지 않는다.
CONTENT_TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                 ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
                 ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".ico": "image/x-icon"}
ENV_KEY = os.environ.get("YOUTUBE_API_KEY", "").strip()
KEY = ENV_KEY
KEY_FILE = monitor.DB.with_name("youtube-api-key")
KEY_PATTERN = re.compile(r"[a-zA-Z0-9_-]{25,128}")
CONFIGURED_MODE = os.environ.get("TREND_MODE")
ANALYTICS_APPROVED = os.environ.get("TREND_ANALYTICS_APPROVED") == "1"
ADMIN = os.environ.get("TREND_ADMIN_TOKEN", "")
ADMIN_FILE = monitor.DB.with_name("admin-password.json")
ADMIN_PASSWORD = None
ADMIN_COOKIE = "trend_admin"
ADMIN_SESSION_SECONDS = 8 * 60 * 60
ADMIN_LOCK = threading.Lock()
SESSIONS = {}
LOGIN_ATTEMPTS = deque()
UPDATE_LOCK = threading.Lock()
LOG = logging.getLogger("trend")
DEMO_VIDEOS, DEMO_HISTORIES = demo.data()


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 600_000)


def save_private_file(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix("." + secrets.token_hex(8) + ".tmp")
    try:
        with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w", encoding="utf-8") as out:
            out.write(text)
            out.flush()
            os.fsync(out.fileno())
        # Windows는 열린 파일의 이름을 바꿀 수 없으므로 닫은 뒤 교체한다.
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def save_admin_password(password):
    salt = secrets.token_bytes(16)
    credentials = {"salt": salt.hex(), "digest": password_digest(password, salt).hex()}
    save_private_file(ADMIN_FILE, json.dumps(credentials))


def load_local_key():
    try:
        if POSIX:
            fd = os.open(KEY_FILE, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        else:
            # Windows에는 O_NOFOLLOW·소유자 uid·권한 비트가 없다. 링크만 거부하고 사용자 폴더 권한에 맡긴다.
            if KEY_FILE.is_symlink():
                LOG.warning("저장된 API 키 파일의 접근 권한을 확인하세요.")
                return ""
            fd = os.open(KEY_FILE, os.O_RDONLY)
        with os.fdopen(fd, "r", encoding="ascii") as source:
            metadata = os.fstat(source.fileno())
            if not stat.S_ISREG(metadata.st_mode) or (
                    POSIX and (metadata.st_mode & 0o077 or metadata.st_uid != os.getuid())):
                LOG.warning("저장된 API 키 파일의 접근 권한을 확인하세요.")
                return ""
            candidate = source.read(130).strip()
            if KEY_PATTERN.fullmatch(candidate):
                return candidate
            LOG.warning("저장된 YouTube API 키의 형식이 올바르지 않습니다.")
    except FileNotFoundError:
        pass
    except (OSError, UnicodeError):
        LOG.warning("저장된 YouTube API 키를 읽지 못했습니다.")
    return ""


def load_admin_password():
    if ADMIN or not ADMIN_FILE.is_file():
        return None
    credentials = json.loads(ADMIN_FILE.read_text(encoding="utf-8"))
    return bytes.fromhex(credentials["salt"]), bytes.fromhex(credentials["digest"])


def mode():
    return CONFIGURED_MODE or ("live" if KEY else "demo")


def run_collection():
    if not KEY or not UPDATE_LOCK.acquire(blocking=False):
        return False
    try:
        monitor.collect(monitor.YouTube(KEY))
    finally:
        UPDATE_LOCK.release()
    return True


def background(start_now):
    if start_now:
        collect_and_log()
    while True:
        now = monitor.utcnow()
        next_hour = now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
        threading.Event().wait((next_hour - now).total_seconds())
        collect_and_log()


def collect_and_log():
    try:
        run_collection()
    except Exception:
        LOG.exception("수집 작업 중단")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        path = urlsplit(self.path).path
        LOG.debug("%s %s", self.command, path)

    def send(self, status, body, kind, cookie=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def json(self, payload, status=HTTPStatus.OK, cookie=None):
        self.send(status, json.dumps(payload, ensure_ascii=False).encode(), "application/json; charset=utf-8", cookie)

    def session_token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(ADMIN_COOKIE)
        except CookieError:
            return ""
        return cookie.value if cookie else ""

    def authorized(self):
        token = self.session_token()
        with ADMIN_LOCK:
            return SESSIONS.get(token, 0) > monotonic()

    def admin_cookie(self, token, max_age):
        secure = "; Secure" if self.headers.get("Origin", "").startswith("https://") else ""
        return f"{ADMIN_COOKIE}={token}; Path=/api; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}"

    def login(self, password):
        if not (ADMIN or ADMIN_PASSWORD):
            return self.json({"error": "서버에서 관리자 비밀번호를 먼저 설정하세요."}, HTTPStatus.SERVICE_UNAVAILABLE)
        if not isinstance(password, str) or not 0 < len(password) <= 256:
            return self.json({"error": "관리자 비밀번호를 확인하세요."}, HTTPStatus.UNAUTHORIZED)
        token = self.session_token()
        with ADMIN_LOCK:
            now = monotonic()
            while LOGIN_ATTEMPTS and LOGIN_ATTEMPTS[0] <= now - 60:
                LOGIN_ATTEMPTS.popleft()
            if len(LOGIN_ATTEMPTS) >= 8:
                return self.json({"error": "로그인 시도가 많습니다. 1분 뒤 다시 시도하세요."}, HTTPStatus.TOO_MANY_REQUESTS)
            if ADMIN:
                matches = hmac.compare_digest(password.encode(), ADMIN.encode())
            else:
                salt, expected = ADMIN_PASSWORD
                matches = hmac.compare_digest(password_digest(password, salt), expected)
            if matches:
                for expired in [key for key, deadline in SESSIONS.items() if deadline <= now]:
                    SESSIONS.pop(expired)
                SESSIONS.pop(token, None)
                token = secrets.token_urlsafe(32)
                SESSIONS[token] = now + ADMIN_SESSION_SECONDS
            else:
                LOGIN_ATTEMPTS.append(now)
        if not matches:
            return self.json({"error": "관리자 비밀번호가 맞지 않습니다."}, HTTPStatus.UNAUTHORIZED)
        return self.json({"ok": True}, cookie=self.admin_cookie(token, ADMIN_SESSION_SECONDS))

    def can_connect_key(self):
        return (not ENV_KEY and CONFIGURED_MODE != "demo"
                and self.server.server_address[0] == "127.0.0.1"
                and self.client_address[0] == "127.0.0.1"
                and self.headers.get("Host") in {
                    f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}",
                })

    def do_GET(self):
        path = urlsplit(self.path).path
        active_mode = mode()
        analytics = active_mode == "demo" or ANALYTICS_APPROVED
        if path == "/api/status":
            s = monitor.status() if active_mode == "live" else {}
            return self.json(dict(mode=active_mode, ready=bool(KEY), analytics=analytics,
                                  refreshed=monitor.iso(demo.START) if active_mode == "demo" else s["latest_observation"],
                                  now=monitor.iso(monitor.utcnow()), admin_configured=bool(ADMIN or ADMIN_PASSWORD),
                                  admin_authenticated=self.authorized(),
                                  interval=60, track_days=monitor.TRACK_DAYS))
        if path == "/api/videos":
            rows = DEMO_VIDEOS if active_mode == "demo" else monitor.video_rows(("approved",))
            clean = [{k: v for k, v in row.items() if k in {
                "id", "domain", "title", "channel", "duration", "published", "thumbnail", "points", "source"
            } or k == "hashtag" and analytics} for row in rows]
            return self.json({"items": clean})
        if path.startswith("/api/videos/"):
            video_id = path.removeprefix("/api/videos/")
            if active_mode == "demo":
                return self.json({"points": DEMO_HISTORIES.get(video_id, [])})
            if not monitor.ID.fullmatch(video_id):
                return self.json({"error": "영상 ID를 확인하세요."}, HTTPStatus.BAD_REQUEST)
            return self.json({"points": monitor.history(video_id)})
        if path == "/api/manage":
            if not self.authorized():
                return self.json({"error": "관리자 로그인이 필요합니다."}, HTTPStatus.UNAUTHORIZED)
            if active_mode == "demo":
                return self.json(dict(runs=[], last_success=None, search_calls=0,
                                      search_budget=monitor.SEARCH_BUDGET, channels=0, items=[],
                                      configured=False, can_connect=self.can_connect_key()))
            s = monitor.status()
            return self.json(dict(**s, items=monitor.video_rows(("pending", "approved", "excluded")),
                                  configured=bool(KEY), can_connect=self.can_connect_key()))
        if path == "/":
            asset = STATIC / "index.html"
        elif path.startswith("/static/"):
            asset = STATIC / unquote(path.removeprefix("/static/"))
        else:
            return self.json({"error": "페이지를 찾을 수 없습니다."}, HTTPStatus.NOT_FOUND)
        if not asset.resolve().is_relative_to(STATIC) or not asset.is_file():
            return self.send(HTTPStatus.NOT_FOUND, b"Not found", "text/plain")
        kind = CONTENT_TYPES.get(asset.suffix.lower()) or mimetypes.guess_type(asset)[0] or "application/octet-stream"
        if kind.startswith("text/") or kind in ("application/javascript",):
            kind += "; charset=utf-8"
        return self.send(HTTPStatus.OK, asset.read_bytes(), kind)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path not in {"/api/admin/login", "/api/admin/logout", "/api/collect", "/api/review", "/api/connect"}:
            return self.json({"error": "페이지를 찾을 수 없습니다."}, HTTPStatus.NOT_FOUND)
        host = self.headers.get("Host")
        if not host or self.headers.get("Origin") not in {f"http://{host}", f"https://{host}"}:
            return self.json({"error": "요청 출처를 확인하세요."}, HTTPStatus.FORBIDDEN)
        if path != "/api/admin/login" and not self.authorized():
            return self.json({"error": "관리자 로그인이 필요합니다."}, HTTPStatus.UNAUTHORIZED)
        if self.headers.get_content_type() != "application/json":
            return self.json({"error": "JSON 요청이 필요합니다."}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192:
                raise ValueError
            content = json.loads(self.rfile.read(size))
            if not isinstance(content, dict):
                raise ValueError
        except (ValueError, UnicodeError):
            return self.json({"error": "요청 내용을 확인하세요."}, HTTPStatus.BAD_REQUEST)
        if path == "/api/admin/login":
            return self.login(content.get("password"))
        if path == "/api/admin/logout":
            with ADMIN_LOCK:
                SESSIONS.pop(self.session_token(), None)
            return self.json({"ok": True}, cookie=self.admin_cookie("", 0))
        if path == "/api/connect":
            return self.connect_youtube(content.get("key"))
        if mode() != "live" or not KEY:
            return self.json({"error": "YouTube API 키를 연결하고 실행하세요."}, HTTPStatus.CONFLICT)
        if path == "/api/collect":
            if not UPDATE_LOCK.acquire(blocking=False):
                return self.json({"error": "이미 수집 중입니다."}, HTTPStatus.CONFLICT)

            def requested_collection():
                try:
                    monitor.collect(monitor.YouTube(KEY))
                except Exception:
                    LOG.exception("수집 작업 중단")
                finally:
                    UPDATE_LOCK.release()

            threading.Thread(target=requested_collection, daemon=True).start()
            return self.json({"ok": True}, HTTPStatus.ACCEPTED)
        video_id, decision = content.get("id", ""), content.get("state")
        domain, note, reviewer = content.get("domain"), content.get("note", ""), content.get("reviewer", "")
        if (not isinstance(video_id, str) or not monitor.ID.fullmatch(video_id)
                or decision not in ("approved", "excluded", "pending")
                or domain not in ("music", "finance", None)
                or decision == "approved" and domain is None
                or not isinstance(note, str) or len(note) > 500
                or not isinstance(reviewer, str) or not 0 < len(reviewer.strip()) <= 60):
            return self.json({"error": "검토자, 판정, 분야를 확인하세요."}, HTTPStatus.BAD_REQUEST)
        if not monitor.review(video_id, domain, decision, reviewer.strip(), note.strip()):
            return self.json({"error": "영상이 없거나 현재 공개되지 않습니다."}, HTTPStatus.NOT_FOUND)
        return self.json({"ok": True})

    def connect_youtube(self, key):
        global KEY
        if not self.can_connect_key() or self.headers.get("Origin") != f"http://{self.headers.get('Host')}":
            return self.json({"error": "로컬 수집 관리 화면에서 연결하세요."}, HTTPStatus.FORBIDDEN)
        if not isinstance(key, str) or not KEY_PATTERN.fullmatch(key.strip()):
            return self.json({"error": "YouTube Data API 키 형식을 확인하세요."}, HTTPStatus.BAD_REQUEST)
        if not UPDATE_LOCK.acquire(blocking=False):
            return self.json({"error": "이미 API 연결 또는 수집을 진행 중입니다."}, HTTPStatus.CONFLICT)
        candidate = key.strip()
        try:
            client = monitor.YouTube(candidate)
            client.get("videoCategories", part="snippet", regionCode="KR")
            save_private_file(KEY_FILE, candidate + "\n")
            KEY = candidate
            worker = threading.Thread(target=collect_and_log, daemon=True)
        except monitor.YouTubeError as exc:
            return self.json({"error": str(exc)}, HTTPStatus.BAD_GATEWAY)
        except OSError:
            LOG.warning("YouTube API 키를 저장하지 못했습니다.")
            return self.json({"error": "서버에 API 키를 저장하지 못했습니다."}, HTTPStatus.INTERNAL_SERVER_ERROR)
        finally:
            UPDATE_LOCK.release()
        worker.start()
        return self.json({"ok": True}, HTTPStatus.ACCEPTED)


def main():
    global ADMIN_PASSWORD, KEY
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8765, type=int)
    parser.add_argument("--once", action="store_true", help="실제 API 수집을 한 번 실행하고 종료")
    parser.add_argument("--no-schedule", action="store_true", help="웹 화면만 실행")
    parser.add_argument("--set-admin-password", action="store_true", help="로컬 관리자 비밀번호 설정")
    args = parser.parse_args()
    if args.set_admin_password:
        if ADMIN:
            parser.error("환경변수 TREND_ADMIN_TOKEN이 관리자 비밀번호로 설정돼 있습니다.")
        password = getpass.getpass("관리자 비밀번호 (12자 이상): ")
        if not 12 <= len(password) <= 256 or password != getpass.getpass("관리자 비밀번호 확인: "):
            parser.error("비밀번호 길이와 두 입력이 같은지 확인하세요.")
        save_admin_password(password)
        print("관리자 비밀번호를 저장했습니다. 서버를 다시 시작하면 적용됩니다.")
        return 0
    ADMIN_PASSWORD = load_admin_password()
    KEY = ENV_KEY or (load_local_key() if CONFIGURED_MODE != "demo" else "")
    if mode() not in {"demo", "live"}:
        parser.error("TREND_MODE는 demo 또는 live여야 합니다.")
    if args.host != "127.0.0.1" and not (ADMIN or ADMIN_PASSWORD):
        parser.error("외부 주소에서 실행하려면 관리자 비밀번호를 설정하세요.")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    monitor.initialize()
    if args.once:
        if not KEY or mode() != "live":
            parser.error("관리자 모드에서 API 키를 저장하거나 YOUTUBE_API_KEY를 설정한 뒤 실제 모드로 실행하세요.")
        if not run_collection():
            return 1
        s = monitor.status()["runs"][0]
        print(f"수집 {s['state']} · 신규 {s['discovered']} · 갱신 {s['updated']} · 검색 {s['calls']}")
        for warning in s["messages"]:
            print(warning)
        return int(s["state"] == "failed")
    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        print(f"Local: http://{args.host}:{server.server_port}/ ({mode()})", flush=True)
        if mode() == "live" and KEY and not args.no_schedule:
            s = monitor.status()
            last = next((r for r in s["runs"] if r["state"] in {"ok", "partial", "failed"}), None)
            slot = monitor.iso(monitor.utcnow().replace(minute=0, second=0, microsecond=0))
            threading.Thread(target=background, args=(not last or last["started"] < slot,), daemon=True).start()
        elif CONFIGURED_MODE != "demo" and not args.no_schedule:
            threading.Thread(target=background, args=(False,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
