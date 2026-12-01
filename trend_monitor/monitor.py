"""YouTube discovery, review and hourly statistics for the trend monitor."""
import html
import json
import os
import re
import socket
import sqlite3
import ssl
import sys
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("TREND_DB", ROOT / "var" / "trend.sqlite3"))
DOMAIN = {"music": "음악", "finance": "경제·금융"}
RULES = (
    ("music-main", "music", "뮤직비디오|공식 MV|official music video|음악방송"),
    ("finance-main", "finance", "경제뉴스|금융시장|주식시장|증시전망"),
)
ROTATION = (
    ("music-stage", "music", "라이브 클립|퍼포먼스 비디오|음악방송 무대"),
    ("finance-economy", "finance", "환율 전망|기준금리|물가|경제 전망"),
    ("music-audio", "music", "official audio|lyric video|공식 음원"),
    ("finance-invest", "finance", "주식 전망|채권시장|투자 분석|부동산 시장"),
)
ID = re.compile(r"^[a-zA-Z0-9_-]{11}$")
CHANNEL_ID = re.compile(r"^UC[a-zA-Z0-9_-]{22}$")
URL = re.compile(r"(?:https?://|www\.)\S+", re.I)
TAG = re.compile(r"(?<!\S)#\w+")
MUSIC = re.compile(r"뮤직비디오|공식\s*음원|퍼포먼스\s*비디오|음악방송|리릭\s*비디오|라이브\s*클립|\b(?:MV|music video|official audio|lyric video|performance video|live clip)\b", re.I)
FINANCE = re.compile(r"환율|금리|채권|주식|증시|금융|코스피|나스닥|물가|경제|부동산|인플레이션|연준|\b(?:market|stocks|inflation)\b", re.I)
EXCLUDE_TITLE = re.compile(r"모음집|연속재생|플레이리스트|\b(?:playlist|medley|compilation)\b|인터뷰|리액션|브이로그|\b(?:interview|reaction|vlog)\b", re.I)
CHECK_TITLE = re.compile(r"팬\s*편집|커버|리뷰|해설|광고|협찬|종목\s*추천|회원\s*모집|\b(?:fan edit|cover|review|teaser|trailer|shorts?)\b", re.I)
OFFICIAL_FORMAT = re.compile(r"공식\s*(?:영상|MV|음원)|\bofficial\s+(?:music video|mv|audio)\b", re.I)
FINANCE_FORMAT = re.compile(r"(?:증시|시장|금융|경제)\s*(?:브리핑|전망|뉴스|분석|정리)|금리\s*결정|경제\s*지표")
COUNTS = ("views", "likes", "comments")
RETENTION = 30
TRACK_DAYS = 7
SEARCH_BUDGET = max(0, int(os.environ.get("YOUTUBE_SEARCH_BUDGET", "90")))

SCHEMA = """
CREATE TABLE IF NOT EXISTS videos(
 id TEXT PRIMARY KEY, domain TEXT, proposed_domain TEXT, state TEXT NOT NULL,
 reason TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL, channel_id TEXT,
 channel TEXT, thumbnail TEXT, published TEXT NOT NULL, duration INTEGER,
 hashtag INTEGER, first_seen TEXT NOT NULL, refreshed TEXT NOT NULL,
 available INTEGER NOT NULL DEFAULT 1, reviewer TEXT, reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS videos_by_date ON videos(published DESC);
CREATE TABLE IF NOT EXISTS observations(
 video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
 observed_at TEXT NOT NULL, slot TEXT NOT NULL,
 views INTEGER, likes INTEGER, comments INTEGER,
 PRIMARY KEY(video_id, slot)
);
CREATE INDEX IF NOT EXISTS observations_by_time ON observations(observed_at);
CREATE TABLE IF NOT EXISTS channels(
 id TEXT PRIMARY KEY, domain TEXT NOT NULL, uploads TEXT, checked TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS search_state(
 query_id TEXT PRIMARY KEY, through_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_usage(
 quota_day TEXT PRIMARY KEY, search_calls INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS runs(
 id INTEGER PRIMARY KEY, started TEXT NOT NULL, finished TEXT, state TEXT NOT NULL,
 discovered INTEGER DEFAULT 0, updated INTEGER DEFAULT 0, calls INTEGER DEFAULT 0,
 messages TEXT NOT NULL DEFAULT '[]'
);
"""


