import React, { useState, useRef } from 'react';

// 내경 3방향(X/Y/Z) 측정 도식.
// 불량 사진 위에 치수선을 겹쳐 그려서, 어느 방향이 얼마나 큰지 고객사가 바로 보게 한다.
// 중심/지름/회전은 사진마다 달라서 호출하는 쪽에서 비율(0~1)로 넘긴다.

export const AXIS_LETTERS = ['X', 'Y', 'Z'];

export const calcAxis = (a) => {
    const base = a?.base === '' || a?.base == null ? null : Number(a.base);
    const actual = a?.actual === '' || a?.actual == null ? null : Number(a.actual);
    const tol = Number(a?.tol) || 0;
    const dev = base != null && actual != null && !isNaN(base) && !isNaN(actual) ? actual - base : null;
    const over = dev != null && Math.abs(dev) > tol + 1e-9;
    return { base, actual, tol, dev, over };
};

export const devText = (dev) => {
    if (dev == null) return '-';
    const s = dev > 0 ? '+' : dev < 0 ? '' : '±';
    return `${s}${dev.toFixed(2)}`;
};

// 고객사에 보낼 소견 문장을 측정값에서 자동으로 만든다.
export const buildFinding = (axes, gateKey, cavityNote) => {
    const rows = axes.map((a) => ({ ...a, ...calcAxis(a) }));
    const filled = rows.filter((r) => r.dev != null);
    if (filled.length === 0) return '';
    const bad = filled.filter((r) => r.over);
    const good = filled.filter((r) => !r.over);
    if (bad.length === 0) {
        return `측정 ${filled.length}방향 모두 공차 내입니다.`;
    }
    const amt = Math.max(...bad.map((r) => Math.abs(r.dev)));
    const gateRow = rows.find((r) => r.key === gateKey);
    const gateOk = gateRow && gateRow.dev != null && !gateRow.over;
    let s = '';
    if (gateOk) {
        s += `게이트측(${gateKey}) 내경은 기준 범위 내이나, `;
        s += `${bad.map((r) => r.key).join('·')} 방향에서 기준 대비 최대 ${devText(amt > 0 ? amt : -amt)}mm 확대되었습니다. `;
        s += `게이트측만 정상이고 나머지 방향이 고르게 커지는 형상으로, 캐비티 내경부 치수 수정이 필요합니다.`;
    } else {
        s += `${bad.map((r) => r.key).join('·')} 방향 내경이 기준 대비 최대 ${devText(amt)}mm 벗어났습니다.`;
        if (good.length) s += ` (${good.map((r) => r.key).join('·')} 방향은 공차 내)`;
    }
    if (cavityNote) s += ` ${cavityNote}`;
    return s;
};

