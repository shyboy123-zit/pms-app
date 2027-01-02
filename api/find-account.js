/* eslint-env node */
// Vercel 서버리스 함수 — 아이디(가입 이메일) 찾기
// 로그인 전 상태에서 호출되므로 service role 로 employees 를 조회한다.
// 보안: 이름 + 사원번호가 모두 일치할 때만, 그것도 "마스킹된" 이메일만 반환한다.
//
// 🔴 2027-01-02 수정 — 사원번호를 넣어도 안 나온다는 신고.
//   ① 사원번호 대소문자: 표기가 직원마다 대소문자가 섞여 있는데 .eq() 는
//      대소문자를 가린다. 직원이 소문자로 치면 못 찾았다.
//      → 이름으로 후보를 좁힌 뒤, 사원번호는 '영숫자만 남기고 소문자로' 비교한다.
//        (AB-02-001 / ab 02 001 / ab02001 이 모두 같은 값이 된다)
//      🔑 정규화하면 서로 겹치는 사원번호가 실제로 존재한다(대소문자만 다른 쌍).
//         그래서 반드시 이름과 '함께' 맞춰야 한다 — 사원번호 단독 조회는 안 된다.
//   ② 이름 공백: '김 홍진' 처럼 쳐도 찾게 공백을 뗀 뒤 비교한다.
//   ③ 환경변수가 잘못되어 조회가 0건이어도 예전엔 "없음"으로만 보여서
//      설정 문제인지 오타인지 구분이 안 됐다. 이제 500 과 found:false 로 나뉜다.
//      (설정 상태를 알려주는 공개 진단 경로는 두지 않는다 — 그 자체가 정보 노출이다)
//
// 필요 환경변수: SUPABASE_URL(또는 VITE_SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY
//   (service role 이 없으면 VITE_SUPABASE_ANON_KEY 로라도 동작한다 — employees 는 읽기가 열려 있다)
import { createClient } from '@supabase/supabase-js';

const SUPA_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const SUPA_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;

// someone@example.com → so*****@example.com  (로컬파트 앞 2글자만 노출)
function maskEmail(email) {
  if (!email || !email.includes('@')) return null;
  const [local, domain] = email.split('@');
  const keep = local.slice(0, Math.min(2, local.length));
  return `${keep}${'*'.repeat(Math.max(3, local.length - keep.length))}@${domain}`;
}

// 'AB-02-001' / 'ab 02 001' / 'ab02001' → 'ab02001'
const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9가-힣]/g, '');

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!SUPA_URL || !SUPA_KEY) {
    return res.status(500).json({ error: '서버 설정 오류입니다. 관리자에게 문의하세요. (Supabase 환경변수 미설정)' });
  }

  try {
    const { name, emp_id } = req.body || {};
    if (!name || !emp_id || !String(name).trim() || !String(emp_id).trim()) {
      return res.status(400).json({ error: '이름과 사원번호를 모두 입력하세요.' });
    }

    const supa = createClient(SUPA_URL, SUPA_KEY);

    // 이름으로 후보를 좁힌다 (대소문자·앞뒤 공백 무시).
    // ilike 는 %_ 를 와일드카드로 보므로 이스케이프한다.
    const nameRaw = String(name).trim();
    const safeName = nameRaw.replace(/[\\%_]/g, (c) => '\\' + c);
    // 🔑 재직자만 — 퇴사자 계정을 로그인 전 단계에서 조회할 수 있어선 안 된다.
    const { data, error } = await supa
      .from('employees')
      .select('email, name, emp_id')
      .eq('status', '재직')
      .ilike('name', safeName)
      .limit(50);

    if (error) {
      console.error('[find-account] query error:', error.message);
      return res.status(500).json({ error: '조회 중 오류가 발생했습니다. 관리자에게 문의하세요.' });
    }

    // 사원번호는 영숫자만 남겨 비교 — 하이픈·공백·대소문자 차이를 흡수한다.
    const want = norm(emp_id);
    const wantName = norm(nameRaw);
    const emp = (data || []).find(
      (e) => norm(e.emp_id) === want && norm(e.name) === wantName
    );

    if (!emp || !emp.email) {
      return res.status(200).json({ found: false });
    }

    return res.status(200).json({ found: true, email: maskEmail(emp.email) });
  } catch (e) {
    console.error('[find-account] error:', e);
    return res.status(500).json({ error: '조회 중 오류가 발생했습니다. 관리자에게 문의하세요.' });
  }
}
