// 청소 요망 판정 — 금형청소와 스크류청소를 각각 독립으로 판정한다.
//
// 두 뱃지는 발동 조건의 성격 자체가 다르다.
//   금형청소   : 기간  — 금형이 올라간 뒤 21일이 지나면
//   스크류청소 : 사건  — 그 호기에 올린 수지(원재료)가 직전 작업과 달라지면
// 그래서 한쪽을 청소해도 다른 쪽 뱃지는 꺼지지 않는다.
//
// 해제는 equipment_history 기록으로만 한다. 기록 없이 끄는 길은 만들지 않는다
// ("다시 청소하는 일이 없게" 가 목적이므로, 꺼진 이유가 남아야 한다).

export const MOLD_CLEAN_DAYS = 21;
export const CLEAN_TYPE_MOLD = '금형청소';
export const CLEAN_TYPE_SCREW = '스크류청소';

const dayOf = (v) => (v ? String(v).slice(0, 10) : '');

/** 그 설비의 마지막 해당 청소일 (YYYY-MM-DD). 없으면 '' */
export function lastCleanDate(eqHistory, eqId, type) {
    let last = '';
    for (const h of eqHistory || []) {
        if (h.eq_id !== eqId || h.type !== type) continue;
        const d = dayOf(h.date);
        if (d > last) last = d;
    }
    return last;
}

/**
 * 같은 설비의 직전 작업지시 (취소 제외).
 * 현재 작업지시보다 먼저 시작한 것 중 가장 나중 건.
 */
export function previousWorkOrder(workOrders, equipmentId, currentWo) {
    if (!equipmentId || !currentWo) return null;
    const keyOf = (w) => dayOf(w.start_time || w.order_date);
    const curKey = keyOf(currentWo);
    let best = null;
    for (const w of workOrders || []) {
        if (w.equipment_id !== equipmentId) continue;
        if (w.id === currentWo.id) continue;
        if (w.status === '취소') continue;
        const k = keyOf(w);
        if (!k || (curKey && k > curKey)) continue;
        if (!best || k > keyOf(best)) best = w;
    }
    return best;
}

/**
 * 한 설비의 청소 요망 상태.
 * @returns {{ mold: {due:boolean, days:number|null, since:string, cleanedAt:string},
 *             screw: {due:boolean, from:string, to:string, cleanedAt:string} }}
 */
export function evaluateCleaning({ equipment, workOrder, workOrders = [], products = [], materials = [], eqHistory = [], now = Date.now() }) {
    const blank = {
        mold: { due: false, days: null, since: '', cleanedAt: '' },
        screw: { due: false, from: '', to: '', cleanedAt: '' },
    };
    if (!equipment) return blank;

    const running = equipment.status === '가동중';
    const moldCleanedAt = lastCleanDate(eqHistory, equipment.id, CLEAN_TYPE_MOLD);
    const screwCleanedAt = lastCleanDate(eqHistory, equipment.id, CLEAN_TYPE_SCREW);
    const startDay = dayOf(workOrder?.start_time || workOrder?.order_date);

    // --- 금형청소: 기준일 = max(작업지시 시작일, 마지막 금형청소일) ---
    let moldDays = null;
    let since = '';
    if (startDay) {
        since = moldCleanedAt > startDay ? moldCleanedAt : startDay;
        moldDays = Math.floor((now - new Date(`${since}T00:00:00`).getTime()) / 86400000);
    }
    const mold = {
        due: Boolean(running && moldDays != null && moldDays >= MOLD_CLEAN_DAYS),
        days: moldDays,
        since,
        cleanedAt: moldCleanedAt,
    };

    // --- 스크류청소: 직전 작업지시와 수지가 다르면 ---
    const screw = { due: false, from: '', to: '', cleanedAt: screwCleanedAt };
    if (running && workOrder) {
        const prev = previousWorkOrder(workOrders, equipment.id, workOrder);
        const matOf = (wo) => products.find((p) => p.id === wo?.product_id)?.material_id || null;
        const curMat = matOf(workOrder);
        const prevMat = matOf(prev);
        // 수지 미지정(NULL)은 '교체'로 보지 않는다 — 모르면 띄우지 않는 쪽.
        // 잘못 뜬 뱃지는 신뢰를 깎지만, 안 뜬 건 현장에서 알아챈다.
        if (curMat && prevMat && curMat !== prevMat) {
            const nameOf = (id) => materials.find((m) => m.id === id)?.name
                || materials.find((m) => m.id === id)?.material_name || '';
            screw.from = nameOf(prevMat);
            screw.to = nameOf(curMat);
            // 현재 작업지시가 올라온 뒤에 스크류청소를 했으면 이미 끝난 것
            screw.due = !(screwCleanedAt && startDay && screwCleanedAt >= startDay);
        }
    }

    return { mold, screw };
}