const DimensionOverlay = ({
    imageUrl,
    width = 420,
    aspect = 0.75,      // 높이 / 너비
    cxF = 0.5,
    cyF = 0.5,
    rF = 0.5,
    rot = 0,
    axes = [],
    gateKey = 'X',
    onImgLoad,
    interactive = false,
    onChange,
    maxHeight,
}) => {
    // 사진 비율은 컴포넌트가 직접 읽는다. 휴대폰 사진은 EXIF 회전 때문에
    // 세로/가로가 뒤집혀 들어오는 일이 잦아서, 부모가 넘긴 값만 믿으면 사진이 잘린다.
    const [natAspect, setNatAspect] = useState(null);
    const boxRef = useRef(null);
    const dragRef = useRef(false);
    const ar = natAspect || aspect || 0.75;
    const W = maxHeight && ar > 0 ? Math.min(width, Math.round(maxHeight / ar)) : width;
    const H = Math.max(80, Math.round(W * ar));
    const cx = cxF * W;
    const cy = cyF * H;
    const r = (rF * W) / 2;
    const fs = Math.max(12, Math.round(W / 28));
    const halo = { stroke: '#ffffff', strokeWidth: Math.max(3, fs / 3), paintOrder: 'stroke' };

    const items = axes.map((a, i) => {
        const deg = rot + i * 60;
        const rad = (deg * Math.PI) / 180;
        const ux = Math.cos(rad);
        const uy = Math.sin(rad);
        const c = calcAxis(a);
        return {
            key: a.key,
            ...c,
            ux, uy,
            x1: cx - ux * r, y1: cy - uy * r,
            x2: cx + ux * r, y2: cy + uy * r,
        };
    });

    const gate = items.find((it) => it.key === gateKey);

    const pointTo = (e) => {
        const r = boxRef.current?.getBoundingClientRect();
        if (!r || !onChange) return;
        onChange({
            cxF: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
            cyF: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
        });
    };

    const handlers = interactive
        ? {
              onPointerDown: (e) => { dragRef.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); pointTo(e); },
              onPointerMove: (e) => { if (dragRef.current) pointTo(e); },
              onPointerUp: (e) => { dragRef.current = false; e.currentTarget.releasePointerCapture?.(e.pointerId); },
              onPointerLeave: () => { dragRef.current = false; },
              onWheel: (e) => {
                  if (!onChange) return;
                  e.preventDefault();
                  const next = rF + (e.deltaY > 0 ? -0.012 : 0.012);
                  onChange({ rF: Math.min(1.2, Math.max(0.05, Number(next.toFixed(3)))) });
              },
          }
        : {};

    return (
        <div
            ref={boxRef}
            {...handlers}
            style={{
                position: 'relative', width: W, height: H, flex: '0 0 auto',
                cursor: interactive ? 'crosshair' : 'default',
                touchAction: interactive ? 'none' : undefined,
            }}
        >
            {imageUrl && (
                <img
                    src={imageUrl}
                    alt="측정 부위"
                    crossOrigin="anonymous"
                    onLoad={(e) => {
                        const a = e.target.naturalHeight / e.target.naturalWidth;
                        if (a && Math.abs(a - ar) > 0.001) setNatAspect(a);
                        if (onImgLoad) onImgLoad(a);
                    }}
                    style={{ width: W, height: H, objectFit: 'contain', display: 'block', borderRadius: 4, background: 'var(--bg-subtle)' }}
                />
            )}
            <svg
                width={W}
                height={H}
                viewBox={`0 0 ${W} ${H}`}
                style={{ position: 'absolute', left: 0, top: 0 }}
            >
                {/* 내경 윤곽 */}
                <circle cx={cx} cy={cy} r={r} fill="none" stroke="#ffffff" strokeWidth={4} opacity={0.85} />
                <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--text-main)" strokeWidth={1.6} strokeDasharray="6 4" />

                {items.map((it) => {
                    const color = it.dev == null ? 'var(--text-main)' : it.over ? 'var(--accent-deep)' : 'var(--primary)';
                    const tx = it.x2 + it.ux * (fs * 1.5);
                    const ty = it.y2 + it.uy * (fs * 1.5);
                    return (
                        <g key={it.key}>
                            {/* 치수선 */}
                            <line x1={it.x1} y1={it.y1} x2={it.x2} y2={it.y2} stroke="#ffffff" strokeWidth={5} opacity={0.9} />
                            <line
                                x1={it.x1} y1={it.y1} x2={it.x2} y2={it.y2}
                                stroke={color} strokeWidth={2}
                                markerStart="url(#dimArrowStart)" markerEnd="url(#dimArrowEnd)"
                            />
                            {/* 끝단 보조선 */}
                            {[[it.x1, it.y1], [it.x2, it.y2]].map(([px, py], k) => (
                                <line
                                    key={k}
                                    x1={px - it.uy * 7} y1={py + it.ux * 7}
                                    x2={px + it.uy * 7} y2={py - it.ux * 7}
                                    stroke={color} strokeWidth={2}
                                />
                            ))}
                            {/* 방향 기호 + 편차 */}
                            <text
                                x={tx} y={ty} fontSize={fs * 1.15} fontWeight="800" fill={color}
                                textAnchor="middle" dominantBaseline="middle" style={halo}
                            >
                                {it.key}
                            </text>
                            {it.dev != null && (
                                <text
                                    x={tx} y={ty + fs * 1.15} fontSize={fs} fontWeight="700" fill={color}
                                    textAnchor="middle" dominantBaseline="middle" style={halo}
                                >
                                    {it.over ? devText(it.dev) : 'OK'}
                                </text>
                            )}
                        </g>
                    );
                })}

                {/* 게이트 위치 */}
                {gate && (
                    <g>
                        <circle cx={gate.x1} cy={gate.y1} r={fs * 0.45} fill="var(--accent-deep)" stroke="#ffffff" strokeWidth={2} />
                        <text
                            x={gate.x1 - gate.ux * (fs * 2.3)}
                            y={gate.y1 - gate.uy * (fs * 2.3)}
                            fontSize={fs} fontWeight="800" fill="var(--accent-deep)"
                            textAnchor="middle" dominantBaseline="middle" style={halo}
                        >
                            GATE
                        </text>
                    </g>
                )}

                <defs>
                    <marker id="dimArrowStart" markerWidth="9" markerHeight="9" refX="4.5" refY="4.5" orient="auto">
                        <path d="M9,1.5 L0,4.5 L9,7.5 Z" fill="var(--text-main)" />
                    </marker>
                    <marker id="dimArrowEnd" markerWidth="9" markerHeight="9" refX="4.5" refY="4.5" orient="auto">
                        <path d="M0,1.5 L9,4.5 L0,7.5 Z" fill="var(--text-main)" />
                    </marker>
                </defs>
            </svg>
        </div>
    );
};

export default DimensionOverlay;
