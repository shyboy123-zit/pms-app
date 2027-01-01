import React, { useState, useMemo } from 'react';
import Table from '../components/Table';
import Modal from '../components/Modal';
import ExcelToolbar from '../components/ExcelToolbar';
import { PackageCheck, Plus, Edit, Trash2, Copy } from 'lucide-react';
import { useData } from '../context/DataContext';
import { VINYL_SPECS, VINYL_COLORS, BOX_TYPES } from '../lib/packaging';

const emptyForm = {
    product_id: '',
    client: '',
    packing_quantity: '',
    box_quantity: '',
    vinyl_spec: '',
    box_spec: '',
    vinyl_color: '',
    notes: ''
};

const PackagingStandards = () => {
    const {
        packagingStandards, products, suppliers,
        addPackagingStandard, updatePackagingStandard, deletePackagingStandard
    } = useData();

    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editing, setEditing] = useState(null);
    const [formData, setFormData] = useState(emptyForm);

    // 필터
    const [filterProduct, setFilterProduct] = useState('');
    const [filterClient, setFilterClient] = useState('');

    const productName = (id) => products.find(p => p.id === id)?.name || '-';

    // 한 제품이 여러 박스로 나가면 행이 여러 개다. 박스 '가짓수'를 세어 목록에 표시한다.
    // (같은 박스가 납품처만 달라 두 행인 경우를 2종으로 세지 않도록 종류로 집계한다)
    const boxCountByProduct = useMemo(() => {
        const m = {};
        (packagingStandards || []).forEach(p => {
            (m[p.product_id] ||= new Set()).add((p.box_spec || '').trim());
        });
        return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.size]));
    }, [packagingStandards]);

    // 모달에서 편집 중인 제품의 '다른 박스' 행 (박스 종류 칸이 하나뿐이라 따로 보여준다)
    const siblingRows = useMemo(() => {
        if (!formData.product_id) return [];
        return (packagingStandards || [])
            .filter(p => p.product_id === formData.product_id && p.id !== editing?.id);
    }, [packagingStandards, formData.product_id, editing]);

    // 납품처 자동완성 후보: 거래처명 + 이미 입력된 납품처
    const clientOptions = useMemo(() => {
        const set = new Set();
        (suppliers || []).forEach(s => { if (s.name) set.add(s.name); });
        (packagingStandards || []).forEach(p => { if (p.client) set.add(p.client); });
        return Array.from(set).sort((a, b) => a.localeCompare(b, 'ko'));
    }, [suppliers, packagingStandards]);

    // 납품처 필터 후보 (등록된 납품처만)
    const clientFilterOptions = useMemo(() => {
        const set = new Set();
        (packagingStandards || []).forEach(p => { if (p.client) set.add(p.client); });
        return Array.from(set).sort((a, b) => a.localeCompare(b, 'ko'));
    }, [packagingStandards]);

    const filtered = useMemo(() => {
        return (packagingStandards || []).filter(row => {
            if (filterProduct && row.product_id !== filterProduct) return false;
            if (filterClient && (row.client || '') !== filterClient) return false;
            return true;
        });
    }, [packagingStandards, filterProduct, filterClient]);

    const columns = [
        {
            header: '제품명', accessor: 'product_name',
            render: (row) => {
                const n = boxCountByProduct[row.product_id] || 1;
                const nm = productName(row.product_id);
                // 🔴 폰에서 칸이 좁아지면 "120-9300" 이 하이픈에서 "120-" / "9300" 으로
                //    쪼개진다. 품번이라 읽기 나쁘다. 띄어쓰기가 없는 이름은 통째로 붙여
                //    쓰고, 띄어쓰기가 있는 이름(BESTA LOWER BALL)은 그대로 접히게 둔다.
                const solo = !/\s/.test(nm);
                return (
                    <span>
                        <span style={solo ? { whiteSpace: 'nowrap' } : undefined}>{nm}</span>
                        {n > 1 && (
                            <span title={`이 제품은 박스 ${n}종으로 나갑니다 (행 ${n}개)`}
                                style={{
                                    marginLeft: 6, padding: '1px 6px', borderRadius: 10, fontSize: '0.7rem',
                                    background: 'var(--warning-soft)', color: 'var(--warning)',
                                    whiteSpace: 'nowrap'
                                }}>
                                박스 {n}종
                            </span>
                        )}
                    </span>
                );
            }
        },
        { header: '납품처', accessor: 'client', render: (row) => row.client || '-' },
        {
            header: '포장수량', accessor: 'packing_quantity',
            render: (row) => row.packing_quantity != null && row.packing_quantity !== '' ? `${Number(row.packing_quantity).toLocaleString()} EA` : '-'
        },
        {
            header: '박스수량', accessor: 'box_quantity',
            render: (row) => row.box_quantity != null && row.box_quantity !== '' ? `${Number(row.box_quantity).toLocaleString()} EA` : '-'
        },
        {
            header: '박스당 봉지수', accessor: 'bags_per_box',
            render: (row) => {
                const b = Number(row.box_quantity), p = Number(row.packing_quantity);
                if (!b || !p) return '-';
                const n = b / p;
                return Number.isInteger(n)
                    ? `${n} 봉`
                    : <span style={{ color: 'var(--danger)' }} title="박스수량이 포장수량의 배수가 아닙니다">{n.toFixed(2)} 봉 ⚠</span>;
            }
        },
        { header: '비닐규격', accessor: 'vinyl_spec', render: (row) => row.vinyl_spec || '-' },
        { header: '박스 종류', accessor: 'box_spec', render: (row) => row.box_spec || '-' },
        { header: '비닐색상', accessor: 'vinyl_color', render: (row) => row.vinyl_color || '-' },
        { header: '비고', accessor: 'notes', render: (row) => <div className="pkg-notes">{row.notes || '-'}</div> }
    ];

    const openModal = (row = null) => {
        if (row) {
            setEditing(row);
            setFormData({
                product_id: row.product_id || '',
                client: row.client || '',
                packing_quantity: row.packing_quantity ?? '',
                box_quantity: row.box_quantity ?? '',
                vinyl_spec: row.vinyl_spec || '',
                box_spec: row.box_spec || '',
                vinyl_color: row.vinyl_color || '',
                notes: row.notes || ''
            });
        } else {
            setEditing(null);
            setFormData(emptyForm);
        }
        setIsModalOpen(true);
    };

    // 같은 제품에 박스만 다른 행을 추가한다. 비닐 정보는 그대로 두고 박스 칸만 비운다.
    const openAddBox = (row) => {
        setEditing(null);
        setFormData({
            product_id: row.product_id || '',
            client: row.client || '',
            packing_quantity: row.packing_quantity ?? '',
            box_quantity: '',
            vinyl_spec: row.vinyl_spec || '',
            box_spec: '',
            vinyl_color: row.vinyl_color || '',
            notes: ''
        });
        setIsModalOpen(true);
    };

    const updateField = (field, value) => setFormData(prev => ({ ...prev, [field]: value }));

    const handleSave = async () => {
        if (!formData.product_id) return alert('제품을 선택해주세요.');

        // 박스수량이 포장수량의 배수인지 확인 (봉지가 딱 떨어지지 않으면 소요량 계산이 어긋난다)
        const pq = Number(formData.packing_quantity), bq = Number(formData.box_quantity);
        if (pq > 0 && bq > 0 && !Number.isInteger(bq / pq)) {
            const ok = window.confirm(
                `박스수량(${bq.toLocaleString()})이 포장수량(${pq.toLocaleString()})의 배수가 아닙니다.\n` +
                `박스당 봉지수가 ${(bq / pq).toFixed(2)}봉으로 떨어지지 않습니다.\n\n그대로 저장할까요?`
            );
            if (!ok) return;
        }

        // 숫자 필드 정제: 빈 값은 null, 값이 있으면 숫자로
        const toNum = (v) => (v === '' || v == null ? null : Number(v));
        const payload = {
            product_id: formData.product_id,
            client: formData.client?.trim() || null,
            packing_quantity: toNum(formData.packing_quantity),
            box_quantity: toNum(formData.box_quantity),
            vinyl_spec: formData.vinyl_spec?.trim() || null,
            box_spec: formData.box_spec?.trim() || null,
            vinyl_color: formData.vinyl_color?.trim() || null,
            notes: formData.notes?.trim() || null
        };

        if (editing) {
            await updatePackagingStandard(editing.id, payload);
        } else {
            await addPackagingStandard(payload);
        }
        setIsModalOpen(false);
        setEditing(null);
        setFormData(emptyForm);
    };

    const handleDelete = async (id) => {
        if (window.confirm('이 포장표준을 삭제하시겠습니까?')) {
            await deletePackagingStandard(id);
        }
    };

    const renderActions = (row) => (
        <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button className="icon-btn" onClick={() => openModal(row)} title="수정">
                <Edit size={16} />
            </button>
            <button className="icon-btn" onClick={() => openAddBox(row)}
                title="이 제품에 다른 박스 추가 (비닐 정보는 그대로, 박스만 새로 입력)">
                <Copy size={16} />
            </button>
            <button className="icon-btn" onClick={() => handleDelete(row.id)} title="삭제" style={{ color: 'var(--danger)' }}>
                <Trash2 size={16} />
            </button>
        </div>
    );

    return (
        <div className="page-container pkg-page">
            <div className="page-header-row">
                <div>
                    <h2 className="page-subtitle">포장표준관리</h2>
                    <p className="page-description">아이템별 포장 표준(포장수량·박스수량·비닐규격·박스종류)을 관리합니다. 동일 아이템도 납품처별로 여러 건 등록할 수 있습니다.</p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <ExcelToolbar
                        data={filtered.map(r => ({ ...r, product_name: productName(r.product_id) }))}
                        columns={[
                            { key: 'product_name', label: '제품명' },
                            { key: 'client', label: '납품처' },
                            { key: 'packing_quantity', label: '포장수량', format: (v) => (v == null || v === '' ? '' : Number(v)) },
                            { key: 'box_quantity', label: '박스수량', format: (v) => (v == null || v === '' ? '' : Number(v)) },
                            { key: 'vinyl_spec', label: '비닐규격' },
                            { key: 'box_spec', label: '박스종류' },
                            { key: 'vinyl_color', label: '비닐색상' },
                            { key: 'notes', label: '비고' }
                        ]}
                        fileName="포장표준"
                    />
                    <button className="btn-primary" onClick={() => openModal()}>
                        <Plus size={18} /> 포장표준 등록
                    </button>
                </div>
            </div>

            {/* 필터 */}
            <div className="filter-row" style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                <select className="form-input" style={{ maxWidth: 240 }}
                    value={filterProduct} onChange={(e) => setFilterProduct(e.target.value)}>
                    <option value="">전체 제품</option>
                    {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <select className="form-input" style={{ maxWidth: 200 }}
                    value={filterClient} onChange={(e) => setFilterClient(e.target.value)}>
                    <option value="">전체 납품처</option>
                    {clientFilterOptions.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
                {(filterProduct || filterClient) && (
                    <button className="btn-cancel" style={{ padding: '0.5rem 1rem', fontSize: '0.9rem' }}
                        onClick={() => { setFilterProduct(''); setFilterClient(''); }}>
                        필터 초기화
                    </button>
                )}
                <span style={{ alignSelf: 'center', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    총 {filtered.length}건
                </span>
            </div>

            <Table columns={columns} data={filtered} actions={renderActions} pageSize={50} />

            <Modal
                title={editing ? '포장표준 수정' : '포장표준 등록'}
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                width="640px"
            >
                <div className="pkg-form">
                    <div className="form-grid">
                        <div className="form-group">
                            <label className="form-label">제품 (아이템) *</label>
                            <select className="form-input" value={formData.product_id}
                                onChange={(e) => updateField('product_id', e.target.value)}>
                                <option value="">제품 선택</option>
                                {products.map(p => (
                                    <option key={p.id} value={p.id}>
                                        {p.product_code ? `[${p.product_code}] ` : ''}{p.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="form-group">
                            <label className="form-label">납품처</label>
                            <input className="form-input" list="pkg-client-list"
                                value={formData.client}
                                onChange={(e) => updateField('client', e.target.value)}
                                placeholder="예: 코우, 비나 (선택 또는 직접 입력)" />
                            <datalist id="pkg-client-list">
                                {clientOptions.map(c => <option key={c} value={c} />)}
                            </datalist>
                        </div>
                        <div className="form-group">
                            <label className="form-label">포장수량 (봉/단위당 EA)</label>
                            <input type="number" className="form-input" value={formData.packing_quantity}
                                onChange={(e) => updateField('packing_quantity', e.target.value)} placeholder="예: 100" />
                        </div>
                        <div className="form-group">
                            <label className="form-label">박스수량 (박스당 EA)</label>
                            <input type="number" className="form-input" value={formData.box_quantity}
                                onChange={(e) => updateField('box_quantity', e.target.value)} placeholder="예: 2000" />
                        </div>
                        <div className="form-group">
                            <label className="form-label">비닐규격</label>
                            <input className="form-input" list="pkg-vinyl-list"
                                value={formData.vinyl_spec}
                                onChange={(e) => updateField('vinyl_spec', e.target.value)}
                                placeholder="예: 25*35 (선택 또는 직접 입력)" />
                            <datalist id="pkg-vinyl-list">
                                {VINYL_SPECS.map(v => <option key={v} value={v} />)}
                            </datalist>
                        </div>
                        <div className="form-group">
                            <label className="form-label">박스 종류</label>
                            <input className="form-input" list="pkg-box-list"
                                value={formData.box_spec}
                                onChange={(e) => updateField('box_spec', e.target.value)}
                                placeholder="예: 귤박스 (선택 또는 직접 입력)" />
                            <datalist id="pkg-box-list">
                                {BOX_TYPES.map(b => <option key={b} value={b} />)}
                            </datalist>
                            <small style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                                귤박스는 무상이라 비용이 발생하지 않습니다. 한 칸에 한 종류만 넣습니다.
                            </small>
                        </div>
                        <div className="form-group">
                            <label className="form-label">비닐색상</label>
                            <input className="form-input" value={formData.vinyl_color}
                                onChange={(e) => updateField('vinyl_color', e.target.value)}
                                list="pkg-color-list" placeholder="예: 투명 / 파랑 / 노랑" />
                            <datalist id="pkg-color-list">
                                {VINYL_COLORS.map(c => <option key={c} value={c} />)}
                            </datalist>
                        </div>
                    </div>

                    {/* 박스 종류 칸은 하나뿐이다. 같은 제품의 다른 박스 행을 여기서 보여준다. */}
                    {siblingRows.length > 0 && (
                        <div style={{
                            marginTop: '0.75rem', padding: '0.6rem 0.8rem', borderRadius: 6,
                            background: 'var(--warning-soft)', fontSize: '0.85rem'
                        }}>
                            <strong>이 제품은 박스 {siblingRows.length + 1}종으로 나갑니다.</strong>
                            {' '}박스 종류는 한 칸에 하나씩만 들어가므로, 박스마다 행이 따로 있습니다.
                            <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.1rem' }}>
                                {siblingRows.map(r => (
                                    <li key={r.id}>
                                        {r.box_spec || '(박스 미지정)'} — 박스당{' '}
                                        {r.box_quantity != null ? Number(r.box_quantity).toLocaleString() : '-'} EA
                                        {r.client ? ` · ${r.client}` : ''}
                                    </li>
                                ))}
                            </ul>
                            <div style={{ marginTop: '0.35rem', color: 'var(--text-muted)' }}>
                                박스를 더 넣으려면 목록에서 이 제품 행의 <Copy size={12} style={{ verticalAlign: 'middle' }} /> 버튼을 누르세요.
                            </div>
                        </div>
                    )}

                    {Number(formData.packing_quantity) > 0 && Number(formData.box_quantity) > 0 && (
                        <div style={{ marginTop: '0.75rem', padding: '0.6rem 0.8rem', background: 'var(--bg-subtle, #f5f7fa)', borderRadius: 6, fontSize: '0.85rem' }}>
                            박스당 봉지수 = {Number(formData.box_quantity).toLocaleString()} ÷ {Number(formData.packing_quantity).toLocaleString()} ={' '}
                            <strong>{(Number(formData.box_quantity) / Number(formData.packing_quantity)).toFixed(2)} 봉</strong>
                        </div>
                    )}

                    <div className="form-group" style={{ marginTop: '0.5rem' }}>
                        <label className="form-label">비고</label>
                        <textarea className="form-input" rows="3" value={formData.notes}
                            onChange={(e) => updateField('notes', e.target.value)}
                            placeholder="포장 방법·주의사항·라벨 등 특이사항" />
                    </div>

                    <div className="modal-actions">
                        <button className="btn-cancel" onClick={() => setIsModalOpen(false)}>취소</button>
                        <button className="btn-submit" onClick={handleSave}>
                            {editing ? '수정' : '등록'}
                        </button>
                    </div>
                </div>
            </Modal>

            <style>{`
                .pkg-form { max-height: 70vh; overflow-y: auto; }
                .pkg-form .form-grid {
                    display: grid;
                    grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
                    gap: 1rem;
                }
                .pkg-form .form-group { margin-bottom: 0; }

                /* 폰: 비고에는 발주서 역산 근거가 적혀 있어 한 줄 '...' 로 자르면
                   무슨 근거인지 안 보인다. 두 줄까지 펴고 그 뒤를 자른다.
                   (다 펴면 줄 높이가 110px 까지 뛰어 네 줄밖에 안 보인다)
                   칸 번호로 집되 다른 화면에 번지지 않게 이 화면 안으로 묶는다. */
                @media (max-width: 768px) {
                    /* 제품명은 접어서 다 보이게 — 품번(120-9300)은 위 render 에서
                       통째로 묶어 뒀으므로 하이픈에서 쪼개지지 않는다. */
                    .pkg-page .custom-table th.sticky-col,
                    .pkg-page .custom-table td.sticky-col {
                        white-space: normal;
                        word-break: keep-all;
                        overflow: visible;
                        text-overflow: clip;
                    }

                    .pkg-page .custom-table td[data-col-index="8"] {
                        white-space: normal;
                        word-break: keep-all;
                        min-width: 10rem;
                        overflow: hidden;
                        text-overflow: clip;
                    }
                    /* 🔴 줄 수 제한(-webkit-line-clamp)은 td 에 직접 걸면 안 된다.
                       display:-webkit-box 가 칸을 표 레이아웃에서 빼버려 칸 정렬이
                       무너지고 제품명 위로 글자가 겹쳐 찍혔다. 속에 div 를 한 겹 둔다. */
                    .pkg-page .pkg-notes {
                        display: -webkit-box;
                        -webkit-line-clamp: 2;
                        -webkit-box-orient: vertical;
                        overflow: hidden;
                    }
                }
            `}</style>
        </div>
    );
};

export default PackagingStandards;
