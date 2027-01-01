/**
 * 일정(달력) 공용 계산 — 일정관리 페이지와 대시보드가 함께 쓴다.
 * 페이지(Schedules.jsx)에서 직접 import 하면 lazy 청크가 대시보드에 딸려오므로 여기 둔다.
 */

// 팔레트(남색·주황·살구·회색·숯) 안에서만 구분한다.
// 색조를 5개 쓰는 대신 '채움 세기'로 급한 순서가 드러나게 했다.
export const CATEGORIES = [
    { key: '납기', color: 'var(--on-accent-deep)', bg: 'var(--accent-deep)' },   // 제일 급함 — 꽉 채움
    { key: '박스발주', color: 'var(--primary-text)', bg: 'var(--primary)' },      // 남색 채움
    { key: '회계', color: 'var(--accent-text)', bg: 'var(--accent-soft)' },       // 살구
    { key: '점검', color: 'var(--primary)', bg: 'var(--primary-soft)' },          // 옅은 남색
    { key: '기타', color: 'var(--text-muted)', bg: 'var(--bg-subtle)' },
];

export const catStyle = (c) =>
    CATEGORIES.find(x => x.key === c) || CATEGORIES[CATEGORIES.length - 1];

/** 한국 시간 기준 오늘(YYYY-MM-DD). toISOString() 은 UTC라 09시 이전에 '어제'가 된다. */
export const todayKst = () =>
    new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

/** 남은 일수. 날짜 문자열끼리 자정 기준으로 빼므로 시간대 영향이 없다. */
export const daysLeft = (due, from = todayKst()) =>
    Math.round((new Date(`${due}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86400000);

export const ddayText = (d) => (d === 0 ? 'D-DAY' : d > 0 ? `D-${d}` : `${-d}일 지남`);

/**
 * 지금 알림을 띄울 때가 됐는가.
 * 지난 일정도 완료 전이면 계속 뜬다 — 놓친 걸 조용히 사라지게 두지 않는다.
 */
export const isDue = (s, from = todayKst()) => {
    if (!s || s.status === '완료' || !s.due_date) return false;
    return daysLeft(s.due_date, from) <= (s.remind_days ?? 3);
};

// ─────────────────────────────────────────────────────────────────────
// 반복 등록 — 발주서가 주차별로 오면 날짜마다 한 줄씩 넣는 수고를 던다.
// 만들어지는 건 '독립된 일정 여러 건'이다. 하나를 완료·삭제해도 나머지는 그대로다.
// (반복 자체를 DB에 저장하지 않으므로 나중에 "이 반복 전체를 수정"은 안 된다.
//  일정 수가 적고, 한 건씩 날짜·수량이 달라지는 일이 흔해서 이 편이 낫다.)
// ─────────────────────────────────────────────────────────────────────

export const REPEAT_MODES = [
    { key: 'none', label: '반복 없음' },
    { key: 'weekly', label: '매주' },
    { key: 'biweekly', label: '2주마다' },
    { key: 'monthly', label: '매월 같은 날' },
];

const pad2 = (n) => String(n).padStart(2, '0');
const fmt = (dt) =>
    `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;

/** n일 뒤. UTC로 계산해 서머타임·시간대 영향을 받지 않는다. */
export const addDays = (ymd, n) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return fmt(new Date(Date.UTC(y, m - 1, d + n)));
};

/**
 * n개월 뒤, 같은 '일(日)'. 그 달에 없는 날이면 그 달 마지막 날로 당긴다.
 * 1/31 + 1개월 = 2/28 (그냥 setMonth 하면 3/3 으로 튀어 다음 달을 건너뛴다).
 */
export const addMonthsClamped = (ymd, n) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1 + n, 1));
    const lastDay = new Date(
        Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)
    ).getUTCDate();
    return fmt(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, lastDay))));
};

export const MAX_REPEAT = 52;

/** 시작일부터 count 건의 날짜를 만든다. 첫 건은 항상 시작일 그대로. */
export const repeatDates = (start, mode = 'none', count = 1) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '')) return [];
    if (!mode || mode === 'none') return [start];
    const n = Math.max(1, Math.min(MAX_REPEAT, parseInt(count, 10) || 1));
    const step = { weekly: 7, biweekly: 14 }[mode];
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push(step ? addDays(start, step * i) : addMonthsClamped(start, i));
    }
    return out;
};
