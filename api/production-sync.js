/* eslint-env node */
// Vercel 서버리스 함수 — 입고(IN) 기반 일일 생산수량 자동 기입
//
// 현장에서 작업지시마다 "수량 기록" 버튼을 매일 누르기 어려워서,
// 근무일지 봇이 이미 넣고 있는 입고 기록으로 production_logs 를 채운다.
//
// 모델(사용자 확정): 작업지시의 수명 = 금형이 올라간 시점 ~ 내려간 시점.
//   그래서 "그 날짜에 살아있던 작업지시"에 귀속시킨다 →
//   order_date <= 생산일, 완료건이면 end_time >= 생산일, 취소는 제외.
//   목표수량 초과는 오류가 아니다(금형이 내려올 때까지 계속 생산).
//
// ⚠️ 한계: 입고 != 생산수량. 불량·로스가 빠진 수치라 실제 생산보다 적게 잡힌다.
//
// 보호: ?secret=... 이 ALERT_DIGEST_SECRET 와 일치해야 함 (일일요약과 동일 비밀키)
// 인자: ?from=YYYY-MM-DD&to=YYYY-MM-DD (기본: 어제 하루), ?dry_run=1 (미리보기)
//
// 필요 환경변수: SUPABASE_URL(또는 VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY, ALERT_DIGEST_SECRET
//   (work_orders/products/inventory_transactions RLS가 전부 TO authenticated 라 서비스롤 필수)
import { createClient } from '@supabase/supabase-js';

const SUPA_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SUPA_SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SECRET = process.env.ALERT_DIGEST_SECRET;

export const SOURCE_TAG = 'auto:inventory_in';

// 기본 조회 범위: 최근 3일(어제까지). 하루만 보면 포장이 늦어 입고가 뒤늦게
// 등록된 분이 영영 반영되지 않는다 — 다음 실행은 그날만 보기 때문.
// 이미 기록이 있는 (작업지시, 생산일)은 건너뛰고 DB 부분 유니크 인덱스가
// 최종 방어선이라, 같은 날을 다시 조회해도 이중계상되지 않는다.
export const LOOKBACK_DAYS = 3;

// Supabase(PostgREST)는 요청당 최대 1000행만 반환하고, 넘으면 에러 없이 조용히 잘린다.
// production_logs 는 이미 1000행을 넘었다 → 전부 이 헬퍼로 조회할 것. (CLAUDE.md)
const PAGE_SIZE = 1000;
async function fetchAll(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return rows;
}

// KST 기준 날짜 문자열 (YYYY-MM-DD)
export function kstDate(offsetDays = 0) {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 3600 * 1000 + offsetDays * 86400 * 1000);
  return kst.toISOString().slice(0, 10);
}

// 그 날짜(d)에 살아있던 작업지시인가
function isAlive(wo, d) {
  if (wo.status === '취소') return false;
  if (!wo.order_date || wo.order_date > d) return false;       // 금형이 아직 안 올라감
  if (wo.status === '완료') {
    const end = (wo.end_time || '').slice(0, 10);
    if (!end || end < d) return false;                          // 금형이 이미 내려감
  }
  return true;
}

/**
 * 입고 기반으로 production_logs 를 채운다.
 * @returns 요약 객체 (inserted / skipped / unmatched / workOrders ...)
 */