def utcnow():
    return datetime.now(timezone.utc)


def iso(value):
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize():
    with connect() as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(SCHEMA)
        db.execute("UPDATE runs SET state='interrupted', finished=? WHERE state='running'", (iso(utcnow()),))
    purge()


def purge():
    cutoff = iso(utcnow() - timedelta(days=RETENTION))
    with connect() as db:
        db.execute("DELETE FROM observations WHERE observed_at < ?", (cutoff,))
        db.execute("DELETE FROM videos WHERE refreshed < ?", (cutoff,))
        db.execute("DELETE FROM runs WHERE started < ?", (cutoff,))


def batches(values, limit=50):
    for start in range(0, len(values), limit):
        yield values[start:start + limit]


def duration_seconds(value):
    match = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", value or "")
    if not match or not any(match.groups()):
        return None
    return sum(int(n or 0) * scale for n, scale in zip(match.groups(), (86400, 3600, 60, 1)))


def tags(text):
    return {tag.casefold() for tag in TAG.findall(URL.sub(" ", text or ""))}


def classify(video, sources):
    snippet = video.get("snippet", {})
    title = html.unescape(snippet.get("title", ""))
    description = html.unescape(snippet.get("description", ""))
    labels = tags(title) | tags(description)
    live = video.get("liveStreamingDetails", {})
    duration = duration_seconds(video.get("contentDetails", {}).get("duration"))
    if snippet.get("liveBroadcastContent") in {"live", "upcoming"}:
        return None, "excluded", "진행 중이거나 예정된 라이브"
    if labels.intersection({"#short", "#shorts", "#쇼츠"}):
        return None, "excluded", "제목·설명에서 Shorts 표기 확인"
    if live.get("actualStartTime") and live.get("actualEndTime") and duration is not None and duration >= 21600:
        return None, "excluded", "6시간 이상 라이브 다시보기"
    if video.get("status", {}).get("madeForKids") is True:
        return None, "excluded", "아동용 동영상"
    if MUSIC.search(title) and EXCLUDE_TITLE.search(title):
        return "music", "pending", "음악 형식과 모음·부수 콘텐츠 신호가 함께 있음"
    music = bool(MUSIC.search(title))
    finance = bool(FINANCE.search(title))
    if music and finance:
        return None, "pending", "음악과 경제·금융 신호가 함께 있음"
    proposed = "music" if music else "finance" if finance else next(iter(sources)) if len(sources) == 1 else None
    if not proposed:
        return None, "pending", "제목에서 분야를 확정할 근거가 부족함"
    if not re.search(r"[가-힣]", title + " " + description):
        return proposed, "pending", "한국어 중심 여부 확인 필요"
    if not music and not finance:
        return proposed, "pending", "검색 또는 채널 단서만 있어 영상 주제 확인 필요"
    if EXCLUDE_TITLE.search(title) or CHECK_TITLE.search(title):
        return proposed, "pending", "편집·홍보·부수 콘텐츠에 해당하는지 확인 필요"
    if (snippet.get("defaultAudioLanguage") or "").lower().split("-")[0] == "ko" and len(re.findall(r"[가-힣]", title)) >= 5:
        if proposed == "music" and OFFICIAL_FORMAT.search(title) and not live.get("actualStartTime"):
            return proposed, "approved", "한글 제목·한국어 오디오·공식 단일곡 형식 표시"
        if proposed == "finance" and FINANCE_FORMAT.search(title) and len(set(FINANCE.findall(title))) >= 2:
            return proposed, "approved", "한글 제목·한국어 오디오·복수 경제 신호와 설명 형식 표시"
    return proposed, "pending", "콘텐츠 형식과 한국어 중심 여부 검토 필요"


