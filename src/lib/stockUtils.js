/**
 * 예약 입출고 — 미래 날짜로 등록한 거래는 그 날이 와야 재고에 반영된다.
 *
 * 왜 필요한가:
 *   오늘 1월 4일자 출고를 미리 등록해 두고 싶은데, 예전에는 등록하는 순간
 *   재고가 깎였다. 재고 계산이 거래 날짜를 보지 않고 전부 합산했기 때문.
 *
 * 어떻게 도나:
 *   "오늘까지만 센다"는 조건 하나로 끝난다. 1월 4일 0시가 되면 그 줄이
 *   저절로 조건에 걸린다 — 상태를 바꿔주는 배치·크론이 필요 없고,
 *   따라서 "그게 안 돌아서 재고가 안 빠졌다"는 사고도 없다.
 *
 * 🔴 재고를 합산하는 코드를 새로 쓸 때는 반드시 isPosted() 로 걸러라.
 *    빠뜨리면 그 화면만 예약분을 미리 반영해 다른 화면과 숫자가 어긋난다.
 *    (날짜를 이미 지정해 과거 시점을 보는 계산 — 재고자산 평가의 asOf,
 *     getInventorySnapshot(targetDate) — 은 그 자체로 걸러지므로 그대로 둔다)
 */
import { todayKst } from './scheduleUtils';

/** 아직 오지 않은 날짜의 거래 = 예약. 재고에 아직 반영하지 않는다. */
export const isScheduled = (t, asOf = todayKst()) =>
    !!t && !!t.transaction_date && String(t.transaction_date) > asOf;

/** 재고에 반영되는 거래인가. 날짜가 비어 있으면 반영된 것으로 본다(옛 데이터 보호). */
export const isPosted = (t, asOf = todayKst()) => !isScheduled(t, asOf);

/** 재고에 반영되는 거래만 추린다. */
export const postedTx = (list, asOf = todayKst()) =>
    (list || []).filter(t => isPosted(t, asOf));

/** 예약(미래 날짜) 거래만 추린다. */
export const scheduledTx = (list, asOf = todayKst()) =>
    (list || []).filter(t => isScheduled(t, asOf));

/** 예약 건수·수량 요약 — "예정된 출고 N건" 같은 안내에 쓴다. */
export const scheduledSummary = (list, asOf = todayKst()) => {
    const rows = scheduledTx(list, asOf);
    let outQty = 0, inQty = 0, outCount = 0, inCount = 0;
    rows.forEach(t => {
        const q = parseFloat(t.quantity) || 0;
        if (t.transaction_type === 'OUT') { outQty += q; outCount += 1; }
        else { inQty += q; inCount += 1; }
    });
    const dates = rows.map(t => t.transaction_date).filter(Boolean).sort();
    return {
        rows, count: rows.length,
        outCount, inCount, outQty, inQty,
        firstDate: dates[0] || null, lastDate: dates[dates.length - 1] || null,
    };
};