export async function syncProduction({ supa, from, to, dryRun = false }) {
  const [products, workOrders, txs] = await Promise.all([
    fetchAll(() => supa.from('products').select('id,name,product_code')),
    fetchAll(() => supa.from('work_orders').select('id,order_code,status,product_id,equipment_id,order_date,end_time,target_quantity,produced_quantity')),
    fetchAll(() => supa.from('inventory_transactions')
      .select('transaction_date,item_name,item_code,quantity')
      .eq('transaction_type', 'IN')
      .gte('transaction_date', from)
      .lte('transaction_date', to)),
  ]);

  // 하루에 같은 품목 입고가 여러 건(LOT별·금형별)이라 (품목, 날짜)로 합산해야 한다
  const agg = new Map();
  for (const t of txs) {
    const key = `${t.item_name}\u0000${t.transaction_date}`;
    const cur = agg.get(key) || { name: t.item_name, code: t.item_code, date: t.transaction_date, qty: 0, rows: 0 };
    cur.qty += Math.round(parseFloat(t.quantity || 0));
    cur.rows += 1;
    agg.set(key, cur);
  }

  const byName = new Map();
  const byCode = new Map();
  for (const p of products) {
    if (p.name) byName.set(p.name, [...(byName.get(p.name) || []), p.id]);
    if (p.product_code) byCode.set(p.product_code, [...(byCode.get(p.product_code) || []), p.id]);
  }
  const productName = new Map(products.map((p) => [p.id, p.name]));

  const planned = [];
  const unmatched = [];
  const ambiguous = [];

  for (const item of [...agg.values()].sort((a, b) => (a.date + a.name).localeCompare(b.date + b.name))) {
    const pids = byName.get(item.name) || byCode.get(item.code) || [];
    const cands = workOrders.filter((w) => pids.includes(w.product_id) && isAlive(w, item.date));
    if (cands.length === 0) {
      unmatched.push({ date: item.date, item: item.name, quantity: item.qty });
      continue;
    }
    if (cands.length > 1) {
      ambiguous.push({ date: item.date, item: item.name, orders: cands.map((c) => c.order_code) });
    }
    // 여러 개가 겹치면 가장 나중에 올라간 작업지시로 (금형 교체 직후 경계)
    const wo = cands.slice().sort((a, b) => a.order_date.localeCompare(b.order_date)).pop();
    planned.push({
      work_order_id: wo.id,
      order_code: wo.order_code,
      product_id: wo.product_id,
      equipment_id: wo.equipment_id,
      production_date: item.date,
      daily_quantity: item.qty,
      item: item.name,
      in_rows: item.rows,
    });
  }

  // 멱등성 — 같은 (작업지시, 생산일)에 이미 행이 있으면 건너뛴다.
  // 수기 입력분(source NULL)도 존중한다: 사람이 넣은 걸 자동이 덮지 않는다.
  // source 는 일부러 select 하지 않는다 — 컬럼 추가 전에도 dry-run 이 돌아야 하므로.
  const existing = await fetchAll(() => supa.from('production_logs')
    .select('work_order_id,production_date')
    .gte('production_date', from)
    .lte('production_date', to));
  const have = new Set(existing.map((l) => `${l.work_order_id}\u0000${l.production_date}`));

  const toInsert = [];
  const skipped = [];
  for (const p of planned) {
    if (have.has(`${p.work_order_id}\u0000${p.production_date}`)) skipped.push(p);
    else toInsert.push(p);
  }

  const result = {
    range: { from, to },
    dry_run: dryRun,
    in_transactions: txs.length,
    item_date_pairs: agg.size,
    planned: planned.length,
    to_insert: toInsert.length,
    skipped_existing: skipped.length,
    unmatched_rows: unmatched.length,
    unmatched_quantity: unmatched.reduce((s, u) => s + u.quantity, 0),
    ambiguous: ambiguous.length,
    ambiguous_detail: ambiguous,
    inserted: 0,
    insert_quantity: toInsert.reduce((s, r) => s + r.daily_quantity, 0),
    rows: toInsert.map((r) => ({
      date: r.production_date, item: r.item, quantity: r.daily_quantity,
      order_code: r.order_code, in_rows: r.in_rows,
    })),
    unmatched_detail: unmatched,
    // 어제치가 아닌 과거 날짜분 — 포장 지연 등으로 늦게 등록된 입고
    backfilled: toInsert.filter((r) => r.production_date < to).length,
    backfill_quantity: toInsert.filter((r) => r.production_date < to)
      .reduce((s2, r) => s2 + r.daily_quantity, 0),
    work_orders: [],
  };

  // 작업지시별 집계 (미리보기에서도 진행률 변화를 보여준다)
  const perWo = new Map();
  for (const r of toInsert) {
    const cur = perWo.get(r.work_order_id) || { order_code: r.order_code, product_id: r.product_id, days: 0, quantity: 0 };
    cur.days += 1; cur.quantity += r.daily_quantity;
    perWo.set(r.work_order_id, cur);
  }
  for (const [wid, v] of perWo) {
    const wo = workOrders.find((w) => w.id === wid);
    const before = parseFloat(wo?.produced_quantity || 0);
    result.work_orders.push({
      order_code: v.order_code,
      product: productName.get(v.product_id) || '?',
      days: v.days,
      quantity: v.quantity,
      produced_before: before,
      produced_after: before + v.quantity,
      target: wo?.target_quantity || 0,
    });
  }
  result.work_orders.sort((a, b) => b.quantity - a.quantity);

  if (dryRun || toInsert.length === 0) return result;

  // --- 여기서부터 쓰기 ---
  const payload = toInsert.map((r) => ({
    work_order_id: r.work_order_id,
    product_id: r.product_id,
    equipment_id: r.equipment_id,
    production_date: r.production_date,
    daily_quantity: r.daily_quantity,
    source: SOURCE_TAG,
  }));

  // 부분 유니크 인덱스(uniq_production_logs_auto)가 최종 방어선.
  // 경쟁 실행으로 중복이 들어오면 여기서 터지므로 이중계상되지 않는다.
  const { data: ins, error: insErr } = await supa.from('production_logs').insert(payload).select('id');
  if (insErr) {
    const hint = /source/.test(insErr.message || '')
      ? ' (production_logs.source 컬럼이 없습니다 — add_production_log_source.sql 을 먼저 실행하세요)'
      : '';
    throw new Error(`production_logs 입력 실패: ${insErr.message}${hint}`);
  }
  result.inserted = ins?.length || 0;

  // work_orders.produced_quantity 는 생성컬럼이 아니라 production_logs 합계의 캐시다.
  // 증분이 아니라 전체 합으로 다시 계산해서 재실행해도 자가치유되게 한다.
  const touched = [...perWo.keys()];
  const allLogs = await fetchAll(() => supa.from('production_logs')
    .select('work_order_id,daily_quantity,production_date')
    .in('work_order_id', touched));
  const sums = new Map();
  const lastDates = new Map();
  for (const l of allLogs) {
    sums.set(l.work_order_id, (sums.get(l.work_order_id) || 0) + parseFloat(l.daily_quantity || 0));
    const prev = lastDates.get(l.work_order_id);
    if (!prev || (l.production_date || '') > prev) lastDates.set(l.work_order_id, l.production_date);
  }
  for (const wid of touched) {
    const lastDate = lastDates.get(wid);
    const { error: upErr } = await supa.from('work_orders').update({
      produced_quantity: Math.round(sums.get(wid) || 0),
      // 생산일 기준이다(실행시각 아님). 작업이력·배지가 이 날짜를 본다.
      last_production_date: lastDate ? new Date(`${lastDate}T00:00:00+09:00`).toISOString() : null,
    }).eq('id', wid);
    if (upErr) throw new Error(`work_orders 갱신 실패(${wid}): ${upErr.message}`);
  }

  // 감사 로그 — 자동 입력도 누가·언제·무엇을 넣었는지 남긴다 (실패해도 본 작업은 유지)
  try {
    await supa.from('audit_log').insert([{
      table_name: 'production_logs',
      record_id: null,
      action: 'INSERT',
      new_data: {
        range: result.range,
        inserted: result.inserted,
        quantity: result.insert_quantity,
        work_orders: result.work_orders,
        unmatched: result.unmatched_detail,
      },
      changed_by_name: '자동(입고기반 생산수량)',
      reason: `입고 기반 자동 기입 ${from}~${to} — ${result.inserted}행 ${result.insert_quantity.toLocaleString()}EA`,
      context: 'production_sync',
    }]);
  } catch (e) {
    console.warn('[audit_log] silent fail:', e?.message);
  }

  return result;
}

