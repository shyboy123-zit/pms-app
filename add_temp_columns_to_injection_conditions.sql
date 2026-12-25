-- ============================================================
-- 사출조건표에 온조기 온도 + 작동유 온도 추가
-- ============================================================
-- 근거: 금호정공 제출용 "사출조건 점검시트" (CHRYSLER / L-CAR / JB MC / AU HR 4종 동일)
--   row  9  설비온도 | 온조기 | 50~60 | ±3   → tcu_temp
--   row 44  작동유   | 온도   | 40~44 | ±5   → hydraulic_oil_temp
--   (row 47/48 금형온도 고정/이동은 이미 mold_temp_fixed / mold_temp_moving 로 존재)
--
-- 둘 다 1칸짜리 단일 값이고 단위는 °C. 금형온도처럼 고정/이동으로 나뉘지 않는다.
--
-- ⚠️ Supabase SQL Editor에서 이 블록 전체를 한 번에 실행하세요.
-- ============================================================

ALTER TABLE injection_conditions
ADD COLUMN IF NOT EXISTS tcu_temp NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hydraulic_oil_temp NUMERIC(5,1);

COMMENT ON COLUMN injection_conditions.tcu_temp IS '온조기(금형온도조절기) 설정온도 (°C)';
COMMENT ON COLUMN injection_conditions.hydraulic_oil_temp IS '작동유 온도 (°C)';

-- 확인용
-- SELECT id, product_id, hopper_temp, tcu_temp, nozzle_temp, hydraulic_oil_temp
-- FROM injection_conditions
-- ORDER BY updated_at DESC NULLS LAST
-- LIMIT 20;
