-- ============================================================
-- 전표 이월(청구월 이동) 기능
--   거래처가 "이 품목은 이번 달 말고 다음 달로 넘겨 달라"고 할 때,
--   그 전표만 청구월을 옮긴다.
--
--   ⚠ 출고일(voucher_date)은 절대 건드리지 않는다.
--     날짜를 바꾸면 재고·생산실적·LOT 이 전부 틀어지기 때문.
--     대신 '청구월'만 따로 들고 간다.
--
--   billing_month 가 비어 있으면 voucher_date 의 월을 청구월로 본다.
--   (기존 전표는 전부 NULL 이므로 동작이 지금과 똑같다)
-- ============================================================

ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS billing_month   TEXT;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS carryover_notes TEXT;

COMMENT ON COLUMN vouchers.billing_month IS
  '청구월 YYYY-MM. 비어 있으면 voucher_date 의 월이 곧 청구월. 거래처 요청으로 특정 전표만 이월할 때 설정한다.';
COMMENT ON COLUMN vouchers.carryover_notes IS
  '이월 이력 (언제 어느 달에서 어느 달로 옮겼는지 append).';

CREATE INDEX IF NOT EXISTS idx_vouchers_billing_month ON vouchers(billing_month);

-- 형식 가드: YYYY-MM 이 아니면 거부
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'vouchers_billing_month_format'
  ) THEN
    ALTER TABLE vouchers ADD CONSTRAINT vouchers_billing_month_format
      CHECK (billing_month IS NULL OR billing_month ~ '^\d{4}-(0[1-9]|1[0-2])$');
  END IF;
END $$;

-- 확인용
-- SELECT voucher_date, billing_month, item_name, total_amount, carryover_notes
--   FROM vouchers WHERE billing_month IS NOT NULL ORDER BY voucher_date;
