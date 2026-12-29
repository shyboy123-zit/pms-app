-- 핫런너 금형 여부 + 핫런너 존별 온도 (1~8번 존)
--
-- 핫런너 금형은 금형 안에 별도 히터가 있어 존마다 온도를 따로 잡는다.
-- 핫런너가 아닌 금형에는 해당 없음 → is_hot_runner 로 입력 자체를 가른다.
--
-- 타입은 기존 온도 컬럼(cylinder_temp_zone1~4, nozzle_temp 등)과 같은 NUMERIC(5,1).
-- 존 수는 8개 고정 — 현장에서 쓰는 최대 존 수가 8이다.
-- 안 쓰는 존은 NULL 로 둔다(0 이 아니다. 0 은 '0도로 설정'과 구분이 안 된다).

ALTER TABLE injection_conditions
ADD COLUMN IF NOT EXISTS is_hot_runner BOOLEAN DEFAULT false,
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone1 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone2 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone3 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone4 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone5 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone6 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone7 NUMERIC(5,1),
ADD COLUMN IF NOT EXISTS hot_runner_temp_zone8 NUMERIC(5,1);

COMMENT ON COLUMN injection_conditions.is_hot_runner IS '핫런너 금형 여부. true 일 때만 hot_runner_temp_zone1~8 을 입력한다';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone1 IS '핫런너 1번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone2 IS '핫런너 2번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone3 IS '핫런너 3번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone4 IS '핫런너 4번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone5 IS '핫런너 5번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone6 IS '핫런너 6번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone7 IS '핫런너 7번 존 온도 (°C)';
COMMENT ON COLUMN injection_conditions.hot_runner_temp_zone8 IS '핫런너 8번 존 온도 (°C)';
