"""Illustrative sample used when the live collector has no API key."""
from datetime import timedelta

from monitor import iso, utcnow

START = utcnow().replace(minute=0, second=0, microsecond=0)
EXAMPLES = (
    ("music", "잔향 (Afterglow) | Official Music Video", "모노레코드", 225, 128420, 4862, 382, 8420, 19, 1, 0),
    ("finance", "환율은 왜 다시 움직일까? 이번 주 시장 정리", "마켓노트", 930, 86210, 1846, 296, 6130, 11, 1, 1),
    ("music", "새벽의 파편 | Studio Live Session", "밤의 스튜디오", 248, 55120, 2414, 208, 4080, 27, 0, 2),
    ("music", "PLATFORM | Choreography Performance", "플랫폼 스테이지", 195, 79860, 3790, 460, 3720, 32, 1, 3),
    ("finance", "기준금리 동결, 예금과 채권에 미치는 영향", "경제의 문장", 1295, 49310, 1124, 181, 2860, 21, 0, 4),
    ("music", "여름이 끝나면 | Live Clip", "블루아워", 283, 36012, 2052, 119, 2450, 39, 1, 5),
    ("finance", "코스피 마감 브리핑 | 오늘의 세 가지 숫자", "마켓노트", 645, 31802, 615, 92, 1720, 16, 1, 1),
    ("music", "Paper Moon | Lyric Video", "모노레코드", 210, 26490, 1420, 74, 1390, 70, 0, 2),
    ("finance", "물가 발표 전 확인할 경제 지표", "이코노미 데스크", 450, 18300, 322, 58, 910, 51, 0, 4),
    ("music", "느린 파도 | Official Audio", "밤의 스튜디오", 302, 11760, 501, 18, 740, 56, 0, 5),
    ("finance", "채권 가격과 금리, 사례로 이해하기", "경제의 문장", 1130, 13540, 400, 50, 620, 48, 1, 1),
    ("finance", "미국 고용 지표가 국내 증시에 전하는 신호", "마켓노트", 1004, 21400, 455, 74, 510, 61, 1, 4),
)
PROFILES = [0, .028, .055, .083, .123, .183, .239, .303, .367, .433, .503,
            .603, .644, .688, .734, .784, .834, .877, .934, 1]


def data():
    videos, histories = [], {}
    for i, (domain, title, channel, duration, views, likes, comments, delta, age, hashtag, art) in enumerate(EXAMPLES):
        video_id = f"sample-{i + 1:02d}"
        length = min(age, len(PROFILES))
        points = []
        for j, phase in enumerate(PROFILES[-length:]):
            stamp = iso(START - timedelta(hours=length - j - 1))
            difference = int(delta * (1 - phase) / (1 - PROFILES[-2]))
            factor = max(0.03, (views - difference) / views)
            points.append(dict(slot=stamp, observed_at=stamp, views=round(views * factor),
                               likes=round(likes * factor ** 1.12), comments=round(comments * factor ** 1.28)))
        histories[video_id] = points
        videos.append(dict(id=video_id, domain=domain, title=title, channel=channel, duration=duration,
                           published=iso(START - timedelta(hours=age)), hashtag=hashtag,
                           thumbnail=f"/static/thumb-{art}.jpg", source="시연용 예시",
                           state="approved", reason="시연용 예시", points=points[-2:][::-1]))
    return videos, histories
