import React, { useState, useMemo } from 'react';
import Table from '../components/Table';
import { Calendar, Filter } from 'lucide-react';
import { useData } from '../context/DataContext';

/**
 * 작업 이력 조회
 * ------------------------------------------------------------
 * 작업지시 1건 = 1행. 작업지시의 수명이 곧 "금형이 올라간 시점 ~ 내려간 시점"이라,
 * "이 아이템을 언제부터 언제까지 작업했고, 얼마나 만들었고, 원재료를 얼마나 썼는지"가
 * 한 줄에 보인다. 일자별 상세는 행을 펼쳐서 본다(드릴다운).
 *
 * 예전에는 production_logs 를 날짜별로 한 줄씩 뿌려서 기간 개념이 없었다.
 */
const WorkHistory = () => {
    const { workOrders, equipments, products, productionLogs } = useData();

    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState(new Date().toISOString().split('T')[0]);
    const [selectedEquipment, setSelectedEquipment] = useState('');
    const [selectedProduct, setSelectedProduct] = useState('');

    const eqName = (id) => equipments.find(eq => eq.id === id)?.name || '-';
    const product = (id) => products.find(p => p.id === id);

    // 제품 1개당 소모 중량(g) = 제품중량 + 런너중량
    const shotWeightOf = (pid) => {
        const p = product(pid);
        if (!p) return 0;
        return (p.product_weight || 0) + (p.runner_weight || 0);
    };

    const fmtDate = (d) => (d ? String(d).slice(5, 10).replace('-', '/') : '');

    // 기간 필터를 통과한 생산기록만 모아 작업지시별로 묶는다.
    // 합계를 내는 화면이므로 productionLogs 는 DataContext 에서 fetchAllRows 로
    // 전량 조회된 것을 쓴다(1000행 잘림 방지 — CLAUDE.md).
    const groups = useMemo(() => {
        // useMemo 안에서는 바깥 헬퍼(shotWeightOf)를 쓰지 않는다 — 메모이제이션이 깨진다
        const weightOf = (pid) => {
            const p = (products || []).find(x => x.id === pid);
            return p ? (p.product_weight || 0) + (p.runner_weight || 0) : 0;
        };
        const byWo = new Map();
        for (const log of productionLogs || []) {
            const d = log.production_date;
            if (startDate && (!d || d < startDate)) continue;
            if (endDate && (!d || d > endDate)) continue;
            if (selectedEquipment && log.equipment_id !== selectedEquipment) continue;
            if (selectedProduct && log.product_id !== selectedProduct) continue;
            if (!log.work_order_id) continue;
            if (!byWo.has(log.work_order_id)) byWo.set(log.work_order_id, []);
            byWo.get(log.work_order_id).push(log);
        }

        const rows = [];
        for (const [woId, logs] of byWo) {
            const wo = workOrders.find(w => w.id === woId);
            // 취소건과 작업지시가 사라진 기록은 제외 (유령 행 방지)
            if (!wo || wo.status === '취소') continue;
            if (logs.length === 0) continue;

            const quantity = logs.reduce((sum, l) => sum + (l.daily_quantity || 0), 0);
            const pid = wo.product_id || logs[0].product_id;
            const materialKg = (weightOf(pid) * quantity) / 1000;

            // 작업기간 = 금형이 올라간 시점 ~ 내려간 시점
            const from = (wo.start_time || wo.order_date || '').slice(0, 10);
            const to = wo.status === '완료' ? (wo.end_time || '').slice(0, 10) : '';
            const spanDays = from
                ? Math.max(1, Math.round(((to ? new Date(to) : new Date()) - new Date(from)) / 86400000) + 1)
                : null;

            const dates = logs.map(l => l.production_date).filter(Boolean).sort();

            rows.push({
                id: woId,
                work_order: wo,
                order_code: wo.order_code,
                product_id: pid,
                equipment_id: wo.equipment_id || logs[0].equipment_id,
                status: wo.status,
                from, to, spanDays,
                quantity, materialKg,
                days: logs.length,
                firstLog: dates[0],
                lastLog: dates[dates.length - 1],
                logs: logs.slice().sort((a, b) => (b.production_date || '').localeCompare(a.production_date || '')),
            });
        }
        // 최근에 생산한 작업지시부터
        return rows.sort((a, b) => (b.lastLog || '').localeCompare(a.lastLog || ''));
    }, [productionLogs, workOrders, products, startDate, endDate, selectedEquipment, selectedProduct]);

    const columns = [
        {
            header: '제품명',
            accessor: 'product_name',
            render: (row) => (
                <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.3 }}>
                    <span style={{ fontWeight: 600 }}>{product(row.product_id)?.name || '-'}</span>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{row.order_code}</span>
                </div>
            )
        },
        {
            header: '설비명',
            accessor: 'equipment_name',
            render: (row) => eqName(row.equipment_id)
        },
        {
            header: '작업기간',
            accessor: 'period',
            width: '210px',
            render: (row) => (
                <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.35 }}>
                    <span style={{ whiteSpace: 'nowrap' }}>
                        {fmtDate(row.from) || '?'}
                        <span style={{ color: 'var(--text-muted)', margin: '0 0.25rem' }}>~</span>
                        {row.to
                            ? fmtDate(row.to)
                            : <span style={{ color: 'var(--success)', fontWeight: 600 }}>진행중</span>}
                    </span>
                    {row.spanDays != null && (
                        <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                            {row.spanDays.toLocaleString()}일 · 생산 {row.days}일
                        </span>
                    )}
                </div>
            )
        },
        {
            header: '총 생산수량',
            accessor: 'quantity',
            render: (row) => <span style={{ fontWeight: 600 }}>{row.quantity.toLocaleString()}개</span>
        },
        {
            header: '총 원재료 소모량',
            accessor: 'materialKg',
            render: (row) => {
                if (!row.materialKg) return <span style={{ color: 'var(--text-muted)' }}>-</span>;
                const p = product(row.product_id);
                return (
                    <span style={{ fontWeight: 600, color: 'var(--success)' }}
                        title={`제품 ${p?.product_weight || 0}g + 런너 ${p?.runner_weight || 0}g × ${row.quantity.toLocaleString()}개`}>
                        {row.materialKg.toFixed(2)} kg
                    </span>
                );
            }
        },
        {
            header: '작업상태',
            accessor: 'status',
            render: (row) => {
                const cls = row.status === '완료' ? 'status-active' : row.status === '진행중' ? 'status-warning' : '';
                return <span className={`status-badge ${cls}`}>{row.status || '-'}</span>;
            }
        }
    ];

    // 행을 펼치면 일자별 생산기록 (예전 화면이 보여주던 것)
    const renderExpanded = (row) => (
        <div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.5rem' }}>
                일자별 생산기록 {row.logs.length}건 · {row.firstLog} ~ {row.lastLog}
            </div>
            <table className="daily-detail">
                <thead>
                    <tr>
                        <th>생산일</th>
                        <th style={{ textAlign: 'right' }}>생산수량</th>
                        <th style={{ textAlign: 'right' }}>원재료</th>
                        <th>입력</th>
                    </tr>
                </thead>
                <tbody>
                    {row.logs.map(l => (
                        <tr key={l.id}>
                            <td>{l.production_date}</td>
                            <td style={{ textAlign: 'right' }}>{(l.daily_quantity || 0).toLocaleString()}개</td>
                            <td style={{ textAlign: 'right', color: 'var(--success)' }}>
                                {((shotWeightOf(row.product_id) * (l.daily_quantity || 0)) / 1000).toFixed(2)} kg
                            </td>
                            <td>
                                <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                                    {l.source === 'auto:inventory_in' ? '자동(입고기반)' : '수기'}
                                </span>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    const handleReset = () => {
        setStartDate('');
        setEndDate(new Date().toISOString().split('T')[0]);
        setSelectedEquipment('');
        setSelectedProduct('');
    };

    return (
        <div className="page-container">
            <div className="page-header-row">
                <div>
                    <h2 className="page-subtitle">작업 이력 조회</h2>
                    <p className="page-description">작업지시 단위로 작업기간·총 생산수량·총 원재료 소모량을 확인합니다. 행을 펼치면 일자별 내역이 보입니다.</p>
                </div>
            </div>

            {/* 필터 영역 */}
            <div className="glass-panel" style={{ padding: '1.5rem', marginBottom: '1rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: '1rem' }}>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">시작일</label>
                        <input
                            type="date"
                            className="form-input"
                            value={startDate}
                            onChange={(e) => setStartDate(e.target.value)}
                        />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">종료일</label>
                        <input
                            type="date"
                            className="form-input"
                            value={endDate}
                            onChange={(e) => setEndDate(e.target.value)}
                        />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">설비</label>
                        <select
                            className="form-input"
                            value={selectedEquipment}
                            onChange={(e) => setSelectedEquipment(e.target.value)}
                        >
                            <option value="">전체</option>
                            {equipments.map(eq => (
                                <option key={eq.id} value={eq.id}>{eq.name}</option>
                            ))}
                        </select>
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">제품</label>
                        <select
                            className="form-input"
                            value={selectedProduct}
                            onChange={(e) => setSelectedProduct(e.target.value)}
                        >
                            <option value="">전체</option>
                            {products.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                        </select>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem' }}>
                    <button className="btn-secondary" onClick={handleReset}>
                        <Filter size={16} />
                        초기화
                    </button>
                </div>
            </div>

            {/* 통계 */}
            <div className="stats-row">
                <div className="glass-panel simple-stat">
                    <span className="label">작업지시</span>
                    <span className="value">{groups.length}건</span>
                </div>
                <div className="glass-panel simple-stat">
                    <span className="label">총 생산량</span>
                    <span className="value">
                        {groups.reduce((sum, g) => sum + g.quantity, 0).toLocaleString()}개
                    </span>
                </div>
                <div className="glass-panel simple-stat">
                    <span className="label">생산 품목수</span>
                    <span className="value">
                        {new Set(groups.map(g => g.product_id)).size}종
                    </span>
                </div>
                <div className="glass-panel simple-stat">
                    <span className="label">총 원재료 소모량</span>
                    <span className="value" style={{ color: 'var(--success)' }}>
                        {groups.reduce((sum, g) => sum + g.materialKg, 0).toFixed(2)} kg
                    </span>
                </div>
            </div>

            <Table
                columns={columns}
                data={groups}
                pageSize={50}
                renderExpanded={renderExpanded}
            />

            <style>{`
                .daily-detail { width: 100%; border-collapse: collapse; font-size: 0.84rem; }
                .daily-detail th { text-align: left; padding: 0.35rem 0.6rem; color: var(--text-muted); font-weight: 600; font-size: 0.74rem; border-bottom: 1px solid var(--border, var(--border)); }
                .daily-detail td { padding: 0.35rem 0.6rem; border-bottom: 1px solid var(--border, var(--bg-subtle)); }
                .daily-detail tr:last-child td { border-bottom: none; }
            `}</style>
        </div>
    );
};

export default WorkHistory;