// 사람이 읽는 한 줄 요약 (일일 요약 메시지 앞에 붙인다)
export function summaryLine(r) {
  // dry-run 에서는 아직 안 넣었으므로 '넣을 예정' 수치를 보여준다
  const n = r.dry_run ? r.to_insert : r.inserted;
  const span = r.range.from === r.range.to ? r.range.from : `${r.range.from}~${r.range.to}`;
  if (r.to_insert === 0 && r.inserted === 0) {
    return r.in_transactions === 0
      ? `🔄 생산수량 자동기입: ${span} 입고 없음 (휴무/미등록)`
      : `🔄 생산수량 자동기입: 추가 없음 (이미 기록 ${r.skipped_existing}건, 작업지시 없음 ${r.unmatched_rows}건)`;
  }
  const un = r.unmatched_rows > 0 ? `, 작업지시 없어 건너뜀 ${r.unmatched_rows}건(${r.unmatched_quantity.toLocaleString()}개)` : '';
  // 늦게 등록된 입고가 섞여 들어왔으면 눈에 띄게 알려준다
  const bf = r.backfilled > 0 ? `, 소급 ${r.backfilled}건(${r.backfill_quantity.toLocaleString()}개)` : '';
  return `🔄 생산수량 자동기입: ${r.dry_run ? '[미리보기] ' : ''}${n}건 ${r.insert_quantity.toLocaleString()}개${bf}${un}`;
}

export default async function handler(req, res) {
  if (!SUPA_URL || !SUPA_SERVICE) return res.status(500).json({ error: 'Supabase 환경변수 미설정' });
  if (!SECRET || req.query.secret !== SECRET) return res.status(401).json({ error: 'unauthorized' });

  // from 만 주면 그 하루, 아무것도 안 주면 최근 LOOKBACK_DAYS 일(어제까지)
  const from = req.query.from || kstDate(-LOOKBACK_DAYS);
  const to = req.query.to || req.query.from || kstDate(-1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return res.status(400).json({ error: 'from/to 는 YYYY-MM-DD 형식이어야 합니다' });
  }
  if (from > to) return res.status(400).json({ error: 'from 이 to 보다 뒤입니다' });

  try {
    const supa = createClient(SUPA_URL, SUPA_SERVICE);
    const result = await syncProduction({
      supa, from, to,
      dryRun: req.query.dry_run === '1' || req.query.dry_run === 'true',
    });
    return res.status(200).json({ ...result, summary: summaryLine(result) });
  } catch (e) {
    console.error('production-sync 실패:', e);
    return res.status(500).json({ error: e.message || String(e) });
  }
}
