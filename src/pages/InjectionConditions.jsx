import React, { useState } from 'react';
import Table from '../components/Table';
import Modal from '../components/Modal';
import { Settings, Plus, Edit, Trash2, History, RotateCcw } from 'lucide-react';
import { useData } from '../context/DataContext';
import { supabase } from '../lib/supabase';

// 변경 이력에서 보여줄 항목 이름 (DB 컬럼 → 한글)
const HOT_RUNNER_ZONES = [1, 2, 3, 4, 5, 6, 7, 8];

const FIELD_LABELS = {
    equipment_id: '호기', hopper_temp: '호퍼온도', tcu_temp: '온조기온도',
    cylinder_temp_zone1: '실린더1존', cylinder_temp_zone2: '실린더2존',
    cylinder_temp_zone3: '실린더3존', cylinder_temp_zone4: '실린더4존',
    nozzle_temp: '노즐온도', mold_temp_fixed: '금형온도(고정)', mold_temp_moving: '금형온도(가동)',
    is_hot_runner: '핫런너금형',
    hot_runner_temp_zone1: '핫런너1존', hot_runner_temp_zone2: '핫런너2존',
    hot_runner_temp_zone3: '핫런너3존', hot_runner_temp_zone4: '핫런너4존',
    hot_runner_temp_zone5: '핫런너5존', hot_runner_temp_zone6: '핫런너6존',
    hot_runner_temp_zone7: '핫런너7존', hot_runner_temp_zone8: '핫런너8존',
    hydraulic_oil_temp: '작동유온도',
    injection_pressure: '사출압력', injection_speed: '사출속도', injection_time: '사출시간',
    dosing_position_1: '계량위치1',
    injection_pressure_2: '사출압력2', injection_speed_2: '사출속도2', injection_time_2: '사출시간2',
    dosing_position_2: '계량위치2',
    holding_pressure: '보압', holding_speed: '보압속도', holding_time: '보압시간',
    back_pressure: '배압', cooling_time: '냉각시간', cycle_time: '사이클타임',
    shot_size: '계량(샷)', screw_rpm: '스크류회전수', cushion: '쿠션', notes: '비고'
};
const IGNORED_FIELDS = ['id', 'product_id', 'created_at', 'updated_at'];

