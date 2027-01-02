/**
 * 원재료 예약 입고 — 아직 안 들어온 입고는 창고 재고로 치지 않는다.
 *
 * 왜 필요한가:
 *   거래처가 "오늘 건은 내일 날짜로 전표 끊고 내일 보내겠다"고 하는 일이 있다.
 *   그럴 때 입고일을 내일로 적어 미리 등록해 두는데, 예전에는 등록하는 순간
 *   materials.stock 이 올라가 버렸다 — 물건은 아직 안 왔는데 재고에는 잡힌 것이다.
 *   그 상태로 안전재고 경고를 보면 "부족한데 충분하다"고 나온다.
 *
 * 어떻게 도나:
 *   제품 쪽 예약 입출고(lib/stockUtils.js)와 같은 방식이다. 상태를 뒤집는
 *   배치·크론을 두지 않고, 읽을 때 "아직 안 온 건 빼고 센다"로 끝낸다.
 *   내일 0시가 되면 그 전표가 저절로 조건에서 빠져 재고에 합쳐진다.
 *   → 배치가 안 돌아서 재고가 안 올라가는 사고가 없다.
 *
 * 🔴 여기서 중요한 약속 — materials.stock 의 뜻은 바꾸지 않았다.
 *    DB 의 stock 은 여전히 "등록된 입고를 전부 더한 값"(총량)이다.
 *    창고에 실제로 있는 양은 거기서 '아직 안 온 입고'를 뺀 값이고,
 *    그게 onHand() 다. 재고를 화면에 보여주거나 부족 여부를 따질 때는
 *    반드시 onHand() 를 쓰고, 재고를 더하고 빼는 쪽(updateMaterial)은
 *    지금처럼 m.stock 을 그대로 쓴다. 섞으면 예약분이 영영 사라진다.
 *
 * 🔴 재고를 읽는 코드를 새로 쓸 때는 onHand() 를 거쳐라.
 *    빠뜨리면 그 화면만 예약분을 미리 반영해 다른 화면과 숫자가 어긋난다.
 *    (이미 날짜를 지정해 과거 시점을 보는 계산 — 재고자산 평가의 asOf 처럼
 *     "기준일 이후 입고분을 되돌리는" 로직 — 은 그 자체로 걸러지므로 그대로 둔다)
 */
import { todayKst } from './scheduleUtils';

/** 원재료 입고는 '매입' 전표로 남는다. confirmIncoming() 이 붙이는 표식. */
export const MATERIAL_AUTO_TAG = '[자동-원재료]';

/** 원재료 입고로 자동 생성된 매입 전표인가 */
export const isMaterialIncoming = (v) =>
    !!v && v.voucher_type === '매입' && (v.notes || '').includes(MATERIAL_AUTO_TAG);

/** 아직 오지 않은 날짜의 입고 = 도착 예정. 창고에는 없다. */
export const isPendingIncoming = (v, asOf = todayKst()) =>
    isMaterialIncoming(v) && !!v.voucher_date && String(v.voucher_date) > asOf;

/**
 * 원재료 이름 → 도착 예정 수량. 한 번 만들어 두고 여러 원재료에 쓴다.
 * (원재료마다 전표 전체를 훑으면 품목수 × 전표수가 되어 느려진다)
 */
export const pendingQtyMap = (vouchers, asOf = todayKst()) => {
    const map = {};
    (vouchers || []).forEach(v => {
        if (!isPendingIncoming(v, asOf)) return;
        const key = v.item_name || '';
        map[key] = (map[key] || 0) + (parseFloat(v.quantity) || 0);
    });
    return map;
};

/** 창고에 실제로 있는 양 = 기록된 재고 − 아직 안 온 입고 */
export const onHand = (m, pendingMap) =>
    (parseFloat(m?.stock) || 0) - ((pendingMap || {})[m?.name] || 0);

/** 이 원재료의 도착 예정 수량 (0 이면 예약 없음) */
export const pendingOf = (m, pendingMap) => (pendingMap || {})[m?.name] || 0;

/** 도착 예정 전표만 추린다 — "도착 예정 N건" 안내용 */
export const pendingIncomings = (vouchers, asOf = todayKst()) =>
    (vouchers || []).filter(v => isPendingIncoming(v, asOf));

/** 도착 예정 요약 (건수·금액·가장 빠른 날짜) */
export const pendingSummary = (vouchers, asOf = todayKst()) => {
    const rows = pendingIncomings(vouchers, asOf);
    const amount = rows.reduce((s, v) =>
        s + (parseFloat(v.total_amount) || (parseFloat(v.quantity) || 0) * (parseFloat(v.unit_price) || 0)), 0);
    const dates = rows.map(v => v.voucher_date).filter(Boolean).sort();
    return {
        rows, count: rows.length, amount,
        firstDate: dates[0] || null,
        lastDate: dates[dates.length - 1] || null,
    };
};