def pacific_date(now):
    """미국 태평양 시간 날짜. Windows처럼 시간대 데이터가 없으면 미국 서머타임 규칙으로 계산한다."""
    try:
        return now.astimezone(ZoneInfo("America/Los_Angeles")).date()
    except ZoneInfoNotFoundError:
        now = now.astimezone(timezone.utc)
        march = datetime(now.year, 3, 8, 10, tzinfo=timezone.utc)      # 3월 둘째 일요일 02:00 PST
        november = datetime(now.year, 11, 1, 9, tzinfo=timezone.utc)   # 11월 첫째 일요일 02:00 PDT
        dst_start = march + timedelta(days=(6 - march.weekday()) % 7)
        dst_end = november + timedelta(days=(6 - november.weekday()) % 7)
        offset = -7 if dst_start <= now < dst_end else -8
        return (now + timedelta(hours=offset)).date()


def quota_day():
    return pacific_date(utcnow()).isoformat()


class YouTubeError(Exception):
    pass


class QuotaError(YouTubeError):
    pass


def youtube_tls_context():
    context = ssl.create_default_context()
    defaults = ssl.get_default_verify_paths()
    mac_bundle = Path("/etc/ssl/cert.pem")
    if sys.platform == "darwin" and not (defaults.cafile or defaults.capath) and mac_bundle.is_file():
        context.load_verify_locations(cafile=str(mac_bundle))
    return context


class YouTube:
    def __init__(self, key):
        self.key = key
        self.search_calls = 0
        self.tls_context = youtube_tls_context()

    def get(self, endpoint, **params):
        if endpoint == "search":
            day = quota_day()
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                db.execute("INSERT OR IGNORE INTO api_usage(quota_day) VALUES (?)", (day,))
                changed = db.execute(
                    "UPDATE api_usage SET search_calls=search_calls+1 WHERE quota_day=? AND search_calls<?",
                    (day, SEARCH_BUDGET),
                ).rowcount
            if not changed:
                raise QuotaError("서비스의 일일 검색 예산에 도달했습니다.")
            self.search_calls += 1
        request = Request(
            "https://www.googleapis.com/youtube/v3/" + endpoint + "?" + urlencode(params),
            headers={"x-goog-api-key": self.key, "Accept": "application/json"},
        )
        try:
            with urlopen(request, timeout=12, context=self.tls_context) as response:
                return json.load(response)
        except HTTPError as exc:
            try:
                error = json.load(exc)["error"]
                reasons = {entry.get("reason") for entry in error.get("errors", []) + error.get("details", [])
                           if isinstance(entry, dict)}
            except (ValueError, KeyError, TypeError, AttributeError):
                reasons = set()
            if reasons & {"quotaExceeded", "dailyLimitExceeded", "dailyLimitExceededUnreg"}:
                raise QuotaError("YouTube의 일일 API 할당량에 도달했습니다.") from None
            if reasons & {"keyInvalid", "API_KEY_INVALID"}:
                raise YouTubeError("Google에서 API 키를 확인하지 못했습니다. 기존 키를 다시 복사해 주세요.") from None
            if reasons & {"accessNotConfigured", "SERVICE_DISABLED"}:
                raise YouTubeError("이 키가 속한 Google Cloud 프로젝트에서 YouTube Data API v3 사용 설정을 확인해 주세요.") from None
            if reasons & {"ipRefererBlocked", "API_KEY_HTTP_REFERRER_BLOCKED", "API_KEY_IP_ADDRESS_BLOCKED", "API_KEY_SERVICE_BLOCKED"}:
                raise YouTubeError("Google에서 이 서버의 요청을 키 제한 설정으로 차단했습니다. 키의 애플리케이션 및 API 제한을 확인해 주세요.") from None
            raise YouTubeError(f"YouTube {endpoint} 요청 실패 (HTTP {exc.code}).") from None
        except URLError as exc:
            reason = exc.reason
            if isinstance(reason, ssl.SSLCertVerificationError):
                message = "YouTube 연결에서 HTTPS 인증서를 검증하지 못했습니다."
            elif isinstance(reason, socket.gaierror):
                message = "YouTube 서버 주소를 확인하지 못했습니다. 인터넷 연결을 확인해 주세요."
            elif isinstance(reason, TimeoutError):
                message = "YouTube 서버에 연결하는 시간이 초과됐습니다. 잠시 뒤 다시 시도해 주세요."
            else:
                message = "YouTube 서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요."
            raise YouTubeError(message) from None
        except TimeoutError:
            raise YouTubeError("YouTube 응답 대기 시간이 초과됐습니다. 잠시 뒤 다시 시도해 주세요.") from None
        except OSError:
            raise YouTubeError("YouTube 응답을 읽는 중 연결이 끊겼습니다. 잠시 뒤 다시 시도해 주세요.") from None
        except ValueError:
            raise YouTubeError("YouTube 응답 형식이 예상과 다릅니다. 잠시 뒤 다시 시도해 주세요.") from None