const InjectionConditions = () => {
    const { injectionConditions, products, equipments, addInjectionCondition, updateInjectionCondition, deleteInjectionCondition } = useData();
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingCondition, setEditingCondition] = useState(null);

    // 변경 이력 (audit_log)
    const [historyRow, setHistoryRow] = useState(null);
    const [historyLogs, setHistoryLogs] = useState([]);
    const [historyLoading, setHistoryLoading] = useState(false);

    const openHistory = async (row) => {
        setHistoryRow(row);
        setHistoryLogs([]);
        setHistoryLoading(true);
        try {
            const { data, error } = await supabase
                .from('audit_log')
                .select('*')
                .eq('table_name', 'injection_conditions')
                .eq('record_id', String(row.id))
                .order('created_at', { ascending: false })
                .limit(100);
            if (error) throw error;
            setHistoryLogs(data || []);
        } catch (e) {
            console.error('사출조건 이력 조회 실패:', e);
        } finally {
            setHistoryLoading(false);
        }
    };

    const fmtValue = (field, v) => {
        if (v === null || v === undefined || v === '') return '(없음)';
        if (field === 'equipment_id') {
            return (equipments || []).find(eq => eq.id === v)?.name || v;
        }
        return String(v);
    };

    // UPDATE 로그에서 실제로 바뀐 항목만 뽑는다
    const diffFields = (log) => {
        const oldD = log.old_data || {};
        const newD = log.new_data || {};
        return Object.keys({ ...oldD, ...newD })
            .filter(k => !IGNORED_FIELDS.includes(k))
            .filter(k => JSON.stringify(oldD[k] ?? null) !== JSON.stringify(newD[k] ?? null))
            .map(k => ({ field: k, label: FIELD_LABELS[k] || k, from: oldD[k], to: newD[k] }));
    };

    // 이력에 남은 예전 값을 입력폼으로 되돌린다 (저장은 사용자가 직접)
    const restoreFromLog = (snapshot) => {
        if (!snapshot) return;
        const { id: _i, created_at: _c, updated_at: _u, ...rest } = snapshot;
        setFormData(prev => ({ ...prev, ...rest }));
        setEditingCondition(historyRow);
        setHistoryRow(null);
        setIsModalOpen(true);
    };

    // 필터 상태
    const [filterProduct, setFilterProduct] = useState('');
    const [filterEquipment, setFilterEquipment] = useState('');

    const [formData, setFormData] = useState({
        product_id: '',
        equipment_id: '',
        hopper_temp: null, tcu_temp: null,
        cylinder_temp_zone1: null, cylinder_temp_zone2: null,
        cylinder_temp_zone3: null, cylinder_temp_zone4: null, nozzle_temp: null,
        is_hot_runner: false,
        hot_runner_temp_zone1: null, hot_runner_temp_zone2: null,
        hot_runner_temp_zone3: null, hot_runner_temp_zone4: null,
        hot_runner_temp_zone5: null, hot_runner_temp_zone6: null,
        hot_runner_temp_zone7: null, hot_runner_temp_zone8: null,
        mold_temp_fixed: null, mold_temp_moving: null, hydraulic_oil_temp: null,
        injection_pressure: null, injection_speed: null, injection_time: null, dosing_position_1: null,
        injection_pressure_2: null, injection_speed_2: null, injection_time_2: null, dosing_position_2: null,
        holding_pressure: null, holding_speed: null, holding_time: null,
        back_pressure: null, cooling_time: null, cycle_time: null,
        shot_size: null, screw_rpm: null, cushion: null,
        notes: ''
    });

    const columns = [
        {
            header: '제품명',
            accessor: 'product_name',
            render: (row) => {
                const product = products.find(p => p.id === row.product_id);
                return product?.name || '-';
            }
        },
        {
            header: '호기',
            accessor: 'equipment_name',
            render: (row) => {
                const equipment = equipments.find(e => e.id === row.equipment_id);
                return equipment ? `${equipment.name}` : '-';
            }
        },
        {
            header: '사이클 타임',
            accessor: 'cycle_time',
            render: (row) => row.cycle_time ? `${row.cycle_time}초` : '-'
        },
        {
            header: '사출압력',
            accessor: 'injection_pressure',
            render: (row) => row.injection_pressure ? `${row.injection_pressure} kgf/cm²` : '-'
        },
        {
            header: '노즐온도',
            accessor: 'nozzle_temp',
            render: (row) => row.nozzle_temp ? `${row.nozzle_temp}°C` : '-'
        },
        {
            header: '온조기온도',
            accessor: 'tcu_temp',
            render: (row) => row.tcu_temp != null ? `${row.tcu_temp}°C` : '-'
        },
        {
            header: '작동유온도',
            accessor: 'hydraulic_oil_temp',
            render: (row) => row.hydraulic_oil_temp != null ? `${row.hydraulic_oil_temp}°C` : '-'
        },
        {
            header: '핫런너',
            accessor: 'is_hot_runner',
            render: (row) => {
                if (!row.is_hot_runner) return <span style={{ color: 'var(--text-muted)' }}>-</span>;
                const zones = HOT_RUNNER_ZONES.filter((z) => row[`hot_runner_temp_zone${z}`] != null);
                return (
                    <span style={{ color: 'var(--danger)', fontWeight: 700 }}
                        title={zones.length
                            ? zones.map((z) => `${z}번 ${row[`hot_runner_temp_zone${z}`]}°C`).join(' · ')
                            : '핫런너 금형이지만 존 온도가 비어 있습니다'}>
                        🔥 {zones.length ? `${zones.length}존` : '미입력'}
                    </span>
                );
            }
        },
        {
            header: '등록일',
            accessor: 'created_at',
            render: (row) => new Date(row.created_at).toLocaleDateString('ko-KR')
        }
    ];

    const handleOpenModal = (condition = null) => {
        if (condition) {
            setEditingCondition(condition);
            setFormData(condition);
        } else {
            setEditingCondition(null);
            resetForm();
        }
        setIsModalOpen(true);
    };

    const resetForm = () => {
        setFormData({
            product_id: '',
            equipment_id: '',
            hopper_temp: null, tcu_temp: null,
            cylinder_temp_zone1: null, cylinder_temp_zone2: null,
            cylinder_temp_zone3: null, cylinder_temp_zone4: null, nozzle_temp: null,
            is_hot_runner: false,
            hot_runner_temp_zone1: null, hot_runner_temp_zone2: null,
            hot_runner_temp_zone3: null, hot_runner_temp_zone4: null,
            hot_runner_temp_zone5: null, hot_runner_temp_zone6: null,
            hot_runner_temp_zone7: null, hot_runner_temp_zone8: null,
            mold_temp_fixed: null, mold_temp_moving: null, hydraulic_oil_temp: null,
            injection_pressure: null, injection_speed: null, injection_time: null, dosing_position_1: null,
            injection_pressure_2: null, injection_speed_2: null, injection_time_2: null, dosing_position_2: null,
            holding_pressure: null, holding_speed: null, holding_time: null,
            back_pressure: null, cooling_time: null, cycle_time: null,
            shot_size: null, screw_rpm: null, cushion: null, notes: ''
        });
    };

    const handleSave = async () => {
        if (!formData.product_id) {
            return alert('제품을 선택해주세요.');
        }

        if (!formData.equipment_id) {
            return alert('호기를 선택해주세요.');
        }

        // 중복 체크 (편집이 아닐 때만)
        if (!editingCondition) {
            const existingCondition = injectionConditions.find(
                c => c.product_id === formData.product_id && c.equipment_id === formData.equipment_id
            );
            if (existingCondition) {
                const product = products.find(p => p.id === formData.product_id);
                const equipment = equipments.find(e => e.id === formData.equipment_id);

                // 같은 품목 x 같은 호기는 1행만 둔다(DB에도 UNIQUE 제약).
                // 조건이 바뀌어 새로 적으려는 경우가 대부분이므로,
                // 막다른 경고 대신 기존 행 수정으로 바로 넘겨준다.
                // 예전 값은 updateInjectionCondition이 audit_log에 남기므로 사라지지 않는다.
                const goEdit = window.confirm(
                    `${product?.name} - ${equipment?.name}의 사출조건이 이미 등록되어 있습니다.\n\n`
                    + `조건이 바뀌었다면 기존 조건을 수정하시면 됩니다.\n`
                    + `예전 값은 [변경 이력]에 그대로 남으니 사라지지 않습니다.\n\n`
                    + `기존 조건을 불러와서 수정할까요?`
                );
                if (goEdit) {
                    // 방금 입력한 값만 기존 행 위에 덮는다
                    // (비워둔 칸까지 null로 밀어버리면 멀쩡한 기존 값이 날아간다)
                    const typed = Object.fromEntries(
                        Object.entries(formData).filter(([k, v]) =>
                            v !== null && v !== '' && v !== false
                            && k !== 'product_id' && k !== 'equipment_id'
                        )
                    );
                    setEditingCondition(existingCondition);
                    setFormData({ ...existingCondition, ...typed });
                }
                return;
            }
        }

        // 데이터 정제: 빈 문자열을 null로 변환 (숫자 필드 오류 방지)
        const cleanedData = { ...formData };
        Object.keys(cleanedData).forEach(key => {
            if (cleanedData[key] === '') {
                cleanedData[key] = null;
            }
        });

        if (editingCondition) {
            await updateInjectionCondition(editingCondition.id, cleanedData);
        } else {
            await addInjectionCondition(cleanedData);
        }

        setIsModalOpen(false);
        resetForm();
        setEditingCondition(null);
    };

    const handleDelete = async (id) => {
        if (window.confirm('정말 삭제하시겠습니까?')) {
            await deleteInjectionCondition(id);
        }
    };

    const renderActions = (row) => (
        <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button className="icon-btn" onClick={() => handleOpenModal(row)} title="수정">
                <Edit size={16} />
            </button>
            <button className="icon-btn" onClick={() => openHistory(row)} title="변경 이력">
                <History size={16} />
            </button>
            <button className="icon-btn" onClick={() => handleDelete(row.id)} title="삭제" style={{ color: 'var(--danger)' }}>
                <Trash2 size={16} />
            </button>
        </div>
    );

    const updateField = (field, value) => {
        setFormData(prev => {
            let newValue = value;

            // 체크박스는 boolean 그대로 (숫자 변환을 타면 안 된다)
            if (typeof value === 'boolean') {
                return { ...prev, [field]: value };
            }

            // 빈 문자열 처리를 null로 일관되게 함 (DB 호환성)
            if (value === '') {
                newValue = null;
            } else if (field !== 'product_id' && field !== 'equipment_id' && field !== 'notes' && !isNaN(parseFloat(value))) {
                // 제품 ID, 호기 ID, 비고가 아닌 경우에만 숫자로 변환 시도
                // parseFloat는 UUID가 숫자로 시작할 때 오작동할 수 있으므로 주의 필요
                newValue = parseFloat(value);
            }

            return {
                ...prev,
                [field]: newValue
            };
        });
    };

    return (
        <div className="page-container">
            <div className="page-header-row">
                <div>
                    <h2 className="page-subtitle">사출조건표 관리</h2>
                    <p className="page-description">제품별 사출 성형 조건을 등록하고 관리합니다.</p>
                </div>
                <button className="btn-primary" onClick={() => handleOpenModal()}>
                    <Plus size={18} />
                    조건 등록
                </button>
            </div>

            {/* 필터 */}
            <div className="filter-row">
                <select
                    className="filter-select"
                    value={filterProduct}
                    onChange={(e) => setFilterProduct(e.target.value)}
                >
                    <option value="">전체 제품</option>
                    {products.map(p => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                </select>

                <select
                    className="filter-select"
                    value={filterEquipment}
                    onChange={(e) => setFilterEquipment(e.target.value)}
                >
                    <option value="">전체 호기</option>
                    {equipments && equipments.map(eq => (
                        <option key={eq.id} value={eq.id}>{eq.name}</option>
                    ))}
                </select>

                {(filterProduct || filterEquipment) && (
                    <button
                        className="btn-cancel"
                        style={{ padding: '0.5rem 1rem', fontSize: '0.9rem' }}
                        onClick={() => {
                            setFilterProduct('');
                            setFilterEquipment('');
                        }}
                    >
                        필터 초기화
                    </button>
                )}
            </div>

            <Table columns={columns} data={injectionConditions.filter(row => {
                if (filterProduct && row.product_id !== filterProduct) return false;
                if (filterEquipment && row.equipment_id !== filterEquipment) return false;
                return true;
            })} actions={renderActions} pageSize={50} />

            <Modal
                title={editingCondition ? '사출조건 수정' : '사출조건 등록'}
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                width="800px"
            >
                <div className="condition-form">
                    {/* 제품 선택 */}
                    <div className="form-section">
                        <h3 className="section-title">기본 정보</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">제품 *</label>
                                <select
                                    className="form-input"
                                    value={formData.product_id}
                                    onChange={(e) => updateField('product_id', e.target.value)}
                                    disabled={editingCondition}
                                >
                                    <option value="">제품 선택</option>
                                    {products.map(p => (
                                        <option key={p.id} value={p.id}>{p.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="form-group">
                                <label className="form-label">호기 (설비) *</label>
                                <select
                                    className="form-input"
                                    value={formData.equipment_id}
                                    onChange={(e) => updateField('equipment_id', e.target.value)}
                                >
                                    <option value="">호기 선택</option>
                                    {equipments && equipments.map(eq => (
                                        <option key={eq.id} value={eq.id}>{eq.name} ({eq.eq_code})</option>
                                    ))}
                                </select>
                            </div>
                        </div>
                    </div>

                    {/* 온도 설정 */}
                    <div className="form-section">
                        <h3 className="section-title">🌡️ 온도 설정 (°C)</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">호퍼 온도</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.hopper_temp ?? ''}
                                    onChange={(e) => updateField('hopper_temp', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">온조기 온도</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.tcu_temp ?? ''}
                                    onChange={(e) => updateField('tcu_temp', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">실린더 Zone 1</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.cylinder_temp_zone1 ?? ''}
                                    onChange={(e) => updateField('cylinder_temp_zone1', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">실린더 Zone 2</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.cylinder_temp_zone2 ?? ''}
                                    onChange={(e) => updateField('cylinder_temp_zone2', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">실린더 Zone 3</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.cylinder_temp_zone3 ?? ''}
                                    onChange={(e) => updateField('cylinder_temp_zone3', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">실린더 Zone 4</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.cylinder_temp_zone4 ?? ''}
                                    onChange={(e) => updateField('cylinder_temp_zone4', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">노즐 온도</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.nozzle_temp ?? ''}
                                    onChange={(e) => updateField('nozzle_temp', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">금형 온도 (고정측)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.mold_temp_fixed ?? ''}
                                    onChange={(e) => updateField('mold_temp_fixed', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">금형 온도 (가동측)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.mold_temp_moving ?? ''}
                                    onChange={(e) => updateField('mold_temp_moving', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">작동유 온도</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.hydraulic_oil_temp ?? ''}
                                    onChange={(e) => updateField('hydraulic_oil_temp', e.target.value)}
                                />
                            </div>
                        </div>

                        {/* 핫런너 금형일 때만 존별 온도를 받는다. 핫런너가 아닌 금형엔
                            해당 없는 항목이라, 체크하기 전에는 칸을 열지 않는다. */}
                        <label className="hr-check">
                            <input type="checkbox"
                                checked={Boolean(formData.is_hot_runner)}
                                onChange={(e) => updateField('is_hot_runner', e.target.checked)}
                            />
                            <span>핫런너 금형</span>
                            <small>체크하면 핫런너 존별 온도를 입력합니다</small>
                        </label>

                        {formData.is_hot_runner && (
                            <div className="hr-zones">
                                <div className="hr-zones-title">🔥 핫런너 온도 (°C) — 1~8번 존</div>
                                <div className="form-grid">
                                    {HOT_RUNNER_ZONES.map((z) => (
                                        <div className="form-group" key={z}>
                                            <label className="form-label">{z}번 존</label>
                                            <input type="number" step="0.1" className="form-input"
                                                value={formData[`hot_runner_temp_zone${z}`] ?? ''}
                                                onChange={(e) => updateField(`hot_runner_temp_zone${z}`, e.target.value)}
                                            />
                                        </div>
                                    ))}
                                </div>
                                <div className="hr-note">쓰지 않는 존은 비워 두세요.</div>
                            </div>
                        )}
                    </div>

                    {/* 1차 사출 */}
                    <div className="form-section stage-section">
                        <h3 className="section-title">1️⃣ 1차 사출 설정</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">1차 압력 (kgf/cm²)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.injection_pressure ?? ''}
                                    onChange={(e) => updateField('injection_pressure', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">1차 속도 (mm/s)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.injection_speed ?? ''}
                                    onChange={(e) => updateField('injection_speed', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">1차 시간 (초)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.injection_time || ''}
                                    onChange={(e) => updateField('injection_time', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">1차 계량 위치 (mm)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.dosing_position_1 || ''}
                                    onChange={(e) => updateField('dosing_position_1', e.target.value)}
                                />
                            </div>
                        </div>
                    </div>

                    {/* 2차 사출 */}
                    <div className="form-section stage-section">
                        <h3 className="section-title">2️⃣ 2차 사출 설정</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">2차 압력 (kgf/cm²)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.injection_pressure_2 || ''}
                                    onChange={(e) => updateField('injection_pressure_2', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">2차 속도 (mm/s)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.injection_speed_2 || ''}
                                    onChange={(e) => updateField('injection_speed_2', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">2차 시간 (초)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.injection_time_2 || ''}
                                    onChange={(e) => updateField('injection_time_2', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">2차 계량 위치 (mm)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.dosing_position_2 || ''}
                                    onChange={(e) => updateField('dosing_position_2', e.target.value)}
                                />
                            </div>
                        </div>
                    </div>

                    {/* 보압 사출 */}
                    <div className="form-section stage-section highlight">
                        <h3 className="section-title">3️⃣ 보압 설정</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">보압 압력 (kgf/cm²)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.holding_pressure ?? ''}
                                    onChange={(e) => updateField('holding_pressure', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">보압 속도 (mm/s)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.holding_speed ?? ''}
                                    onChange={(e) => updateField('holding_speed', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">보압 시간 (초)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.holding_time ?? ''}
                                    onChange={(e) => updateField('holding_time', e.target.value)}
                                />
                            </div>
                        </div>
                    </div>

                    {/* 공통/기타 시간 및 설정 */}
                    <div className="form-section">
                        <h3 className="section-title">⚙️ 기타 설정</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">배압 (kgf/cm²)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.back_pressure ?? ''}
                                    onChange={(e) => updateField('back_pressure', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">냉각 시간 (초)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.cooling_time ?? ''}
                                    onChange={(e) => updateField('cooling_time', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">사이클 타임 (초)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.cycle_time ?? ''}
                                    onChange={(e) => updateField('cycle_time', e.target.value)}
                                />
                            </div>
                        </div>
                    </div>

                    {/* 기타 조건 */}
                    <div className="form-section">
                        <h3 className="section-title">🔧 기타 조건</h3>
                        <div className="form-grid">
                            <div className="form-group">
                                <label className="form-label">계량 위치/Shot Size (mm/cc)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.shot_size ?? ''}
                                    onChange={(e) => updateField('shot_size', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">스크류 회전수 (RPM)</label>
                                <input type="number" step="0.1" className="form-input"
                                    value={formData.screw_rpm ?? ''}
                                    onChange={(e) => updateField('screw_rpm', e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">쿠션량 (mm)</label>
                                <input type="number" step="0.01" className="form-input"
                                    value={formData.cushion ?? ''}
                                    onChange={(e) => updateField('cushion', e.target.value)}
                                />
                            </div>
                        </div>
                        <div className="form-group">
                            <label className="form-label">비고</label>
                            <textarea
                                className="form-input"
                                rows="3"
                                value={formData.notes}
                                onChange={(e) => updateField('notes', e.target.value)}
                                placeholder="특이사항이나 참고사항을 입력하세요..."
                            />
                        </div>
                    </div>

                    <div className="modal-actions">
                        <button className="btn-cancel" onClick={() => setIsModalOpen(false)}>취소</button>
                        <button className="btn-submit" onClick={handleSave}>
                            {editingCondition ? '수정' : '등록'}
                        </button>
                    </div>
                </div>
            </Modal>

            {/* 변경 이력 — 사출조건은 덮어쓰면 되돌릴 수 없어서 전/후를 남긴다 */}
            <Modal
                title={`사출조건 변경 이력 — ${products.find(p => p.id === historyRow?.product_id)?.name || ''}`}
                isOpen={!!historyRow}
                onClose={() => setHistoryRow(null)}
                width="760px"
            >
                <div style={{ maxHeight: '70vh', overflowY: 'auto' }}>
                    {historyLoading && <p style={{ color: 'var(--text-muted)' }}>불러오는 중...</p>}

                    {!historyLoading && historyLogs.length === 0 && (
                        <div style={{ padding: '1rem', background: 'var(--warning-soft)', border: '1px solid var(--danger-soft)', borderRadius: '8px', color: 'var(--warning)', fontSize: '0.9rem' }}>
                            기록된 변경 이력이 없습니다.<br />
                            이력은 <strong>2026-12-11부터</strong> 쌓이기 시작합니다. 그 전에 수정된 내용은 남아 있지 않습니다.
                        </div>
                    )}

                    {!historyLoading && historyLogs.map(log => {
                        const changes = log.action === 'UPDATE' ? diffFields(log) : [];
                        const snapshot = log.action === 'DELETE' ? log.old_data : (log.old_data || log.new_data);
                        return (
                            <div key={log.id} style={{ border: '1px solid var(--border)', borderRadius: '10px', padding: '0.9rem', marginBottom: '0.75rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                                    <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                                        {log.action === 'INSERT' ? '최초 등록' : log.action === 'UPDATE' ? '수정' : '삭제'}
                                        <span style={{ fontWeight: 400, color: 'var(--text-muted)', marginLeft: '0.5rem' }}>
                                            {new Date(log.created_at).toLocaleString('ko-KR')}
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{log.changed_by_name || '-'}</span>
                                        {snapshot && log.action !== 'INSERT' && (
                                            <button className="btn-cancel" style={{ padding: '0.25rem 0.6rem', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                                                onClick={() => restoreFromLog(snapshot)}
                                                title="이 시점의 값을 수정 폼에 불러옵니다 (저장은 직접 하셔야 합니다)">
                                                <RotateCcw size={13} /> 이 값 불러오기
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {log.action === 'UPDATE' && (
                                    changes.length === 0
                                        ? <div style={{ fontSize: '0.84rem', color: 'var(--text-subtle)', marginTop: '0.4rem' }}>바뀐 항목 없음</div>
                                        : <table style={{ width: '100%', marginTop: '0.55rem', fontSize: '0.85rem', borderCollapse: 'collapse' }}>
                                            <tbody>
                                                {changes.map(c => (
                                                    <tr key={c.field} style={{ borderTop: '1px solid var(--bg-subtle)' }}>
                                                        <td style={{ padding: '0.3rem 0.4rem', color: 'var(--text-muted)', width: '35%' }}>{c.label}</td>
                                                        <td style={{ padding: '0.3rem 0.4rem', color: 'var(--danger)', textDecoration: 'line-through' }}>{fmtValue(c.field, c.from)}</td>
                                                        <td style={{ padding: '0.3rem 0.4rem', color: 'var(--text-subtle)', width: '24px' }}>→</td>
                                                        <td style={{ padding: '0.3rem 0.4rem', color: 'var(--success)', fontWeight: 600 }}>{fmtValue(c.field, c.to)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                )}
                            </div>
                        );
                    })}
                </div>
            </Modal>

            <style>{`
                .condition-form {
                    max-height: 70vh;
                    overflow-y: auto;
                }

                .form-section {
                    margin-bottom: 2rem;
                    padding: 1.5rem;
                    background: var(--bg-subtle);
                    border-radius: 8px;
                }
                .stage-section {
                    background: var(--primary-soft);
                    border-left: 4px solid var(--primary);
                }
                .stage-section.highlight {
                    background: var(--primary-soft);
                    border-left-color: var(--primary);
                }

                .section-title {
                    font-size: 1rem;
                    font-weight: 600;
                    margin-bottom: 1rem;
                    color: var(--text-main);
                }

                .form-grid {
                    display: grid;
                    grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
                    gap: 1rem;
                }

                .form-group {
                    margin-bottom: 0;
                }

                /* 핫런너 금형 체크 + 존별 온도 */
                .hr-check {
                    display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;
                    margin-top: 1rem; padding: 0.6rem 0.8rem; border-radius: 8px;
                    background: var(--bg-subtle); border: 1px dashed var(--border);
                    cursor: pointer; user-select: none;
                }
                .hr-check input { width: 17px; height: 17px; cursor: pointer; accent-color: var(--danger); margin: 0; }
                .hr-check span { font-weight: 700; font-size: 0.92rem; color: var(--text-main); }
                .hr-check small { color: var(--text-muted); font-size: 0.76rem; }
                .hr-zones {
                    margin-top: 0.75rem; padding: 0.8rem; border-radius: 8px;
                    background: rgba(194, 86, 12, 0.05); border-left: 3px solid var(--accent-deep);
                }
                .hr-zones-title { font-weight: 700; font-size: 0.86rem; color: var(--danger); margin-bottom: 0.7rem; }
                .hr-note { font-size: 0.76rem; color: var(--text-muted); margin-top: 0.5rem; }
            `}</style>
        </div>
    );
};

export default InjectionConditions;
