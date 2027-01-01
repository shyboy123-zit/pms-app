import React, { useState } from 'react';
import Table from '../components/Table';
import Modal from '../components/Modal';
import { Plus, Calendar, TrendingUp, Edit, Trash2 } from 'lucide-react';
import { useData } from '../context/DataContext';
import HeatCalendar from '../components/viz/HeatCalendar';

// 한국 시간 기준 오늘(YYYY-MM-DD).
// new Date().toISOString() 은 UTC라 KST 09시 이전에는 '어제'가 나온다 —
// 아침에 기록한 수량이 전날로 들어가던 원인이었다.
const todayKst = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);

const DailyProduction = () => {
    const { workOrders, equipments, products, materials, employees, updateWorkOrder, addNotification, addProductionLog, productionLogs, updateProductionLog, deleteProductionLog } = useData();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [selectedOrder, setSelectedOrder] = useState(null);
    const [dailyQuantity, setDailyQuantity] = useState(0);
    const [editQuantity, setEditQuantity] = useState(0);
    const [selectedDate, setSelectedDate] = useState(todayKst());

    // 날짜 필터 상태
    const [filterStartDate, setFilterStartDate] = useState('');
    const [filterEndDate, setFilterEndDate] = useState('');
    const [showAllOrders, setShowAllOrders] = useState(false);

    // 제품 필터 상태 (날짜 조회 시)
    const [selectedProductId, setSelectedProductId] = useState('');

    // production_logs 합계로 생산수량 계산 (Single Source of Truth)
    const getLogSum = (workOrderId) => {
        return (productionLogs || [])
            .filter(log => log.work_order_id === workOrderId)
            .reduce((sum, log) => sum + (log.daily_quantity || 0), 0);
    };

    // 생산기록(log) 수정 모달 상태
    const [isLogEditModalOpen, setIsLogEditModalOpen] = useState(false);
    const [editingLog, setEditingLog] = useState(null);
    const [editLogQuantity, setEditLogQuantity] = useState(0);

    // UTC → 로컬 날짜 변환 (KST 기준)
    const toLocalDate = (dateValue) => {
        const d = new Date(dateValue);
        return d.toLocaleDateString('sv-SE'); // yyyy-MM-dd 형식 (로컬 타임존)
    };

    // 진행중인 작업지시만 필터
    const activeOrders = workOrders.filter(wo => wo.status === '진행중');

    // 날짜 필터가 있는지 여부
    const isDateFiltered = filterStartDate || filterEndDate;

    // 날짜 필터 시: production_logs에서 해당 날짜의 일일 기록을 조회
    const filteredLogs = isDateFiltered ? (productionLogs || []).filter(log => {
        const logDate = log.production_date;
        if (filterStartDate && logDate < filterStartDate) return false;
        if (filterEndDate && logDate > filterEndDate) return false;
        return true;
    }) : [];

    // 날짜 필터 없을 때: 진행중 작업지시 표시 (기존 방식)
    const filteredOrders = (showAllOrders ? workOrders : activeOrders);

    const columns = [
        {
            header: '설비명',
            accessor: 'equipment_name',
            render: (row) => {
                const equipment = equipments.find(eq => eq.id === row.equipment_id);
                const isTodayMissing = !isUpdatedToday(row);
                return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span>{equipment?.name || '-'}</span>
                        {isTodayMissing && (
                            <span className="missing-badge" title="전일까지의 생산수량이 반영되지 않았습니다">
                                생산수량 미반영
                            </span>
                        )}
                    </div>
                );
            }
        },
        {
            header: '제품명',
            accessor: 'product_name',
            render: (row) => {
                const product = products.find(p => p.id === row.product_id);
                return product?.name || '-';
            }
        },
        {
            header: '원재료명',
            accessor: 'material_name',
            render: (row) => {
                const product = products.find(p => p.id === row.product_id);
                const material = product?.material_id ? materials.find(m => m.id === product.material_id) : null;
                return material ? (
                    <span style={{ fontWeight: 600, color: 'var(--primary)' }}>{material.name}</span>
                ) : <span style={{ color: 'var(--text-subtle)' }}>-</span>;
            }
        },
        {
            header: '진행률',
            accessor: 'progress',
            render: (row) => {
                const logSum = getLogSum(row.id);
                const progress = row.target_quantity > 0
                    ? Math.round((logSum / row.target_quantity) * 100)
                    : 0;
                return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <div style={{
                            width: '100px',
                            height: '8px',
                            background: 'var(--bg-subtle)',
                            borderRadius: '4px',
                            overflow: 'hidden'
                        }}>
                            <div style={{
                                width: `${progress}%`,
                                height: '100%',
                                background: progress >= 100 ? 'var(--primary)' : 'var(--primary)',
                                transition: 'width 0.3s'
                            }} />
                        </div>
                        <span style={{ fontWeight: 600, color: progress >= 100 ? 'var(--primary)' : 'var(--primary)' }}>
                            {progress}%
                        </span>
                    </div>
                );
            }
        },
        {
            header: '생산수량/목표',
            accessor: 'quantities',
            render: (row) => {
                const logSum = getLogSum(row.id);
                return `${logSum.toLocaleString()} / ${row.target_quantity.toLocaleString()}`;
            }
        },
        {
            header: '원재료 소모량',
            accessor: 'material_consumption',
            render: (row) => {
                const product = products.find(p => p.id === row.product_id);
                if (!product) return '-';

                const logSum = getLogSum(row.id);
                const shotWeight = (product.product_weight || 0) + (product.runner_weight || 0);
                const totalWeightG = shotWeight * (logSum || 0);
                const totalWeightKg = totalWeightG / 1000;

                if (totalWeightKg === 0) return '-';

                return (
                    <span style={{
                        fontWeight: 600,
                        color: totalWeightKg >= 1 ? 'var(--primary)' : 'var(--text-muted)'
                    }} title={`제품: ${product.product_weight || 0}g, 런너: ${product.runner_weight || 0}g, 생산: ${logSum}개`}>
                        {totalWeightKg.toFixed(2)} kg
                    </span>
                );
            }
        },
        { header: '지시일', accessor: 'order_date' }

    ];

    // 생산수량이 최신인지 확인.
    // 입고 기반 자동 기입(api/production-sync)은 매일 8시에 '어제'치를 넣으므로
    // '오늘 기준'으로 보면 배지가 영원히 안 꺼진다 → 전일까지 반영됐는지로 판정한다.
    const isUpdatedToday = (order) => {
        const updateDate = order.last_production_date || order.updated_at;
        if (!updateDate) return false;

        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        // 오늘치가 이미 들어왔어도(수기 입력) 당연히 최신이다
        return toLocalDate(updateDate) >= toLocalDate(yesterday);
    };

    const handleOpenModal = (order) => {
        setSelectedOrder(order);
        setDailyQuantity(0);
        setSelectedDate(todayKst());   // 직전에 소급 입력한 날짜가 남지 않게
        setIsModalOpen(true);
    };

    const handleAddDailyProduction = async () => {
        if (!selectedOrder || dailyQuantity <= 0) {
            return alert('수량을 입력해주세요.');
        }

        if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
            return alert('생산일을 선택해주세요.');
        }
        if (selectedDate > todayKst()) {
            return alert('생산일이 미래입니다. 날짜를 확인해주세요.');
        }

        const currentLogSum = getLogSum(selectedOrder.id);
        const newProducedQuantity = currentLogSum + dailyQuantity;

        // 소급 입력(포장 지연 등)이면 기존 최종 생산일을 뒤로 되돌리지 않는다
        const prevLast = (selectedOrder.last_production_date || '').slice(0, 10);
        const lastDate = selectedDate > prevLast ? selectedDate : prevLast;

        await updateWorkOrder(selectedOrder.id, {
            produced_quantity: newProducedQuantity,
            daily_quantity: dailyQuantity,
            last_production_date: new Date(`${lastDate}T00:00:00+09:00`).toISOString()
        });

        // 일일 생산 로그 저장 (이력 조회용)
        await addProductionLog({
            work_order_id: selectedOrder.id,
            product_id: selectedOrder.product_id,
            equipment_id: selectedOrder.equipment_id,
            daily_quantity: dailyQuantity,
            production_date: selectedDate   // 화면에서 고른 날짜 (소급 입력 가능)
        });

        // 관리자에게 알림 전송
        const managers = employees.filter(emp => emp.position === '관리자' || emp.position === '대표');
        for (const manager of managers) {
            await addNotification(
                manager.id,
                '일일 작업수량 기록',
                `${getEquipmentName(selectedOrder.equipment_id)}에서 ${getProductName(selectedOrder.product_id)} ${dailyQuantity.toLocaleString()}개 생산 기록`,
                'production',
                selectedOrder.id
            );
        }

        // 100% 도달 시 완료 알림
        if (newProducedQuantity >= selectedOrder.target_quantity) {
            for (const manager of managers) {
                await addNotification(
                    manager.id,
                    '작업지시 완료',
                    `${getEquipmentName(selectedOrder.equipment_id)} - ${getProductName(selectedOrder.product_id)} 작업 완료 (${newProducedQuantity.toLocaleString()}/${selectedOrder.target_quantity.toLocaleString()})`,
                    'completion',
                    selectedOrder.id
                );
            }
            alert(`🎉 작업지시가 완료되었습니다!\n설비: ${getEquipmentName(selectedOrder.equipment_id)}\n제품: ${getProductName(selectedOrder.product_id)}`);
        }

        setIsModalOpen(false);
        setSelectedOrder(null);
        setDailyQuantity(0);
    };

    const handleOpenEditModal = (order) => {
        setSelectedOrder(order);
        setEditQuantity(order.produced_quantity);
        setIsEditModalOpen(true);
    };

    const handleSaveEdit = async () => {
        if (!selectedOrder || editQuantity < 0) {
            return alert('올바른 수량을 입력해주세요.');
        }

        await updateWorkOrder(selectedOrder.id, {
            produced_quantity: editQuantity
        });

        // 100% 도달 시 자동 완료 알림
        if (editQuantity >= selectedOrder.target_quantity) {
            alert(`🎉 작업지시가 완료되었습니다!\n설비: ${getEquipmentName(selectedOrder.equipment_id)}\n제품: ${getProductName(selectedOrder.product_id)}`);
        }

        setIsEditModalOpen(false);
        setSelectedOrder(null);
        setEditQuantity(0);
    };

    // === 생산기록(log) 수정/삭제 핸들러 ===
    const handleOpenLogEditModal = (log) => {
        setEditingLog(log);
        setEditLogQuantity(log.daily_quantity || 0);
        setIsLogEditModalOpen(true);
    };

    const handleSaveLogEdit = async () => {
        if (!editingLog || editLogQuantity < 0) {
            return alert('올바른 수량을 입력해주세요.');
        }

        const oldQuantity = editingLog.daily_quantity || 0;
        const quantityDiff = editLogQuantity - oldQuantity;

        // 생산기록 수정
        await updateProductionLog(editingLog.id, {
            daily_quantity: editLogQuantity
        });

        // 작업지시의 produced_quantity도 연동 업데이트
        if (editingLog.work_order_id && quantityDiff !== 0) {
            const workOrder = workOrders.find(wo => wo.id === editingLog.work_order_id);
            if (workOrder) {
                const newProducedQty = (workOrder.produced_quantity || 0) + quantityDiff;
                await updateWorkOrder(workOrder.id, {
                    produced_quantity: Math.max(0, newProducedQty)
                });
            }
        }

        setIsLogEditModalOpen(false);
        setEditingLog(null);
        setEditLogQuantity(0);
    };

    const handleDeleteLog = async (log) => {
        if (!window.confirm(`이 생산기록을 삭제하시겠습니까?\n(${getEquipmentName(log.equipment_id)} - ${getProductName(log.product_id)}: ${(log.daily_quantity || 0).toLocaleString()}개)`)) {
            return;
        }

        // 작업지시의 produced_quantity에서 차감
        if (log.work_order_id) {
            const workOrder = workOrders.find(wo => wo.id === log.work_order_id);
            if (workOrder) {
                const newProducedQty = (workOrder.produced_quantity || 0) - (log.daily_quantity || 0);
                await updateWorkOrder(workOrder.id, {
                    produced_quantity: Math.max(0, newProducedQty)
                });
            }
        }

        await deleteProductionLog(log.id);
    };

    const getEquipmentName = (equipmentId) => {
        const equipment = equipments.find(eq => eq.id === equipmentId);
        return equipment?.name || '-';
    };

    const getProductName = (productId) => {
        const product = products.find(p => p.id === productId);
        return product?.name || '-';
    };

    // 테이블 데이터 준비
    const tableData = activeOrders.map(order => ({
        ...order,
        equipment_name: getEquipmentName(order.equipment_id),
        product_name: getProductName(order.product_id)
    }));

    return (
        <div className="page-container">
            <div className="page-header-row">
                <div>
                    <h2 className="page-subtitle">일일 작업현황</h2>
                    <p className="page-description">날짜별 생산 수량을 기록하고 작업 진행률을 관리합니다.</p>
                </div>
            </div>

            {/* 최근 35일 생산 히트맵 — 일자별 생산량 색농도 */}
            {(() => {
                const byDate = {};
                (productionLogs || []).forEach(l => {
                    if (!l.production_date) return;
                    byDate[l.production_date] = (byDate[l.production_date] || 0) + (Number(l.daily_quantity) || 0);
                });
                return (
                    <div className="glass-panel" style={{ padding: '1.25rem', marginBottom: '1rem' }}>
                        <div style={{ fontSize: '0.88rem', fontWeight: 800, color: 'var(--text-main)', marginBottom: '0.85rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <TrendingUp size={17} /> 최근 35일 생산량 히트맵
                        </div>
                        <HeatCalendar valuesByDate={byDate} days={35} unit="개" />
                    </div>
                );
            })()}

            {/* 날짜 필터 */}
            <div className="filter-row">
                <div className="filter-group">
                    <label className="filter-label">시작일</label>
                    <input
                        type="date"
                        className="filter-date"
                        value={filterStartDate}
                        onChange={(e) => setFilterStartDate(e.target.value)}
                    />
                </div>
                <div className="filter-group">
                    <label className="filter-label">종료일</label>
                    <input
                        type="date"
                        className="filter-date"
                        value={filterEndDate}
                        onChange={(e) => setFilterEndDate(e.target.value)}
                    />
                </div>
                <div className="filter-group">
                    <label className="filter-label" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <input
                            type="checkbox"
                            checked={showAllOrders}
                            onChange={(e) => setShowAllOrders(e.target.checked)}
                            style={{ width: 'auto', margin: 0 }}
                        />
                        완료된 작업 포함
                    </label>
                </div>
                {(filterStartDate || filterEndDate) && (
                    <button
                        className="btn-cancel"
                        style={{ padding: '0.5rem 1rem', fontSize: '0.9rem' }}
                        onClick={() => {
                            setFilterStartDate('');
                            setFilterEndDate('');
                            setSelectedProductId('');
                        }}
                    >
                        날짜 초기화
                    </button>
                )}
            </div>

            {isDateFiltered ? (
                /* ===== 날짜 필터 활성 → 일일 생산 기록(production_logs) 표시 ===== */
                (() => {
                    // 제품 필터 적용된 로그
                    const displayLogs = selectedProductId
                        ? filteredLogs.filter(log => log.product_id === selectedProductId)
                        : filteredLogs;
                    // 해당 기간 내 고유 제품 목록
                    const uniqueProductIds = [...new Set(filteredLogs.map(log => log.product_id))];
                    return (
                <>
                    {/* 제품 필터 드롭다운 */}
                    <div style={{ marginBottom: '1rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <label style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-secondary)' }}>🔍 제품 필터:</label>
                        <select
                            value={selectedProductId}
                            onChange={(e) => setSelectedProductId(e.target.value)}
                            style={{
                                padding: '0.5rem 1rem',
                                border: '1px solid var(--border)',
                                borderRadius: '6px',
                                background: 'white',
                                fontSize: '0.9rem',
                                minWidth: '200px',
                                cursor: 'pointer'
                            }}
                        >
                            <option value="">전체 제품</option>
                            {uniqueProductIds.map(pid => (
                                <option key={pid} value={pid}>{getProductName(pid)}</option>
                            ))}
                        </select>
                        {selectedProductId && (
                            <button
                                className="btn-cancel"
                                style={{ padding: '0.4rem 0.8rem', fontSize: '0.85rem' }}
                                onClick={() => setSelectedProductId('')}
                            >
                                필터 해제
                            </button>
                        )}
                    </div>

                    <div className="stats-row">
                        <div className="glass-panel simple-stat">
                            <span className="label">📋 일일 기록 건수</span>
                            <span className="value">{displayLogs.length}건</span>
                        </div>
                        <div className="glass-panel simple-stat">
                            <span className="label">🏭 총 생산수량</span>
                            <span className="value" style={{ color: 'var(--success)' }}>
                                {displayLogs.reduce((sum, log) => sum + (log.daily_quantity || 0), 0).toLocaleString()}개
                            </span>
                        </div>
                        <div className="glass-panel simple-stat">
                            <span className="label">📅 조회 기간</span>
                            <span className="value" style={{ fontSize: '0.95rem', color: 'var(--text-main)' }}>
                                {filterStartDate}{filterEndDate && filterEndDate !== filterStartDate ? ` ~ ${filterEndDate}` : ''}
                            </span>
                        </div>
                    </div>

                    {displayLogs.length === 0 ? (
                        <div className="glass-panel" style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                            <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>📭</div>
                            <div style={{ fontSize: '1rem' }}>해당 날짜에 기록된 생산 내역이 없습니다.</div>
                            <div style={{ fontSize: '0.85rem', marginTop: '0.5rem', color: 'var(--text-subtle)' }}>
                                일일작업현황에서 "수량 기록" 버튼으로 생산수량을 먼저 입력해주세요.
                            </div>
                        </div>
                    ) : (
                        <div className="glass-panel" style={{ overflow: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead>
                                    <tr style={{ borderBottom: '2px solid var(--border)' }}>
                                        <th style={{ padding: '0.75rem', textAlign: 'left', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)' }}>생산일</th>
                                        <th style={{ padding: '0.75rem', textAlign: 'left', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)' }}>설비명</th>
                                        <th style={{ padding: '0.75rem', textAlign: 'left', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)' }}>제품명</th>
                                        <th style={{ padding: '0.75rem', textAlign: 'left', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)' }}>원재료명</th>
                                        <th style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)' }}>당일 생산수량</th>
                                        <th style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)' }}>원재료 소모량</th>
                                        <th style={{ padding: '0.75rem', textAlign: 'center', fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-muted)', textTransform: 'uppercase', background: 'linear-gradient(135deg, var(--bg-subtle) 0%, var(--bg-subtle) 100%)', minWidth: '100px' }}>관리</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {displayLogs.map((log, idx) => {
                                        const equipment = equipments.find(eq => eq.id === log.equipment_id);
                                        const product = products.find(p => p.id === log.product_id);
                                        const material = product?.material_id ? materials.find(m => m.id === product.material_id) : null;
                                        const shotWeight = product ? (product.product_weight || 0) + (product.runner_weight || 0) : 0;
                                        const consumptionKg = (shotWeight * (log.daily_quantity || 0)) / 1000;
                                        return (
                                            <tr key={log.id || idx} style={{ borderBottom: '1px solid var(--bg-subtle)', transition: 'background 0.15s' }}
                                                onMouseEnter={(e) => e.currentTarget.style.background = 'var(--bg-subtle)'}
                                                onMouseLeave={(e) => e.currentTarget.style.background = ''}
                                            >
                                                <td style={{ padding: '0.75rem', fontWeight: 500 }}>{log.production_date}</td>
                                                <td style={{ padding: '0.75rem', fontWeight: 600 }}>{equipment?.name || '-'}</td>
                                                <td style={{ padding: '0.75rem' }}>{product?.name || '-'}</td>
                                                <td style={{ padding: '0.75rem', color: 'var(--primary)', fontWeight: 600 }}>{material?.name || '-'}</td>
                                                <td style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 700, color: 'var(--success)', fontSize: '1.05rem' }}>
                                                    {(log.daily_quantity || 0).toLocaleString()}개
                                                </td>
                                                <td style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 600, color: consumptionKg >= 1 ? 'var(--primary)' : 'var(--text-muted)' }}>
                                                    {consumptionKg > 0 ? `${consumptionKg.toFixed(2)} kg` : '-'}
                                                </td>
                                                <td style={{ padding: '0.75rem', textAlign: 'center' }}>
                                                    <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'center' }}>
                                                        <button
                                                            className="icon-btn"
                                                            onClick={() => handleOpenLogEditModal(log)}
                                                            title="수량 수정"
                                                            style={{ padding: '0.35rem', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg-subtle)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                                                        >
                                                            <Edit size={15} color="var(--primary)" />
                                                        </button>
                                                        <button
                                                            className="icon-btn"
                                                            onClick={() => handleDeleteLog(log)}
                                                            title="삭제"
                                                            style={{ padding: '0.35rem', borderRadius: '6px', border: '1px solid var(--danger-soft)', background: 'var(--danger-soft)', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                                                        >
                                                            <Trash2 size={15} color="var(--accent-deep)" />
                                                        </button>
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                                <tfoot>
                                    <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--bg-subtle)' }}>
                                        <td colSpan={4} style={{ padding: '0.75rem', fontWeight: 700, textAlign: 'right' }}>합계</td>
                                        <td style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 800, color: 'var(--success)', fontSize: '1.1rem' }}>
                                            {displayLogs.reduce((sum, log) => sum + (log.daily_quantity || 0), 0).toLocaleString()}개
                                        </td>
                                        <td style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 700, color: 'var(--success)' }}>
                                            {(() => {
                                                const totalKg = displayLogs.reduce((sum, log) => {
                                                    const product = products.find(p => p.id === log.product_id);
                                                    const shotWeight = product ? (product.product_weight || 0) + (product.runner_weight || 0) : 0;
                                                    return sum + (shotWeight * (log.daily_quantity || 0)) / 1000;
                                                }, 0);
                                                return totalKg > 0 ? `${totalKg.toFixed(2)} kg` : '-';
                                            })()}
                                        </td>
                                        <td></td>
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    )}
                </>
                    );
                })()
            ) : (
                /* ===== 날짜 필터 없음 → 기존 작업지시 목록 표시 ===== */
                <>
                    <div className="stats-row">
                        <div className="glass-panel simple-stat">
                            <span className="label">{showAllOrders ? '전체 작업' : '진행중 작업'}</span>
                            <span className="value">{filteredOrders.length}건</span>
                        </div>
                        <div className="glass-panel simple-stat">
                            <span className="label">완료 임박</span>
                            <span className="value" style={{ color: 'var(--warning)' }}>
                                {activeOrders.filter(wo => {
                                    const logSum = getLogSum(wo.id);
                                    const progress = wo.target_quantity > 0
                                        ? (logSum / wo.target_quantity) * 100
                                        : 0;
                                    return progress >= 90 && progress < 100;
                                }).length}건
                            </span>
                        </div>
                        <div className="glass-panel simple-stat">
                            <span className="label">오늘 날짜</span>
                            <span className="value" style={{ fontSize: '1rem', color: 'var(--text-main)' }}>
                                {new Date().toLocaleDateString('ko-KR')}
                            </span>
                        </div>
                    </div>

                    <Table
                        columns={columns}
                        pageSize={50}
                        data={filteredOrders.map(order => ({
                            ...order,
                            equipment_name: getEquipmentName(order.equipment_id),
                            product_name: getProductName(order.product_id)
                        }))}
                        actions={(row) => (
                            <div style={{ display: 'flex', gap: '0.5rem' }}>
                                <button
                                    className="icon-btn"
                                    onClick={() => handleOpenEditModal(row)}
                                    title="생산량 수정"
                                >
                                    <Edit size={16} />
                                </button>
                                <button
                                    className="btn-action"
                                    onClick={() => handleOpenModal(row)}
                                    title="수량 추가"
                                >
                                    <Plus size={16} />
                                    수량 기록
                                </button>
                            </div>
                        )}
                    />
                </>
            )}

            {/* 일일 생산 수량 입력 모달 */}
            <Modal
                title="일일 생산 수량 기록"
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
            >
                {selectedOrder && (
                    <>
                        <div className="form-group">
                            <label className="form-label">설비</label>
                            <input
                                className="form-input"
                                value={getEquipmentName(selectedOrder.equipment_id)}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">제품</label>
                            <input
                                className="form-input"
                                value={getProductName(selectedOrder.product_id)}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">현재 생산량 (로그 합계)</label>
                            <input
                                className="form-input"
                                value={`${getLogSum(selectedOrder.id).toLocaleString()} / ${selectedOrder.target_quantity.toLocaleString()}`}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">생산일 *</label>
                            <input
                                type="date"
                                className="form-input"
                                value={selectedDate}
                                max={todayKst()}
                                onChange={(e) => setSelectedDate(e.target.value)}
                            />
                            {selectedDate !== todayKst() && (
                                <p style={{ fontSize: '0.75rem', color: 'var(--danger)', marginTop: '4px' }}>
                                    소급 입력 — {selectedDate} 생산분으로 기록됩니다.
                                </p>
                            )}
                        </div>
                        <div className="form-group">
                            <label className="form-label">생산 수량 *</label>
                            <input
                                type="number"
                                className="form-input"
                                value={dailyQuantity}
                                onChange={(e) => setDailyQuantity(parseInt(e.target.value) || 0)}
                                placeholder="해당 생산일의 수량 입력"
                                autoFocus
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">예상 누적 생산량</label>
                            <input
                                className="form-input"
                                value={(getLogSum(selectedOrder.id) + dailyQuantity).toLocaleString()}
                                disabled
                                style={{
                                    fontWeight: 600,
                                    color: (getLogSum(selectedOrder.id) + dailyQuantity) >= selectedOrder.target_quantity
                                        ? 'var(--primary)'
                                        : 'var(--primary)'
                                }}
                            />
                        </div>

                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => setIsModalOpen(false)}>취소</button>
                            <button className="btn-submit" onClick={handleAddDailyProduction}>
                                기록
                            </button>
                        </div>
                    </>
                )}
            </Modal>

            {/* 생산량 수정 모달 */}
            <Modal
                title="생산량 수정"
                isOpen={isEditModalOpen}
                onClose={() => setIsEditModalOpen(false)}
            >
                {selectedOrder && (
                    <>
                        <div className="form-group">
                            <label className="form-label">설비</label>
                            <input
                                className="form-input"
                                value={getEquipmentName(selectedOrder.equipment_id)}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">제품</label>
                            <input
                                className="form-input"
                                value={getProductName(selectedOrder.product_id)}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">목표 수량</label>
                            <input
                                className="form-input"
                                value={selectedOrder.target_quantity}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">현재 생산량 *</label>
                            <input
                                type="number"
                                className="form-input"
                                value={editQuantity}
                                onChange={(e) => setEditQuantity(parseInt(e.target.value) || 0)}
                                placeholder="정확한 생산량 입력"
                                autoFocus
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">진행률</label>
                            <input
                                className="form-input"
                                value={`${selectedOrder.target_quantity > 0 ? Math.round((editQuantity / selectedOrder.target_quantity) * 100) : 0}%`}
                                disabled
                                style={{
                                    fontWeight: 600,
                                    color: editQuantity >= selectedOrder.target_quantity
                                        ? 'var(--primary)'
                                        : 'var(--primary)'
                                }}
                            />
                        </div>

                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => setIsEditModalOpen(false)}>취소</button>
                            <button className="btn-submit" onClick={handleSaveEdit}>
                                저장
                            </button>
                        </div>
                    </>
                )}
            </Modal>

            {/* 생산기록(log) 수량 수정 모달 */}
            <Modal
                title="생산기록 수량 수정"
                isOpen={isLogEditModalOpen}
                onClose={() => setIsLogEditModalOpen(false)}
            >
                {editingLog && (
                    <>
                        <div className="form-group">
                            <label className="form-label">생산일</label>
                            <input
                                className="form-input"
                                value={editingLog.production_date}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">설비</label>
                            <input
                                className="form-input"
                                value={getEquipmentName(editingLog.equipment_id)}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">제품</label>
                            <input
                                className="form-input"
                                value={getProductName(editingLog.product_id)}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">기존 수량</label>
                            <input
                                className="form-input"
                                value={(editingLog.daily_quantity || 0).toLocaleString() + '개'}
                                disabled
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">수정 수량 *</label>
                            <input
                                type="number"
                                className="form-input"
                                value={editLogQuantity}
                                onChange={(e) => setEditLogQuantity(parseInt(e.target.value) || 0)}
                                placeholder="수정할 수량 입력"
                                autoFocus
                            />
                        </div>
                        {editLogQuantity !== (editingLog.daily_quantity || 0) && (
                            <div style={{
                                padding: '0.75rem',
                                background: 'var(--info-soft)',
                                borderRadius: '8px',
                                fontSize: '0.85rem',
                                color: 'var(--info)',
                                marginBottom: '1rem'
                            }}>
                                ℹ️ 작업지시 누적 생산량이 {editLogQuantity - (editingLog.daily_quantity || 0) > 0 ? '+' : ''}{(editLogQuantity - (editingLog.daily_quantity || 0)).toLocaleString()}개 조정됩니다.
                            </div>
                        )}

                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => setIsLogEditModalOpen(false)}>취소</button>
                            <button className="btn-submit" onClick={handleSaveLogEdit}>
                                저장
                            </button>
                        </div>
                    </>
                )}
            </Modal>

            <style>{`
                .missing-badge {
                    background: var(--danger-soft);
                    color: var(--danger);
                    padding: 0.25rem 0.5rem;
                    border-radius: 4px;
                    font-size: 0.75rem;
                    font-weight: 600;
                    animation: blink-warning 1.5s infinite;
                    white-space: nowrap;
                }

                @keyframes blink-warning {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.5; }
                }
                
                .filter-row {
                    display: flex;
                    gap: 1rem;
                    margin-bottom: 1.5rem;
                    align-items: flex-end;
                    flex-wrap: wrap;
                }
                
                .filter-group {
                    display: flex;
                    flex-direction: column;
                    gap: 0.5rem;
                }
                
                .filter-label {
                    font-size: 0.9rem;
                    font-weight: 500;
                    color: var(--text-secondary);
                }
                
                .filter-date {
                    padding: 0.6rem 1rem;
                    border: 1px solid var(--border);
                    border-radius: 6px;
                    background: var(--bg-card);
                    font-size: 0.95rem;
                    min-width: 160px;
                    cursor: pointer;
                }
                
                .filter-date:focus {
                    outline: none;
                    border-color: var(--primary);
                }
            `}</style>
        </div>
    );
};

export default DailyProduction;
