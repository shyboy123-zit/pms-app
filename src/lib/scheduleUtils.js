/**
 * 일정(달력) 공용 계산 — 일정관리 페이지와 대시보드가 함께 쓴다.
 * 페이지(Schedules.jsx)에서 직접 import 하면 lazy 청크가 대시보드에 딸려오므로 여기 둔다.
 */

export const CATEGORIES = [
    { key: '박스발주', color: '#7c3aed', bg: '#f3e8ff' },
    { key: '납기', color: '#dc2626', bg: '#fee2e2' },
    { key: '점검', color: '#0891b2', bg: '#cffafe' },
    { key: '회계', color: '#d97706', bg: '#fef3c7' },
    { key: '기타', color: '#475569', bg: '#f1f5f9' },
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
