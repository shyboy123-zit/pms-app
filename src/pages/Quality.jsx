import React, { useState, useRef, useMemo } from 'react';
import Table from '../components/Table';
import Modal from '../components/Modal';
import ExcelToolbar from '../components/ExcelToolbar';
import { ClipboardCheck, AlertTriangle, CheckCircle, XCircle, Image as ImageIcon, FileText, Download, X, Calendar, Filter, Pencil, Trash2, Scale, Settings, Sun, Moon } from 'lucide-react';
import { useData } from '../context/DataContext';
import { useAuth } from '../context/AuthContext';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import DonutKpi from '../components/viz/DonutKpi';
import MiniBar from '../components/viz/MiniBar';
import DimensionOverlay, { AXIS_LETTERS, calcAxis, devText, buildFinding } from '../components/DimensionOverlay';

// 금형수리의뢰서에 붙는 내경 치수 도식의 기본값
const emptyDim = () => ({
    enabled: false,
    imgIndex: 0,
    aspect: 0.75,
    cxF: 0.5,
    cyF: 0.5,
    rF: 0.3,
    rot: 0,
    tol: '0.1',
    gate: 'X',
    rows: { X: { base: '', actual: '' }, Y: { base: '', actual: '' }, Z: { base: '', actual: '' } },
    allCavity: true,
    cavityCount: '',
    finding: '',
    // 캐비티별 측정
    perCavity: false,
    baseAll: '',            // 공통 기준 Ø. 비우면 게이트측 평균을 기준으로 삼는다
    cavityRows: [],         // [{ X: '', Y: '', Z: '' }, ...]
    figureCv: 'avg',        // 도식에 어떤 값을 그릴지: avg | max | 캐비티 index
});

const makeCavityRows = (n, prev = []) =>
    Array.from({ length: Math.max(1, n) }, (_, i) => prev[i] || { X: '', Y: '', Z: '' });

