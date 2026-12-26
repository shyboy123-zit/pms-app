-- ============================================================
-- 세금계산서 금액 (Tax Invoices) — 월 마감 대조용
-- ============================================================
-- 결제관리 탭의 '월별 마감 집계'에서 거래처별·월별 세금계산서 금액을
-- 입력해 우리 매출(전표 청구 합계)과 맞는지 대조한다.
-- 전표 데이터를 건드리지 않으려고 별도 테이블로 분리했다.
--
-- client = '전체' 는 '전체 거래처' 기준으로 입력한 값을 뜻한다.
-- (거래처를 고르고 입력한 값과 섞이지 않도록 구분해서 보관)
--
-- ⚠️ Supabase SQL Editor에서 1회 실행하세요.
-- ============================================================

CREATE TABLE IF NOT EXISTS tax_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  voucher_type TEXT NOT NULL,                  -- '매출' | '매입'
  client TEXT NOT NULL DEFAULT '전체',          -- 거래처명 ('전체' = 전 거래처 합산 기준)
  month TEXT NOT NULL,                         -- 'YYYY-MM' (전표 발행월)
  amount NUMERIC NOT NULL DEFAULT 0,           -- 세금계산서 금액
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- (구분 × 거래처 × 월) 당 1건 — upsert 가 이 제약으로 동작한다
CREATE UNIQUE INDEX IF NOT EXISTS uq_tax_invoices_key
  ON tax_invoices(voucher_type, client, month);

CREATE INDEX IF NOT EXISTS idx_tax_invoices_month ON tax_invoices(month);

-- RLS: 기존 PMS 패턴과 동일 (인증 사용자 전체 접근)
ALTER TABLE tax_invoices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable all access for authenticated users" ON tax_invoices;
CREATE POLICY "Enable all access for authenticated users" ON tax_invoices
  FOR ALL USING (auth.role() = 'authenticated');

COMMENT ON TABLE  tax_invoices IS '월별 세금계산서 금액 — 결제관리 월 마감 대조용';
COMMENT ON COLUMN tax_invoices.client IS '거래처명. 전체 거래처 기준으로 입력한 값은 ''전체''';

-- 확인
-- SELECT * FROM tax_invoices ORDER BY month DESC;
