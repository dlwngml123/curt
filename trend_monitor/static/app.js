const app = document.querySelector('#app');
const notice = document.querySelector('#message');
const names = { music: '음악', finance: '경제·금융' };
const colors = { music: '#a0442b', finance: '#295f67' };
const counts = { views: '조회수', likes: '좋아요', comments: '댓글' };
const labels = { ...counts, likeRate: '좋아요율', commentRate: '댓글률', growth: '최근 조회 변화', new: '최신 업로드', likeGrowth: '최근 좋아요 변화', commentGrowth: '최근 댓글 변화' };
const decisions = { pending: '검토 필요', approved: '포함', excluded: '제외' };
const serviceName = document.querySelector('.brand').getAttribute('aria-label');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const integer = new Intl.NumberFormat('ko-KR');
const stamp = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hm = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
const hour = 60 * 60 * 1000;
const number = value => value == null ? '—' : integer.format(value);
const signed = value => value == null ? '—' : (value > 0 ? '+' : '') + number(value);
const rate = (row, key) => row?.views > 0 && row[key] != null ? 100 * row[key] / row.views : null;
const fmtRate = value => value == null ? '—' : value.toFixed(2) + '%';
const date = value => value ? stamp.format(new Date(value)) : '—';
const valid = (a, b) => a != null && b != null;
const current = video => video.points?.[0] || {};
const previous = video => video.points?.[1] || {};
const gap = video => valid(current(video).observed_at, previous(video).observed_at)
  ? (Date.parse(current(video).observed_at) - Date.parse(previous(video).observed_at)) / 60000 : null;
const change = (video, key) => valid(current(video)[key], previous(video)[key]) && gap(video) > 0
  ? current(video)[key] - previous(video)[key] : null;
const videoLink = id => /^[-_A-Za-z0-9]{11}$/.test(id) ? 'https://www.youtube.com/watch?v=' + id : '';
const timeLabel = seconds => seconds == null ? '길이 미제공' : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
const state = {
  screen: 'trends', domain: 'all', sort: 'new', query: '', range: 'all', length: 'all',
  hashtag: 'all', validMetric: 'all', advanced: false, page: 0, selected: null, metric: 'views',
  compareMetric: 'views', adminReady: false, adminConfigured: false, reviewFilter: 'pending', reviewPage: 0, history: new Map(),
  info: null, videos: [], comparison: null, manage: null, loadError: '', chartDraw: null, manageMessage: '',
};
const PER_PAGE = 20;

function comparisonWindow(videos, refreshed) {
  const minute = timestamp => Math.floor(Date.parse(timestamp) / 60000);
  const latest = minute(refreshed);
  if (!Number.isFinite(latest)) return null;
  const windows = new Map();
  for (const video of videos) {
    const end = minute(current(video).observed_at);
    const start = minute(previous(video).observed_at);
    // Group by the displayed minutes so the combined total has one identifiable period.
    if (end > latest || end < latest - 2 || !(start <= end) || !(gap(video) > 0)) continue;
    if (!['views', 'likes', 'comments'].some(key => Number.isFinite(change(video, key)))) continue;
    const key = start + '/' + end;
    if (!windows.has(key)) windows.set(key, { start, end, ids: new Set() });
    windows.get(key).ids.add(video.id);
  }
  return [...windows.values()].sort((a, b) => b.ids.size - a.ids.size || b.end - a.end || b.start - a.start)[0] || null;
}

function observationPeriod(start, end) {
  const before = new Date(start);
  const after = new Date(end);
  const endLabel = day.format(before) === day.format(after) ? hm.format(after) : date(after);
  if (date(before) === date(after)) return date(before) + ' KST (1분 미만 간격)';
  return date(before) + ' ~ ' + endLabel + ' KST';
}

function recentChange(video, key) {
  return state.comparison?.ids.has(video.id) ? change(video, key) : null;
}

function recentPeriod() {
  const window = state.comparison;
  return window ? observationPeriod(window.start * 60000, window.end * 60000) : '';
}

async function api(path, body) {
  const options = { headers: {} };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) {
    const error = new Error(payload.error || '요청을 처리하지 못했습니다.');
    error.status = response.status;
    throw error;
  }
  return payload;
}
const ageHours = video => Math.max(0, (Date.parse(state.info?.now || new Date()) - Date.parse(video.published)) / 3600000);
function age(video) {
  const hours = ageHours(video);
  if (!Number.isFinite(hours)) return '공개 시각 미제공';
  if (hours < 1) return '1시간 미만';
  return hours < 24 ? Math.floor(hours) + '시간 전' : Math.floor(hours / 24) + '일 전';
}
function option(value, label, selected) {
  return '<option value="' + escape(value) + '"' + (selected === value ? ' selected' : '') + '>' + escape(label) + '</option>';
}
// Lucian UX/UI Prompt #416 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#416
function segmented(choices, key, selected, label) {
  const index = choices.findIndex(([value]) => value === selected);
  return '<div class="ux u416 tabs" role="group" aria-label="' + escape(label) + '" style="--segments:' + choices.length + ';--segment:' + Math.max(0, index) + '">' +
    choices.map(([value, text]) => '<button class="u416-tab" type="button" data-' + key + '="' + escape(value) +
      '" aria-pressed="' + (value === selected) + '">' + escape(text) + '</button>').join('') + '</div>';
}
function valueOf(video, key) {
  if (key === 'likeRate') return rate(current(video), 'likes');
  if (key === 'commentRate') return rate(current(video), 'comments');
  if (key === 'growth') return recentChange(video, 'views');
  if (key === 'likeGrowth') return recentChange(video, 'likes');
  if (key === 'commentGrowth') return recentChange(video, 'comments');
  if (key === 'new') return Date.parse(video.published);
  return current(video)[key] ?? null;
}
function filterVideos(applyDomain = true, metric = state.validMetric) {
  const query = state.query.trim().toLowerCase();
  return state.videos.filter(v => {
    if (applyDomain && state.domain !== 'all' && v.domain !== state.domain) return false;
    if (query && !((v.title + ' ' + (v.channel || '')).toLowerCase().includes(query))) return false;
    if (state.range !== 'all' && ageHours(v) > Number(state.range)) return false;
    if (state.length !== 'all') {
      if (v.duration == null) return false;
      if (state.length === 'short' && v.duration >= 300) return false;
      if (state.length === 'middle' && (v.duration < 300 || v.duration >= 900)) return false;
      if (state.length === 'long' && v.duration < 900) return false;
    }
    if (state.hashtag !== 'all' && v.hashtag !== Number(state.hashtag)) return false;
    return metric === 'all' || Number.isFinite(valueOf(v, metric));
  });
}
function sortedVideos() {
  return filterVideos().sort((a, b) => {
    const x = valueOf(a, state.sort);
    const y = valueOf(b, state.sort);
    return (y ?? -Infinity) - (x ?? -Infinity) || Date.parse(b.published) - Date.parse(a.published);
  });
}

