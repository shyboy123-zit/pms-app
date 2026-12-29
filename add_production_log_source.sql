-- ============================================================
-- production_logs 에 source 컬럼 + 자동분 전용 부분 유니크 인덱스
-- ============================================================
-- 목적: 입고(inventory_transactions IN) 기반 자동 기입분을 수기 입력과 구분하고,
--       같은 (작업지시, 생산일)에 자동분이 두 번 들어가는 것을 DB가 막는다.
--       (2026-07-06 입출고 이중계상 사고 재발 방지)
--
-- ⚠️ 왜 그냥 UNIQUE(work_order_id, production_date) 를 못 거는가:
--    기존 수기 데이터에 같은 조합이 137건 있다(2026-02-10 등 과거 분).
--    전체 유니크를 걸면 그 과거 데이터가 막혀 마이그레이션 자체가 실패한다.
--    그래서 source='auto:inventory_in' 인 행에만 적용되는 부분 인덱스를 쓴다.
--
-- ⚠️ Supabase SQL Editor에서 이 블록 전체를 한 번에 실행하세요.
-- ============================================================

ALTER TABLE production_logs
ADD COLUMN IF NOT EXISTS source TEXT;

COMMENT ON COLUMN production_logs.source IS
  '입력 출처. NULL=앱에서 수기 입력, auto:inventory_in=입고 기반 자동 기입';

-- 자동 기입분만 (작업지시, 생산일) 유일 — 수기 입력분(NULL)은 제약 없음
CREATE UNIQUE INDEX IF NOT EXISTS uniq_production_logs_auto
  ON production_logs (work_order_id, production_date)
  WHERE source = 'auto:inventory_in';

-- 조회 성능 (동기화가 날짜 범위로 기존 행을 확인한다)
CREATE INDEX IF NOT EXISTS idx_production_logs_date
  ON production_logs (production_date);

-- 확인용
-- SELECT source, COUNT(*) FROM production_logs GROUP BY source;
