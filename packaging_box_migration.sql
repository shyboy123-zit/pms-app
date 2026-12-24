-- ============================================================
-- 포장표준 확장 + 입출고 박스 기록  (2026-12-24)
-- ⚠️ Supabase SQL Editor에서 1회 실행하세요.
-- ============================================================

-- 1) 포장표준: 비닐 규격 추가
--    기존 vinyl_color(색상)만으로는 25*35 / 40*50 같은 규격을 담을 수 없어 분리.
ALTER TABLE packaging_standards ADD COLUMN IF NOT EXISTS vinyl_spec TEXT;

COMMENT ON COLUMN packaging_standards.vinyl_spec IS '비닐 규격 (25*35, 40*50, 50*80, 45*50, 25*25)';
COMMENT ON COLUMN packaging_standards.box_spec   IS '박스 종류 (귤박스, 종이박스(대), CAC)';
COMMENT ON COLUMN packaging_standards.packing_quantity IS '비닐 1봉지당 제품 수(EA)';
COMMENT ON COLUMN packaging_standards.box_quantity     IS '박스 1개당 제품 수(EA)';

-- 2) 입출고 전표: 실제 사용한 박스/비닐 기록
--    귤박스는 무상이라 인상분이 없고, CAC·종이박스(대)만 비용이 발생한다.
--    건별로 어떤 박스를 몇 개 썼는지 남겨야 정산·집계가 가능하다.
ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS box_type  TEXT;
ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS box_count NUMERIC;
ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS bag_count NUMERIC;

COMMENT ON COLUMN inventory_transactions.box_type  IS '사용 박스 종류 (귤박스/종이박스(대)/CAC)';
COMMENT ON COLUMN inventory_transactions.box_count IS '사용 박스 수';
COMMENT ON COLUMN inventory_transactions.bag_count IS '사용 비닐 봉지 수';

CREATE INDEX IF NOT EXISTS idx_inv_tx_box_type ON inventory_transactions(box_type);

-- 확인
-- SELECT column_name, data_type FROM information_schema.columns
--  WHERE table_name IN ('packaging_standards','inventory_transactions')
--    AND column_name IN ('vinyl_spec','box_type','box_count','bag_count');