const Quality = () => {
    const { inspections, employees, products, workOrders, molds, suppliers, addInspection, updateInspection, deleteInspection, uploadImage, addNotification,
        weightChecks, addWeightCheck, updateWeightCheck, deleteWeightCheck, updateProduct } = useData();
    const { user } = useAuth();
    const [activeTab, setActiveTab] = useState('defect'); // 'defect' | 'weight'
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isRepairModalOpen, setIsRepairModalOpen] = useState(false);
    const [isEditModalOpen, setIsEditModalOpen] = useState(false);
    const [isPdfPreview, setIsPdfPreview] = useState(false);
    const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
    // 이미지 뷰어
    const [viewerImages, setViewerImages] = useState([]);
    const [isViewerOpen, setIsViewerOpen] = useState(false);
    const pdfRef = useRef(null);

    const [newItem, setNewItem] = useState({
        date: new Date().toISOString().split('T')[0],
        product: '',
        checkItem: [],
        result: 'OK',
        ngType: '',
        action: '',
        files: []
    });
    const [isUploading, setIsUploading] = useState(false);

    // 진행중인 작업지시의 제품만 필터
    const activeProducts = useMemo(() => {
        const activeWOs = workOrders.filter(wo => wo.status === '진행중');
        const productIds = [...new Set(activeWOs.map(wo => wo.product_id))];
        return products.filter(p => productIds.includes(p.id));
    }, [workOrders, products]);

    // 수정 폼 상태
    const [editItem, setEditItem] = useState(null);

    // 수리 의뢰서 폼 상태
    const [repairForm, setRepairForm] = useState({
        date: new Date().toISOString().split('T')[0],
        moldId: '',
        repairContent: '',
        supplierId: '',
        urgency: '일반',
        inspectionData: null,
        dim: emptyDim()
    });

    // 날짜 필터 상태
    const [filterStartDate, setFilterStartDate] = useState(new Date().toISOString().split('T')[0]);
    const [filterEndDate, setFilterEndDate] = useState(new Date().toISOString().split('T')[0]);
    const [filterResult, setFilterResult] = useState('전체'); // 전체, OK, NG

    // 필터링된 검사 데이터
    const filteredInspections = useMemo(() => {
        return (inspections || []).filter(i => {
            const dateMatch = i.date >= filterStartDate && i.date <= filterEndDate;
            const resultMatch = filterResult === '전체' || i.result === filterResult;
            return dateMatch && resultMatch;
        });
    }, [inspections, filterStartDate, filterEndDate, filterResult]);

    // 필터된 데이터 통계
    const stats = useMemo(() => {
        const total = filteredInspections.length;
        const ng = filteredInspections.filter(i => i.result === 'NG').length;
        const ok = total - ng;
        const rate = total > 0 ? ((ng / total) * 100).toFixed(1) : '0.0';
        return { total, ng, ok, rate };
    }, [filteredInspections]);

    // 일별 불량률 추이
    const trendData = useMemo(() => {
        const byDate = {};
        filteredInspections.forEach(i => {
            const d = i.date;
            if (!d) return;
            if (!byDate[d]) byDate[d] = { date: d, total: 0, ng: 0 };
            byDate[d].total += 1;
            if (i.result === 'NG') byDate[d].ng += 1;
        });
        return Object.values(byDate)
            .sort((a, b) => (a.date < b.date ? -1 : 1))
            .map(d => ({ date: d.date.slice(5), 불량률: d.total > 0 ? Math.round((d.ng / d.total) * 1000) / 10 : 0 }));
    }, [filteredInspections]);

    // 불량유형 파레토 (TOP 6)
    const ngPareto = useMemo(() => {
        const m = {};
        filteredInspections.filter(i => i.result === 'NG').forEach(i => {
            const t = i.ng_type || '기타';
            m[t] = (m[t] || 0) + 1;
        });
        return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value]) => ({ label, value }));
    }, [filteredInspections]);

    // ============================================================
    // 중량 점검 (Weight Checks)
    // ============================================================
    const todayStr = new Date().toISOString().split('T')[0];

    // 측정 등록 폼 — cavityWeights: 캐비티별 측정값 배열(문자열)
    const [isWeightModalOpen, setIsWeightModalOpen] = useState(false);
    const [weightForm, setWeightForm] = useState({
        date: todayStr,
        timeSlot: 'AM',
        productId: '',
        cavityWeights: [],
        inspector: user?.name || '',
        notes: ''
    });
    const [isSavingWeight, setIsSavingWeight] = useState(false);

    // 스펙 설정 폼
    const [isSpecModalOpen, setIsSpecModalOpen] = useState(false);
    const [specProductId, setSpecProductId] = useState('');
    const [specForm, setSpecForm] = useState({ target: '', min: '', max: '' });
    const [isSavingSpec, setIsSavingSpec] = useState(false);

    // 중량 측정 수정 폼
    const [editWeight, setEditWeight] = useState(null);

    // 중량 점검 날짜 필터
    const [wcStartDate, setWcStartDate] = useState(todayStr);
    const [wcEndDate, setWcEndDate] = useState(todayStr);

    // 제품 스펙 헬퍼 — 기준중량은 product_weight, 하한/상한 미설정 시 ±5% 기본
    const getProductSpec = (product) => {
        if (!product) return { target: null, min: null, max: null, hasSpec: false };
        const target = product.product_weight != null && product.product_weight !== 0 ? parseFloat(product.product_weight) : null;
        let min = product.weight_spec_min != null ? parseFloat(product.weight_spec_min) : null;
        let max = product.weight_spec_max != null ? parseFloat(product.weight_spec_max) : null;
        const hasSpec = min != null || max != null;
        return { target, min, max, hasSpec };
    };

    const cavityCountOf = (product) => Math.max(1, parseInt(product?.cavity_count, 10) || 1);

    // 단일 측정값 판정 (스펙 이탈 여부)
    const judgeWeight = (weight, spec) => {
        if (weight == null || weight === '' || isNaN(parseFloat(weight))) return null;
        const w = parseFloat(weight);
        if (spec.min != null && w < spec.min) return 'NG';
        if (spec.max != null && w > spec.max) return 'NG';
        return 'OK';
    };

    // 캐비티 배열 판정 — 입력된 값만 평가, 하나라도 이탈이면 NG
    const judgeCavities = (cavityWeights, spec) => {
        const filled = (cavityWeights || []).map(v => parseFloat(v)).filter(v => !isNaN(v));
        if (filled.length === 0) return { result: null, filled, okCount: 0, ngCount: 0, avg: null };
        let okCount = 0, ngCount = 0;
        filled.forEach(w => { judgeWeight(w, spec) === 'NG' ? ngCount++ : okCount++; });
        const avg = filled.reduce((a, b) => a + b, 0) / filled.length;
        return { result: ngCount > 0 ? 'NG' : 'OK', filled, okCount, ngCount, avg };
    };

    // 측정 폼에서 선택된 제품/스펙/캐비티수/실시간 판정
    const weightFormProduct = useMemo(() => products.find(p => p.id === weightForm.productId), [products, weightForm.productId]);
    const weightFormSpec = useMemo(() => getProductSpec(weightFormProduct), [weightFormProduct]);
    const weightFormCavityCount = useMemo(() => cavityCountOf(weightFormProduct), [weightFormProduct]);
    const weightFormJudge = useMemo(() => judgeCavities(weightForm.cavityWeights, weightFormSpec), [weightForm.cavityWeights, weightFormSpec]);

    // 측정 폼 제품 선택 → 캐비티 수만큼 입력칸 초기화
    const onWeightProductChange = (productId) => {
        const prod = products.find(p => p.id === productId);
        const n = cavityCountOf(prod);
        setWeightForm(f => ({ ...f, productId, cavityWeights: Array(n).fill('') }));
    };
    const setCavityWeight = (idx, value) => {
        setWeightForm(f => {
            const arr = [...f.cavityWeights];
            arr[idx] = value;
            return { ...f, cavityWeights: arr };
        });
    };

    // 진행중 작업의 work_order_id 매핑 (제품 → 진행중 작업지시)
    const activeWoByProduct = useMemo(() => {
        const map = {};
        workOrders.filter(wo => wo.status === '진행중').forEach(wo => {
            if (!map[wo.product_id]) map[wo.product_id] = wo.id;
        });
        return map;
    }, [workOrders]);

    // 날짜 필터된 중량 측정 기록
    const filteredWeightChecks = useMemo(() => {
        return (weightChecks || []).filter(w => w.check_date >= wcStartDate && w.check_date <= wcEndDate);
    }, [weightChecks, wcStartDate, wcEndDate]);

    // 날짜+제품별 그룹핑 → 오전/오후 / 일자 문제 여부
    // 스펙·판정은 "측정 당시 스냅샷"이 아니라 제품의 "현재 스펙"을 기준으로 표시·재판정한다.
    // (스펙을 나중에 설정해도 기존 측정 기록에 반영되도록 — '미설정'으로 굳는 문제 해결)
    const weightDailyRows = useMemo(() => {
        const num = (v) => (v == null || v === '' ? null : parseFloat(v));
        const groups = {};
        filteredWeightChecks.forEach(w => {
            const key = `${w.check_date}__${w.product_id || w.product_name || '?'}`;
            const prod = products.find(p => p.id === w.product_id);
            // 현재 제품 스펙 우선, 없으면(제품 삭제 등) 측정 당시 스냅샷으로 폴백
            const specMin = prod && prod.weight_spec_min != null ? num(prod.weight_spec_min) : num(w.spec_min);
            const specMax = prod && prod.weight_spec_max != null ? num(prod.weight_spec_max) : num(w.spec_max);
            const specTarget = prod && prod.product_weight != null && prod.product_weight !== 0
                ? num(prod.product_weight) : num(w.spec_target);
            if (!groups[key]) {
                groups[key] = {
                    key,
                    date: w.check_date,
                    productName: w.product_name || prod?.name || '-',
                    specMin,
                    specMax,
                    specTarget,
                    am: null,
                    pm: null
                };
            }
            // 현재 스펙으로 재판정한 레코드 사본 (fmtWeight/판정 컬럼이 rec.spec_min/result를 그대로 사용)
            const cavs = Array.isArray(w.cavity_weights) ? w.cavity_weights.filter(v => v != null).map(num) : [];
            const violates = (v) => (specMin != null && v < specMin) || (specMax != null && v > specMax);
            let result = 'OK';
            if (specMin != null || specMax != null) {
                const values = cavs.length > 0 ? cavs : (w.measured_weight != null ? [num(w.measured_weight)] : []);
                result = values.some(violates) ? 'NG' : 'OK';
            }
            const rec = { ...w, spec_min: specMin, spec_max: specMax, spec_target: specTarget, result };
            // 같은 슬롯에 여러 기록이면 최신(created_at) 우선
            const slot = w.time_slot === 'PM' ? 'pm' : 'am';
            const existing = groups[key][slot];
            if (!existing || (w.created_at || '') > (existing.created_at || '')) {
                groups[key][slot] = rec;
            }
        });
        return Object.values(groups).sort((a, b) => {
            if (a.date !== b.date) return a.date < b.date ? 1 : -1;
            return a.productName < b.productName ? -1 : 1;
        });
    }, [filteredWeightChecks, products]);

    // 중량 점검 통계 (오늘 기준 + 필터 기간 이탈)
    const weightStats = useMemo(() => {
        const todayChecks = (weightChecks || []).filter(w => w.check_date === todayStr);
        const amDone = todayChecks.filter(w => w.time_slot === 'AM').length;
        const pmDone = todayChecks.filter(w => w.time_slot === 'PM').length;
        const ngInRange = filteredWeightChecks.filter(w => w.result === 'NG').length;
        return { amDone, pmDone, todayTotal: todayChecks.length, ngInRange, totalInRange: filteredWeightChecks.length };
    }, [weightChecks, filteredWeightChecks, todayStr]);

    const slotLabel = (slot) => slot === 'PM' ? '오후 (14:00)' : '오전 (10:00)';

    // 측정 등록 저장
    const handleWeightSave = async () => {
        if (!weightForm.productId) return alert('제품을 선택하세요.');
        const product = products.find(p => p.id === weightForm.productId);
        const spec = getProductSpec(product);
        const cavityCount = cavityCountOf(product);
        const judge = judgeCavities(weightForm.cavityWeights, spec);
        if (judge.filled.length === 0) return alert('캐비티 중량을 하나 이상 입력하세요.');

        setIsSavingWeight(true);
        const result = judge.result || 'OK';
        // 캐비티별 값 (빈칸은 null로 저장하여 캐비티 번호 위치 유지)
        const cavityWeights = (weightForm.cavityWeights || []).map(v => {
            const n = parseFloat(v);
            return isNaN(n) ? null : n;
        });
        const avg = Math.round(judge.avg * 100) / 100;

        const item = {
            check_date: weightForm.date,
            time_slot: weightForm.timeSlot,
            product_id: weightForm.productId,
            product_name: product?.name || '',
            work_order_id: activeWoByProduct[weightForm.productId] || null,
            cavity_count: cavityCount,
            cavity_weights: cavityWeights,
            measured_weight: avg,
            spec_target: spec.target,
            spec_min: spec.min,
            spec_max: spec.max,
            result,
            inspector: weightForm.inspector || (user?.name || ''),
            notes: weightForm.notes || null
        };

        const { error } = await addWeightCheck(item);

        // 스펙 이탈 시 관리자 알림
        if (!error && result === 'NG') {
            const ngList = cavityWeights
                .map((w, i) => (w != null && judgeWeight(w, spec) === 'NG') ? `C/V${i + 1}:${w}g` : null)
                .filter(Boolean).join(', ');
            const managers = employees.filter(emp => emp.position === '관리자' || emp.position === '대표');
            for (const manager of managers) {
                await addNotification(
                    manager.id,
                    '⚠️ 중량 스펙 이탈',
                    `${product?.name || ''} ${slotLabel(weightForm.timeSlot)} — ${ngList} (스펙 ${spec.min ?? '-'}~${spec.max ?? '-'}g)`,
                    'quality',
                    null
                );
            }
        }

        setIsSavingWeight(false);
        if (!error) {
            setIsWeightModalOpen(false);
            setWeightForm({
                date: weightForm.date,
                timeSlot: weightForm.timeSlot,
                productId: '',
                cavityWeights: [],
                inspector: weightForm.inspector,
                notes: ''
            });
        }
    };

    // 스펙 설정 저장
    const openSpecModal = () => {
        setSpecProductId('');
        setSpecForm({ target: '', min: '', max: '' });
        setIsSpecModalOpen(true);
    };
    const onSpecProductChange = (id) => {
        setSpecProductId(id);
        const p = products.find(x => x.id === id);
        setSpecForm({
            target: p?.product_weight ?? '',
            min: p?.weight_spec_min ?? '',
            max: p?.weight_spec_max ?? ''
        });
    };
    const handleSpecSave = async () => {
        if (!specProductId) return alert('제품을 선택하세요.');
        if (specForm.min !== '' && specForm.max !== '' && parseFloat(specForm.min) > parseFloat(specForm.max)) {
            return alert('하한이 상한보다 클 수 없습니다.');
        }
        setIsSavingSpec(true);
        await updateProduct(specProductId, {
            product_weight: specForm.target === '' ? 0 : parseFloat(specForm.target),
            weight_spec_min: specForm.min === '' ? null : parseFloat(specForm.min),
            weight_spec_max: specForm.max === '' ? null : parseFloat(specForm.max)
        });
        setIsSavingSpec(false);
        setIsSpecModalOpen(false);
    };

    // 측정 수정/삭제
    // 수정 모달 열기 — 캐비티 배열을 문자열 입력칸으로 정규화
    const openWeightEdit = (w) => {
        const cavityCount = w.cavity_count || (Array.isArray(w.cavity_weights) ? w.cavity_weights.length : 1) || 1;
        let arr;
        if (Array.isArray(w.cavity_weights) && w.cavity_weights.length > 0) {
            arr = w.cavity_weights.map(v => (v == null ? '' : String(v)));
        } else {
            arr = [w.measured_weight != null ? String(w.measured_weight) : ''];
        }
        setEditWeight({ ...w, cavityWeights: arr, cavity_count: cavityCount });
    };
    const setEditCavityWeight = (idx, value) => {
        setEditWeight(prev => {
            const arr = [...(prev.cavityWeights || [])];
            arr[idx] = value;
            return { ...prev, cavityWeights: arr };
        });
    };
    const editWeightJudge = useMemo(
        () => editWeight ? judgeCavities(editWeight.cavityWeights, { min: editWeight.spec_min, max: editWeight.spec_max }) : null,
        [editWeight]
    );
    const handleWeightEditSave = async () => {
        if (!editWeight) return;
        const spec = { min: editWeight.spec_min, max: editWeight.spec_max };
        const judge = judgeCavities(editWeight.cavityWeights, spec);
        if (judge.filled.length === 0) return alert('캐비티 중량을 하나 이상 입력하세요.');
        const cavityWeights = (editWeight.cavityWeights || []).map(v => {
            const n = parseFloat(v);
            return isNaN(n) ? null : n;
        });
        await updateWeightCheck(editWeight.id, {
            check_date: editWeight.check_date,
            time_slot: editWeight.time_slot,
            cavity_weights: cavityWeights,
            measured_weight: Math.round(judge.avg * 100) / 100,
            result: judge.result || 'OK',
            inspector: editWeight.inspector || null,
            notes: editWeight.notes || null
        });
        setEditWeight(null);
    };
    const handleWeightDelete = async (id) => {
        if (!window.confirm('이 중량 측정 기록을 삭제하시겠습니까?')) return;
        await deleteWeightCheck(id);
    };

    // 스펙이 등록된 제품 목록 (스펙 현황 표시용)
    const productsWithSpec = useMemo(
        () => products.filter(p => p.weight_spec_min != null || p.weight_spec_max != null || (p.product_weight != null && p.product_weight !== 0)),
        [products]
    );

    // image_url 파싱 (단일 URL 또는 JSON 배열 호환)
    const parseImageUrls = (imageUrl) => {
        if (!imageUrl) return [];
        try {
            const parsed = JSON.parse(imageUrl);
            if (Array.isArray(parsed)) return parsed;
            return [imageUrl];
        } catch {
            return [imageUrl];
        }
    };

    const columns = [
        { header: '검사ID', accessor: 'qc_code' },
        { header: '검사일자', accessor: 'date' },
        { header: '제품명', accessor: 'product' },
        { header: '검사항목', accessor: 'check_item' },
        {
            header: '판정', accessor: 'result', render: (row) => (
                <span className={`status-badge ${row.result === 'OK' ? 'status-active' : 'status-danger'}`}>
                    {row.result === 'OK' ? <CheckCircle size={12} style={{ marginRight: 4 }} /> : <XCircle size={12} style={{ marginRight: 4 }} />}
                    {row.result}
                </span>
            )
        },
        {
            header: '사진', accessor: 'image_url', render: (row) => {
                const urls = parseImageUrls(row.image_url);
                if (urls.length === 0) return '-';
                return (
                    <button
                        onClick={() => { setViewerImages(urls); setIsViewerOpen(true); }}
                        style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--primary)', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 500, fontSize: '0.85rem' }}
                    >
                        <ImageIcon size={16} /> {urls.length}장 보기
                    </button>
                );
            }
        },
        {
            header: '불량유형(NG)', accessor: 'ng_type', render: (row) =>
                row.result === 'NG' ? <span style={{ color: 'var(--danger)', fontWeight: 500 }}>{row.ng_type}</span> : '-'
        },
        {
            header: '조치내용', accessor: 'action', render: (row) => {
                if (row.result !== 'NG') return '-';
                return row.action ? (
                    <span style={{ color: 'var(--success)', fontWeight: 600 }}>{row.action}</span>
                ) : (
                    <span className="blink-red" style={{ color: 'var(--danger)', fontWeight: 700 }}>조치 필요</span>
                );
            }
        },
        {
            header: '수리의뢰', accessor: 'repair', render: (row) => {
                if (row.result !== 'NG') return '-';
                return (
                    <button
                        onClick={() => openRepairModal(row)}
                        style={{
                            background: 'linear-gradient(135deg, var(--primary), #8b5cf6)',
                            color: 'white',
                            border: 'none',
                            padding: '0.35rem 0.7rem',
                            borderRadius: '6px',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            whiteSpace: 'nowrap'
                        }}
                    >
                        <FileText size={13} /> 수리 의뢰서
                    </button>
                );
            }
        },
        {
            header: '관리', accessor: 'actions', render: (row) => (
                <div style={{ display: 'flex', gap: '4px' }}>
                    <button onClick={() => openEditModal(row)} style={{
                        background: 'var(--info-soft)', color: 'var(--success)', border: '1px solid var(--primary-soft)',
                        padding: '4px 8px', borderRadius: '6px', cursor: 'pointer',
                        display: 'flex', alignItems: 'center', gap: '3px', fontSize: '0.75rem', fontWeight: 600
                    }}><Pencil size={12} /> 수정</button>
                    <button onClick={() => handleDelete(row.id)} style={{
                        background: 'var(--danger-soft)', color: 'var(--danger)', border: '1px solid var(--danger-soft)',
                        padding: '4px 8px', borderRadius: '6px', cursor: 'pointer',
                        display: 'flex', alignItems: 'center', gap: '3px', fontSize: '0.75rem', fontWeight: 600
                    }}><Trash2 size={12} /> 삭제</button>
                </div>
            )
        }
    ];

    // 파일 추가
    const handleFilesChange = (e) => {
        const selectedFiles = Array.from(e.target.files);
        setNewItem(prev => ({ ...prev, files: [...prev.files, ...selectedFiles] }));
        e.target.value = ''; // 같은 파일 재선택 허용
    };

    // 파일 삭제
    const removeFile = (index) => {
        setNewItem(prev => ({ ...prev, files: prev.files.filter((_, i) => i !== index) }));
    };

    // 수정 모달 열기
    const openEditModal = (row) => {
        setEditItem({
            id: row.id,
            date: row.date || '',
            product: row.product || '',
            checkItem: row.check_item || '',
            result: row.result || 'OK',
            ngType: row.ng_type || '',
            action: row.action || ''
        });
        setIsEditModalOpen(true);
    };

    // 수정 저장
    const handleEditSave = async () => {
        if (!editItem) return;
        await updateInspection(editItem.id, {
            date: editItem.date,
            product: editItem.product,
            check_item: editItem.checkItem,
            result: editItem.result,
            ng_type: editItem.result === 'OK' ? '-' : editItem.ngType,
            action: editItem.result === 'OK' ? '-' : editItem.action
        });
        setIsEditModalOpen(false);
        setEditItem(null);
    };

    // 삭제
    const handleDelete = async (id) => {
        if (!window.confirm('이 검사 기록을 삭제하시겠습니까?')) return;
        await deleteInspection(id);
    };

    // 수리 의뢰서 모달 열기
    const openRepairModal = (inspection) => {
        setRepairForm({
            date: new Date().toISOString().split('T')[0],
            moldId: '',
            repairContent: '',
            supplierId: '',
            urgency: '일반',
            inspectionData: inspection,
            dim: (() => {
                // 캐비티 수는 제품관리(products.cavity_count)에서 가져온다
                const prod = products.find((x) => x.name === inspection?.product);
                const n = cavityCountOf(prod);
                return {
                    ...emptyDim(),
                    enabled: /치수/.test(inspection?.check_item || ''),
                    cavityCount: String(n),
                    cavityRows: makeCavityRows(n),
                };
            })()
        });
        setIsPdfPreview(false);
        setIsRepairModalOpen(true);
    };

    // PDF 생성 및 다운로드
    const generatePdf = async () => {
        setIsGeneratingPdf(true);
        setIsPdfPreview(true);
        await new Promise(r => setTimeout(r, 800));

        try {
            const element = pdfRef.current;
            if (!element) return;

            // 표/사진 중간이 아니라 블록 경계에서 페이지를 끊는다
            const baseTop = element.getBoundingClientRect().top;
            const boundaries = [];
            element.querySelectorAll('[data-ws-block]').forEach((el) => {
                boundaries.push(el.getBoundingClientRect().bottom - baseTop);
            });

            const canvas = await html2canvas(element, {
                scale: 2,
                useCORS: true,
                allowTaint: true,
                backgroundColor: '#ffffff'
            });

            const A4_W = 210, A4_H = 297, MARGIN = 10;
            const elWidth = element.offsetWidth || 794;
            const ratio = canvas.width / elWidth;
            const mmPerPx = A4_W / elWidth;
            const totalH = canvas.height / ratio;

            const pdf = new jsPDF('p', 'mm', 'a4');
            let startY = 0;
            let firstPage = true;

            while (startY < totalH - 1) {
                const availMm = firstPage ? A4_H - MARGIN : A4_H - MARGIN * 2;
                const maxPx = Math.floor(availMm / mmPerPx);
                let endY = startY + maxPx;
                if (endY >= totalH) {
                    endY = totalH;
                } else {
                    const fit = boundaries.filter((b) => b > startY + 40 && b <= endY);
                    if (fit.length) endY = Math.max(...fit);
                }

                const sy = Math.round(startY * ratio);
                const sh = Math.min(Math.round((endY - startY) * ratio), canvas.height - sy);
                if (sh <= 0) break;

                const pageCanvas = document.createElement('canvas');
                pageCanvas.width = canvas.width;
                pageCanvas.height = sh;
                const ctx = pageCanvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
                ctx.drawImage(canvas, 0, sy, canvas.width, sh, 0, 0, canvas.width, sh);

                if (!firstPage) pdf.addPage();
                pdf.addImage(
                    pageCanvas.toDataURL('image/png'), 'PNG',
                    0, firstPage ? 0 : MARGIN,
                    A4_W, (sh / ratio) * mmPerPx
                );
                firstPage = false;
                startY = endY;
            }

            const moldName = molds.find(m => m.id === repairForm.moldId)?.name || '금형';
            const dateStr = repairForm.date.replace(/-/g, '');
            pdf.save(`금형수리의뢰서_${moldName}_${dateStr}.pdf`);
        } catch (err) {
            console.error('PDF 생성 오류:', err);
            alert('PDF 생성에 실패했습니다.');
        } finally {
            setIsGeneratingPdf(false);
        }
    };

    const handleSave = async () => {
        if (!newItem.product) return alert('제품명을 선택하세요.');
        if (newItem.checkItem.length === 0) return alert('검사 항목을 하나 이상 선택하세요.');
        if (newItem.result === 'NG' && !newItem.ngType) return alert('NG 판정 시 불량유형은 필수입니다.');

        setIsUploading(true);

        // 여러 이미지 업로드
        let imageUrls = [];
        for (const file of newItem.files) {
            const url = await uploadImage(file);
            if (url) imageUrls.push(url);
        }

        const dateStr = newItem.date.replace(/-/g, '').slice(2);
        const rand = Math.floor(1000 + Math.random() * 9000);
        const newCode = `QC-${dateStr}-${rand}`;

        const itemToAdd = {
            qc_code: newCode,
            date: newItem.date,
            product: newItem.product,
            check_item: newItem.checkItem.join(', '),
            result: newItem.result,
            ng_type: newItem.result === 'OK' ? '-' : newItem.ngType,
            action: newItem.result === 'OK' ? '-' : newItem.action,
            image_url: imageUrls.length > 0 ? JSON.stringify(imageUrls) : null
        };

        await addInspection(itemToAdd);

        const managers = employees.filter(emp => emp.position === '관리자' || emp.position === '대표');
        for (const manager of managers) {
            const notifTitle = newItem.result === 'NG' ? '⚠️ 품질 불량 발생' : '품질 검사 완료';
            const notifMessage = newItem.result === 'NG'
                ? `${newItem.product} - ${newItem.checkItem}: ${newItem.ngType || 'NG'}`
                : `${newItem.product} - ${newItem.checkItem}: OK`;
            await addNotification(manager.id, notifTitle, notifMessage, 'quality', null);
        }

        setIsUploading(false);
        setIsModalOpen(false);
        setNewItem({
            date: newItem.date,
            product: newItem.product,
            checkItem: [],
            result: 'OK',
            ngType: '',
            action: '',
            files: []
        });
    };

    const selectedMold = molds.find(m => m.id === repairForm.moldId);
    const selectedSupplier = suppliers.find(s => s.id === repairForm.supplierId);
    const repairCode = `MR-${repairForm.date.replace(/-/g, '').slice(2)}-${Math.floor(1000 + Math.random() * 9000)}`;

    // 수리 의뢰서의 이미지들
    const repairImages = repairForm.inspectionData ? parseImageUrls(repairForm.inspectionData.image_url) : [];

    // ---- 내경 치수 도식 ----
    const dim = repairForm.dim || emptyDim();
    const setDim = (patch) => setRepairForm((f) => ({ ...f, dim: { ...f.dim, ...patch } }));
    const setDimRow = (k, patch) =>
        setRepairForm((f) => ({ ...f, dim: { ...f.dim, rows: { ...f.dim.rows, [k]: { ...f.dim.rows[k], ...patch } } } }));
    const dimImage = repairImages[dim.imgIndex] || repairImages[0] || null;
    const dimAxesSimple = AXIS_LETTERS.map((k) => ({
        key: k,
        base: dim.rows[k]?.base,
        actual: dim.rows[k]?.actual,
        tol: dim.tol,
    }));
    // ---- 캐비티별 측정 ----
    const cvCount = Math.max(1, parseInt(dim.cavityCount, 10) || 1);
    const cvRows = (dim.cavityRows || []).slice(0, cvCount);
    const setCavityCount = (v) => {
        const n = Math.max(1, Math.min(64, parseInt(v, 10) || 1));
        setDim({ cavityCount: String(n), cavityRows: makeCavityRows(n, dim.cavityRows || []) });
    };
    const setCavityVal = (i, k, v) =>
        setRepairForm((f) => {
            const rows = makeCavityRows(cvCount, f.dim.cavityRows || []);
            rows[i] = { ...rows[i], [k]: v };
            return { ...f, dim: { ...f.dim, cavityRows: rows } };
        });
    const colVals = (k) =>
        cvRows.map((r) => r?.[k]).filter((v) => v !== '' && v != null).map(Number).filter((v) => !isNaN(v));
    const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    // 기준: 직접 입력한 값, 없으면 게이트측 평균 (도면치수를 모를 때 쓰는 방식)
    const refBase = dim.baseAll !== '' && dim.baseAll != null && !isNaN(Number(dim.baseAll))
        ? Number(dim.baseAll)
        : avg(colVals(dim.gate));
    const cvDev = (i, k) => {
        const v = cvRows[i]?.[k];
        if (v === '' || v == null || refBase == null || isNaN(Number(v))) return null;
        return Number(v) - refBase;
    };
    const cvOver = (i, k) => {
        const d2 = cvDev(i, k);
        return d2 != null && Math.abs(d2) > (Number(dim.tol) || 0) + 1e-9;
    };
    const worstCv = (() => {
        let bi = 0, bv = -1;
        cvRows.forEach((_, i) => {
            const m = Math.max(...AXIS_LETTERS.map((k) => Math.abs(cvDev(i, k) ?? 0)));
            if (m > bv) { bv = m; bi = i; }
        });
        return bi;
    })();
    const figureVal = (k) => {
        if (dim.figureCv === 'avg') { const v = avg(colVals(k)); return v == null ? '' : v.toFixed(2); }
        const i = dim.figureCv === 'max' ? worstCv : parseInt(dim.figureCv, 10) || 0;
        return cvRows[i]?.[k] ?? '';
    };

    const cavityNote = dim.allCavity
        ? `전 ${dim.cavityCount ? dim.cavityCount + ' ' : ''}C/V 동일 경향입니다.`
        : '';

    // 캐비티별 모드의 소견 자동 작성
    const buildCavityFinding = () => {
        const filled = cvRows.some((_, i) => AXIS_LETTERS.some((k) => cvDev(i, k) != null));
        if (!filled || refBase == null) return '';
        const badAxes = AXIS_LETTERS.filter((k) => cvRows.some((_, i) => cvOver(i, k)));
        const badCvs = cvRows.map((_, i) => i).filter((i) => AXIS_LETTERS.some((k) => cvOver(i, k)));
        if (badAxes.length === 0) return `전 ${cvCount} C/V 측정값 모두 공차 내입니다.`;
        const devs = [];
        cvRows.forEach((_, i) => badAxes.forEach((k) => { if (cvOver(i, k)) devs.push(cvDev(i, k)); }));
        const lo = Math.min(...devs), hi = Math.max(...devs);
        const range = Math.abs(hi - lo) < 0.005 ? devText(hi) : `${devText(lo)} ~ ${devText(hi)}`;
        const gateOk = !cvRows.some((_, i) => cvOver(i, dim.gate));
        const where = badCvs.length === cvCount
            ? `전 ${cvCount} C/V`
            : `${cvCount} C/V 중 ${badCvs.length}개 (C/V ${badCvs.map((i) => i + 1).join(', ')})`;
        let t = '';
        if (gateOk) {
            t += `게이트측(${dim.gate}) 내경은 전 C/V 모두 기준 범위 내이나, `;
            t += `${badAxes.join('·')} 방향은 ${where}에서 기준 대비 ${range}mm 확대되었습니다. `;
        } else {
            t += `${badAxes.join('·')} 방향 내경이 ${where}에서 기준 대비 ${range}mm 벗어났습니다. `;
        }
        t += badCvs.length === cvCount
            ? '특정 캐비티가 아니라 전 C/V에서 동일하게 나타나므로, 캐비티 내경부 치수 문제로 판단됩니다.'
            : '해당 캐비티 내경부 치수 점검이 필요합니다.';
        return t;
    };

    const dimAxes = dim.perCavity
        ? AXIS_LETTERS.map((k) => ({ key: k, base: refBase, actual: figureVal(k), tol: dim.tol }))
        : dimAxesSimple;
    const autoFinding = dim.perCavity ? buildCavityFinding() : buildFinding(dimAxesSimple, dim.gate, cavityNote);
    const finding = dim.finding?.trim() ? dim.finding : autoFinding;
    // 도식에 쓴 사진은 아래 '불량 사진'에서 빼서 같은 장이 두 번 실리지 않게 한다
    const extraImages = dim.enabled && dimImage ? repairImages.filter((_, i) => i !== dim.imgIndex) : repairImages;

    return (
        <div className="page-container">
            <div className="page-header-row">
                <div>
                    <h2 className="page-subtitle">품질 관리</h2>
                    <p className="page-description">
                        {activeTab === 'defect'
                            ? '제품 스펙 검사 결과 및 불량 사진을 등록합니다.'
                            : '작업중 제품 중량을 오전 10시 / 오후 2시 측정하고 스펙 대비 이상 여부를 점검합니다.'}
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    {activeTab === 'defect' ? (
                        <>
                            <ExcelToolbar
                                data={inspections || []}
                                columns={[
                                    { key: 'date', label: '검사일' },
                                    { key: 'product_id', label: '제품ID' },
                                    { key: 'result', label: '결과' },
                                    { key: 'defect_count', label: '불량수', format: (v) => parseFloat(v || 0) },
                                    { key: 'sample_size', label: '검사수량', format: (v) => parseFloat(v || 0) },
                                    { key: 'inspector', label: '검사자' },
                                    { key: 'notes', label: '비고' }
                                ]}
                                fileName="품질검사내역"
                            />
                            <button className="btn-primary" onClick={() => setIsModalOpen(true)}>
                                <ClipboardCheck size={18} /> 검사 결과 등록
                            </button>
                        </>
                    ) : (
                        <>
                            <button className="btn-secondary" onClick={openSpecModal}>
                                <Settings size={16} /> 스펙 설정
                            </button>
                            <button className="btn-primary" onClick={() => { setWeightForm(f => ({ ...f, inspector: f.inspector || (user?.name || '') })); setIsWeightModalOpen(true); }}>
                                <Scale size={18} /> 중량 측정 등록
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* 탭 전환 */}
            <div className="qa-tabs">
                <button className={`qa-tab ${activeTab === 'defect' ? 'active' : ''}`} onClick={() => setActiveTab('defect')}>
                    <ClipboardCheck size={16} /> 불량 검사
                </button>
                <button className={`qa-tab ${activeTab === 'weight' ? 'active' : ''}`} onClick={() => setActiveTab('weight')}>
                    <Scale size={16} /> 중량 점검
                </button>
            </div>

            {activeTab === 'defect' && (<>
            {/* 날짜 필터 */}
            <div className="quality-filter-section">
                <div className="filter-row">
                    <div className="filter-dates">
                        <Calendar size={16} color="var(--text-muted)" />
                        <input type="date" className="form-input filter-date-input" value={filterStartDate} onChange={e => setFilterStartDate(e.target.value)} />
                        <span className="filter-separator">~</span>
                        <input type="date" className="form-input filter-date-input" value={filterEndDate} onChange={e => setFilterEndDate(e.target.value)} />
                    </div>
                    <div className="filter-buttons">
                        <button className={`filter-chip ${filterResult === '전체' ? 'active' : ''}`} onClick={() => setFilterResult('전체')}>전체</button>
                        <button className={`filter-chip ok ${filterResult === 'OK' ? 'active' : ''}`} onClick={() => setFilterResult('OK')}>OK</button>
                        <button className={`filter-chip ng ${filterResult === 'NG' ? 'active' : ''}`} onClick={() => setFilterResult('NG')}>NG</button>
                    </div>
                </div>
                <div className="quality-stats-row">
                    <div className="quality-stat">
                        <span className="quality-stat-label">총 검사</span>
                        <span className="quality-stat-value">{stats.total}건</span>
                    </div>
                    <div className="quality-stat ok">
                        <span className="quality-stat-label">합격 (OK)</span>
                        <span className="quality-stat-value">{stats.ok}건</span>
                    </div>
                    <div className="quality-stat ng">
                        <span className="quality-stat-label">불량 (NG)</span>
                        <span className="quality-stat-value">{stats.ng}건</span>
                    </div>
                    <div className={`quality-stat rate ${stats.ng > 0 ? 'danger' : 'safe'}`}>
                        <span className="quality-stat-label">불량률</span>
                        <span className="quality-stat-value">{stats.rate}%</span>
                    </div>
                </div>
            </div>

            {/* 품질 시각 블록 — OK/NG 도넛 · 일별 불량률 추이 · 불량유형 파레토 */}
            {stats.total > 0 && (
                <div className="qa-viz">
                    <div className="qa-card">
                        <div className="qa-card-title">합격 / 불량</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                            <DonutKpi size={108}
                                segments={[{ value: stats.ok, color: 'var(--success)' }, { value: stats.ng, color: 'var(--danger)' }]}
                                centerValue={`${stats.rate}%`} centerLabel="불량률" />
                            <div style={{ fontSize: '0.85rem', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <span><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'var(--primary)', marginRight: 5 }} />합격 <b>{stats.ok}</b></span>
                                <span><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'var(--accent-deep)', marginRight: 5 }} />불량 <b>{stats.ng}</b></span>
                                <span style={{ color: 'var(--text-muted)' }}>총 {stats.total}건</span>
                            </div>
                        </div>
                    </div>

                    <div className="qa-card">
                        <div className="qa-card-title">일별 불량률 추이 (%)</div>
                        {trendData.length > 0 ? (
                            <ResponsiveContainer width="100%" height={160}>
                                <LineChart data={trendData} margin={{ top: 5, right: 12, left: -20, bottom: 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                                    <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                                    <YAxis tick={{ fontSize: 11 }} />
                                    <Tooltip formatter={(v) => `${v}%`} />
                                    <Line type="monotone" dataKey="불량률" stroke="var(--accent-deep)" strokeWidth={2} dot={{ r: 3 }} />
                                </LineChart>
                            </ResponsiveContainer>
                        ) : <div className="qa-empty">기간 내 데이터 없음</div>}
                    </div>

                    <div className="qa-card">
                        <div className="qa-card-title">불량유형 TOP (파레토)</div>
                        {ngPareto.length > 0
                            ? <MiniBar items={ngPareto} unit="건" barColor="var(--accent-deep)" />
                            : <div className="qa-empty">불량 없음 ✓</div>}
                    </div>
                </div>
            )}

            <style>{`
                .qa-viz { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr)); gap: 1rem; margin-bottom: 1rem; }
                .qa-card { background: var(--bg-card, #fff); border: 1px solid var(--border); border-radius: 12px; padding: 1rem 1.25rem; box-shadow: var(--shadow-sm); min-width: 0; }
                .qa-card-title { font-size: 0.85rem; font-weight: 800; color: var(--text-main); margin-bottom: 0.75rem; }
                .qa-empty { color: var(--text-muted); font-size: 0.85rem; padding: 1.5rem 0; text-align: center; }
            `}</style>

            <Table columns={columns} data={filteredInspections} pageSize={50} />
            </>)}

            {activeTab === 'weight' && (
                <WeightSection
                    wcStartDate={wcStartDate} setWcStartDate={setWcStartDate}
                    wcEndDate={wcEndDate} setWcEndDate={setWcEndDate}
                    weightStats={weightStats}
                    weightDailyRows={weightDailyRows}
                    slotLabel={slotLabel}
                    productsWithSpec={productsWithSpec}
                    getProductSpec={getProductSpec}
                    onEdit={openWeightEdit}
                    onDelete={handleWeightDelete}
                />
            )}

            {/* 이미지 뷰어 모달 */}
            <Modal title="첨부 사진" isOpen={isViewerOpen} onClose={() => setIsViewerOpen(false)}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: '0.75rem' }}>
                    {viewerImages.map((url, i) => (
                        <a key={i} href={url} target="_blank" rel="noreferrer" style={{ display: 'block' }}>
                            <img src={url} alt={`사진 ${i + 1}`} style={{ width: '100%', borderRadius: '8px', border: '1px solid var(--border)' }} />
                        </a>
                    ))}
                </div>
            </Modal>

            {/* 검사 등록 모달 */}
            <Modal title="일일 품질 검사 등록" isOpen={isModalOpen} onClose={() => setIsModalOpen(false)}>
                <div className="form-group">
                    <label className="form-label">검사 일자</label>
                    <input type="date" className="form-input" value={newItem.date} onChange={(e) => setNewItem({ ...newItem, date: e.target.value })} />
                </div>
                <div className="form-group">
                    <label className="form-label">제품명 (진행중 작업만 표시)</label>
                    <select className="form-input" value={newItem.product} onChange={(e) => setNewItem({ ...newItem, product: e.target.value })}>
                        <option value="">제품을 선택하세요</option>
                        {activeProducts.map(p => (
                            <option key={p.id} value={p.name}>{p.name}</option>
                        ))}
                    </select>
                </div>
                <div className="form-group">
                    <label className="form-label">검사 항목 (복수 선택 가능)</label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                        {['외관 검사', '치수 검사', '강도 테스트', '조립성 확인', '기능 검사'].map(item => {
                            const isChecked = newItem.checkItem.includes(item);
                            return (
                                <label key={item} onClick={() => {
                                    setNewItem(prev => ({
                                        ...prev,
                                        checkItem: isChecked
                                            ? prev.checkItem.filter(c => c !== item)
                                            : [...prev.checkItem, item]
                                    }));
                                }} style={{
                                    display: 'flex', alignItems: 'center', gap: '6px',
                                    padding: '0.45rem 0.9rem', borderRadius: '8px', cursor: 'pointer',
                                    background: isChecked ? 'linear-gradient(135deg, var(--primary), var(--primary))' : 'var(--bg-subtle)',
                                    color: isChecked ? 'white' : 'var(--text-muted)',
                                    fontWeight: isChecked ? 700 : 500, fontSize: '0.85rem',
                                    border: isChecked ? '2px solid var(--primary)' : '2px solid var(--border)',
                                    transition: 'all 0.15s'
                                }}>
                                    {isChecked ? <CheckCircle size={15} /> : <span style={{ width: 15, height: 15, border: '2px solid var(--border-strong)', borderRadius: '50%', display: 'inline-block' }} />}
                                    {item}
                                </label>
                            );
                        })}
                    </div>
                    {newItem.checkItem.length === 0 && (
                        <p style={{ fontSize: '0.75rem', color: 'var(--danger)', marginTop: '4px' }}>하나 이상 선택해주세요</p>
                    )}
                </div>
                <div className="form-group">
                    <label className="form-label">판정 결과</label>
                    <div style={{ display: 'flex', gap: '1rem' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                            <input type="radio" name="result" value="OK" checked={newItem.result === 'OK'} onChange={(e) => setNewItem({ ...newItem, result: e.target.value })} />
                            <span style={{ fontWeight: 600, color: 'var(--success)' }}>OK (합격)</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                            <input type="radio" name="result" value="NG" checked={newItem.result === 'NG'} onChange={(e) => setNewItem({ ...newItem, result: e.target.value })} />
                            <span style={{ fontWeight: 600, color: 'var(--danger)' }}>NG (불량)</span>
                        </label>
                    </div>
                </div>

                {/* 여러 장 사진 첨부 */}
                <div className="form-group">
                    <label className="form-label">현장 사진 첨부 (여러 장 가능)</label>
                    <input type="file" accept="image/*" multiple className="form-input" onChange={handleFilesChange} />
                    {newItem.files.length > 0 && (
                        <div style={{ marginTop: '0.5rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                            {newItem.files.map((file, i) => (
                                <div key={i} style={{ position: 'relative', width: '80px', height: '80px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border)' }}>
                                    <img src={URL.createObjectURL(file)} alt={`미리보기 ${i + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                    <button
                                        onClick={() => removeFile(i)}
                                        style={{
                                            position: 'absolute', top: '2px', right: '2px',
                                            background: 'rgba(239,68,68,0.9)', color: 'white',
                                            border: 'none', borderRadius: '50%',
                                            width: '20px', height: '20px',
                                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            cursor: 'pointer', padding: 0
                                        }}
                                    >
                                        <X size={12} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                    <p style={{ fontSize: '0.78rem', color: 'var(--text-subtle)', marginTop: '0.25rem' }}>
                        {newItem.files.length > 0 ? `${newItem.files.length}장 선택됨` : '여러 장의 사진을 한번에 또는 추가로 선택할 수 있습니다.'}
                    </p>
                </div>

                {newItem.result === 'NG' && (
                    <div className="ng-section" style={{ background: 'var(--danger-soft)', padding: '1rem', borderRadius: '8px', border: '1px solid var(--danger-soft)' }}>
                        <div className="form-group">
                            <label className="form-label" style={{ color: 'var(--danger)' }}>불량 유형 (NG Type)</label>
                            <input className="form-input" value={newItem.ngType} onChange={(e) => setNewItem({ ...newItem, ngType: e.target.value })} placeholder="예: 외관 찍힘, 길이 미달 (-0.2)" style={{ borderColor: 'var(--danger-soft)' }} />
                        </div>
                        <div className="form-group">
                            <label className="form-label" style={{ color: 'var(--danger)' }}>조치 및 조건 수정 내용</label>
                            <textarea className="form-input" rows="2" value={newItem.action} onChange={(e) => setNewItem({ ...newItem, action: e.target.value })} placeholder="조치 사항이 있으면 입력하세요." style={{ borderColor: 'var(--danger-soft)' }} />
                        </div>
                    </div>
                )}
                <div className="modal-actions">
                    <button className="btn-cancel" onClick={() => setIsModalOpen(false)}>취소</button>
                    <button className="btn-submit" onClick={handleSave} disabled={isUploading}>
                        {isUploading ? `업로드 중... (${newItem.files.length}장)` : '등록'}
                    </button>
                </div>
            </Modal>

            {/* 수정 모달 */}
            <Modal title="검사 결과 수정" isOpen={isEditModalOpen} onClose={() => { setIsEditModalOpen(false); setEditItem(null); }}>
                {editItem && (
                    <>
                        <div className="form-group">
                            <label className="form-label">검사 일자</label>
                            <input type="date" className="form-input" value={editItem.date} onChange={(e) => setEditItem({ ...editItem, date: e.target.value })} />
                        </div>
                        <div className="form-group">
                            <label className="form-label">제품명</label>
                            <select className="form-input" value={editItem.product} onChange={(e) => setEditItem({ ...editItem, product: e.target.value })}>
                                <option value="">제품을 선택하세요</option>
                                {products.map(p => (
                                    <option key={p.id} value={p.name}>{p.name}</option>
                                ))}
                            </select>
                        </div>
                        <div className="form-group">
                            <label className="form-label">검사 항목</label>
                            <input className="form-input" value={editItem.checkItem} onChange={(e) => setEditItem({ ...editItem, checkItem: e.target.value })} />
                        </div>
                        <div className="form-group">
                            <label className="form-label">판정 결과</label>
                            <div style={{ display: 'flex', gap: '1rem' }}>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                                    <input type="radio" name="editResult" value="OK" checked={editItem.result === 'OK'} onChange={(e) => setEditItem({ ...editItem, result: e.target.value })} />
                                    <span style={{ fontWeight: 600, color: 'var(--success)' }}>OK (합격)</span>
                                </label>
                                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                                    <input type="radio" name="editResult" value="NG" checked={editItem.result === 'NG'} onChange={(e) => setEditItem({ ...editItem, result: e.target.value })} />
                                    <span style={{ fontWeight: 600, color: 'var(--danger)' }}>NG (불량)</span>
                                </label>
                            </div>
                        </div>
                        {editItem.result === 'NG' && (
                            <div style={{ background: 'var(--danger-soft)', padding: '1rem', borderRadius: '8px', border: '1px solid var(--danger-soft)' }}>
                                <div className="form-group">
                                    <label className="form-label" style={{ color: 'var(--danger)' }}>불량 유형 (NG Type)</label>
                                    <input className="form-input" value={editItem.ngType} onChange={(e) => setEditItem({ ...editItem, ngType: e.target.value })} style={{ borderColor: 'var(--danger-soft)' }} />
                                </div>
                                <div className="form-group">
                                    <label className="form-label" style={{ color: 'var(--danger)' }}>조치 내용</label>
                                    <textarea className="form-input" rows="2" value={editItem.action} onChange={(e) => setEditItem({ ...editItem, action: e.target.value })} style={{ borderColor: 'var(--danger-soft)' }} />
                                </div>
                            </div>
                        )}
                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => { setIsEditModalOpen(false); setEditItem(null); }}>취소</button>
                            <button className="btn-submit" onClick={handleEditSave}>수정 저장</button>
                        </div>
                    </>
                )}
            </Modal>

            {/* 수리 의뢰서 모달 */}
            <Modal title="금형 수리 의뢰서 작성" isOpen={isRepairModalOpen} onClose={() => setIsRepairModalOpen(false)}>
                {!isPdfPreview ? (
                    <>
                        {repairForm.inspectionData && (
                            <div style={{ background: 'var(--danger-soft)', padding: '1rem', borderRadius: '8px', border: '1px solid var(--danger-soft)', marginBottom: '1rem' }}>
                                <h4 style={{ fontSize: '0.85rem', color: 'var(--danger)', marginBottom: '0.5rem', fontWeight: 700 }}>📋 불량 검사 정보</h4>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.85rem' }}>
                                    <div><span style={{ color: 'var(--text-subtle)' }}>검사코드:</span> <strong>{repairForm.inspectionData.qc_code}</strong></div>
                                    <div><span style={{ color: 'var(--text-subtle)' }}>검사일:</span> <strong>{repairForm.inspectionData.date}</strong></div>
                                    <div><span style={{ color: 'var(--text-subtle)' }}>제품명:</span> <strong>{repairForm.inspectionData.product}</strong></div>
                                    <div><span style={{ color: 'var(--text-subtle)' }}>불량유형:</span> <strong style={{ color: 'var(--danger)' }}>{repairForm.inspectionData.ng_type}</strong></div>
                                </div>
                                {repairImages.length > 0 && (
                                    <div style={{ marginTop: '0.75rem', display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                        {repairImages.map((url, i) => (
                                            <img key={i} src={url} alt={`불량 사진 ${i + 1}`} style={{ maxWidth: '120px', maxHeight: '100px', borderRadius: '6px', border: '1px solid var(--border)', objectFit: 'cover' }} />
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="form-group">
                            <label className="form-label">의뢰일자</label>
                            <input type="date" className="form-input" value={repairForm.date} onChange={(e) => setRepairForm({ ...repairForm, date: e.target.value })} />
                        </div>
                        <div className="form-group">
                            <label className="form-label">금형 선택</label>
                            <select className="form-input" value={repairForm.moldId} onChange={(e) => setRepairForm({ ...repairForm, moldId: e.target.value })}>
                                <option value="">금형을 선택하세요</option>
                                {molds.map(m => (
                                    <option key={m.id} value={m.id}>{m.name}</option>
                                ))}
                            </select>
                        </div>
                        <div className="form-group">
                            <label className="form-label">수리업체 (거래처)</label>
                            <select className="form-input" value={repairForm.supplierId} onChange={(e) => setRepairForm({ ...repairForm, supplierId: e.target.value })}>
                                <option value="">수리업체를 선택하세요</option>
                                {suppliers.map(s => (
                                    <option key={s.id} value={s.id}>{s.name}</option>
                                ))}
                            </select>
                        </div>
                        <div className="form-group">
                            <label className="form-label">긴급도</label>
                            <div style={{ display: 'flex', gap: '0.75rem' }}>
                                {['일반', '긴급', '초긴급'].map(level => (
                                    <label key={level} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer' }}>
                                        <input type="radio" name="urgency" value={level} checked={repairForm.urgency === level} onChange={(e) => setRepairForm({ ...repairForm, urgency: e.target.value })} />
                                        <span style={{ fontWeight: 600, color: level === '초긴급' ? 'var(--accent-deep)' : level === '긴급' ? 'var(--accent-deep)' : 'var(--primary)' }}>{level}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                        {/* 내경 치수 측정 도식 (치수 NG 건에서 고객사 설명용) */}
                        <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '0.9rem', marginBottom: '1rem' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontWeight: 700 }}>
                                <input type="checkbox" checked={dim.enabled} onChange={(e) => setDim({ enabled: e.target.checked })} />
                                내경 치수 측정 도식 첨부 (X / Y / Z)
                            </label>
                            {dim.enabled && (
                                <div style={{ marginTop: '0.85rem', display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
                                    <div style={{ flex: '0 0 auto' }}>
                                        {dimImage ? (
                                            <>
                                                <DimensionOverlay
                                                    imageUrl={dimImage} width={300} aspect={dim.aspect}
                                                    cxF={dim.cxF} cyF={dim.cyF} rF={dim.rF} rot={dim.rot}
                                                    axes={dimAxes} gateKey={dim.gate}
                                                    interactive onChange={setDim}
                                                    onImgLoad={(a) => { if (Math.abs(a - dim.aspect) > 0.001) setDim({ aspect: a }); }}
                                                />
                                                <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '6px 0 0' }}>
                                                    사진을 클릭·드래그하면 원 중심이 따라옵니다 · 마우스 휠로 크기 조절
                                                </p>
                                            </>
                                        ) : (
                                            <div style={{ width: 300, padding: '1rem', fontSize: '0.8rem', color: 'var(--danger)', border: '1px dashed var(--border)', borderRadius: 6 }}>
                                                이 검사에 등록된 사진이 없습니다. 사진 없이 치수표만 출력됩니다.
                                            </div>
                                        )}
                                        {repairImages.length > 1 && (
                                            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                                                {repairImages.map((u, i) => (
                                                    <img key={i} src={u} alt={`사진 ${i + 1}`} onClick={() => setDim({ imgIndex: i })}
                                                        style={{ width: 52, height: 42, objectFit: 'cover', borderRadius: 4, cursor: 'pointer', border: dim.imgIndex === i ? '2px solid var(--primary)' : '1px solid var(--border)' }} />
                                                ))}
                                            </div>
                                        )}
                                        {dimImage && [['중심 ←→', 'cxF', 0, 1, 0.005], ['중심 ↑↓', 'cyF', 0, 1, 0.005], ['지름', 'rF', 0.1, 1.2, 0.005], ['회전', 'rot', 0, 180, 1]].map(([lb, k, mn, mx, st]) => (
                                            <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.75rem', marginTop: 4 }}>
                                                <span style={{ width: 52, color: 'var(--text-muted)' }}>{lb}</span>
                                                <input type="range" min={mn} max={mx} step={st} value={dim[k]} onChange={(e) => setDim({ [k]: Number(e.target.value) })} style={{ flex: 1 }} />
                                                <span style={{ width: 38, textAlign: 'right', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                                                    {k === 'rot' ? `${dim[k]}°` : Number(dim[k]).toFixed(3)}
                                                </span>
                                            </div>
                                        ))}
                                    </div>

                                    <div style={{ flex: 1, minWidth: 270 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, fontSize: '0.8rem' }}>
                                            <span style={{ color: 'var(--text-muted)' }}>공차 ±</span>
                                            <input className="form-input" type="number" step="0.01" value={dim.tol}
                                                onChange={(e) => setDim({ tol: e.target.value })} style={{ width: 80 }} />
                                            <span style={{ color: 'var(--text-muted)' }}>mm</span>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: 5, marginLeft: 'auto', cursor: 'pointer' }}>
                                                <input type="checkbox" checked={dim.perCavity} onChange={(e) => setDim({ perCavity: e.target.checked })} />
                                                캐비티별 측정
                                            </label>
                                        </div>
                                        {!dim.perCavity && (
                                        <div style={{ display: 'grid', gridTemplateColumns: '28px 1fr 1fr 64px 48px', gap: 6, alignItems: 'center', fontSize: '0.75rem' }}>
                                            <span />
                                            <span style={{ color: 'var(--text-muted)' }}>기준 Ø</span>
                                            <span style={{ color: 'var(--text-muted)' }}>실측 Ø</span>
                                            <span style={{ color: 'var(--text-muted)' }}>편차</span>
                                            <span style={{ color: 'var(--text-muted)' }}>게이트</span>
                                            {AXIS_LETTERS.map((k) => {
                                                const c = calcAxis({ ...dim.rows[k], tol: dim.tol });
                                                return (
                                                    <React.Fragment key={k}>
                                                        <b>{k}</b>
                                                        <input className="form-input" type="number" step="0.01" value={dim.rows[k].base}
                                                            onChange={(e) => setDimRow(k, { base: e.target.value })} placeholder="-" />
                                                        <input className="form-input" type="number" step="0.01" value={dim.rows[k].actual}
                                                            onChange={(e) => setDimRow(k, { actual: e.target.value })} placeholder="-" />
                                                        <span style={{ fontWeight: 700, color: c.dev == null ? 'var(--text-muted)' : c.over ? 'var(--accent-deep)' : 'var(--primary)' }}>{devText(c.dev)}</span>
                                                        <input type="radio" name="gateAxis" checked={dim.gate === k} onChange={() => setDim({ gate: k })} />
                                                    </React.Fragment>
                                                );
                                            })}
                                        </div>
                                        )}
                                        {!dim.perCavity && (
                                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 10, fontSize: '0.8rem', cursor: 'pointer' }}>
                                            <input type="checkbox" checked={dim.allCavity} onChange={(e) => setDim({ allCavity: e.target.checked })} />
                                            전 캐비티 동일
                                            <input className="form-input" type="number" value={dim.cavityCount}
                                                onChange={(e) => setDim({ cavityCount: e.target.value })} placeholder="C/V 수" style={{ width: 80, marginLeft: 4 }} />
                                        </label>
                                        )}

                                        {dim.perCavity && (
                                            <div style={{ fontSize: '0.75rem' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                                                    <span style={{ color: 'var(--text-muted)' }}>캐비티 수</span>
                                                    <input className="form-input" type="number" min="1" max="64" value={dim.cavityCount}
                                                        onChange={(e) => setCavityCount(e.target.value)} style={{ width: 70 }} />
                                                    <span style={{ color: 'var(--text-muted)' }}>기준 Ø</span>
                                                    <input className="form-input" type="number" step="0.01" value={dim.baseAll}
                                                        onChange={(e) => setDim({ baseAll: e.target.value })} placeholder="자동" style={{ width: 90 }} />
                                                </div>
                                                <p style={{ color: 'var(--text-muted)', margin: '0 0 8px' }}>
                                                    제품관리의 캐비티 수를 불러왔습니다. 기준 Ø를 비우면 게이트측({dim.gate}) 평균
                                                    {refBase != null ? ` (Ø${refBase.toFixed(2)})` : ''}을 기준으로 비교합니다.
                                                </p>
                                                <div style={{ display: 'grid', gridTemplateColumns: '52px repeat(3, 1fr)', gap: 5, alignItems: 'center' }}>
                                                    <span />
                                                    {AXIS_LETTERS.map((k) => (
                                                        <label key={k} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, cursor: 'pointer', color: 'var(--text-muted)' }}>
                                                            <input type="radio" name="gateAxis" checked={dim.gate === k} onChange={() => setDim({ gate: k })} />
                                                            <b style={{ color: 'var(--text-main, inherit)' }}>{k}</b>
                                                            {dim.gate === k ? ' (게이트)' : ''}
                                                        </label>
                                                    ))}
                                                    {cvRows.map((r, i) => (
                                                        <React.Fragment key={i}>
                                                            <b>C/V {i + 1}</b>
                                                            {AXIS_LETTERS.map((k) => {
                                                                const dv = cvDev(i, k);
                                                                return (
                                                                    <div key={k}>
                                                                        <input className="form-input" type="number" step="0.01" value={r?.[k] ?? ''}
                                                                            onChange={(e) => setCavityVal(i, k, e.target.value)} placeholder="-"
                                                                            style={{ borderColor: cvOver(i, k) ? 'var(--accent-deep)' : undefined }} />
                                                                        <div style={{ textAlign: 'center', fontSize: '0.68rem', fontWeight: 700, minHeight: 14, color: dv == null ? 'transparent' : cvOver(i, k) ? 'var(--accent-deep)' : 'var(--primary)' }}>
                                                                            {devText(dv)}
                                                                        </div>
                                                                    </div>
                                                                );
                                                            })}
                                                        </React.Fragment>
                                                    ))}
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                                                    <span style={{ color: 'var(--text-muted)' }}>도식에 표시</span>
                                                    <select className="form-input" value={dim.figureCv} onChange={(e) => setDim({ figureCv: e.target.value })} style={{ width: 150 }}>
                                                        <option value="avg">전 C/V 평균</option>
                                                        <option value="max">편차 최대 C/V</option>
                                                        {cvRows.map((_, i) => <option key={i} value={String(i)}>C/V {i + 1}</option>)}
                                                    </select>
                                                </div>
                                            </div>
                                        )}
                                        <div className="form-group" style={{ marginTop: 10, marginBottom: 0 }}>
                                            <label className="form-label" style={{ fontSize: '0.78rem' }}>소견 (비우면 자동 작성)</label>
                                            <textarea className="form-input" rows="3" value={dim.finding}
                                                onChange={(e) => setDim({ finding: e.target.value })} placeholder={autoFinding || '측정값을 입력하면 자동으로 작성됩니다.'} />
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="form-group">
                            <label className="form-label">수리 요청 내용</label>
                            <textarea className="form-input" rows="4" value={repairForm.repairContent} onChange={(e) => setRepairForm({ ...repairForm, repairContent: e.target.value })} placeholder="수리가 필요한 부분과 요청사항을 상세히 기입해주세요.&#10;&#10;예시:&#10;- 캐비티 #3 파팅라인 부위 찍힘 발생&#10;- 게이트 주변 가스 빼기 불량&#10;- 코어핀 마모로 인한 치수 미달" />
                        </div>
                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => setIsRepairModalOpen(false)}>취소</button>
                            <button
                                className="btn-submit"
                                onClick={generatePdf}
                                disabled={!repairForm.moldId || !repairForm.repairContent || isGeneratingPdf}
                                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}
                            >
                                <Download size={16} />
                                {isGeneratingPdf ? 'PDF 생성 중...' : 'PDF 저장'}
                            </button>
                        </div>
                    </>
                ) : (
                    <div style={{ textAlign: 'center', padding: '1rem' }}>
                        <p style={{ color: 'var(--text-muted)', marginBottom: '1rem' }}>PDF가 생성되어 다운로드됩니다...</p>
                        <button className="btn-cancel" onClick={() => { setIsPdfPreview(false); setIsRepairModalOpen(false); }}>닫기</button>
                    </div>
                )}
            </Modal>

            {/* PDF 렌더링 영역 (화면 밖) */}
            <div style={{ position: 'fixed', left: '-9999px', top: 0 }}>
                <div ref={pdfRef} style={{
                    width: '794px',
                    boxSizing: 'border-box',
                    padding: '38px',
                    background: '#ffffff',
                    fontFamily: "'Noto Sans KR', 'Malgun Gothic', sans-serif",
                    color: '#1a1a1a'
                }}>
                    {/* PDF 헤더 */}
                    <div data-ws-block style={{ textAlign: 'center', marginBottom: '30px' }}>
                        <h1 style={{ fontSize: '28px', fontWeight: 800, letterSpacing: '8px', marginBottom: '8px', color: 'var(--text-main)' }}>금 형 수 리 의 뢰 서</h1>
                        <div style={{ width: '60px', height: '3px', background: 'var(--primary)', margin: '0 auto' }}></div>
                    </div>

                    {/* 기본 정보 */}
                    <table data-ws-block style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', fontSize: '13px' }}>
                        <tbody>
                            <tr>
                                <td style={{ ...cellStyle, ...headerCellStyle, width: '15%' }}>의뢰번호</td>
                                <td style={{ ...cellStyle, width: '35%' }}>{repairCode}</td>
                                <td style={{ ...cellStyle, ...headerCellStyle, width: '15%' }}>의뢰일자</td>
                                <td style={{ ...cellStyle, width: '35%' }}>{repairForm.date}</td>
                            </tr>
                            <tr>
                                <td style={{ ...cellStyle, ...headerCellStyle }}>요청자</td>
                                <td style={cellStyle}>{user?.name || '미지정'}</td>
                                <td style={{ ...cellStyle, ...headerCellStyle }}>긴급도</td>
                                <td style={cellStyle}>
                                    <span style={{
                                        padding: '2px 12px', borderRadius: '4px', fontSize: '12px', fontWeight: 700,
                                        background: repairForm.urgency === '초긴급' ? 'var(--danger-soft)' : repairForm.urgency === '긴급' ? 'var(--danger-soft)' : 'var(--primary-soft)',
                                        color: repairForm.urgency === '초긴급' ? 'var(--accent-deep)' : repairForm.urgency === '긴급' ? 'var(--accent-deep)' : 'var(--primary)',
                                        border: `1px solid ${repairForm.urgency === '초긴급' ? 'var(--danger-soft)' : repairForm.urgency === '긴급' ? 'var(--accent-deep)' : 'var(--primary-soft)'}`
                                    }}>{repairForm.urgency}</span>
                                </td>
                            </tr>
                        </tbody>
                    </table>

                    {/* 금형/제품 정보 */}
                    <h3 style={sectionTitleStyle}>금형 및 제품 정보</h3>
                    <table data-ws-block style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', fontSize: '13px' }}>
                        <tbody>
                            <tr>
                                <td style={{ ...cellStyle, ...headerCellStyle, width: '15%' }}>금형명</td>
                                <td style={{ ...cellStyle, width: '35%' }}>{selectedMold?.name || '-'}</td>
                                <td style={{ ...cellStyle, ...headerCellStyle, width: '15%' }}>제품명</td>
                                <td style={{ ...cellStyle, width: '35%' }}>{repairForm.inspectionData?.product || '-'}</td>
                            </tr>
                            <tr>
                                <td style={{ ...cellStyle, ...headerCellStyle }}>검사코드</td>
                                <td style={cellStyle}>{repairForm.inspectionData?.qc_code || '-'}</td>
                                <td style={{ ...cellStyle, ...headerCellStyle }}>불량유형</td>
                                <td style={{ ...cellStyle, color: 'var(--danger)', fontWeight: 600 }}>{repairForm.inspectionData?.ng_type || '-'}</td>
                            </tr>
                        </tbody>
                    </table>

                    {/* 내경 치수 측정 결과 */}
                    {dim.enabled && (
                        <>
                            <h3 style={sectionTitleStyle}>내경 치수 측정 결과 (X / Y / Z)</h3>
                            <div style={{ marginBottom: '20px' }}>
                                {dimImage && (
                                    <div data-ws-block style={{ display: 'flex', justifyContent: 'center', marginBottom: '12px' }}>
                                        <DimensionOverlay
                                            imageUrl={dimImage} width={460} maxHeight={430} aspect={dim.aspect}
                                            cxF={dim.cxF} cyF={dim.cyF} rF={dim.rF} rot={dim.rot}
                                            axes={dimAxes} gateKey={dim.gate}
                                        />
                                    </div>
                                )}
                                <div data-ws-block>
                                    {dim.perCavity && (
                                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                                            <thead>
                                                <tr>
                                                    <th style={{ ...cellStyle, ...headerCellStyle, width: '16%' }}>캐비티</th>
                                                    {AXIS_LETTERS.map((k) => (
                                                        <th key={k} style={{ ...cellStyle, ...headerCellStyle }}>
                                                            {k}{dim.gate === k ? ' (게이트측)' : ''}
                                                        </th>
                                                    ))}
                                                    <th style={{ ...cellStyle, ...headerCellStyle, width: '14%' }}>판정</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {cvRows.map((r, i) => {
                                                    const ng = AXIS_LETTERS.some((k) => cvOver(i, k));
                                                    const any = AXIS_LETTERS.some((k) => cvDev(i, k) != null);
                                                    return (
                                                        <tr key={i}>
                                                            <td style={{ ...cellStyle, fontWeight: 700 }}>C/V {i + 1}</td>
                                                            {AXIS_LETTERS.map((k) => {
                                                                const v = r?.[k];
                                                                const dv = cvDev(i, k);
                                                                const over = cvOver(i, k);
                                                                return (
                                                                    <td key={k} style={{ ...cellStyle, color: dv == null ? 'var(--text-muted)' : over ? 'var(--accent-deep)' : 'var(--primary)', fontWeight: over ? 700 : 400 }}>
                                                                        {v === '' || v == null ? '-' : `Ø${Number(v).toFixed(2)}`}
                                                                        {dv != null && <span style={{ marginLeft: 6, fontSize: '11px' }}>({devText(dv)})</span>}
                                                                    </td>
                                                                );
                                                            })}
                                                            <td style={{ ...cellStyle, fontWeight: 700, color: !any ? 'var(--text-muted)' : ng ? 'var(--accent-deep)' : 'var(--primary)' }}>
                                                                {!any ? '-' : ng ? 'NG' : 'OK'}
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    )}
                                    {!dim.perCavity && (
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                                        <thead>
                                            <tr>
                                                <th style={{ ...cellStyle, ...headerCellStyle }}>측정방향</th>
                                                <th style={{ ...cellStyle, ...headerCellStyle }}>기준</th>
                                                <th style={{ ...cellStyle, ...headerCellStyle }}>실측</th>
                                                <th style={{ ...cellStyle, ...headerCellStyle }}>편차</th>
                                                <th style={{ ...cellStyle, ...headerCellStyle }}>판정</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {AXIS_LETTERS.map((k) => {
                                                const c = calcAxis({ ...dim.rows[k], tol: dim.tol });
                                                const col = c.dev == null ? 'var(--text-muted)' : c.over ? 'var(--accent-deep)' : 'var(--primary)';
                                                return (
                                                    <tr key={k}>
                                                        <td style={{ ...cellStyle, fontWeight: 700 }}>
                                                            {k}{dim.gate === k ? ' (게이트측)' : ''}
                                                        </td>
                                                        <td style={cellStyle}>{c.base != null ? `Ø${c.base.toFixed(2)}` : '-'}</td>
                                                        <td style={cellStyle}>{c.actual != null ? `Ø${c.actual.toFixed(2)}` : '-'}</td>
                                                        <td style={{ ...cellStyle, color: col, fontWeight: 700 }}>{devText(c.dev)}</td>
                                                        <td style={{ ...cellStyle, color: col, fontWeight: 700 }}>
                                                            {c.dev == null ? '-' : c.over ? 'NG' : 'OK'}
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                    )}
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '6px' }}>
                                        ※ 단위 mm · 공차 ±{dim.tol} mm · 괄호 안은 기준 대비 편차
                                        {dim.perCavity && refBase != null && (
                                            <> · 기준 Ø{refBase.toFixed(2)}{dim.baseAll === '' || dim.baseAll == null ? ` (게이트측 ${dim.gate} 평균)` : ''}</>
                                        )}
                                        {dim.perCavity && ` · 도식은 ${dim.figureCv === 'avg' ? '전 C/V 평균' : dim.figureCv === 'max' ? `C/V ${worstCv + 1} (편차 최대)` : `C/V ${parseInt(dim.figureCv, 10) + 1}`} 기준`}
                                    </div>
                                    {finding && (
                                        <div style={{ marginTop: '10px', padding: '10px 12px', background: 'var(--danger-soft)', border: '1px solid var(--danger-soft)', borderRadius: '6px', fontSize: '12px', lineHeight: 1.7, color: 'var(--danger)' }}>
                                            <b>소견</b><br />{finding}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </>
                    )}

                    {/* 불량 사진들 (모든 이미지 포함) */}
                    {extraImages.length > 0 && (
                        <>
                            <h3 style={sectionTitleStyle}>불량 사진 ({extraImages.length}장)</h3>
                            <div data-ws-block style={{
                                border: '1px solid var(--border)',
                                borderRadius: '8px',
                                padding: '12px',
                                marginBottom: '20px',
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '10px',
                                justifyContent: 'center'
                            }}>
                                {extraImages.map((url, i) => (
                                    <img
                                        key={i}
                                        src={url}
                                        alt={`불량 사진 ${i + 1}`}
                                        crossOrigin="anonymous"
                                        style={{
                                            maxWidth: extraImages.length === 1 ? '100%' : extraImages.length === 2 ? '48%' : '31%',
                                            maxHeight: '220px',
                                            borderRadius: '4px',
                                            border: '1px solid var(--border)',
                                            objectFit: 'contain'
                                        }}
                                    />
                                ))}
                            </div>
                        </>
                    )}

                    {/* 수리 요청 내용 */}
                    <h3 style={sectionTitleStyle}>수리 요청 내용</h3>
                    <div data-ws-block style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '16px', marginBottom: '20px', minHeight: '80px', fontSize: '13px', lineHeight: 1.8, whiteSpace: 'pre-wrap' }}>
                        {repairForm.repairContent || '-'}
                    </div>

                    {/* 수리업체 정보 */}
                    <h3 style={sectionTitleStyle}>수리업체 정보</h3>
                    <table data-ws-block style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '30px', fontSize: '13px' }}>
                        <tbody>
                            <tr>
                                <td style={{ ...cellStyle, ...headerCellStyle, width: '15%' }}>업체명</td>
                                <td style={{ ...cellStyle, width: '35%' }}>{selectedSupplier?.name || '-'}</td>
                                <td style={{ ...cellStyle, ...headerCellStyle, width: '15%' }}>연락처</td>
                                <td style={{ ...cellStyle, width: '35%' }}>{selectedSupplier?.phone || selectedSupplier?.contact_info || '-'}</td>
                            </tr>
                            <tr>
                                <td style={{ ...cellStyle, ...headerCellStyle }}>이메일</td>
                                <td style={cellStyle} colSpan={3}>{selectedSupplier?.email || '-'}</td>
                            </tr>
                        </tbody>
                    </table>

                    {/* 서명란 */}
                    <div data-ws-block style={{ display: 'flex', justifyContent: 'space-around', marginTop: '40px' }}>
                        <div style={{ textAlign: 'center', width: '200px' }}>
                            <div style={{ borderBottom: '1px solid var(--text-subtle)', height: '40px', marginBottom: '8px' }}></div>
                            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>요청자 서명</span>
                        </div>
                        <div style={{ textAlign: 'center', width: '200px' }}>
                            <div style={{ borderBottom: '1px solid var(--text-subtle)', height: '40px', marginBottom: '8px' }}></div>
                            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>승인자 서명</span>
                        </div>
                    </div>
                </div>
            </div>

            {/* 중량 측정 등록 모달 */}
            <Modal title="중량 측정 등록" isOpen={isWeightModalOpen} onClose={() => setIsWeightModalOpen(false)}>
                <div className="form-group">
                    <label className="form-label">측정 일자</label>
                    <input type="date" className="form-input" value={weightForm.date} onChange={(e) => setWeightForm({ ...weightForm, date: e.target.value })} />
                </div>
                <div className="form-group">
                    <label className="form-label">측정 시간대</label>
                    <div style={{ display: 'flex', gap: '0.75rem' }}>
                        <label className={`slot-pick ${weightForm.timeSlot === 'AM' ? 'active am' : ''}`} onClick={() => setWeightForm({ ...weightForm, timeSlot: 'AM' })}>
                            <Sun size={16} /> 오전 (10:00)
                        </label>
                        <label className={`slot-pick ${weightForm.timeSlot === 'PM' ? 'active pm' : ''}`} onClick={() => setWeightForm({ ...weightForm, timeSlot: 'PM' })}>
                            <Moon size={16} /> 오후 (14:00)
                        </label>
                    </div>
                </div>
                <div className="form-group">
                    <label className="form-label">제품명 (진행중 작업)</label>
                    <select className="form-input" value={weightForm.productId} onChange={(e) => onWeightProductChange(e.target.value)}>
                        <option value="">제품을 선택하세요</option>
                        {activeProducts.map(p => (
                            <option key={p.id} value={p.id}>{p.name} ({cavityCountOf(p)}-C/V)</option>
                        ))}
                    </select>
                    {activeProducts.length === 0 && (
                        <p style={{ fontSize: '0.75rem', color: 'var(--danger)', marginTop: '4px' }}>진행중인 작업지시가 없습니다. 작업지시를 먼저 시작하세요.</p>
                    )}
                </div>

                {/* 선택된 제품의 스펙 안내 */}
                {weightForm.productId && (
                    <div className="spec-hint">
                        {weightFormSpec.hasSpec || weightFormSpec.target != null ? (
                            <>
                                기준중량 <b>{weightFormSpec.target ?? '-'}g</b> · 스펙 <b>{weightFormSpec.min ?? '-'} ~ {weightFormSpec.max ?? '-'}g</b> · <b>{weightFormCavityCount}-C/V</b> (단품 기준)
                                {!weightFormSpec.hasSpec && <span style={{ color: 'var(--danger)' }}> · 하한/상한 미설정 — '스펙 설정'에서 등록하세요</span>}
                            </>
                        ) : (
                            <span style={{ color: 'var(--danger)' }}>이 제품은 중량 스펙이 없습니다. '스펙 설정'에서 먼저 등록하세요.</span>
                        )}
                    </div>
                )}

                {/* 캐비티별 측정 입력 */}
                {weightForm.productId && (
                    <div className="form-group">
                        <label className="form-label">캐비티별 측정 중량 (g) — 각 캐비티 단품 무게</label>
                        <div className="cavity-grid">
                            {weightForm.cavityWeights.map((val, idx) => {
                                const j = judgeWeight(val, weightFormSpec);
                                return (
                                    <div key={idx} className={`cavity-input ${j === 'NG' ? 'ng' : j === 'OK' ? 'ok' : ''}`}>
                                        <span className="cavity-label">C/V {idx + 1}</span>
                                        <input type="number" step="0.01" value={val}
                                            onChange={(e) => setCavityWeight(idx, e.target.value)} placeholder="g" />
                                    </div>
                                );
                            })}
                        </div>
                        {/* 종합 판정 */}
                        {weightFormJudge.result && (
                            <div className={`live-judge ${weightFormJudge.result === 'OK' ? 'ok' : 'ng'}`}>
                                {weightFormJudge.result === 'OK'
                                    ? <><CheckCircle size={15} /> 전체 정상 · 평균 {Math.round(weightFormJudge.avg * 100) / 100}g ({weightFormJudge.okCount}/{weightFormJudge.filled.length})</>
                                    : <><AlertTriangle size={15} /> 스펙 이탈 {weightFormJudge.ngCount}개 · 평균 {Math.round(weightFormJudge.avg * 100) / 100}g</>}
                            </div>
                        )}
                    </div>
                )}
                <div className="form-group">
                    <label className="form-label">측정자</label>
                    <input className="form-input" value={weightForm.inspector} onChange={(e) => setWeightForm({ ...weightForm, inspector: e.target.value })} placeholder="측정한 사람" />
                </div>
                <div className="form-group">
                    <label className="form-label">비고 (선택)</label>
                    <textarea className="form-input" rows="2" value={weightForm.notes} onChange={(e) => setWeightForm({ ...weightForm, notes: e.target.value })} placeholder="특이사항이 있으면 입력하세요." />
                </div>
                <div className="modal-actions">
                    <button className="btn-cancel" onClick={() => setIsWeightModalOpen(false)}>취소</button>
                    <button className="btn-submit" onClick={handleWeightSave} disabled={isSavingWeight}>
                        {isSavingWeight ? '저장 중...' : '측정 등록'}
                    </button>
                </div>
            </Modal>

            {/* 중량 스펙 설정 모달 */}
            <Modal title="제품 중량 스펙 설정" isOpen={isSpecModalOpen} onClose={() => setIsSpecModalOpen(false)}>
                <div className="form-group">
                    <label className="form-label">제품 선택</label>
                    <select className="form-input" value={specProductId} onChange={(e) => onSpecProductChange(e.target.value)}>
                        <option value="">제품을 선택하세요</option>
                        {products.filter(Boolean).map(p => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                    </select>
                </div>
                {specProductId && (
                    <>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.75rem' }}>
                            <div className="form-group">
                                <label className="form-label">기준중량 (g)</label>
                                <input type="number" step="0.01" className="form-input" value={specForm.target}
                                    onChange={(e) => setSpecForm({ ...specForm, target: e.target.value })} placeholder="예: 25" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">하한 (g)</label>
                                <input type="number" step="0.01" className="form-input" value={specForm.min}
                                    onChange={(e) => setSpecForm({ ...specForm, min: e.target.value })} placeholder="예: 24" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">상한 (g)</label>
                                <input type="number" step="0.01" className="form-input" value={specForm.max}
                                    onChange={(e) => setSpecForm({ ...specForm, max: e.target.value })} placeholder="예: 26" />
                            </div>
                        </div>
                        <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                            측정 중량이 하한~상한을 벗어나면 자동으로 "스펙 이탈(NG)"로 판정됩니다.
                        </p>
                    </>
                )}
                <div className="modal-actions">
                    <button className="btn-cancel" onClick={() => setIsSpecModalOpen(false)}>취소</button>
                    <button className="btn-submit" onClick={handleSpecSave} disabled={isSavingSpec || !specProductId}>
                        {isSavingSpec ? '저장 중...' : '스펙 저장'}
                    </button>
                </div>
            </Modal>

            {/* 중량 측정 수정 모달 */}
            <Modal title="중량 측정 수정" isOpen={!!editWeight} onClose={() => setEditWeight(null)}>
                {editWeight && (
                    <>
                        <div className="form-group">
                            <label className="form-label">제품명</label>
                            <input className="form-input" value={editWeight.product_name || ''} disabled />
                        </div>
                        <div className="form-group">
                            <label className="form-label">측정 일자</label>
                            <input type="date" className="form-input" value={editWeight.check_date} onChange={(e) => setEditWeight({ ...editWeight, check_date: e.target.value })} />
                        </div>
                        <div className="form-group">
                            <label className="form-label">측정 시간대</label>
                            <div style={{ display: 'flex', gap: '0.75rem' }}>
                                <label className={`slot-pick ${editWeight.time_slot === 'AM' ? 'active am' : ''}`} onClick={() => setEditWeight({ ...editWeight, time_slot: 'AM' })}>
                                    <Sun size={16} /> 오전 (10:00)
                                </label>
                                <label className={`slot-pick ${editWeight.time_slot === 'PM' ? 'active pm' : ''}`} onClick={() => setEditWeight({ ...editWeight, time_slot: 'PM' })}>
                                    <Moon size={16} /> 오후 (14:00)
                                </label>
                            </div>
                        </div>
                        <div className="spec-hint">스펙 <b>{editWeight.spec_min ?? '-'} ~ {editWeight.spec_max ?? '-'}g</b> (기준 {editWeight.spec_target ?? '-'}g · {editWeight.cavity_count || 1}-C/V)</div>
                        <div className="form-group">
                            <label className="form-label">캐비티별 측정 중량 (g)</label>
                            <div className="cavity-grid">
                                {(editWeight.cavityWeights || []).map((val, idx) => {
                                    const j = judgeWeight(val, { min: editWeight.spec_min, max: editWeight.spec_max });
                                    return (
                                        <div key={idx} className={`cavity-input ${j === 'NG' ? 'ng' : j === 'OK' ? 'ok' : ''}`}>
                                            <span className="cavity-label">C/V {idx + 1}</span>
                                            <input type="number" step="0.01" value={val}
                                                onChange={(e) => setEditCavityWeight(idx, e.target.value)} placeholder="g" />
                                        </div>
                                    );
                                })}
                            </div>
                            {editWeightJudge?.result && (
                                <div className={`live-judge ${editWeightJudge.result === 'OK' ? 'ok' : 'ng'}`}>
                                    {editWeightJudge.result === 'OK'
                                        ? <><CheckCircle size={15} /> 전체 정상 · 평균 {Math.round(editWeightJudge.avg * 100) / 100}g</>
                                        : <><AlertTriangle size={15} /> 스펙 이탈 {editWeightJudge.ngCount}개 · 평균 {Math.round(editWeightJudge.avg * 100) / 100}g</>}
                                </div>
                            )}
                        </div>
                        <div className="form-group">
                            <label className="form-label">측정자</label>
                            <input className="form-input" value={editWeight.inspector || ''} onChange={(e) => setEditWeight({ ...editWeight, inspector: e.target.value })} />
                        </div>
                        <div className="form-group">
                            <label className="form-label">비고</label>
                            <textarea className="form-input" rows="2" value={editWeight.notes || ''} onChange={(e) => setEditWeight({ ...editWeight, notes: e.target.value })} />
                        </div>
                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => setEditWeight(null)}>취소</button>
                            <button className="btn-submit" onClick={handleWeightEditSave}>수정 저장</button>
                        </div>
                    </>
                )}
            </Modal>

            <style>{`
                .page-container { padding: 0 1rem; }
                .page-header-row { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 2rem; }
                .btn-secondary { background: var(--bg-subtle, var(--bg-subtle)); color: var(--text-main, var(--text-main)); border: 1px solid var(--border, var(--border)); padding: 0.6rem 1rem; border-radius: var(--radius-md); display: flex; align-items: center; gap: 0.4rem; font-weight: 600; font-size: 0.85rem; }

                /* 탭 */
                .qa-tabs { display: flex; gap: 0.5rem; margin-bottom: 1.25rem; border-bottom: 1px solid var(--border, var(--border)); }
                .qa-tab { display: flex; align-items: center; gap: 0.4rem; padding: 0.6rem 1.1rem; background: none; border: none; border-bottom: 3px solid transparent; color: var(--text-muted, var(--text-muted)); font-weight: 700; font-size: 0.9rem; cursor: pointer; margin-bottom: -1px; }
                .qa-tab.active { color: var(--primary, var(--primary)); border-bottom-color: var(--primary, var(--primary)); }

                /* 시간대 선택 */
                .slot-pick { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; padding: 0.6rem; border-radius: 8px; cursor: pointer; background: var(--bg-subtle); color: var(--text-muted); font-weight: 600; font-size: 0.88rem; border: 2px solid var(--border); }
                .slot-pick.active.am { background: var(--danger-soft); color: #c2410c; border-color: #fdba74; }
                .slot-pick.active.pm { background: var(--primary-soft); color: var(--primary); border-color: #a5b4fc; }

                /* 스펙 안내 / 실시간 판정 */
                .spec-hint { font-size: 0.82rem; color: var(--text-muted, var(--text-muted)); background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; padding: 0.55rem 0.75rem; margin-bottom: 1rem; }
                .live-judge { margin-top: 0.5rem; display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 0.88rem; padding: 0.5rem 0.75rem; border-radius: 8px; }
                .live-judge.ok { background: var(--success-soft); color: var(--success); border: 1px solid var(--primary-soft); }
                .live-judge.ng { background: var(--danger-soft); color: var(--danger); border: 1px solid var(--danger-soft); }

                /* 캐비티별 입력 그리드 */
                .cavity-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(120px, 100%), 1fr)); gap: 0.5rem; }
                .cavity-input { display: flex; align-items: center; gap: 6px; border: 2px solid var(--border); border-radius: 8px; padding: 0.3rem 0.5rem; background: var(--bg-elevated, #fff); }
                .cavity-input.ok { border-color: var(--primary-soft); background: var(--success-soft); }
                .cavity-input.ng { border-color: var(--danger-soft); background: var(--danger-soft); }
                .cavity-input .cavity-label { font-size: 0.72rem; font-weight: 700; color: var(--text-muted); white-space: nowrap; }
                .cavity-input.ng .cavity-label { color: var(--danger); }
                .cavity-input input { width: 100%; border: none; background: transparent; font-size: 0.9rem; color: var(--text-main, var(--text-main)); outline: none; padding: 0.25rem 0; text-align: right; -moz-appearance: textfield; }
                .cavity-input input::-webkit-outer-spin-button, .cavity-input input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }

                /* 중량 점검 섹션 */
                .wc-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 0.75rem; margin-bottom: 1.25rem; }
                .wc-stat { text-align: center; padding: 0.75rem; border-radius: 10px; background: var(--bg-card, #fff); border: 1px solid var(--border, var(--border)); }
                .wc-stat-label { display: block; font-size: 0.72rem; font-weight: 500; color: var(--text-muted, var(--text-subtle)); margin-bottom: 3px; }
                .wc-stat-value { display: block; font-size: 1.15rem; font-weight: 800; color: var(--text-main, var(--text-main)); }
                .wc-stat.warn { background: var(--warning-soft); border-color: var(--accent-deep); }
                .wc-stat.warn .wc-stat-value { color: var(--danger); }
                .wc-stat.danger { background: var(--danger-soft); border-color: var(--danger-soft); }
                .wc-stat.danger .wc-stat-value { color: var(--danger); }
                .wc-stat.safe { background: var(--success-soft); border-color: var(--primary-soft); }
                .wc-stat.safe .wc-stat-value { color: var(--success); }
                .wc-spec-list { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.25rem; }
                .wc-spec-chip { font-size: 0.8rem; background: var(--bg-card, #fff); border: 1px solid var(--border, var(--border)); border-radius: 20px; padding: 0.35rem 0.8rem; color: var(--text-main, var(--text-main)); }
                .wc-spec-chip b { color: var(--primary, var(--primary)); }
                .wc-spec-chip.nospec { color: var(--danger); border-color: var(--accent-deep); background: var(--warning-soft); }
                .wc-cell-ng { color: var(--danger); font-weight: 700; }
                .wc-cell-ok { color: var(--success); font-weight: 600; }
                .wc-cell-empty { color: var(--border-strong); }

                @media (max-width: 600px) {
                    .wc-stats { grid-template-columns: repeat(2, 1fr); }
                }

                .page-subtitle { font-size: 1.25rem; font-weight: 700; margin-bottom: 0.5rem; }
                .page-description { color: var(--text-muted); font-size: 0.9rem; }
                .btn-primary { background: var(--accent); color: var(--accent-text); padding: 0.6rem 1.2rem; border-radius: var(--radius-md); display: flex; align-items: center; gap: 0.5rem; font-weight: 500; }
                
                @keyframes blink { 50% { opacity: 0.5; } }
                .blink-red { animation: blink 1.5s infinite; }

                /* 날짜 필터 섹션 */
                .quality-filter-section {
                    background: rgba(255,255,255,0.6);
                    backdrop-filter: blur(10px);
                    border: 1px solid var(--border);
                    border-radius: 12px;
                    padding: 1rem 1.25rem;
                    margin-bottom: 1.25rem;
                }

                .filter-row {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    gap: 1rem;
                    flex-wrap: wrap;
                    margin-bottom: 0.75rem;
                }

                .filter-dates {
                    display: flex;
                    align-items: center;
                    gap: 0.5rem;
                }

                .filter-date-input {
                    padding: 0.4rem 0.6rem !important;
                    font-size: 0.85rem !important;
                    max-width: 150px;
                }

                .filter-separator {
                    color: var(--text-subtle);
                    font-weight: 600;
                }

                .filter-buttons {
                    display: flex;
                    gap: 0.4rem;
                }

                .filter-chip {
                    padding: 0.35rem 0.9rem;
                    border-radius: 20px;
                    border: 1px solid var(--border);
                    background: var(--bg-card);
                    font-size: 0.8rem;
                    font-weight: 600;
                    cursor: pointer;
                    transition: all 0.2s;
                    color: var(--text-muted);
                }

                .filter-chip.active {
                    background: var(--primary);
                    color: var(--primary-text);
                    border-color: var(--success);
                }

                .filter-chip.ok.active {
                    background: var(--primary);
                    border-color: var(--success);
                }

                .filter-chip.ng.active {
                    background: var(--accent-deep);
                    border-color: var(--danger);
                }

                .quality-stats-row {
                    display: grid;
                    grid-template-columns: repeat(4, 1fr);
                    gap: 0.75rem;
                }

                .quality-stat {
                    text-align: center;
                    padding: 0.6rem;
                    border-radius: 8px;
                    background: var(--bg-subtle);
                    border: 1px solid var(--border);
                }

                .quality-stat.ok { background: var(--success-soft); border-color: var(--primary-soft); }
                .quality-stat.ng { background: var(--danger-soft); border-color: var(--danger-soft); }
                .quality-stat.rate.danger { background: var(--danger-soft); border-color: var(--danger-soft); }
                .quality-stat.rate.safe { background: var(--success-soft); border-color: var(--primary-soft); }

                .quality-stat-label {
                    display: block;
                    font-size: 0.72rem;
                    font-weight: 500;
                    color: var(--text-subtle);
                    margin-bottom: 2px;
                }

                .quality-stat-value {
                    display: block;
                    font-size: 1.1rem;
                    font-weight: 800;
                    color: var(--text-main);
                }

                .quality-stat.ok .quality-stat-value { color: var(--success); }
                .quality-stat.ng .quality-stat-value { color: var(--danger); }
                .quality-stat.rate.danger .quality-stat-value { color: var(--danger); }
                .quality-stat.rate.safe .quality-stat-value { color: var(--success); }

                @media (max-width: 600px) {
                    .filter-row { flex-direction: column; align-items: stretch; }
                    .filter-dates { justify-content: center; }
                    .filter-buttons { justify-content: center; }
                    .quality-stats-row { grid-template-columns: repeat(2, 1fr); }
                }
            `}</style>
        </div>
    );
};

const cellStyle = {
    border: '1px solid var(--border)',
    padding: '8px 12px',
    verticalAlign: 'middle'
};

const headerCellStyle = {
    background: 'var(--bg-subtle)',
    fontWeight: 700,
    color: 'var(--text-muted)',
    fontSize: '12px'
};

const sectionTitleStyle = {
    fontSize: '14px',
    fontWeight: 700,
    color: 'var(--text-muted)',
    marginBottom: '8px',
    paddingBottom: '6px',
    borderBottom: '2px solid var(--border)'
};

// ============================================================
// 중량 점검 섹션 (표시 전용)
// ============================================================
const WeightSection = ({
    wcStartDate, setWcStartDate, wcEndDate, setWcEndDate,
    weightStats, weightDailyRows, slotLabel,
    productsWithSpec, getProductSpec, onEdit, onDelete
}) => {
    const fmtWeight = (rec) => {
        if (!rec) return <span className="wc-cell-empty">-</span>;
        const cls = rec.result === 'NG' ? 'wc-cell-ng' : 'wc-cell-ok';
        const cavs = Array.isArray(rec.cavity_weights) ? rec.cavity_weights.filter(v => v != null) : [];
        const total = cavs.length || (rec.cavity_count || 1);
        let okCount = total;
        if (cavs.length > 0 && (rec.spec_min != null || rec.spec_max != null)) {
            okCount = cavs.filter(w => !((rec.spec_min != null && w < rec.spec_min) || (rec.spec_max != null && w > rec.spec_max))).length;
        }
        const avg = parseFloat(rec.measured_weight);
        return (
            <span className={cls} title={cavs.length ? cavs.map((w, i) => `C/V${i + 1}: ${w}g`).join('\n') : ''}>
                평균 {avg}g {rec.result === 'NG' ? '⚠' : ''}
                <br /><span style={{ fontSize: '0.72rem', fontWeight: 500 }}>C/V {okCount}/{total} 정상</span>
            </span>
        );
    };

    const dayBtns = (row) => {
        const recs = [];
        if (row.am) recs.push(row.am);
        if (row.pm) recs.push(row.pm);
        if (recs.length === 0) return '-';
        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {recs.map(rec => (
                    <div key={rec.id} style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                        <span style={{ fontSize: '0.7rem', color: 'var(--text-subtle)', width: '30px' }}>{rec.time_slot === 'PM' ? '오후' : '오전'}</span>
                        <button onClick={() => onEdit(rec)} style={{ background: 'var(--info-soft)', color: 'var(--success)', border: '1px solid var(--primary-soft)', padding: '2px 7px', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '2px', fontSize: '0.72rem', fontWeight: 600 }}><Pencil size={11} /></button>
                        <button onClick={() => onDelete(rec.id)} style={{ background: 'var(--danger-soft)', color: 'var(--danger)', border: '1px solid var(--danger-soft)', padding: '2px 7px', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '2px', fontSize: '0.72rem', fontWeight: 600 }}><Trash2 size={11} /></button>
                    </div>
                ))}
            </div>
        );
    };

    const columns = [
        { header: '측정일', accessor: 'date' },
        { header: '제품명', accessor: 'productName' },
        { header: '오전 (10:00)', accessor: 'am', render: (row) => fmtWeight(row.am) },
        { header: '오후 (14:00)', accessor: 'pm', render: (row) => fmtWeight(row.pm) },
        {
            header: '스펙 (g)', accessor: 'spec', render: (row) =>
                (row.specMin != null || row.specMax != null)
                    ? <span style={{ color: 'var(--text-muted)' }}>{row.specMin ?? '-'} ~ {row.specMax ?? '-'}</span>
                    : <span style={{ color: 'var(--danger)' }}>미설정</span>
        },
        {
            header: '판정', accessor: 'result', render: (row) => {
                const ngCount = (row.am?.result === 'NG' ? 1 : 0) + (row.pm?.result === 'NG' ? 1 : 0);
                const measured = (row.am ? 1 : 0) + (row.pm ? 1 : 0);
                if (ngCount > 0) {
                    return <span className="status-badge status-danger"><AlertTriangle size={12} style={{ marginRight: 4 }} />이상 {ngCount}건</span>;
                }
                if (measured >= 2) {
                    return <span className="status-badge status-active"><CheckCircle size={12} style={{ marginRight: 4 }} />정상</span>;
                }
                return <span className="status-badge status-warning">측정 {measured}/2</span>;
            }
        },
        { header: '관리', accessor: 'actions', render: (row) => dayBtns(row) }
    ];

    return (
        <>
            {/* 날짜 필터 + 통계 */}
            <div className="quality-filter-section">
                <div className="filter-row">
                    <div className="filter-dates">
                        <Calendar size={16} color="var(--text-muted)" />
                        <input type="date" className="form-input filter-date-input" value={wcStartDate} onChange={e => setWcStartDate(e.target.value)} />
                        <span className="filter-separator">~</span>
                        <input type="date" className="form-input filter-date-input" value={wcEndDate} onChange={e => setWcEndDate(e.target.value)} />
                    </div>
                </div>
                <div className="wc-stats">
                    <div className={`wc-stat ${weightStats.amDone > 0 ? 'safe' : 'warn'}`}>
                        <span className="wc-stat-label">오늘 오전(10시) 측정</span>
                        <span className="wc-stat-value">{weightStats.amDone}건</span>
                    </div>
                    <div className={`wc-stat ${weightStats.pmDone > 0 ? 'safe' : 'warn'}`}>
                        <span className="wc-stat-label">오늘 오후(2시) 측정</span>
                        <span className="wc-stat-value">{weightStats.pmDone}건</span>
                    </div>
                    <div className="wc-stat">
                        <span className="wc-stat-label">기간 내 측정</span>
                        <span className="wc-stat-value">{weightStats.totalInRange}건</span>
                    </div>
                    <div className={`wc-stat ${weightStats.ngInRange > 0 ? 'danger' : 'safe'}`}>
                        <span className="wc-stat-label">스펙 이탈</span>
                        <span className="wc-stat-value">{weightStats.ngInRange}건</span>
                    </div>
                </div>
            </div>

            {/* 등록된 제품 스펙 현황 */}
            {productsWithSpec.length > 0 && (
                <div className="wc-spec-list">
                    {productsWithSpec.map(p => {
                        const s = getProductSpec(p);
                        return (
                            <span key={p.id} className={`wc-spec-chip ${s.hasSpec ? '' : 'nospec'}`}>
                                {p.name} · 기준 <b>{s.target ?? '-'}g</b>
                                {s.hasSpec ? <> · {s.min ?? '-'}~{s.max ?? '-'}g</> : <> · 하한/상한 미설정</>}
                            </span>
                        );
                    })}
                </div>
            )}

            <Table columns={columns} data={weightDailyRows} pageSize={50} />
        </>
    );
};

export default Quality;