def record(video, sources, now, slot):
    video_id = video.get("id", "")
    if not ID.fullmatch(video_id):
        return False
    snippet = video.get("snippet", {})
    published = snippet.get("publishedAt")
    if not published:
        return False
    try:
        published = iso(datetime.fromisoformat(published))
    except (TypeError, ValueError):
        return False
    channel_id = snippet.get("channelId")
    thumbs = snippet.get("thumbnails", {})
    thumbnail = next((thumbs[k]["url"] for k in ("high", "medium", "default") if thumbs.get(k, {}).get("url")), None)
    proposed, state, reason = classify(video, sources)
    public = video.get("status", {}).get("privacyStatus") == "public"
    details = video.get("contentDetails", {})
    desc = snippet.get("description")
    statistics = video.get("statistics", {})

    def count(name):
        value = statistics.get(name)
        return int(value) if isinstance(value, (str, int)) and str(value).isdigit() else None

    with connect() as db:
        prior = db.execute("SELECT domain, proposed_domain, reviewer, source FROM videos WHERE id=?", (video_id,)).fetchone()
        if not sources and not proposed and prior and state == "pending":
            proposed = prior["proposed_domain"]
        if prior and prior["reviewer"]:
            domain = prior["domain"]
        else:
            domain = proposed if state == "approved" else None
        source = " · ".join(sorted(set(sources.values()))) if sources else prior["source"] if prior else "상세 조회"
        if not public:
            db.execute("UPDATE videos SET available=0 WHERE id=?", (video_id,))
            return False
        db.execute(
            """INSERT INTO videos(id,domain,proposed_domain,state,reason,source,title,channel_id,channel,
                         thumbnail,published,duration,hashtag,first_seen,refreshed,available)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)
               ON CONFLICT(id) DO UPDATE SET
                domain=CASE WHEN videos.reviewer IS NULL THEN excluded.domain ELSE videos.domain END,
                proposed_domain=excluded.proposed_domain, source=excluded.source, title=excluded.title,
                channel_id=excluded.channel_id, channel=excluded.channel, thumbnail=excluded.thumbnail,
                duration=excluded.duration, hashtag=excluded.hashtag, refreshed=excluded.refreshed,
                available=1, state=CASE WHEN videos.reviewer IS NULL THEN excluded.state ELSE videos.state END,
                reason=CASE WHEN videos.reviewer IS NULL THEN excluded.reason ELSE videos.reason END""",
            (video_id, domain, proposed, state, reason, source, html.unescape(snippet.get("title", "")),
             channel_id, snippet.get("channelTitle"), thumbnail, published, duration_seconds(details.get("duration")),
             int(bool(tags(desc))) if desc is not None else None, iso(now), iso(now)),
        )
        db.execute(
            """INSERT INTO observations VALUES(?,?,?,?,?,?) ON CONFLICT(video_id,slot) DO UPDATE SET
               observed_at=excluded.observed_at,views=excluded.views,likes=excluded.likes,comments=excluded.comments""",
            (video_id, iso(now), slot, count("viewCount"), count("likeCount"), count("commentCount")),
        )
        if domain and channel_id and CHANNEL_ID.fullmatch(channel_id) and (state == "approved" or prior and prior["reviewer"] and prior["domain"]):
            db.execute("INSERT OR IGNORE INTO channels(id,domain) VALUES(?,?)", (channel_id, domain))
    return True


