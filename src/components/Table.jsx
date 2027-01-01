import React, { useState, useEffect } from 'react';

// renderExpanded(row) 를 주면 행마다 펼치기 토글이 생기고, 펼친 내용이 아래 행에 렌더된다.
// 주지 않으면 기존 동작 그대로 (다른 17개 화면에 영향 없음).
const Table = ({ columns, data, actions, pageSize, renderExpanded }) => {
    const [expanded, setExpanded] = useState(() => new Set());
    const toggleRow = (key) => setExpanded(prev => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
    });
    // 페이지네이션 (opt-in): pageSize가 주어지면 그 행수만 DOM에 렌더 → 대용량 테이블 성능/메모리 개선.
    // pageSize 미지정 시 기존 동작(전 행 렌더) 유지.
    const [page, setPage] = useState(1);
    const total = data.length;
    const pageCount = pageSize ? Math.max(1, Math.ceil(total / pageSize)) : 1;

    // 데이터가 바뀌어(필터 등) 현재 페이지가 범위를 벗어나면 1페이지로
    useEffect(() => {
        if (page > pageCount) setPage(1);
    }, [pageCount, page]);

    const pageData = pageSize ? data.slice((page - 1) * pageSize, page * pageSize) : data;

    return (
        <div className="table-container glass-panel">
            <table className="custom-table">
                <thead>
                    <tr>
                        {renderExpanded && <th style={{ width: '36px' }} aria-label="펼치기" />}
                        {columns.map((col, idx) => (
                            <th key={idx} style={{ width: col.width }} className={idx < 1 ? 'sticky-col' : ''} data-col-index={idx}>
                                {col.header}
                            </th>
                        ))}
                        {actions && <th style={{ width: '100px' }}>관리</th>}
                    </tr>
                </thead>
                <tbody>
                    {pageData.length > 0 ? (
                        pageData.map((row, rowIdx) => {
                            const key = row.id || rowIdx;
                            const isOpen = expanded.has(key);
                            return (
                                <React.Fragment key={key}>
                                    <tr>
                                        {renderExpanded && (
                                            <td className="row-toggle-cell">
                                                <button type="button" className={`row-toggle ${isOpen ? 'open' : ''}`}
                                                    onClick={() => toggleRow(key)}
                                                    title={isOpen ? '접기' : '일자별 상세 보기'}
                                                    aria-expanded={isOpen}>›</button>
                                            </td>
                                        )}
                                        {columns.map((col, colIdx) => (
                                            <td key={colIdx} className={colIdx < 1 ? 'sticky-col' : ''} data-col-index={colIdx}>
                                                {col.render ? col.render(row) : row[col.accessor]}
                                            </td>
                                        ))}
                                        {actions && (
                                            <td>
                                                {actions(row)}
                                            </td>
                                        )}
                                    </tr>
                                    {renderExpanded && isOpen && (
                                        <tr className="row-expanded">
                                            <td colSpan={columns.length + 1 + (actions ? 1 : 0)}>
                                                {renderExpanded(row)}
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            );
                        })
                    ) : (
                        <tr>
                            <td colSpan={columns.length + (renderExpanded ? 1 : 0) + (actions ? 1 : 0)} className="no-data">
                                데이터가 없습니다.
                            </td>
                        </tr>
                    )}
                </tbody>
            </table>

            {pageSize && pageCount > 1 && (
                <div className="table-pager">
                    <span className="table-pager-info">
                        총 {total.toLocaleString()}건 · {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)}
                    </span>
                    <div className="table-pager-btns">
                        <button onClick={() => setPage(1)} disabled={page === 1}>«</button>
                        <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>이전</button>
                        <span className="table-pager-page">{page} / {pageCount}</span>
                        <button onClick={() => setPage(p => Math.min(pageCount, p + 1))} disabled={page === pageCount}>다음</button>
                        <button onClick={() => setPage(pageCount)} disabled={page === pageCount}>»</button>
                    </div>
                </div>
            )}

            <style>{`
        .row-toggle-cell { width: 36px; padding-right: 0 !important; }
        .row-toggle { width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--border, var(--border)); border-radius: var(--radius-sm, 6px); background: var(--bg-card, #fff); color: var(--text-muted); cursor: pointer; font-size: 1rem; line-height: 1; transition: transform 0.15s, background 0.15s; }
        .row-toggle:hover { background: var(--primary, var(--primary)); color: var(--primary-text); border-color: var(--primary, var(--primary)); }
        .row-toggle.open { transform: rotate(90deg); }
        .row-expanded > td { background: var(--bg-subtle, #f9fafb); padding: 0.75rem 1rem 1rem 2.5rem !important; }
        .table-pager { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem; padding: 0.75rem 0.5rem 0.25rem; }
        .table-pager-info { font-size: 0.82rem; color: var(--text-muted); }
        .table-pager-btns { display: flex; align-items: center; gap: 0.35rem; }
        .table-pager-btns button { padding: 0.35rem 0.7rem; border: 1px solid var(--border, var(--border)); border-radius: var(--radius-sm, 6px); background: var(--bg-card, #fff); color: var(--text-main); font-size: 0.82rem; cursor: pointer; transition: all 0.15s; }
        .table-pager-btns button:hover:not(:disabled) { background: var(--primary, var(--primary)); color: var(--primary-text); border-color: var(--primary, var(--primary)); }
        .table-pager-btns button:disabled { opacity: 0.4; cursor: default; }
        .table-pager-page { font-size: 0.82rem; font-weight: 600; padding: 0 0.4rem; min-width: 48px; text-align: center; }

        .table-container {
            overflow-x: auto;
            padding: 0.5rem;
            position: relative;
            background: var(--bg-card);
            border: 1px solid var(--border);
            border-radius: var(--radius-lg);
            box-shadow: var(--shadow-sm);
        }

        .custom-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 0.9rem;
        }

        .custom-table th {
            text-align: left;
            padding: 0.85rem 1rem;
            border-bottom: 1px solid var(--border);
            color: var(--text-muted);
            font-weight: 600;
            background: var(--bg-subtle);
            font-size: 0.78rem;
            text-transform: uppercase;
            letter-spacing: 0.04em;
        }

        .custom-table td {
            padding: 0.9rem 1rem;
            border-bottom: 1px solid var(--border);
            color: var(--text-main);
            background: var(--bg-card);
            transition: background var(--transition-fast);
        }

        .custom-table tr:hover td {
            background: var(--bg-subtle);
        }

        .custom-table tr:last-child td {
            border-bottom: none;
        }

        .no-data {
            text-align: center;
            padding: 2rem;
            color: var(--text-subtle);
            background: var(--bg-card);
        }

        .status-badge {
            padding: 0.25rem 0.75rem;
            border-radius: 20px;
            font-size: 0.8rem;
            font-weight: 500;
        }
        
        .status-active { background: var(--success-soft); color: var(--success); }
        .status-warning { background: var(--warning-soft); color: var(--warning); }
        .status-danger { background: var(--danger-soft); color: var(--danger); }

        /* 모바일: 1열만 고정 */
        @media (max-width: 768px) {
            .table-container {
                max-width: 100vw;
                /* 🔴 좌우 여백을 없앤다. 고정열은 left:0 에 붙는데 그 0 은
                   테두리·패딩(9px) 안쪽이라, 여백이 있으면 그 9px 틈으로
                   옆으로 밀려간 칸들이 비쳐 글자가 겹쳐 보인다. */
                padding-left: 0;
                padding-right: 0;
            }

            .custom-table th.sticky-col,
            .custom-table td.sticky-col {
                position: sticky;
                background: var(--bg-card);
                z-index: 10;
                box-shadow: 2px 0 4px rgba(0,0,0,0.05);
            }

            /* 고정열도 행과 같이 반전돼야 한다 — 안 그러면 짚은 행만
               이름칸이 흰 채로 남아 따로 노는 것처럼 보인다 */
            .custom-table tr:hover td.sticky-col {
                background: var(--bg-subtle);
            }

            .custom-table th.sticky-col[data-col-index="0"],
            .custom-table td.sticky-col[data-col-index="0"] {
                left: 0;
            }

            .custom-table th,
            .custom-table td {
                min-width: 92px;
                white-space: nowrap;
                /* 🔴 글이 긴 칸 하나가 표 전체를 망가뜨린다. 포장표준관리의
                   비고 칸은 nowrap 탓에 폭 1,377px 까지 늘어나 표가 2,413px 이
                   됐고(화면은 342px), 아이폰 사파리는 그 넓은 칸의 글자를
                   읽기 쉬우라고 두 배로 키워버렸다. 칸 폭에 천장을 둔다. */
                max-width: 12rem;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* 버튼이 든 관리 칸은 자르지 않는다 */
            .custom-table th:last-child,
            .custom-table td:last-child {
                max-width: none;
                overflow: visible;
            }

            /* 고정열이 화면의 2/3(231px)를 먹고 있었다. 천장을 낮춘다.
               🔴 여기서 줄바꿈(white-space:normal)을 허용하면 안 된다 —
                  1열이 날짜인 화면이 여럿이라 "2026-12-28" 이 하이픈에서
                  "2026-" / "12-28" 로 쪼개진다. 화면별로 품번을 보호해 둔
                  곳에서만 따로 풀 것(예: .pkg-page). */
            .custom-table th.sticky-col,
            .custom-table td.sticky-col {
                max-width: 9rem;
            }
        }
      `}</style>
        </div>
    );
};

export default Table;
