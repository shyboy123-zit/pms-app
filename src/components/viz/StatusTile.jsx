import React from 'react';

// 공용 상태 타일 — 색상으로 상태를 즉시 인지시키는 카드.
// 전 페이지 재사용 (설비/작업/금형/발주 상태 등).
//
// props:
//  tone: 'success' | 'neutral' | 'warning' | 'danger' | 'info'  (상태색)
//  title: 굵은 제목 (예: 설비명)
//  sub: 보조 텍스트 (예: 제품명/상태)
//  badge: 우측 강조값 (예: '83%')
//  onClick: 있으면 클릭 가능
const TONES = {
  success: { bd: 'var(--primary)', bg: 'rgba(11, 31, 59, 0.06)', dot: 'var(--primary)' },
  neutral: { bd: 'var(--border-strong)', bg: 'var(--bg-subtle)', dot: 'var(--text-subtle)' },
  warning: { bd: 'var(--accent-deep)', bg: 'rgba(194, 86, 12, 0.06)', dot: 'var(--accent-deep)' },
  danger: { bd: 'var(--accent-deep)', bg: 'rgba(194, 86, 12, 0.06)', dot: 'var(--accent-deep)' },
  info: { bd: 'var(--primary)', bg: 'rgba(11, 31, 59, 0.06)', dot: 'var(--primary)' },
};

const ell = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 };

const StatusTile = ({ tone = 'neutral', title, sub, badge, onClick }) => {
  const t = TONES[tone] || TONES.neutral;
  return (
    <div
      onClick={onClick}
      style={{
        borderLeft: `3px solid ${t.bd}`, background: t.bg, border: '1px solid var(--border)',
        borderRadius: 8, padding: '8px 10px', cursor: onClick ? 'pointer' : 'default',
        transition: 'transform 0.12s, box-shadow 0.12s', minWidth: 0,
      }}
      onMouseEnter={onClick ? (e) => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = 'var(--shadow-sm)'; } : undefined}
      onMouseLeave={onClick ? (e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = ''; } : undefined}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span style={{ fontWeight: 800, fontSize: '0.85rem', color: 'var(--text-main)', ...ell }}>{title}</span>
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: t.dot, flexShrink: 0 }} />
      </div>
      {sub && <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 3, ...ell }}>{sub}</div>}
      {badge != null && <div style={{ fontSize: '0.72rem', fontWeight: 800, color: t.bd, marginTop: 2 }}>{badge}</div>}
    </div>
  );
};

export default StatusTile;