def collect(client):
    began = utcnow()
    slot = iso(began.replace(minute=0, second=0, microsecond=0))
    cutoff = iso(began - timedelta(days=TRACK_DAYS))
    problems, candidates, completed_queries = [], {}, []
    with connect() as db:
        run_id = db.execute("INSERT INTO runs(started,state) VALUES(?,'running')", (iso(began),)).lastrowid

    def add(video_id, domain, source):
        if isinstance(video_id, str) and ID.fullmatch(video_id):
            candidates.setdefault(video_id, {})[domain] = source

    try:
        for query_id, domain, query in (*RULES, ROTATION[int(began.timestamp() // 3600) % len(ROTATION)]):
            with connect() as db:
                state = db.execute("SELECT through_at FROM search_state WHERE query_id=?", (query_id,)).fetchone()
            start = max(began - timedelta(days=TRACK_DAYS), datetime.fromisoformat(state[0]) - timedelta(hours=3)) if state else began - timedelta(hours=48)
            try:
                response = client.get("search", part="snippet", type="video", q=query,
                                      maxResults=50, publishedAfter=iso(start), publishedBefore=iso(began),
                                      regionCode="KR", relevanceLanguage="ko", order="date")
                for item in response.get("items", []):
                    add(item.get("id", {}).get("videoId"), domain, "검색 · " + query.replace("|", " / "))
                if response.get("nextPageToken"):
                    problems.append(f"{DOMAIN[domain]} 검색에 추가 페이지가 있어 일부 후보만 탐색했습니다.")
                completed_queries.append(query_id)
            except QuotaError as exc:
                problems.append(str(exc))
                break
            except YouTubeError as exc:
                problems.append(str(exc))

        with connect() as db:
            channels = list(db.execute("SELECT * FROM channels ORDER BY checked ASC LIMIT 16"))
        for channel in channels:
            try:
                playlist = channel["uploads"]
                if not playlist:
                    result = client.get("channels", part="contentDetails", id=channel["id"])
                    playlist = next((item.get("contentDetails", {}).get("relatedPlaylists", {}).get("uploads")
                                     for item in result.get("items", [])), None)
                if playlist:
                    result = client.get("playlistItems", part="contentDetails", playlistId=playlist, maxResults=15)
                    for item in result.get("items", []):
                        detail = item.get("contentDetails", {})
                        if detail.get("videoPublishedAt", "") >= cutoff:
                            add(detail.get("videoId"), channel["domain"], "확인한 채널의 업로드")
                with connect() as db:
                    db.execute("UPDATE channels SET uploads=?, checked=? WHERE id=?", (playlist, iso(began), channel["id"]))
            except YouTubeError as exc:
                problems.append(str(exc))
                if isinstance(exc, QuotaError):
                    break

        with connect() as db:
            recent = [r["id"] for domain in DOMAIN for r in db.execute(
                """SELECT id FROM videos WHERE published>=? AND available=1 AND state!='excluded'
                   AND COALESCE(domain,proposed_domain)=? ORDER BY state='approved' DESC, published DESC LIMIT 200""", (cutoff, domain))]
            known = {r["id"] for r in db.execute("SELECT id FROM videos")}
        updated, discovered, detail_ok = 0, 0, True
        for group in batches(list(dict.fromkeys([*candidates, *recent]))):
            try:
                response = client.get("videos", part="snippet,contentDetails,statistics,liveStreamingDetails,status", id=",".join(group))
            except YouTubeError as exc:
                problems.append(str(exc))
                detail_ok = False
                continue
            items = response.get("items", [])
            item_ids = {v.get("id") for v in items}
            observed = utcnow()
            for video in items:
                video_id = video.get("id")
                if record(video, candidates.get(video_id, {}), observed, slot):
                    updated += 1
                    discovered += video_id not in known
                    known.add(video_id)
            with connect() as db:
                db.executemany("UPDATE videos SET available=0 WHERE id=?", [(i,) for i in group if i not in item_ids])
        with connect() as db:
            if detail_ok:
                db.executemany("INSERT OR REPLACE INTO search_state VALUES(?,?)",
                               [(query, iso(began)) for query in completed_queries])
            state = ("partial" if updated or completed_queries else "failed") if problems else "ok"
            db.execute("""UPDATE runs SET finished=?,state=?,discovered=?,updated=?,calls=?,messages=? WHERE id=?""",
                       (iso(utcnow()), state, discovered, updated, client.search_calls,
                        json.dumps(list(dict.fromkeys(problems)), ensure_ascii=False), run_id))
    except Exception:
        with connect() as db:
            db.execute("UPDATE runs SET finished=?,state='failed',messages=? WHERE id=?",
                       (iso(utcnow()), json.dumps(["수집 작업이 중단됐습니다. 서버 기록을 확인하세요."], ensure_ascii=False), run_id))
        raise
    finally:
        purge()


def video_rows(states):
    keys = ",".join("?" for _ in states)
    with connect() as db:
        rows = [dict(row) for row in db.execute(
            f"""SELECT * FROM videos WHERE state IN ({keys}) AND available=1
                AND refreshed>=? AND published>=? ORDER BY published DESC""",
            (*states, iso(utcnow() - timedelta(days=RETENTION)), iso(utcnow() - timedelta(days=TRACK_DAYS))),
        )]
        obs = db.execute(
            f"""SELECT * FROM (
                SELECT o.*, ROW_NUMBER() OVER(PARTITION BY video_id ORDER BY observed_at DESC) AS seq
                FROM observations o JOIN videos v ON o.video_id=v.id
                WHERE v.state IN ({keys}) AND v.available=1 AND v.published>=? AND o.observed_at>=?
                ) WHERE seq<=2 ORDER BY seq""",
            (*states, iso(utcnow() - timedelta(days=TRACK_DAYS)), iso(utcnow() - timedelta(days=RETENTION))),
        )
        points = {}
        for point in obs:
            points.setdefault(point["video_id"], []).append({key: point[key] for key in (*COUNTS, "observed_at")})
    for row in rows:
        row["points"] = points.get(row["id"], [])
    return rows


def history(video_id):
    with connect() as db:
        rows = db.execute(
            """SELECT observed_at,views,likes,comments FROM observations
               JOIN videos ON videos.id=observations.video_id
               WHERE video_id=? AND observed_at>=? AND available=1 AND state='approved'
               ORDER BY observed_at DESC LIMIT 168""",
            (video_id, iso(utcnow() - timedelta(days=RETENTION))),
        )
        return [dict(row) for row in rows][::-1]


def review(video_id, domain, state, reviewer, note):
    with connect() as db:
        row = db.execute("SELECT channel_id FROM videos WHERE id=? AND available=1", (video_id,)).fetchone()
        if not row:
            return False
        db.execute("UPDATE videos SET domain=?,state=?,reviewer=?,reviewed_at=?,reason=? WHERE id=?",
                   (domain, state, reviewer, iso(utcnow()), note or "연구자 검토", video_id))
        channel = row["channel_id"] or ""
        if state == "approved" and CHANNEL_ID.fullmatch(channel):
            db.execute("INSERT OR IGNORE INTO channels(id,domain) VALUES(?,?)", (channel, domain))
    return True


def status():
    with connect() as db:
        runs = [dict(r) for r in db.execute("SELECT * FROM runs ORDER BY id DESC LIMIT 10")]
        usage = db.execute("SELECT search_calls FROM api_usage WHERE quota_day=?", (quota_day(),)).fetchone()
        last = db.execute("SELECT MAX(finished) FROM runs WHERE state IN ('ok','partial')").fetchone()[0]
        latest_observation = db.execute("SELECT MAX(observed_at) FROM observations").fetchone()[0]
        channels = db.execute("SELECT COUNT(*) FROM channels").fetchone()[0]
    for run in runs:
        run["messages"] = json.loads(run["messages"])
    return dict(runs=runs, last_success=last, latest_observation=latest_observation,
                search_calls=usage[0] if usage else 0, search_budget=SEARCH_BUDGET, channels=channels)
