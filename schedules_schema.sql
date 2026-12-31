-- 일정 관리 (달력 + 대시보드 D-N 알림)
-- 박스 발주처럼 "날짜를 놓치면 안 되는 일"을 손으로 등록해 두는 곳.
-- 나중에 발주서 이미지 OCR 이 붙어도 결국 이 테이블에 행을 넣는다.
--   Supabase SQL Editor 에서 한 번 실행할 것.

create table if not exists public.schedules (
    id           uuid primary key default gen_random_uuid(),
    title        text not null,
    category     text not null default '기타',     -- 박스발주 / 납기 / 점검 / 회계 / 기타
    due_date     date not null,                    -- 이 날짜를 놓치면 안 된다
    remind_days  integer not null default 3,       -- 며칠 전부터 대시보드에 띄울지
    status       text not null default '예정',      -- 예정 / 완료
    notes        text,
    -- 발주 이력용 (박스발주 등) — 완료해도 지우지 않고 목록에 남는다
    item         text,                             -- 품목/박스 종류 (예: 종이박스(대))
    qty          numeric,                          -- 수량
    client       text,                             -- 발주처/납품처
    link_url     text,                             -- 발주서 이미지 등 첨부 (나중에)
    created_by   text,
    completed_at timestamptz,
    created_at   timestamptz not null default now(),
    updated_at   timestamptz not null default now()
);

-- 대시보드가 '예정 + 가까운 날짜' 를 매번 읽으므로
create index if not exists idx_schedules_due on public.schedules (status, due_date);
-- 이력 조회(종류별·기간별)
create index if not exists idx_schedules_cat on public.schedules (category, due_date desc);

alter table public.schedules enable row level security;

-- 앱이 anon key 로 붙으므로 다른 테이블과 같은 정책을 쓴다
drop policy if exists "schedules_all" on public.schedules;
create policy "schedules_all" on public.schedules
    for all using (true) with check (true);

comment on table  public.schedules          is '일정(달력) — 날짜를 놓치면 안 되는 일';
comment on column public.schedules.remind_days is '대시보드에 D-N 부터 띄운다 (0이면 당일만)';
comment on column public.schedules.link_url    is '발주서 이미지 등 근거 링크';
comment on column public.schedules.item        is '박스 종류 등 품목 — 발주 이력 집계용';
comment on column public.schedules.qty         is '발주 수량 — 완료돼도 이력으로 남는다';