function shell() {
  const display = {
    trends: ['수집 영상 목록', '최근 공개된 영상부터 보고, 영상별 조회수·좋아요·댓글의 변화를 확인합니다.'],
    compare: ['음악·경제금융 반응 비교', '같은 공개 시점과 영상 길이 조건으로 두 분야의 조회와 댓글 반응을 비교합니다.'],
    manage: ['관리자 모드', 'YouTube API 연결, 수집 실행 및 콘텐츠 검토를 관리합니다.'],
  }[state.screen];
  document.title = display[0] + ' | ' + serviceName;
  document.querySelector('#page-title').textContent = display[0];
  document.querySelector('#page-summary').textContent = display[1];
  document.querySelectorAll('[data-nav]').forEach(a => {
    if (a.dataset.nav === state.screen) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const info = state.info;
  const stale = info?.refreshed && Date.parse(info.now) - Date.parse(info.refreshed) > 75 * 60000;
  document.querySelector('#header-state').textContent = !info ? '연결 확인' : info.mode === 'demo' ? '시연 모드' : !info.ready ? '연결 대기' : stale ? '갱신 지연' : '1시간 갱신';
  document.querySelector('.clock').dataset.live = String(info?.mode === 'live' && info.ready && !!info.refreshed && !stale);
  const datebox = document.querySelector('#datebox');
  datebox.hidden = !info?.refreshed || info.mode === 'demo';
  if (!datebox.hidden) {
    const collected = new Date(info.refreshed);
    datebox.innerHTML = '<span>마지막 수집 · KST</span><b>' + day.format(collected).replaceAll('-', '.') + ' ' + hm.format(collected) + '</b>';
  }
  document.querySelector('#footer-source').textContent = info?.mode === 'demo'
    ? '시연 자료 · 실제 유튜브 통계 아님' : '데이터 출처 · YouTube Data API';
  const text = state.loadError || (!info ? '' : info.mode === 'demo'
    ? '시연 모드입니다. 아래 영상과 수치는 화면 확인용 예시입니다.'
    : !info.ready ? 'YouTube API 키를 연결하면 수집을 시작할 수 있습니다.'
    : info.refreshed ? '' : '첫 수집이 완료되면 영상이 표시됩니다.');
  notice.hidden = !text;
  notice.textContent = text;
}

function controls(showSort) {
  // Lucian UX/UI Prompt #092 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#092
  const search = '<label class="ux field u092-q"><span aria-hidden="true" class="search-mark"></span>' +
    '<input class="u092-in" type="search" id="query" aria-label="제목 또는 채널 검색" placeholder="제목 또는 채널 검색" value="' + escape(state.query) + '"></label>';
  const sort = showSort ? '<select aria-label="영상 정렬" id="sort">' +
      (state.info.analytics ? ['new', 'growth', 'views', 'likeRate', 'commentRate', 'likeGrowth', 'commentGrowth'] : ['new', 'growth', 'views', 'likeGrowth', 'commentGrowth']).map(k => option(k, labels[k] + '순', state.sort)).join('') + '</select>'
    : '';
  return '<div class="controls"><div class="tools">' + search + sort +
    '<select aria-label="공개 시점" id="range">' +
    [['all', '전체 공개 시점'], ['24', '최근 24시간'], ['72', '최근 3일']].map(([v, l]) => option(v, l, state.range)).join('') + '</select>' +
    (showSort ? '<button type="button" class="plain-button" id="advanced-toggle" aria-expanded="' + state.advanced + '">상세 필터</button>' : '') + '</div>' +
    (state.advanced || !showSort ? '<div class="advanced">' +
    '<select aria-label="영상 길이" id="length">' +
    [['all', '길이 전체'], ['short', '5분 미만'], ['middle', '5~15분 미만'], ['long', '15분 이상']].map(([v, l]) => option(v, l, state.length)).join('') + '</select>' +
    (state.info.analytics ? '<select aria-label="설명란 해시태그" id="hashtag">' +
    [['all', '해시태그 전체'], ['1', '해시태그 있음'], ['0', '해시태그 없음']].map(([v, l]) => option(v, l, state.hashtag)).join('') + '</select>' : '') +
    metricSelect(showSort) + '</div>' : '') + '</div>';
}

function metricSelect(applyDomain) {
  const candidates = filterVideos(applyDomain, 'all');
  const options = [['all', '수집 상태 전체', candidates.length]];
  for (const key of [...Object.keys(counts), ...(state.info.analytics ? ['likeRate', 'commentRate'] : [])]) {
    const available = candidates.filter(video => Number.isFinite(valueOf(video, key))).length;
    options.push([key, labels[key] + ' 확인 가능', available]);
  }
  const redundantOnCompare = !applyDomain && options.every(([, , count]) => count === candidates.length);
  return '<select id="validMetric" aria-label="지표 수집 여부"' + (redundantOnCompare ? ' hidden' : '') + '>' + options.map(([key, label, count]) =>
    option(key, label + ' (' + number(count) + '개)', state.validMetric)).join('') + '</select>';
}

function thumb(video) {
  const url = String(video.thumbnail || '');
  const safe = /^\/static\/thumb-\d+\.jpg$/.test(url) || /^https:\/\/(?:i\.ytimg\.com|img\.youtube\.com)\//.test(url);
  return '<span class="thumb" style="--thumb-bg:' + (colors[video.domain] || '#37413c') + '">' +
    (safe ? '<img src="' + escape(url) + '" alt="">' : '') +
    (video.duration == null ? '' : '<i>' + timeLabel(video.duration) + '</i>') + '</span>';
}
function mount(html, updateOnly = []) {
  if (!updateOnly.length) {
    app.innerHTML = html;
    wireFilters();
    return;
  }
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const selector of updateOnly) {
    app.querySelector(selector).replaceWith(template.content.querySelector(selector));
  }
  app.querySelectorAll('img').forEach(img => img.addEventListener('error', () => { img.hidden = true; }));
}
function recentTotal(videos, key) {
  const values = videos.map(video => recentChange(video, key)).filter(Number.isFinite);
  return { count: values.length, total: values.length ? values.reduce((a, b) => a + b, 0) : null };
}
// Lucian UX/UI Prompt #426 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#426
function summaryStrip(videos) {
  const period = recentPeriod();
  const domains = Object.entries(names).map(([domain, name]) =>
    '<span class="tag ' + domain + '">' + name + ' ' + videos.filter(v => v.domain === domain).length + '개</span>').join('<span aria-hidden="true"> · </span>');
  const measures = [
    ['최근 조회수 변화 합계', recentTotal(videos, 'views'), '회'],
    ['최근 댓글 수 변화 합계', recentTotal(videos, 'comments'), '개'],
  ];
  return '<section class="ux u426 summary-strip" aria-label="선택한 영상 요약"><div class="summary-item"><span>표시 대상 영상</span><strong>' +
    number(videos.length) + '<small>개</small></strong><p>' + domains + '</p></div>' +
    measures.map(([label, result, unit]) => '<div class="summary-item"><span>' + label + '</span>' +
      (result.total == null ? '<strong class="awaiting">비교 대기</strong>' :
        '<strong>' + signed(result.total) + '<small>' + unit + '</small></strong>') +
      '<p>' + (period ? escape(period) + '<br>비교 가능 ' + number(result.count) + ' / ' + number(videos.length) + '개'
        : '같은 영상의 수집 기록 2회 필요') +
      '</p></div>').join('') + '</section>';
}
function trending(preserveSearch = false) {
  const list = sortedVideos();
  state.page = Math.min(state.page, Math.max(0, Math.ceil(list.length / PER_PAGE) - 1));
  if (!list.some(v => v.id === state.selected)) state.selected = list[0]?.id || null;
  const start = state.page * PER_PAGE;
  const secondary = state.sort === 'commentRate' ? 'likeRate' : 'commentRate';
  const html = summaryStrip(list) +
    '<div class="workspace"><section class="panel feed" aria-label="수집 영상"><div class="block-head"><h2>공개 영상</h2>' +
    segmented([['all', '전체'], ...Object.entries(names)], 'domain', state.domain, '영상 분야') +
    '</div>' + controls(true) + '<div id="feed-results"><div class="list-head"><span>#</span><span>영상</span><span>누적 조회수</span><span>' +
    escape(['growth','new','views'].includes(state.sort) ? '조회 변화' : labels[state.sort]) + '</span><span>' +
    (state.info.analytics ? labels[secondary] : '댓글') + '</span></div>' +
    (list.length ? list.slice(start, start + PER_PAGE).map((v, i) => {
      const key = ['growth','new','views'].includes(state.sort) ? 'growth' : state.sort;
      const val = valueOf(v, key);
      return '<button type="button" class="video-row" data-select="' + escape(v.id) + '" aria-pressed="' + (v.id === state.selected) + '">' +
        '<span class="rank">' + String(start + i + 1).padStart(2, '0') + '</span><span class="video-identity">' + thumb(v) +
        '<span class="video-text"><b title="' + escape(v.title) + '">' + escape(v.title) + '</b>' +
        '<span class="video-meta"><span class="tag ' + v.domain + '">' + names[v.domain] + '</span><span aria-hidden="true">·</span><span class="video-channel">' +
        escape(v.channel || '채널 미제공') + '</span><span aria-hidden="true">·</span><span>' + age(v) + '</span></span></span></span>' +
        '<span class="cell-number">' + number(current(v).views) + '</span><span class="cell-number ' +
        (key.endsWith('Rate') ? '' : val > 0 ? 'up' : val < 0 ? 'down' : '') + '">' +
        (key.endsWith('Rate') ? fmtRate(val) : signed(val)) + '</span><span class="cell-number">' +
        (state.info.analytics ? fmtRate(valueOf(v, secondary)) : number(current(v).comments)) + '</span></button>';
    }).join('') : '<p class="empty">' + (state.videos.length ? '아직 이 조건에 맞는 영상이 없습니다.' : '공개로 확인되고 분류가 확정된 영상이 표시됩니다.') + '</p>') +
    '<div class="list-footer"><span>' + list.length + '개 영상 · 최근 ' + state.info.track_days + '일 이내 공개</span>' +
    (list.length > PER_PAGE ? '<div class="pager"><button class="plain-button" type="button" data-page="-1"' + (start === 0 ? ' disabled' : '') +
      '>이전</button><span>' + (state.page + 1) + ' / ' + Math.ceil(list.length / PER_PAGE) + '</span><button class="plain-button" type="button" data-page="1"' +
      (start + PER_PAGE >= list.length ? ' disabled' : '') + '>다음</button></div>' : '') +
    '</div></div></section><aside class="panel detail" id="detail" aria-label="영상 상세"></aside></div>';
  mount(html, preserveSearch ? ['.summary-strip', '#feed-results', ...(state.advanced ? ['#validMetric'] : [])] : []);
  renderDetail();
}
function participationSummary(video) {
  const latest = current(video).observed_at;
  const earlier = previous(video).observed_at;
  if (!latest) return { text: '수집 기록이 쌓이면 참여 흐름을 보여줘요.' };
  if (!(gap(video) > 0)) {
    return { text: '두 시점의 기록이 쌓이면 무엇이 달라졌는지 알려줘요.', context: '마지막 수집 ' + date(latest) + ' KST' };
  }

  const window = observationPeriod(earlier, latest);
  const metrics = [['views', '조회수'], ['likes', '좋아요 수'], ['comments', '댓글 수']].map(([key, label]) =>
    ({ label, delta: change(video, key) }));
  const missing = metrics.filter(({ delta }) => !Number.isFinite(delta)).map(({ label }) => label);
  if (missing.length === metrics.length) {
    return { text: '두 수집 시점에서 모두 확인된 지표가 아직 없어요.', context: window };
  }

  const forms = [[1, '늘었고', '늘었어요'], [-1, '줄었고', '줄었어요'], [0, '그대로였고', '그대로였어요']];
  const phrases = forms.map(([direction, middle, last]) => ({
    names: metrics.filter(({ delta }) => Number.isFinite(delta) && Math.sign(delta) === direction).map(({ label }) => label),
    middle, last,
  })).filter(({ names }) => names.length);
  const text = phrases.map(({ names, middle, last }, i) => {
    const subject = names.length > 1 ? names.slice(0, -1).join('·') + '와 ' + names.at(-1) : names[0];
    return subject + '는 ' + (i === phrases.length - 1 ? last : middle);
  }).join(', ') + '.';
  return { text, context: window + (missing.length ? ' · 비교 자료 부족: ' + missing.join('·') : '') };
}

function renderDetail() {
  const el = document.querySelector('#detail');
  if (!el) return;
  if (state.chartDraw) state.chartDraw = null;
  const v = state.videos.find(video => video.id === state.selected);
  if (!v) { el.innerHTML = '<p class="empty">영상을 선택하면 수집 시점별 반응이 표시됩니다.</p>'; return; }
  const group = state.videos.filter(u => u.id !== v.id && u.domain === v.domain && u.duration != null && v.duration != null
    && Math.abs(u.duration - v.duration) <= Math.max(75, .25 * v.duration) && Math.abs(ageHours(u) - ageHours(v)) <= 24);
  const uri = videoLink(v.id);
  const similarValues = group.map(u => valueOf(u, state.metric)).filter(value => value != null).sort((a, b) => a - b);
  const similarMedian = similarValues.length >= 2 ? quartile(similarValues, .5) : null;
  const now = current(v);
  const history = state.history.get(v.id);
  const points = Array.isArray(history) ? history.map(p => ({
    x: Math.floor(Date.parse(p.slot || p.observed_at) / hour) * hour,
    y: pointMetric(p, state.metric),
  })) : [];
  const recordedCount = points.filter(p => p.y != null).length;
  const participation = participationSummary(v);
  el.innerHTML = '<div class="detail-header"><span class="detail-kicker"><span class="tag ' + v.domain + '">' + names[v.domain] + '</span> / 영상 상세</span>' +
    (uri ? '<a href="' + uri + '" target="_blank" rel="noopener noreferrer">YouTube에서 보기</a>' : '') + '</div><h2 class="detail-title">' + escape(v.title) +
    '</h2><div class="detail-meta"><span>' + escape(v.channel) + '</span><span>·</span><span>' + timeLabel(v.duration) + '</span><span>·</span><span>' + age(v) + '</span></div>' +
    '<div class="metric-strip">' + Object.entries(counts).map(([k,l]) => '<div class="metric"><span>' + l + '</span><strong>' + number(now[k]) +
      '</strong><small class="' + (change(v,k) > 0 ? 'up' : change(v,k) < 0 ? 'down' : '') + '">' +
      (change(v,k) == null ? '변화 미집계' : signed(change(v,k))) + '</small></div>').join('') +
    '</div><section class="participation" aria-label="참여 흐름"><h3>참여 흐름</h3><p>' + escape(participation.text) + '</p>' +
    (participation.context ? '<small>' + escape(participation.context) + '</small>' : '') + '</section>' +
    '<div class="graph-title"><h3>시간별 반응</h3>' + segmented([
      ...Object.entries(counts), ...(state.info.analytics ? [['likeRate', labels.likeRate], ['commentRate', labels.commentRate]] : []),
    ], 'metric', state.metric, '시간별 반응 지표') + '</div>' +
    (recordedCount
      ? '<canvas class="chart" id="history-chart" role="img" aria-label="' + labels[state.metric] + ' 1시간 단위 관측 기록" aria-describedby="history-note"></canvas>'
      : '<div class="chart-empty">' + (history === false ? '관측 기록을 가져오지 못했습니다.' : history ? '표시할 관측 기록이 없습니다.' : '관측 기록을 불러오는 중입니다.') + '</div>') +
    '<div class="chart-note" id="history-note">한국시간 정각 기준' +
    (recordedCount ? ' · 수집 기록 ' + number(recordedCount) + '개' : '') + '<br>' +
    (now.observed_at ? '마지막 수집 ' + date(now.observed_at) : '아직 수집된 값이 없습니다.') +
    (recordedCount === 1 ? '<br>다음 시간대에 수집되면 점이 하나 더 표시됩니다.' : '') +
    (state.info.analytics && now.views > 0 ? '<br>좋아요율 ' + fmtRate(rate(now, 'likes')) + ' · 댓글률 ' + fmtRate(rate(now, 'comments')) : '') + '</div>' +
    '<div class="related"><h3>비슷한 조건의 영상</h3><p class="related-caption">같은 분야 · 비슷한 길이 · 경과시간 24시간 이내 차이 · ' + group.length + '개</p>' +
    (similarMedian == null ? '' : '<p class="related-caption">' + labels[state.metric] + ' 중앙값 ' +
      (state.metric.endsWith('Rate') ? fmtRate(similarMedian) : number(Math.round(similarMedian))) + ' · 유효 ' + similarValues.length + '개</p>') +
    (group.length >= 2 ? group.slice(0, 3).map(u => '<button type="button" data-select="' + escape(u.id) + '"><span>' + escape(u.title) +
      '</span><span>' + (state.metric.endsWith('Rate') ? fmtRate(valueOf(u, state.metric)) : number(valueOf(u, state.metric))) +
      '</span></button>').join('') : '<p class="related-caption">비교 자료가 아직 충분하지 않습니다.</p>') + '</div>';
  const canvas = document.querySelector('#history-chart');
  if (canvas) {
    state.chartDraw = () => lineChart(canvas, points, colors[v.domain], state.metric);
    state.chartDraw();
  }
  if (history === undefined) {
    state.history.set(v.id, null);
    api('/api/videos/' + encodeURIComponent(v.id)).then(r => state.history.set(v.id, r.points)).catch(() => state.history.set(v.id, false))
      .finally(() => { if (state.screen === 'trends' && state.selected === v.id) renderDetail(); });
  }
}

function chartBase(canvas, yMax, ticks) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  const dpi = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpi);
  canvas.height = Math.round(h * dpi);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpi, dpi);
  const left = 54, right = w - 16, top = 12, bottom = h - 29;
  ctx.font = '12px "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';
  ctx.lineWidth = 1;
  let lastGridY = Infinity;
  for (const [fraction, label] of ticks.y) {
    const y = bottom - fraction * (bottom - top);
    if (lastGridY - y < 16) continue;
    lastGridY = y;
    ctx.strokeStyle = '#daddd3';
    ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
    ctx.fillStyle = '#606459';
    ctx.textAlign = 'right';
    ctx.fillText(label, left - 5, y + 4);
  }
  let lastLabelEnd = 0;
  for (const [fraction, label] of ticks.x) {
    const x = left + (right - left) * fraction;
    const labelWidth = ctx.measureText(label).width;
    const labelStart = Math.max(0, Math.min(w - labelWidth, x - labelWidth / 2));
    if (labelStart < lastLabelEnd) continue;
    ctx.strokeStyle = '#e9e8df';
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.fillStyle = '#606459';
    ctx.textAlign = 'left';
    ctx.fillText(label, labelStart, h - 8);
    lastLabelEnd = labelStart + labelWidth + 8;
  }
  return { ctx, left, right, bottom, top, y: val => bottom - val / yMax * (bottom - top) };
}
function roundedMax(top) {
  const p = 10 ** Math.floor(Math.log10(top || 1));
  return Math.ceil(top / (p / 2)) * (p / 2) || 1;
}
function shortNum(val) {
  if (val >= 1000000) return (val / 1000000).toFixed(1) + 'm';
  if (val >= 1000) return (val / 1000).toFixed(val < 10000 ? 1 : 0) + 'k';
  return String(Math.round(val * 10) / 10);
}
function pointMetric(p, key) {
  if (key === 'likeRate') return rate(p, 'likes');
  if (key === 'commentRate') return rate(p, 'comments');
  return p[key];
}
function lineChart(canvas, points, color, metric) {
  if (!points.length) return;
  const old = points[0].x;
  const last = points.at(-1).x;
  const distance = last - old;
  const position = time => distance ? (time - old) / distance : .5;
  const crossesMidnight = day.format(old) !== day.format(last);
  const labelSpacing = crossesMidnight ? 70 : 45;
  const maxIntervals = Math.max(1, Math.floor((canvas.clientWidth - 70) / labelSpacing));
  const stride = Math.ceil(distance / (hour * maxIntervals)) * hour || hour;
  const timeTicks = [];
  let previousDay;
  for (let time = old + distance % stride; time <= last; time += stride) {
    const clock = hm.format(time);
    const labelDay = crossesMidnight ? day.format(time) : null;
    const label = labelDay && labelDay !== previousDay ? labelDay.slice(5).replace('-', '/') + ' ' + clock : clock;
    timeTicks.push([position(time), label]);
    previousDay = labelDay;
  }
  const top = roundedMax(Math.max(...points.map(p => p.y ?? 0)) * 1.06);
  const format = metric.endsWith('Rate') ? fmtRate : shortNum;
  const c = chartBase(canvas, top, { x: timeTicks, y: [0, .25, .5, .75, 1].map(f => [f, format(top * f)]) });
  if (!c) return;
  const { ctx, left, right, bottom, y } = c;
  const x = t => left + (right - left) * position(t);
  const radius = distance ? Math.max(2, Math.min(4.5, (right - left) * hour / distance / 3)) : 4.5;
  const parts = [];
  let segment = [];
  points.forEach((p, i) => {
    if (p.y == null || (i > 0 && p.x - points[i-1].x > hour)) {
      if (segment.length) parts.push(segment);
      segment = [];
    }
    if (p.y != null) segment.push(p);
  });
  if (segment.length) parts.push(segment);
  for (const section of parts) {
    ctx.beginPath();
    section.forEach((p, i) => i ? ctx.lineTo(x(p.x), y(p.y)) : ctx.moveTo(x(p.x), y(p.y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    if (section.length > 1) {
      ctx.lineTo(x(section.at(-1).x), bottom); ctx.lineTo(x(section[0].x), bottom); ctx.closePath();
      ctx.fillStyle = color + '17'; ctx.fill();
    }
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = '#fffefa';
  ctx.lineWidth = 1.25;
  for (const p of points) {
    if (p.y == null) continue;
    ctx.beginPath();
    ctx.arc(x(p.x), y(p.y), radius, 0, 2 * Math.PI);
    ctx.fill();
    if (radius >= 3) ctx.stroke();
  }
}

function quartile(values, fraction) {
  const p = (values.length - 1) * fraction;
  const a = values[Math.floor(p)];
  const b = values[Math.ceil(p)];
  return a + (b - a) * (p % 1);
}
function distribution(videos, key) {
  const values = videos.map(video => valueOf(video, key)).filter(v => v != null).sort((a, b) => a - b);
  const count = values.length;
  if (count < 3) return { count, average: null, median: null, q1: null, q3: null };
  return {
    count,
    average: values.reduce((a, b) => a + b, 0) / count,
    median: quartile(values, .5),
    q1: quartile(values, .25),
    q3: quartile(values, .75),
  };
}

function comparisonMatrix(groups) {
  const measures = [
    { label: '표시 대상 영상', unit: '개', values: groups.map(group => ({ total: group.length })) },
    { label: '최근 조회수 변화 합계', unit: '회', delta: true, values: groups.map(group => recentTotal(group, 'views')) },
    { label: '최근 댓글 수 변화 합계', unit: '개', delta: true, values: groups.map(group => recentTotal(group, 'comments')) },
    ...['views', 'comments'].map((key, i) => ({
      label: i === 0 ? '영상당 누적 조회수 중앙값' : '영상당 누적 댓글 수 중앙값',
      unit: i === 0 ? '회' : '개',
      values: groups.map(group => {
        const dist = distribution(group, key);
        return { total: dist.median == null ? null : Math.round(dist.median), count: dist.count };
      }),
    })),
  ];
  const rows = measures.map(({label, unit, delta, values}) => {
    const max = Math.max(...values.map(item => item.total ?? 0), 1);
    const cell = (item, i) => {
      const domain = i === 0 ? 'music' : 'finance';
      let note = '';
      if (item.count != null && !delta) note = '유효 영상 ' + item.count + '개';
      if (delta) note = '변화 확인 ' + item.count + ' / ' + groups[i].length + '개';
      return '<td class="comp-value ' + domain + '">' +
        (item.total == null ? '<span class="comp-empty">' + (delta ? '비교 대기' : '자료 부족') + '</span>' :
          '<strong>' + (delta ? signed(item.total) : number(item.total)) + '<small>' + unit + '</small></strong>') +
        (note ? '<span class="comp-note">' + note + '</span>' : '') +
        (item.total != null && values.every(entry => entry.total != null && entry.total >= 0)
          ? '<span class="comp-track" aria-hidden="true"><i style="width:' + 100 * item.total / max + '%"></i></span>'
          : '') + '</td>';
    };
    return '<tr><th scope="row">' + label + '</th>' + values.map(cell).join('') + '</tr>';
  }).join('');
  return '<table class="comparison-matrix"><thead><tr><th scope="col">비교 지표</th>' +
    Object.entries(names).map(([d, name]) => '<th scope="col" class="comp-domain ' + d + '">' + name + '</th>').join('') +
    '</tr></thead><tbody>' + rows + '</tbody></table>';
}

function selectedStats(groups, key) {
  const stats = groups.map(group => distribution(group, key));
  const format = key.endsWith('Rate') ? fmtRate : value => value == null ? '—' : number(Math.round(value));
  const rows = [
    ['유효 영상', s => s.count + '개'],
    ['중앙값', s => format(s.median)],
    ['중간 50% 범위', s => s.q1 == null ? '—' : format(s.q1) + ' ~ ' + format(s.q3)],
    ['평균', s => format(s.average)],
  ];
  return '<table class="data-table stat-table"><thead><tr><th scope="col">통계</th>' +
    Object.entries(names).map(([d, name]) => '<th scope="col" class="tag ' + d + '">' + name + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(([label, value]) =>
    '<tr><th scope="row">' + label + '</th>' + stats.map(s => '<td>' + value(s) + '</td>').join('') +
    '</tr>').join('') + '</tbody></table>';
}

function logAxis(values, { unit = 1, intermediate = false, format = shortNum } = {}) {
  // Shift the scale by one unit so an observed zero has a position on the axis.
  const transform = value => Math.log10(1 + value / unit);
  const rawMax = values.reduce((max, value) => Math.max(max, value), unit);
  const max = transform(roundedMax(rawMax) * 1.04);
  const ticks = [[0, format(0)]];
  for (let value = unit; transform(value) <= max; value *= 10) {
    ticks.push([transform(value) / max, format(value)]);
    if (intermediate && transform(value * 3) <= max) ticks.push([transform(value * 3) / max, format(value * 3)]);
  }
  return { transform, max, ticks };
}

function koreanCount(value) {
  if (value >= 1e8) return value / 1e8 + '억';
  if (value >= 1e4) return value / 1e4 + '만';
  if (value >= 1e3) return value / 1e3 + '천';
  return number(value);
}

function scatterPanel(domain, size, metric) {
  const name = names[domain];
  const axis = metric === 'views' ? '누적 조회수 (회)' : metric.endsWith('Rate') ? labels[metric] + ' (%)' : '누적 ' + labels[metric] + ' 수 (개)';
  return '<figure class="scatter-panel ' + domain + '" data-plot="' + domain + '">' +
    '<figcaption class="plot-heading"><span class="plot-key tag ' + domain + '">' + name + '</span><span class="plot-count">' + number(size) + '개 영상</span></figcaption>' +
    '<div class="plot-body"><p class="axis-y">' + axis + '</p><div class="plot-surface">' +
    '<canvas class="chart scatter-canvas" role="img"' + (size ? ' tabindex="0"' : '') + ' aria-describedby="scatter-note" aria-label="' + name + ' 영상 길이와 ' + labels[metric] + ' 분포"></canvas>' +
    '<i class="plot-focus" hidden aria-hidden="true"></i></div><p class="axis-x">영상 길이 (분)</p></div>' +
    '<div class="point-details" role="status"' + (size ? '' : ' hidden') + '><span class="point-title">점에 마우스를 올리거나 눌러 상세 보기</span><span class="point-value" hidden></span></div></figure>';
}

function mountScatter(panel, items, xAxis, yAxis, metric) {
  const canvas = panel.querySelector('canvas');
  const ring = panel.querySelector('.plot-focus');
  const title = panel.querySelector('.point-title');
  const value = panel.querySelector('.point-value');
  const domain = panel.dataset.plot;
  const color = colors[domain];
  let coordinates = [];
  let selected = -1;

  function showPoint(index) {
    selected = index;
    const point = coordinates[index];
    value.hidden = ring.hidden = !point;
    title.textContent = point ? point.title : '점에 마우스를 올리거나 눌러 상세 보기';
    if (!point) return;
    const unit = metric === 'views' ? '회' : '개';
    const measured = metric.endsWith('Rate') ? fmtRate(point.value) : number(point.value) + unit;
    value.textContent = timeLabel(point.duration) + ' · ' + labels[metric] + ' ' + measured;
    ring.style.translate = point.x + 'px ' + point.y + 'px';
  }

  function pickPoint(event) {
    const rect = canvas.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    let nearest = -1;
    let distance = 12;
    coordinates.forEach((point, index) => {
      const next = Math.hypot(point.x - px, point.y - py);
      if (next < distance) { distance = next; nearest = index; }
    });
    if (nearest !== selected) showPoint(nearest);
  }

  canvas.addEventListener('pointermove', pickPoint);
  canvas.addEventListener('pointerdown', pickPoint);
  canvas.addEventListener('pointerleave', event => { if (event.pointerType !== 'touch') showPoint(-1); });
  canvas.addEventListener('blur', () => showPoint(-1));
  canvas.addEventListener('keydown', event => {
    if (event.key === 'Escape') { showPoint(-1); return; }
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step || !coordinates.length) return;
    event.preventDefault();
    showPoint(selected < 0 ? (step > 0 ? 0 : coordinates.length - 1) :
      (selected + step + coordinates.length) % coordinates.length);
  });

  return () => {
    const grid = chartBase(canvas, yAxis.max, { x: xAxis.ticks, y: yAxis.ticks });
    if (!grid) return;
    const { ctx, left, right, bottom, top, y } = grid;
    coordinates = items.map(point => ({ ...point,
      x: left + (right - left) * xAxis.transform(point.duration / 60) / xAxis.max,
      y: y(yAxis.transform(point.value)),
    }));
    ctx.fillStyle = color + 'ad';
    ctx.strokeStyle = color;
    for (const point of coordinates) {
      ctx.beginPath();
      if (domain === 'music') ctx.arc(point.x, point.y, 3.6, 0, Math.PI * 2);
      else ctx.rect(point.x - 3.2, point.y - 3.2, 6.4, 6.4);
      ctx.fill();
      ctx.stroke();
    }
    if (!coordinates.length) {
      ctx.fillStyle = '#595f56'; ctx.textAlign = 'center';
      ctx.fillText('이 조건에 표시할 영상이 없습니다.', (left + right) / 2, (top + bottom) / 2);
    }
    if (selected >= 0) showPoint(selected);
  };
}

function compare(preserveSearch = false) {
  const all = filterVideos(false);
  const groups = Object.keys(names).map(domain => all.filter(video => video.domain === domain));
  const metrics = [...Object.keys(counts), ...(state.info.analytics ? ['likeRate','commentRate'] : [])];
  const key = state.compareMetric;
  const items = all.map(v => ({ domain: v.domain, title: v.title, duration: v.duration, value: valueOf(v, key) }))
    .filter(v => Number.isFinite(v.duration) && v.duration >= 0 && Number.isFinite(v.value) && v.value >= 0);
  const percent = key.endsWith('Rate');
  const xAxis = logAxis(items.map(v => v.duration / 60), { intermediate: true });
  const yAxis = logAxis(items.map(v => v.value), percent ? { unit: .01, format: fmtRate } : { format: koreanCount });
  const plotGroups = Object.keys(names).map(domain => items.filter(item => item.domain === domain).sort((a, b) => a.duration - b.duration));
  const filtered = state.query.trim() || [state.range, state.length, state.hashtag, state.validMetric].some(value => value !== 'all');
  const html = summaryStrip(all) + '<div class="compare"><section class="panel compare-controls"><div class="block-head"><h2>비교 조건</h2>' +
    '<div class="compare-filter-status" id="compare-count"><span class="small-label" role="status">조건에 맞는 영상 ' + number(all.length) + '개</span>' +
    (filtered ? '<button type="button" id="reset-compare" class="plain-button">조건 초기화</button>' : '') + '</div></div>' +
    controls(false) + '</section><div id="compare-results"><section class="panel comparison-board" aria-labelledby="comparison-title">' +
    '<div class="block-head"><h2 id="comparison-title">분야별 주요 지표</h2></div>' +
    comparisonMatrix(groups) + '<p class="scope-note">' + (state.comparison ? '비교 구간 ' + escape(recentPeriod()) + ' · 두 시점의 값이 모두 있는 영상만 합산'
      : '같은 영상의 수집 기록이 두 번 이상 쌓이면 변화 합계를 표시합니다.') + '</p></section>' +
    '<section class="panel compare-graph"><div class="block-head"><h2>영상별 반응 분포</h2>' +
    segmented(metrics.map(metric => [metric, labels[metric]]), 'compare-metric', key, '분포 지표') + '</div>' +
    '<p id="scatter-note" class="scope-note scatter-note">두 그래프의 가로·세로축은 같은 로그 눈금입니다. 0도 표시합니다.' +
    (percent ? ' 비율 눈금의 기준 단위는 0.01%입니다.' : '') + '</p><div class="distribution-grid">' +
    Object.keys(names).map((domain, i) => scatterPanel(domain, plotGroups[i].length, key)).join('') +
    '</div><div class="table-wrap scatter-stats"><h3 class="stats-title">' + labels[key] + ' 요약</h3>' + selectedStats(groups, key) +
    '<p class="scope-note">유효 영상이 3개 이상일 때 요약값을 표시합니다.</p></div></section></div></div>';
  mount(html, preserveSearch ? ['.summary-strip', '#compare-count', '#validMetric', '#compare-results'] : []);
  const plots = [...app.querySelectorAll('[data-plot]')].map((panel, i) => mountScatter(panel, plotGroups[i], xAxis, yAxis, key));
  state.chartDraw = () => plots.forEach(drawPlot => drawPlot());
  state.chartDraw();
}

function manage() {
  state.chartDraw = null;
  const m = state.manage;
  let content = '';
  if (!m) {
    content = state.adminReady
      ? '<p class="empty">수집 정보를 불러오는 중입니다.</p>'
      : state.adminConfigured
        ? '<section class="admin-login"><h3>관리자 로그인</h3><form id="admin-form">' +
          '<input type="password" name="password" aria-label="관리자 비밀번호" placeholder="관리자 비밀번호" autocomplete="current-password" maxlength="256" required>' +
          '<button class="plain-button">로그인</button></form></section>'
        : '<p class="empty">서버에서 관리자 비밀번호를 설정하면 로그인할 수 있습니다.</p>';
  } else {
    const rows = m.items.filter(v => state.reviewFilter === 'all' || v.state === state.reviewFilter);
    state.reviewPage = Math.min(state.reviewPage, Math.max(0, Math.ceil(rows.length / 12) - 1));
    content = (m.can_connect ? '<section id="youtube-setup">' +
      (m.configured ? '<details><summary>저장된 API 키 변경</summary>' : '<h3>YouTube API 연결</h3>') +
      '<p class="subtle">한 번 연결하면 이 컴퓨터에 저장되어 서버를 다시 시작할 때 자동으로 불러옵니다.</p>' +
      '<form id="youtube-form" autocomplete="off"><input type="password" name="key" aria-label="YouTube Data API 키" placeholder="YouTube Data API 키" autocomplete="off" spellcheck="false" required>' +
      '<button class="plain-button">' + (m.configured ? '새 키로 연결' : '키 저장하고 자동 수집 시작') +
      '</button><span class="subtle" role="status"></span></form>' + (m.configured ? '</details>' : '') + '</section>' : '') +
      '<section><h3>수집 현황</h3><p class="subtle">오늘 검색 ' + m.search_calls + '/' + m.search_budget + '회 · 확인한 채널 ' + m.channels +
      '개 · 마지막 성공 ' + date(m.last_success) + '</p>' + (m.configured && state.info.mode === 'live'
      ? '<button type="button" id="collect" class="plain-button">지금 수집</button>' : '<p class="chart-note">실제 수집은 YouTube API 키를 연결한 뒤 사용할 수 있습니다.</p>') +
      '<p id="manage-notice" class="chart-note" role="status">' + escape(state.manageMessage) + '</p></section><section><h3>최근 수집 기록</h3>' +
      (m.runs.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th>수집 시작</th><th>상태</th><th>신규</th><th>갱신</th><th>검색</th><th>기록</th></tr></thead><tbody>' +
      m.runs.map(r => '<tr><td>' + date(r.started) + '</td><td>' + ({ok:'완료',partial:'일부 완료',failed:'실패',running:'진행 중',interrupted:'중단'})[r.state] +
      '</td><td>' + r.discovered + '</td><td>' + r.updated + '</td><td>' + r.calls + '</td><td>' + escape(r.messages.join(' · ')) + '</td></tr>').join('') +
      '</tbody></table></div>' : '<p class="subtle">수집 기록이 없습니다.</p>') + '</section><section><div class="block-head"><h3>콘텐츠 검토</h3><select id="review-filter" aria-label="판정 상태">' +
      [['all','전체'], ...Object.entries(decisions)].map(([v,l]) => option(v,l,state.reviewFilter)).join('') + '</select></div>' +
      (rows.length ? rows.slice(state.reviewPage * 12, (state.reviewPage + 1) * 12).map(v => {
        const link = videoLink(v.id);
        return '<div class="row"><a target="_blank" rel="noopener noreferrer" href="' + link + '">' + escape(v.title) + '</a><p class="subtle">' +
          escape(v.channel) + ' · ' + decisions[v.state] + ' · ' + escape(v.reason) + '<br>' + escape(v.source) + (v.reviewer ? ' · ' + escape(v.reviewer) + ' · ' + date(v.reviewed_at) : '') +
          '</p><form data-review="' + escape(v.id) + '"><select name="domain" aria-label="분야">' +
          option('', '분야 보류', v.domain || v.proposed_domain || '') + Object.entries(names).map(([d,l]) => option(d,l,v.domain || v.proposed_domain)).join('') +
          '</select><select name="state" aria-label="판정">' + Object.entries(decisions).map(([k,l]) => option(k,l,v.state)).join('') +
          '</select><input name="reviewer" aria-label="검토자" placeholder="검토자" autocomplete="name" maxlength="60" required>' +
          '<input name="note" aria-label="판정 메모" placeholder="판정 메모" maxlength="500"><button class="plain-button">저장</button><span class="subtle review-note" role="status"></span></form></div>';
      }).join('') : '<p class="subtle">이 상태에 해당하는 영상이 없습니다.</p>') +
      (rows.length > 12 ? '<div class="list-footer"><span>' + rows.length + '개</span><div class="pager"><button class="plain-button" data-review-page="-1"' +
        (state.reviewPage === 0 ? ' disabled' : '') + '>이전</button><span>' + (state.reviewPage + 1) + ' / ' + Math.ceil(rows.length / 12) +
        '</span><button class="plain-button" data-review-page="1"' + ((state.reviewPage + 1) * 12 >= rows.length ? ' disabled' : '') + '>다음</button></div></div>' : '') +
      '</section>';
  }
  app.innerHTML = '<div class="panel manage"><div class="block-head"><h2>수집 관리</h2>' +
    (state.adminReady ? '<button type="button" id="admin-logout" class="plain-button">로그아웃</button>' : '') + '</div>' +
    content + (!m && state.manageMessage ? '<p class="chart-note" role="status">' + escape(state.manageMessage) + '</p>' : '') + '</div>';
  document.querySelector('#review-filter')?.addEventListener('change', e => { state.reviewFilter = e.target.value; state.reviewPage = 0; manage(); });
}
async function loadManage() {
  if (!state.adminReady) return;
  try {
    const data = await api('/api/manage');
    if (state.adminReady) state.manage = data;
  } catch (e) {
    state.manage = null;
    if (e.status === 401) state.adminReady = false;
    state.manageMessage = e.message;
  }
  if (state.screen === 'manage') manage();
}
app.addEventListener('change', event => {
  const field = event.target;
  if (!['sort', 'range', 'length', 'hashtag', 'validMetric'].includes(field.id)) return;
  state[field.id] = field.value;
  state.page = 0;
  draw();
  document.getElementById(field.id)?.focus({ preventScroll: true });
});
app.addEventListener('keydown', event => {
  const current = event.target.closest('.u416-tab');
  if (!current || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
  const buttons = [...current.parentElement.querySelectorAll('button')];
  const index = buttons.indexOf(current);
  const shift = event.key === 'ArrowRight' ? 1 : -1;
  const next = event.key === 'Home' ? buttons[0] : event.key === 'End' ? buttons.at(-1)
    : buttons[(index + shift + buttons.length) % buttons.length];
  event.preventDefault();
  next.focus();
  next.click();
});
function wireFilters() {
  const queryInput = document.querySelector('#query');
  const commitQuery = e => {
    if (e.isComposing || e.target.value === state.query) return;
    state.query = e.target.value;
    state.page = 0;
    if (state.screen === 'compare') compare(true);
    else trending(true);
  };
  queryInput?.addEventListener('input', commitQuery);
  queryInput?.addEventListener('compositionend', commitQuery);
  app.querySelectorAll('img').forEach(img => img.addEventListener('error', () => { img.hidden = true; }));
}
function draw(preserveSearch = false) {
  shell();
  state.chartDraw = null;
  if (!state.info) return;
  if (state.screen === 'compare') compare(preserveSearch);
  else if (state.screen === 'manage') manage();
  else trending(preserveSearch);
}
async function refresh(force = false) {
  try {
    const [info, videos] = await Promise.all([api('/api/status'), api('/api/videos')]);
    if (state.info?.refreshed !== info.refreshed) state.history.clear();
    state.info = info;
    state.adminConfigured = info.admin_configured;
    state.adminReady = info.admin_authenticated;
    if (!state.adminReady) state.manage = null;
    state.videos = videos.items;
    state.comparison = comparisonWindow(state.videos, info.refreshed);
    if (!info.analytics) {
      if (state.sort.endsWith('Rate')) state.sort = 'new';
      if (state.metric.endsWith('Rate')) state.metric = 'views';
      if (state.compareMetric.endsWith('Rate')) state.compareMetric = 'views';
      if (state.validMetric.endsWith('Rate')) state.validMetric = 'all';
      state.hashtag = 'all';
    }
    state.loadError = '';
    if (force || !document.activeElement?.closest('.manage form')) {
      draw(document.activeElement?.id === 'query');
      if (state.screen === 'manage') await loadManage();
    }
  } catch {
    state.loadError = '서버에 연결하지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.';
    shell();
  }
}
function navigate() {
  const route = location.hash.replace(/^#/, '');
  state.screen = ['compare','manage'].includes(route) ? route : 'trends';
  draw();
  if (state.screen === 'manage' && state.info) loadManage();
}
async function trackCollection(previousId) {
  await refresh(true);
  let attempts = 0;
  const poll = setInterval(async () => {
    if (++attempts >= 60 || state.screen !== 'manage') { clearInterval(poll); return; }
    await loadManage();
    const run = state.manage?.runs[0];
    if (run?.finished && run.id !== previousId) {
      clearInterval(poll);
      state.manageMessage = run.state === 'failed' ? '수집에 실패했습니다. 아래 기록에서 원인을 확인할 수 있습니다.'
        : '신규 영상 ' + run.discovered + '개를 확인했습니다.';
      await refresh(true);
    }
  }, 1800);
}
app.addEventListener('click', async event => {
  const target = event.target.closest('button');
  if (!target || target.disabled) return;
  const data = target.dataset;
  const keepFocus = document.activeElement === target;
  if (data.domain) { state.domain = data.domain; state.page = 0; draw(); }
  else if (data.select) {
    state.selected = data.select;
    app.querySelectorAll('[data-select].video-row').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.select === state.selected)));
    renderDetail();
    if (window.innerWidth <= 850) document.querySelector('#detail')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else if (data.metric) { state.metric = data.metric; renderDetail(); }
  else if (data.compareMetric) { state.compareMetric = data.compareMetric; compare(); }
  else if (target.id === 'reset-compare') {
    Object.assign(state, { query: '', range: 'all', length: 'all', hashtag: 'all', validMetric: 'all', page: 0 });
    compare();
    document.getElementById('query')?.focus({ preventScroll: true });
  }
  else if (data.page) { state.page += Number(data.page); trending(); }
  else if (data.reviewPage) { state.reviewPage += Number(data.reviewPage); manage(); }
  else if (target.id === 'advanced-toggle') { state.advanced = !state.advanced; draw(); }
  else if (target.id === 'admin-logout') {
    target.disabled = true;
    try {
      await api('/api/admin/logout', {});
      state.adminReady = false;
      state.manage = null;
      state.manageMessage = '';
      if (state.screen === 'manage') manage();
    } catch (e) {
      target.disabled = false;
      state.manageMessage = e.message;
      await refresh(true);
    }
  }
  else if (target.id === 'collect') {
    target.disabled = true;
    try {
      const previousId = state.manage?.runs[0]?.id;
      await api('/api/collect', {});
      state.manageMessage = '수집을 시작했습니다.';
      await trackCollection(previousId);
    } catch (e) { state.manageMessage = e.message; manage(); }
  }
  if (keepFocus && target.classList.contains('u416-tab')) {
    const group = target.parentElement.getAttribute('aria-label');
    [...app.querySelectorAll('.u416')].find(control => control.getAttribute('aria-label') === group)
      ?.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }
});
app.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  if (form.id === 'admin-form') {
    const submit = form.querySelector('button');
    form.reset();
    submit.disabled = true;
    try {
      await api('/api/admin/login', values);
      state.adminReady = true;
      state.manageMessage = '';
      await loadManage();
    } catch (e) {
      state.manageMessage = e.message;
      if (state.screen === 'manage') manage();
      document.querySelector('#admin-form input')?.focus();
    }
  } else if (form.id === 'youtube-form') {
    const button = form.querySelector('button');
    const message = form.querySelector('[role="status"]');
    form.reset();
    button.disabled = true;
    message.textContent = '연결을 확인하고 있습니다.';
    try {
      const previousId = state.manage?.runs[0]?.id;
      await api('/api/connect', { key: values.key });
      state.manageMessage = 'YouTube API 키를 저장했습니다. 수집을 시작합니다.';
      await trackCollection(previousId);
    } catch (e) {
      message.textContent = e.message;
      button.disabled = false;
    }
  } else if (form.dataset.review) {
    const sign = form.querySelector('.review-note');
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      await api('/api/review', { ...values, id: form.dataset.review, domain: values.domain || null });
      state.manageMessage = '판정을 저장했습니다.';
      await refresh(true);
    } catch (e) { sign.textContent = e.message; btn.disabled = false; }
  }
});
window.addEventListener('hashchange', navigate);
window.addEventListener('resize', () => state.chartDraw?.());
navigate();
refresh();
setInterval(() => refresh(), 60000);
