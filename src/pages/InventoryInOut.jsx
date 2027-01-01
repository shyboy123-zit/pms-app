import React, { useState, useEffect } from 'react';
import { BOX_TYPES, FREE_BOX_TYPES } from '../lib/packaging';
import Table from '../components/Table';
import Modal from '../components/Modal';
import DateRangePicker from '../components/DateRangePicker';
import ExcelToolbar from '../components/ExcelToolbar';
import BarcodeScannerModal from '../components/BarcodeScannerModal';
import InventoryValuation from '../components/InventoryValuation';
import { Package, TrendingUp, TrendingDown, Edit, Trash2, Plus, RefreshCw, X, Camera, Search, Layers, AlertTriangle, CheckCircle2, Split, ClipboardCheck } from 'lucide-react';
import { useData } from '../context/DataContext';
import { useAuth } from '../context/AuthContext';
import {
    UNSPECIFIED_LOT, normalizeLot, canonicalLot, isSameLot, suggestLotNo, lotDateLabel, toStoredLot,
    buildLotLedger, getLotsForItem, allocateFifo, lotAgeDays, getLotRemain,
    deliveryLotStatus
} from '../lib/lotUtils';
import { isScheduled, isPosted, scheduledSummary } from '../lib/stockUtils';
import { todayKst } from '../lib/scheduleUtils';

const InventoryInOut = () => {
    const {
        inventoryTransactions,
        products,
        suppliers,
        addInventoryTransaction,
        updateInventoryTransaction,
        deleteInventoryTransaction,
        getTransactionsByDateRange,
        vouchers,
        packagingStandards,
        addVoucher,
        updateVoucher,
        deleteVoucher
    } = useData();
    const { can } = useAuth();

    // 활성 거래처 목록 (드롭다운용)
    const activeSuppliers = (suppliers || []).filter(s => s.status === '활성');

    // ── LOT 원장: 제품 × LOT 단위 입고/출고/잔량 집계 ──
    // 출고 시 "그 LOT에 실제로 남은 수량"을 보고 막기 위해 쓰인다.
    const lotLedger = React.useMemo(
        () => buildLotLedger(inventoryTransactions || []),
        [inventoryTransactions]
    );
    // 제품명 → 잔량 있는 LOT 목록 (FIFO 순)
    const availableLots = React.useCallback(
        (itemName) => getLotsForItem(lotLedger, itemName, { onlyRemaining: true }),
        [lotLedger]
    );
    // ── 포장표준 기반 박스/봉지 소요량 ──
    // 제품 1개가 쓰는 비닐은 (1 ÷ 포장수량) 으로 고정이라 박스 종류와 무관하다.
    // 박스 수만 박스 종류에 따라 달라지므로, 표준이 여러 건이면 박스 종류로 먼저 맞춘다.
    const findPackaging = React.useCallback((productId, boxType) => {
        if (!productId) return null;
        const rows = (packagingStandards || []).filter(p => p.product_id === productId);
        if (!rows.length) return null;
        if (boxType) {
            const hit = rows.find(p => (p.box_spec || '').trim() === boxType);
            if (hit) return hit;
        }
        return rows[0];
    }, [packagingStandards]);

    // 출하수량 → 봉지 수 / 박스 수 (올림: 남는 수량도 한 봉지·한 박스를 쓴다)
    // 박스 종류를 지정했는데 그 박스의 표준이 없으면(= findPackaging 이 rows[0]으로 폴백한 경우)
    // '박스당 수량'을 믿을 수 없으므로 박스 수는 계산하지 않고 비운다. 틀린 수를 넣는 것보다 낫다.
    // 비닐 봉지는 (1 ÷ 포장수량)이라 박스 종류와 무관하므로 그대로 계산한다.
    const calcPacking = React.useCallback((productId, quantity, boxType) => {
        const pkg = findPackaging(productId, boxType);
        const qty = parseFloat(quantity) || 0;
        if (!pkg || qty <= 0) return { bagCount: null, boxCount: null, pkg: null, boxMatched: true };
        const want = (boxType || '').trim();
        const boxMatched = !want || (pkg.box_spec || '').trim() === want;
        const per = parseFloat(pkg.packing_quantity) || 0;
        const perBox = parseFloat(pkg.box_quantity) || 0;
        return {
            bagCount: per > 0 ? Math.ceil(qty / per) : null,
            boxCount: (boxMatched && perBox > 0) ? Math.ceil(qty / perBox) : null,
            pkg,
            boxMatched
        };
    }, [findPackaging]);

    // 제품의 포장표준에 등록된 박스 종류들 (행별 드롭다운 후보)
    const boxOptionsFor = React.useCallback((productId) => {
        if (!productId) return [];
        return [...new Set((packagingStandards || [])
            .filter(p => p.product_id === productId)
            .map(p => (p.box_spec || '').trim())
            .filter(Boolean))];
    }, [packagingStandards]);

    // 행 기본 박스 종류: 포장표준에 박스가 한 종류뿐이면 자동 지정, 여러 종류면 사용자가 고르게 비워둔다
    const defaultBoxTypeFor = React.useCallback((productId) => {
        const opts = boxOptionsFor(productId);
        return opts.length === 1 ? opts[0] : '';
    }, [boxOptionsFor]);

    // ── 박스 종류 검증 ──
    // findPackaging()은 박스 종류가 안 맞으면 조용히 rows[0]으로 폴백한다. 그래서 박스를 안 고르면
    // 엉뚱한 포장표준의 '박스당 수량'으로 박스 수가 계산되고 포장비 집계가 틀어진다.
    // 포장표준에 박스가 등록된 제품은 박스 종류를 반드시 고르게 막는다.
    // entries: [{ productId, itemName, boxType }] / hard=false 면 차단 대신 확인만 (수정 모드)
    const validateBoxTypes = React.useCallback((entries, { hard = true } = {}) => {
        const missing = [];
        const unknown = [];
        entries.forEach(({ productId, itemName, boxType }) => {
            const opts = boxOptionsFor(productId);
            if (!opts.length) return;                       // 포장표준 없음 → 대조할 기준이 없다
            const box = (boxType || '').trim();
            if (!box) missing.push({ itemName, opts });
            else if (!opts.includes(box)) unknown.push({ itemName, box, opts });
        });
        if (missing.length > 0) {
            const detail = missing.map(m => `  • ${m.itemName} → ${m.opts.join(' / ')} 중 선택`).join('\n');
            if (hard) {
                alert(
                    `박스 종류를 지정하지 않은 품목이 ${missing.length}건 있습니다.\n${detail}\n\n` +
                    `박스 종류가 비어 있으면 박스 수가 엉뚱한 포장표준으로 계산되고 포장비 집계가 틀어집니다.\n` +
                    `각 행에서 박스를 고른 뒤 다시 등록해주세요.`
                );
                return false;
            }
            if (!window.confirm(
                `박스 종류가 비어 있는 품목이 ${missing.length}건 있습니다.\n${detail}\n\n` +
                `이대로 저장하면 이 거래는 박스 사용량 집계에서 빠집니다.\n계속할까요?`
            )) return false;
        }
        if (unknown.length > 0) {
            if (!window.confirm(
                `포장표준에 없는 박스를 고른 품목이 ${unknown.length}건 있습니다.\n` +
                unknown.map(u => `  • ${u.itemName}: ${u.box} (표준: ${u.opts.join(' / ')})`).join('\n') +
                `\n\n이 박스의 포장표준(박스당 수량)이 없어 박스 수는 비워둔 채로 저장됩니다.\n` +
                `박스 수가 필요하면 포장표준관리에 이 박스를 먼저 등록하세요.\n\n그대로 등록할까요?`
            )) return false;
        }
        return true;
    }, [boxOptionsFor]);

    // 납품서 LOT ≠ 시스템 LOT 인 출고 (항상 상단에 경고로 띄운다)
    const lotMismatches = React.useMemo(
        () => (inventoryTransactions || []).filter(t => deliveryLotStatus(t) === 'mismatch'),
        [inventoryTransactions]
    );

    const [activeTab, setActiveTab] = useState('all'); // 'all', 'in', 'out', 'adjust', 'status'
    const [actualStock, setActualStock] = useState(0);
    const [systemStock, setSystemStock] = useState(0);
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isEditMode, setIsEditMode] = useState(false);
    const [editingId, setEditingId] = useState(null);

    const [startDate, setStartDate] = useState('');
    const [endDate, setEndDate] = useState('');
    const [itemFilter, setItemFilter] = useState('all'); // 특정 품목만 조회
    const [filteredTransactions, setFilteredTransactions] = useState([]);

    const [lotSearch, setLotSearch] = useState('');          // LOT 현황 탭 검색어
    const [lotOnlyRemaining, setLotOnlyRemaining] = useState(true); // 잔량 있는 LOT만
    const [lotDetail, setLotDetail] = useState(null);        // 드릴다운 중인 LOT {itemName, lotNo}

    const [newItem, setNewItem] = useState({
        transactionType: 'IN',
        productId: '',
        itemName: '',
        itemCode: '',
        quantity: 0,
        unit: 'EA',
        unitPrice: 0,
        transactionDate: new Date().toISOString().split('T')[0],
        client: '',
        notes: '',
        lotNo: '',
        deliveryLotNo: '',
        boxType: '',
        boxCount: '',
        bagCount: ''
    });

    // 다건 등록용 state
    const [batchCommon, setBatchCommon] = useState({
        transactionType: 'IN',
        transactionDate: new Date().toISOString().split('T')[0],
        client: '',
        notes: '',
        boxType: ''
    });
    const emptyBatchItem = { productId: '', itemName: '', itemCode: '', quantity: 0, unit: 'EA', unitPrice: 0, lotNo: '', deliveryLotNo: '', boxType: '' };
    const [batchItems, setBatchItems] = useState([{ ...emptyBatchItem }]);
    const [activeBatchDropdown, setActiveBatchDropdown] = useState(-1);

    // 거래처 직접입력 토글 (드롭다운에 없는 거래처를 입력할 때 사용)
    const [isBatchClientCustom, setIsBatchClientCustom] = useState(false);
    const [isEditClientCustom, setIsEditClientCustom] = useState(false);

    // 바코드 스캐너 상태 (Phase 4b)
    const [isScannerOpen, setIsScannerOpen] = useState(false);
    const [scannerTargetIdx, setScannerTargetIdx] = useState(-1); // 다건 등록 시 어느 행에 적용할지

    const openScanner = (idx) => {
        setScannerTargetIdx(idx);
        setIsScannerOpen(true);
    };

    const handleScanResult = (decodedText) => {
        // product_code 우선 매칭, 없으면 name으로
        const code = String(decodedText).trim();
        const product = products.find(p => p.product_code === code) || products.find(p => p.name === code);
        if (!product) {
            alert(`스캔된 코드 '${code}'에 일치하는 제품이 없습니다.\n제품 관리에서 먼저 등록해주세요.`);
            return;
        }
        if (scannerTargetIdx >= 0) {
            selectBatchProduct(scannerTargetIdx, product);
        }
        setIsScannerOpen(false);
        setScannerTargetIdx(-1);
    };

    // 재고조정 사유 코드 (자유서술 → 표준 코드로 분류)
    const ADJUST_REASONS = [
        { code: 'PHYSICAL_COUNT', label: '실사 오차 (정기 실사 결과)' },
        { code: 'DAMAGE', label: '파손/불량 폐기' },
        { code: 'LOSS', label: '분실/도난' },
        { code: 'SAMPLE', label: '시제품/샘플 출고' },
        { code: 'INTERNAL_USE', label: '내부 소모/시험' },
        { code: 'RETURN', label: '반품 처리' },
        { code: 'INITIAL', label: '기초재고 등록' },
        { code: 'OTHER', label: '기타 (비고에 상세 기재)' }
    ];
    const [adjustReason, setAdjustReason] = useState('PHYSICAL_COUNT');
    const [isSaving, setIsSaving] = useState(false); // 등록/수정 중복 제출(더블클릭) 방지

    // 행에 실제로 적용될 박스 종류 — 행에서 고른 값이 우선, 비어 있으면 상단 공통값
    const rowBoxType = React.useCallback(
        (item) => ((item && item.boxType) || '').trim() || (batchCommon.boxType || '').trim(),
        [batchCommon.boxType]
    );

    // 포장표준에 박스가 등록된 제품인데 박스를 고르지 않은 행 = 등록이 막히는 행
    const missingBoxRows = React.useMemo(() => (
        batchCommon.transactionType === 'ADJUST' ? [] : batchItems
            .map((it, idx) => ({ idx, itemName: it.itemName, productId: it.productId, qty: parseFloat(it.quantity) || 0, box: rowBoxType(it) }))
            .filter(r => r.productId && r.qty > 0 && !r.box && boxOptionsFor(r.productId).length > 0)
    ), [batchItems, batchCommon.transactionType, rowBoxType, boxOptionsFor]);

    const addBatchItemRow = () => setBatchItems(prev => [...prev, { ...emptyBatchItem }]);
    const removeBatchItemRow = (idx) => { if (batchItems.length > 1) setBatchItems(prev => prev.filter((_, i) => i !== idx)); };
    const updateBatchItem = (idx, field, value) => setBatchItems(prev => prev.map((item, i) => i === idx ? { ...item, [field]: value } : item));
    const selectBatchProduct = (idx, product) => {
        // LOT 기본값: 입고는 거래일자 기반 회사 체계(년월일 3자리) 제안, 출고는 잔량 있는 가장 오래된 LOT(FIFO)
        const isOut = batchCommon.transactionType === 'OUT';
        const lots = isOut ? availableLots(product.name) : [];
        const defaultLot = isOut
            ? (lots.find(l => l.lotNo !== UNSPECIFIED_LOT)?.lotNo || lots[0]?.lotNo || '')
            : suggestLotNo(batchCommon.transactionDate);
        setBatchItems(prev => prev.map((item, i) => i === idx ? {
            ...item,
            productId: product.id,
            itemName: product.name,
            itemCode: product.product_code || '',
            unitPrice: product.unit_price || 0,
            unit: product.unit || 'EA',
            lotNo: defaultLot,
            deliveryLotNo: '',
            boxType: item.boxType || defaultBoxTypeFor(product.id)
        } : item));
        setActiveBatchDropdown(-1);
    };

    // 다건 출고 행 하나를 FIFO로 여러 LOT 행으로 쪼갠다 (요청 수량을 오래된 LOT부터 채움)
    const splitRowByFifo = (idx) => {
        const row = batchItems[idx];
        if (!row?.itemName) return alert('먼저 제품을 선택해주세요.');
        const qty = parseFloat(row.quantity) || 0;
        if (qty <= 0) return alert('먼저 출고 수량을 입력해주세요.');

        // 이 행을 제외한 다른 행들이 이미 쓴 LOT 수량을 차감한 가용 잔량으로 계산
        const usedByOthers = {};
        batchItems.forEach((it, i) => {
            if (i === idx || it.itemName !== row.itemName) return;
            const key = normalizeLot(it.lotNo);
            usedByOthers[key] = (usedByOthers[key] || 0) + (parseFloat(it.quantity) || 0);
        });
        const lots = availableLots(row.itemName)
            .map(l => ({ ...l, remain: l.remain - (usedByOthers[l.lotNo] || 0) }))
            .filter(l => l.remain > 0);

        const { allocations, shortage } = allocateFifo(lots, qty);
        if (allocations.length === 0) {
            return alert(`'${row.itemName}'의 LOT 잔량이 없습니다.\n입고를 먼저 등록하거나 LOT를 직접 지정해주세요.`);
        }
        if (shortage > 0) {
            const ok = window.confirm(
                `LOT 잔량이 ${shortage.toLocaleString()}${row.unit} 부족합니다.\n` +
                `가능한 ${allocations.reduce((s, a) => s + a.qty, 0).toLocaleString()}${row.unit}만 LOT별로 나눠 채울까요?`
            );
            if (!ok) return;
        }
        const newRows = allocations.map(a => ({ ...row, lotNo: a.lotNo, quantity: a.qty, deliveryLotNo: '' }));
        setBatchItems(prev => [...prev.slice(0, idx), ...newRows, ...prev.slice(idx + 1)]);
    };

    // 제품 선택 시 정보 자동 적용
    const handleProductSelect = (productId) => {
        const product = products.find(p => p.id === productId);
        if (product) {
            setNewItem(prev => {
                const isOut = prev.transactionType === 'OUT';
                const lots = isOut ? availableLots(product.name) : [];
                const defaultLot = isOut
                    ? (lots.find(l => l.lotNo !== UNSPECIFIED_LOT)?.lotNo || lots[0]?.lotNo || '')
                    : (prev.transactionType === 'IN' ? suggestLotNo(prev.transactionDate) : '');
                return {
                    ...prev,
                    productId: productId,
                    itemName: product.name,
                    itemCode: product.product_code || '',
                    unitPrice: product.unit_price || 0,
                    unit: product.unit || 'EA',
                    client: product.company_name || prev.client,
                    lotNo: defaultLot
                };
            });
        } else {
            setNewItem(prev => ({
                ...prev,
                productId: '',
                itemName: '',
                itemCode: '',
                unitPrice: 0
            }));
        }
    };

    useEffect(() => {
        filterTransactions();
    }, [inventoryTransactions, activeTab, startDate, endDate, itemFilter]);

    const filterTransactions = () => {
        let filtered = inventoryTransactions || [];

        // Filter by tab
        if (activeTab === 'in') {
            filtered = filtered.filter(t => t.transaction_type === 'IN');
        } else if (activeTab === 'out') {
            filtered = filtered.filter(t => t.transaction_type === 'OUT');
        } else if (activeTab === 'adjust') {
            filtered = filtered.filter(t => t.transaction_type === 'ADJUST');
        }

        // Filter by date range
        if (startDate) {
            filtered = filtered.filter(t => t.transaction_date >= startDate);
        }
        if (endDate) {
            filtered = filtered.filter(t => t.transaction_date <= endDate);
        }

        // Filter by item (특정 품목만)
        if (itemFilter !== 'all') {
            filtered = filtered.filter(t => (t.item_name || '') === itemFilter);
        }

        // 표시 직전 항상 날짜 내림차순 (등록 순서와 무관하게 날짜순을 보장)
        filtered = [...filtered].sort((a, b) =>
            String(b.transaction_date || '').localeCompare(String(a.transaction_date || ''))
            || String(b.created_at || '').localeCompare(String(a.created_at || ''))
            || (Number(b.id) || 0) - (Number(a.id) || 0)
        );

        setFilteredTransactions(filtered);
    };

    // 거래내역에 등장한 품목 목록 (중복 제거·정렬)
    const itemOptions = React.useMemo(() => {
        const set = new Set();
        (inventoryTransactions || []).forEach(t => { if (t.item_name) set.add(t.item_name); });
        return Array.from(set).sort((a, b) => a.localeCompare(b, 'ko'));
    }, [inventoryTransactions]);

    // 조회 중인 기간·품목·탭에 대한 합계 (필터 결과 기준)
    const filteredSummary = React.useMemo(() => {
        const s = {
            inQty: 0, inAmount: 0,
            outQty: 0, outAmount: 0,
            adjustQty: 0,
            unit: '',
            boxesOut: {},   // 출고(납품) 박스 종류별 개수 — 포장비 집계의 기준
            boxesIn: {},    // 입고(생산) 박스 종류별 개수
            bagOut: 0, bagIn: 0
        };
        (filteredTransactions || []).forEach(t => {
            const qty = parseFloat(t.quantity) || 0;
            const amt = parseFloat(t.total_amount || 0) || 0;
            if (!s.unit && t.unit) s.unit = t.unit;
            if (t.transaction_type === 'IN') { s.inQty += qty; s.inAmount += amt; }
            else if (t.transaction_type === 'OUT') { s.outQty += qty; s.outAmount += amt; }
            else if (t.transaction_type === 'ADJUST') { s.adjustQty += qty; }
            // 포장 집계 — 박스 수가 적힌 건만 (종류 미기재는 '(미지정)'으로 모아 누락을 드러낸다)
            // 입고/출고를 섞으면 같은 박스를 두 번 세게 되므로 구분해서 쌓는다.
            const bucket = t.transaction_type === 'OUT' ? s.boxesOut
                : t.transaction_type === 'IN' ? s.boxesIn : null;
            const bc = parseFloat(t.box_count) || 0;
            if (bucket && bc > 0) {
                const key = (t.box_type || '').trim() || '(미지정)';
                bucket[key] = (bucket[key] || 0) + bc;
            }
            const bgc = parseFloat(t.bag_count) || 0;
            if (t.transaction_type === 'OUT') s.bagOut += bgc;
            else if (t.transaction_type === 'IN') s.bagIn += bgc;
        });
        // 여러 품목이 섞이면 단위 혼재 → 단위 표기 생략
        if (itemFilter === 'all') s.unit = '';
        return s;
    }, [filteredTransactions, itemFilter]);

    // 시스템 재고 계산 함수 (item_code 또는 item_name 기준 매칭)
    // 🔴 실사 대조에 쓰는 값이다. 미래 날짜(예약) 거래는 아직 창고에 영향이 없으므로
    //    세지 않는다 — 세면 실물보다 적게 나와 없는 차이를 만든다.
    const getSystemStock = (itemCode, itemName) => {
        let stock = 0;
        (inventoryTransactions || []).forEach(t => {
            if (!isPosted(t)) return;
            // item_code가 일치하거나, item_name이 일치하면 같은 제품
            const codeMatch = itemCode && t.item_code && t.item_code === itemCode;
            const nameMatch = itemName && t.item_name && t.item_name === itemName;
            if (codeMatch || nameMatch) {
                if (t.transaction_type === 'IN' || t.transaction_type === 'ADJUST') {
                    stock += parseFloat(t.quantity);
                } else if (t.transaction_type === 'OUT') {
                    stock -= parseFloat(t.quantity);
                }
            }
        });
        return stock;
    };

    // ── LOT 검증 ──
    // 출고는 "그 LOT에 실제 남은 수량" 안에서만 나갈 수 있다.
    // alreadyUsed: 같은 배치 안에서 같은 (제품,LOT)를 앞 행들이 이미 쓴 수량
    // excludeTxId: 수정 모드에서 자기 자신 거래의 영향을 되돌리기 위한 ID
    const checkLotOut = (itemName, lotNo, qty, { excludeTxId = null, alreadyUsed = 0 } = {}) => {
        const remain = getLotRemain(inventoryTransactions, itemName, lotNo, excludeTxId) - alreadyUsed;
        const need = parseFloat(qty) || 0;
        if (need > remain) {
            return {
                ok: false,
                message:
                    `'${itemName}' LOT [${normalizeLot(lotNo)}] 잔량이 부족합니다.\n` +
                    `LOT 잔량: ${remain.toLocaleString()}\n출고 요청: ${need.toLocaleString()}\n` +
                    `부족: ${(need - remain).toLocaleString()}\n\n` +
                    `→ 다른 LOT를 선택하거나 'LOT 분할' 버튼으로 나눠서 출고하세요.`
            };
        }
        return { ok: true, remain };
    };

    // 납품서 LOT ↔ 시스템 LOT 대조. 불일치면 사용자에게 한 번 확인받는다.
    const confirmDeliveryLotMismatch = (rows) => {
        const bad = rows.filter(r => {
            const dlv = (r.deliveryLotNo || '').trim();
            return dlv && !isSameLot(dlv, r.lotNo);
        });
        if (bad.length === 0) return true;
        return window.confirm(
            `⚠️ 납품 LOT와 시스템 LOT가 다릅니다 (${bad.length}건)\n\n` +
            bad.map(r => `  • ${r.itemName}: 시스템 [${normalizeLot(r.lotNo)}] ↔ 납품서 [${r.deliveryLotNo.trim()}]`).join('\n') +
            `\n\n납품서 LOT가 맞다면 시스템 LOT를 그 LOT로 바꿔 선택하세요.\n그래도 이대로 등록하시겠습니까? (불일치로 기록됩니다)`
        );
    };

    // 재고조정 기준 재고: LOT를 지정하면 그 LOT 잔량, 비우면 품목 전체 재고
    const setAdjustStockFor = (itemName, itemCode, lotNo) => {
        const stock = (lotNo || '').trim()
            ? getLotRemain(inventoryTransactions, itemName, lotNo)
            : getSystemStock(itemCode, itemName);
        setSystemStock(stock);
        setActualStock(stock);
    };

    const handleDateRangeApply = (start, end) => {
        setStartDate(start);
        setEndDate(end);
    };

    const columns = [
        {
            header: '일자', accessor: 'transaction_date',
            render: (row) => (
                <span style={{ whiteSpace: 'nowrap' }}>
                    {row.transaction_date}
                    {isScheduled(row) && (
                        <span className="sched-badge"
                            title="아직 오지 않은 날짜입니다. 그 날이 되면 재고에 반영됩니다.">예약</span>
                    )}
                </span>
            )
        },
        {
            header: '구분',
            accessor: 'transaction_type',
            render: (row) => (
                <span className={`type-badge ${row.transaction_type === 'IN' ? 'type-in' : row.transaction_type === 'ADJUST' ? 'type-adjust' : 'type-out'}`}>
                    {row.transaction_type === 'IN' ? '입고' : row.transaction_type === 'ADJUST' ? '재고조정' : '출고'}
                </span>
            )
        },
        { header: '품목코드', accessor: 'item_code', render: (row) => row.item_code || '-' },
        { header: '품목명', accessor: 'item_name' },
        {
            header: 'LOT',
            accessor: 'lot_no',
            render: (row) => {
                const sys = (row.lot_no || '').trim();
                const dlv = (row.delivery_lot_no || '').trim();
                if (!sys && !dlv) return <span className="lot-chip lot-none">미지정</span>;
                // 출고 + 납품 LOT 기재 → 시스템 LOT와 대조 결과를 항상 표시
                const status = deliveryLotStatus(row);
                return (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                        <span className={`lot-chip ${sys ? '' : 'lot-none'}`}>{sys || '미지정'}</span>
                        {status === 'ok' && (
                            <span className="lot-match ok" title={`납품 LOT ${dlv} 일치`}>
                                <CheckCircle2 size={13} /> 일치
                            </span>
                        )}
                        {status === 'mismatch' && (
                            <span className="lot-match bad" title={`납품서 LOT: ${dlv}`}>
                                <AlertTriangle size={13} /> 납품 {dlv}
                            </span>
                        )}
                        {status === 'pending' && (
                            <span className="lot-match wait" title={`납품서 LOT: ${dlv} — 시스템 LOT 미지정`}>
                                납품 {dlv} 대조대기
                            </span>
                        )}
                    </span>
                );
            }
        },
        {
            header: '수량',
            accessor: 'quantity',
            render: (row) => `${parseFloat(row.quantity).toLocaleString()} ${row.unit}`
        },
        {
            header: '단가',
            accessor: 'unit_price',
            render: (row) => `₩${parseFloat(row.unit_price).toLocaleString()}`
        },
        {
            header: '금액',
            accessor: 'total_amount',
            render: (row) => (
                <span style={{ fontWeight: 600, color: 'var(--primary)' }}>
                    ₩{parseFloat(row.total_amount || 0).toLocaleString()}
                </span>
            )
        },
        { header: '거래처', accessor: 'client', render: (row) => row.client || '-' },
        {
            // 박스/봉지는 지금까지 저장만 되고 어디에도 안 보였다 → 등록 결과를 바로 확인할 수 있게 노출
            header: '포장',
            accessor: 'box_type',
            render: (row) => {
                const bt = (row.box_type || '').trim();
                const bc = (row.box_count == null || row.box_count === '') ? null : parseFloat(row.box_count);
                const bg = (row.bag_count == null || row.bag_count === '') ? null : parseFloat(row.bag_count);
                if (!bt && bc == null && bg == null) return <span style={{ color: 'var(--text-subtle)' }}>-</span>;
                return (
                    <span style={{ fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                        {bt
                            ? <strong style={{ color: FREE_BOX_TYPES.includes(bt) ? 'var(--text-muted)' : 'var(--text-main)' }}>
                                {bt}{FREE_BOX_TYPES.includes(bt) ? '(무상)' : ''}
                              </strong>
                            : <span style={{ color: 'var(--warning)' }}>박스 미기재</span>}
                        {bc != null ? ` ${bc.toLocaleString()}박스` : ''}
                        {bg != null ? ` · ${bg.toLocaleString()}봉` : ''}
                    </span>
                );
            }
        },
    ];

    // 중복 매출전표 방지: 같은 (일자/품목/수량/거래처) 매출 전표가 이미 있으면 true
    // (텔레그램 봇·중복 입력·수정과 겹쳐 전표가 부풀어 거래처 대사가 틀어지는 문제 방지)
    // LOT 분할 출고 주의: 같은 날 같은 거래처에 같은 품목·같은 수량이 LOT만 다르게
    // 두 번 나갈 수 있다. 이때 전표를 '중복'으로 보고 건너뛰면 매출이 누락되므로,
    // 시스템 LOT([LOT:xxx])로 먼저 가리고, 그것으로 못 가리면 납품 LOT([납품LOT:xxx])로 가린다.
    // ⚠ 2026-12-01 FIAT 139 2호·12-02 GBB0317 전표 누락(1,607,200원)의 원인:
    //   LOT 관리 도입(11-23) 직전 행은 시스템 LOT가 비어 있어, 납품 LOT만 다른 두 출고가
    //   같은 것으로 묶여 두 번째 전표가 조용히 빠졌다. 그래서 납품 LOT를 판정에 넣었다.
    const salesVoucherExists = (date, item, qty, client, lotNo = null, deliveryLotNo = null) =>
        (vouchers || []).some(v => {
            if (v.voucher_type !== '매출') return false;
            if (v.voucher_date !== date) return false;
            if ((v.item_name || '') !== (item || '')) return false;
            if (parseFloat(v.quantity) !== parseFloat(qty)) return false;
            if ((v.client || '') !== (client || '')) return false;
            const tag = (v.notes || '').match(/\[LOT:([^\]]*)\]/);
            if (lotNo && tag) return isSameLot(tag[1], lotNo);
            // 시스템 LOT로 못 가리면 납품 LOT로 — 양쪽 다 있을 때만 비교한다.
            // (이 변경 이전 전표에는 납품LOT 태그가 없다. 태그가 없다고 '다른 건'으로 보면
            //  같은 출고를 재등록할 때 전표가 중복 생성되므로, 그때는 보수적으로 중복 취급하고
            //  대신 등록 후 사용자에게 '전표를 건너뛴 건'으로 알려 눈으로 확인하게 한다.)
            const dlvTag = (v.notes || '').match(/\[납품LOT:([^\]]*)\]/);
            const dlv = (deliveryLotNo || '').trim();
            if (dlv && dlvTag) return isSameLot(dlvTag[1], dlv);
            return true;
        });

    // ── 텔레그램 출하요청서 ↔ 앱 입출고 자동 대사 ──
    // 텔레그램 봇은 '출하요청' 시점(실제 출고보다 앞선 날짜)에 출고+매출전표를 먼저 등록한다.
    // 이후 실제 출고를 앱에서 다시 등록하면 같은 물량이 이중 계상된다.
    // → 앱에서 OUT 등록 시, 같은 (품목·수량·거래처)의 '미대사 텔레그램 출고'가 최근 N일 내에
    //    (요청일 ≤ 실제출고일) 있으면 그 재고행+매출전표를 제거해 1:1 상쇄한다.
    //    정상적인 반복 출고는 텔레그램 원본이 1건뿐이라 1회만 매칭되어 영향받지 않는다.
    const RECONCILE_WINDOW_DAYS = 10;
    const daysApart = (a, b) => Math.abs((new Date(a) - new Date(b)) / 86400000);
    const findTelegramOutDup = (item, qty, client, appDate, consumedIds) =>
        (inventoryTransactions || []).find(t =>
            t.transaction_type === 'OUT' &&
            !consumedIds.has(t.id) &&
            (t.item_name || '') === (item || '') &&
            parseFloat(t.quantity) === parseFloat(qty) &&
            (t.client || '') === (client || '') &&
            /\[출하요청서\]/.test(t.notes || '') &&
            new Date(t.transaction_date) <= new Date(appDate) &&
            daysApart(t.transaction_date, appDate) <= RECONCILE_WINDOW_DAYS
        );
    // 텔레그램 출고 재고행에 대응하는 텔레그램 매출전표(같은 일자·품목·수량·거래처, [자동-텔레그램])
    const findTelegramVoucher = (tgTx) =>
        (vouchers || []).find(v =>
            v.voucher_type === '매출' &&
            v.voucher_date === tgTx.transaction_date &&
            (v.item_name || '') === (tgTx.item_name || '') &&
            parseFloat(v.quantity) === parseFloat(tgTx.quantity) &&
            (v.client || '') === (tgTx.client || '') &&
            /\[자동-텔레그램\]/.test(v.notes || '')
        );

    // 중복 제출 가드: 저장이 끝나기 전 재클릭/재실행을 차단. 실제 로직은 handleSaveInner.
    // 미래 날짜면 '예약'이라는 걸 반드시 알린 뒤 저장한다.
    // 날짜를 잘못 눌러 놓고 "재고가 왜 안 빠지지" 하는 일이 없어야 한다.
    const confirmScheduled = (dateStr, typeLabel) => {
        if (!dateStr || dateStr <= todayKst()) return true;
        return window.confirm(
            `${dateStr} 은 아직 오지 않은 날짜입니다.\n\n` +
            `예약 ${typeLabel} 로 등록되어 재고는 지금 바뀌지 않고,\n` +
            `${dateStr} 이 되면 자동으로 반영됩니다.\n\n` +
            `(LOT 잔량에서는 지금부터 빠져 있어 같은 물량을 두 번 내보낼 수 없습니다)\n\n` +
            `이대로 등록할까요?`
        );
    };

    const handleSave = async () => {
        if (isSaving) return;
        // 수정 모드는 newItem, 신규 일괄 등록은 batchCommon 이 날짜를 들고 있다
        const type = isEditMode ? newItem.transactionType : batchCommon.transactionType;
        const date = isEditMode ? newItem.transactionDate : batchCommon.transactionDate;
        const label = type === 'IN' ? '입고' : type === 'ADJUST' ? '재고조정' : '출고';
        if (!confirmScheduled(date, label)) return;
        setIsSaving(true);
        try {
            await handleSaveInner();
        } finally {
            setIsSaving(false);
        }
    };

    const handleSaveInner = async () => {
        // ── 수정 모드 (단일) ──
        if (isEditMode && editingId) {
            if (newItem.transactionType === 'ADJUST') {
                if (!newItem.itemName) return alert('품목을 선택해주세요.');
                const diff = actualStock - systemStock;
                if (diff === 0) return alert('조정할 수량 차이가 없습니다.');
                const reasonLabel = ADJUST_REASONS.find(r => r.code === adjustReason)?.label || adjustReason;
                await updateInventoryTransaction(editingId, {
                    transaction_type: 'ADJUST',
                    item_name: newItem.itemName,
                    item_code: newItem.itemCode,
                    quantity: diff,
                    unit: newItem.unit,
                    unit_price: parseFloat(newItem.unitPrice) || 0,
                    transaction_date: newItem.transactionDate,
                    client: '',
                    lot_no: toStoredLot(newItem.lotNo),
                    delivery_lot_no: null,
                    notes: `[재고조정:${adjustReason}]${newItem.lotNo?.trim() ? ` [LOT:${newItem.lotNo.trim()}]` : ''} 시스템재고: ${systemStock} → 실제재고: ${actualStock} (차이: ${diff > 0 ? '+' : ''}${diff}) / 사유: ${reasonLabel}${newItem.notes ? ' / ' + newItem.notes : ''}`
                }, { reason: reasonLabel, context: 'inventory:adjust_update' });
            } else {
                // 입고/출고 수정: product_id 필수
                if (!newItem.productId) return alert('제품을 선택해주세요. (자유입력은 더 이상 허용되지 않습니다)');
                if (!newItem.itemName || newItem.quantity <= 0) return alert('품목명과 수량을 입력해주세요.');

                // 출고 시 음수 재고 방지 (기존 거래 본인은 제외하고 시뮬레이션)
                if (newItem.transactionType === 'OUT') {
                    const original = inventoryTransactions.find(t => t.id === editingId);
                    let stockBefore = getSystemStock(newItem.itemCode, newItem.itemName);
                    if (original) {
                        // 기존 영향 되돌리기
                        if (original.transaction_type === 'OUT') stockBefore += parseFloat(original.quantity);
                        else if (original.transaction_type === 'IN' || original.transaction_type === 'ADJUST') stockBefore -= parseFloat(original.quantity);
                    }
                    const afterOut = stockBefore - parseFloat(newItem.quantity);
                    if (afterOut < 0) {
                        return alert(`출고 후 재고가 음수가 됩니다.\n현재 가용 재고: ${stockBefore.toLocaleString()} ${newItem.unit}\n출고 요청: ${parseFloat(newItem.quantity).toLocaleString()} ${newItem.unit}\n부족: ${Math.abs(afterOut).toLocaleString()} ${newItem.unit}`);
                    }
                    // LOT별 잔량 검증 (자기 자신 거래 영향 제외)
                    if (!newItem.lotNo?.trim()) {
                        return alert('출고 LOT를 선택해주세요.\n납품 LOT 대조를 위해 출고는 LOT 지정이 필요합니다.');
                    }
                    const lotCheck = checkLotOut(newItem.itemName, newItem.lotNo, newItem.quantity, { excludeTxId: editingId });
                    if (!lotCheck.ok) return alert(lotCheck.message);
                }
                if (!confirmDeliveryLotMismatch(
                    newItem.transactionType === 'OUT' ? [{ ...newItem }] : []
                )) return;
                // 입고에 LOT가 없으면 한 번 확인 (이후 출고에서 LOT 추적이 끊긴다)
                if (newItem.transactionType === 'IN' && !newItem.lotNo?.trim()) {
                    if (!window.confirm('LOT 번호가 비어 있습니다.\nLOT 없이 입고하면 이 재고는 \'(미지정)\'으로 묶여 납품 LOT 대조가 안 됩니다.\n계속하시겠습니까?')) return;
                }
                // 박스 종류 — 과거 거래 수정까지 막으면 다른 항목을 못 고치므로 확인만 받는다
                if (!validateBoxTypes(
                    [{ productId: newItem.productId, itemName: newItem.itemName, boxType: newItem.boxType }],
                    { hard: false }
                )) return;

                const original = inventoryTransactions.find(t => t.id === editingId);
                await updateInventoryTransaction(editingId, {
                    transaction_type: newItem.transactionType,
                    item_name: newItem.itemName,
                    item_code: newItem.itemCode,
                    quantity: parseFloat(newItem.quantity),
                    unit: newItem.unit,
                    unit_price: parseFloat(newItem.unitPrice),
                    transaction_date: newItem.transactionDate,
                    client: newItem.client,
                    notes: newItem.notes,
                    lot_no: toStoredLot(newItem.lotNo),
                    delivery_lot_no: newItem.transactionType === 'OUT'
                        ? (toStoredLot(newItem.deliveryLotNo))
                        : null,
                    box_type: newItem.boxType?.trim() || null,
                    box_count: newItem.boxCount === '' || newItem.boxCount == null ? null : parseFloat(newItem.boxCount),
                    bag_count: newItem.bagCount === '' || newItem.bagCount == null ? null : parseFloat(newItem.bagCount)
                }, { context: 'inventory:update' });

                // ── 매출 전표 동기화 (OUT 거래 변경 시) ──
                // 기존 voucher 매칭: 원래 거래의 (date, item, qty, client)로 찾기
                const findMatchingVoucher = (refDate, refItem, refQty, refClient) => {
                    if (!vouchers) return null;
                    return vouchers.find(v =>
                        v.voucher_type === '매출' &&
                        v.voucher_date === refDate &&
                        v.item_name === refItem &&
                        parseFloat(v.quantity) === parseFloat(refQty) &&
                        (v.client || '') === (refClient || '')
                    );
                };
                // 거래ID 태그(#id) 기반 매칭 — 수량/일자가 바뀌어도 정확히 찾음 (값 매칭은 폴백)
                const findVoucherByTx = (txId) =>
                    (vouchers || []).find(v => v.voucher_type === '매출' && (v.notes || '').includes(`#${txId}`));
                const tagNote = (label) => `[자동-입출고 ${label}#${editingId}]${newItem.lotNo?.trim() ? ` [LOT:${newItem.lotNo.trim()}]` : ''} ${newItem.itemName} ${newItem.quantity}${newItem.unit} 출고`;
                const wasOut = original?.transaction_type === 'OUT';
                const isOut = newItem.transactionType === 'OUT';

                try {
                    if (wasOut && isOut) {
                        // OUT → OUT: 연결된 voucher UPDATE (태그 우선, 없으면 값 매칭)
                        const existing = findVoucherByTx(editingId) ||
                            findMatchingVoucher(original.transaction_date, original.item_name, original.quantity, original.client);
                        if (existing && updateVoucher) {
                            await updateVoucher(existing.id, {
                                voucher_date: newItem.transactionDate,
                                item_name: newItem.itemName,
                                item_code: newItem.itemCode,
                                quantity: parseFloat(newItem.quantity),
                                unit: newItem.unit,
                                unit_price: parseFloat(newItem.unitPrice),
                                client: newItem.client,
                                notes: tagNote('수정')
                            });
                        } else if (addVoucher && !salesVoucherExists(newItem.transactionDate, newItem.itemName, newItem.quantity, newItem.client, newItem.lotNo, newItem.deliveryLotNo)) {
                            // 기존 voucher가 없으면 신규 생성 (과거 누락분 보완) — 단, 동일 전표 중복 방지
                            await addVoucher({
                                voucher_date: newItem.transactionDate, voucher_type: '매출',
                                item_name: newItem.itemName, item_code: newItem.itemCode,
                                quantity: parseFloat(newItem.quantity), unit: newItem.unit,
                                unit_price: parseFloat(newItem.unitPrice), client: newItem.client,
                                notes: tagNote('수정생성')
                            });
                        }
                    } else if (!wasOut && isOut && addVoucher && !salesVoucherExists(newItem.transactionDate, newItem.itemName, newItem.quantity, newItem.client, newItem.lotNo, newItem.deliveryLotNo)) {
                        // non-OUT → OUT: voucher 신규 생성 (동일 전표 중복 방지)
                        await addVoucher({
                            voucher_date: newItem.transactionDate, voucher_type: '매출',
                            item_name: newItem.itemName, item_code: newItem.itemCode,
                            quantity: parseFloat(newItem.quantity), unit: newItem.unit,
                            unit_price: parseFloat(newItem.unitPrice), client: newItem.client,
                            notes: tagNote('수정생성')
                        });
                    } else if (wasOut && !isOut && deleteVoucher) {
                        // OUT → non-OUT: 연결된 voucher DELETE (태그 우선, 없으면 값 매칭)
                        const existing = findVoucherByTx(editingId) ||
                            findMatchingVoucher(original.transaction_date, original.item_name, original.quantity, original.client);
                        if (existing) await deleteVoucher(existing.id);
                    }
                } catch (e) {
                    console.error('매출 전표 동기화 실패:', e);
                    alert(`⚠️ 입출고 수정은 완료되었으나, 매출 전표 동기화에 실패했습니다.\n매입매출 페이지에서 직접 확인/수정 필요.\n원인: ${e.message || e}`);
                }
            }
            resetForm();
            return;
        }

        // ── 신규 등록 (다건 배치) ──
        if (batchCommon.transactionType === 'ADJUST') {
            // 재고조정은 단일만 지원
            if (!newItem.itemName) return alert('품목을 선택해주세요.');
            const diff = actualStock - systemStock;
            if (diff === 0) return alert('조정할 수량 차이가 없습니다.');
            const reasonLabel = ADJUST_REASONS.find(r => r.code === adjustReason)?.label || adjustReason;
            await addInventoryTransaction({
                transaction_type: 'ADJUST',
                item_name: newItem.itemName,
                item_code: newItem.itemCode,
                quantity: diff,
                unit: newItem.unit,
                unit_price: parseFloat(newItem.unitPrice) || 0,
                transaction_date: batchCommon.transactionDate,
                client: '',
                lot_no: toStoredLot(newItem.lotNo),
                delivery_lot_no: null,
                notes: `[재고조정:${adjustReason}]${newItem.lotNo?.trim() ? ` [LOT:${newItem.lotNo.trim()}]` : ''} 시스템재고: ${systemStock} → 실제재고: ${actualStock} (차이: ${diff > 0 ? '+' : ''}${diff}) / 사유: ${reasonLabel}${batchCommon.notes ? ' / ' + batchCommon.notes : ''}`
            }, { reason: reasonLabel, context: 'inventory:adjust_new' });
            resetForm();
            return;
        }

        // 입고/출고 다건 등록: 모든 항목이 product_id를 가지고 있어야 함
        const itemsWithoutProduct = batchItems.filter(item => item.itemName && item.quantity > 0 && !item.productId);
        if (itemsWithoutProduct.length > 0) {
            return alert('모든 품목은 등록된 제품에서 선택해야 합니다. (자유입력은 더 이상 허용되지 않습니다)');
        }
        const validItems = batchItems.filter(item => item.productId && item.itemName && item.quantity > 0);
        if (validItems.length === 0) return alert('최소 1개 이상의 품목을 입력해주세요.');

        // ── 박스 종류 검증 (포장표준에 박스가 있는 제품은 필수) ──
        if (!validateBoxTypes(validItems.map(it => ({
            productId: it.productId, itemName: it.itemName, boxType: rowBoxType(it)
        })))) return;

        // 출고 시 음수 재고 사전 시뮬레이션 (같은 품목 누적 출고도 함께 체크)
        if (batchCommon.transactionType === 'OUT') {
            const cumulativeOut = {};
            for (const item of validItems) {
                const key = item.itemCode || item.itemName;
                const currentStock = getSystemStock(item.itemCode, item.itemName);
                cumulativeOut[key] = (cumulativeOut[key] || 0) + parseFloat(item.quantity);
                if (currentStock - cumulativeOut[key] < 0) {
                    return alert(`'${item.itemName}'의 출고 후 재고가 음수가 됩니다.\n현재 가용 재고: ${currentStock.toLocaleString()} ${item.unit}\n출고 요청(누적): ${cumulativeOut[key].toLocaleString()} ${item.unit}\n부족: ${(cumulativeOut[key] - currentStock).toLocaleString()} ${item.unit}`);
                }
            }
        }

        // ── LOT 검증 ──
        if (batchCommon.transactionType === 'OUT') {
            // 출고는 LOT 지정 필수 + LOT별 잔량 범위 안에서만 (같은 LOT 누적도 함께 체크)
            const missingLot = validItems.filter(item => !item.lotNo?.trim());
            if (missingLot.length > 0) {
                return alert(
                    `출고 LOT를 선택하지 않은 항목이 있습니다 (${missingLot.length}건)\n` +
                    missingLot.map(i => `  • ${i.itemName}`).join('\n') +
                    `\n\n납품 LOT 대조를 위해 출고는 LOT 지정이 필요합니다.`
                );
            }
            const usedByLot = {};
            for (const item of validItems) {
                const lotKey = `${item.itemName}\u0000${normalizeLot(item.lotNo)}`;
                const already = usedByLot[lotKey] || 0;
                const res = checkLotOut(item.itemName, item.lotNo, item.quantity, { alreadyUsed: already });
                if (!res.ok) return alert(res.message);
                usedByLot[lotKey] = already + (parseFloat(item.quantity) || 0);
            }
            // 납품서 LOT ↔ 시스템 LOT 대조
            if (!confirmDeliveryLotMismatch(validItems)) return;
        } else if (batchCommon.transactionType === 'IN') {
            const noLot = validItems.filter(item => !item.lotNo?.trim());
            if (noLot.length > 0) {
                const ok = window.confirm(
                    `LOT 번호가 비어 있는 입고가 ${noLot.length}건 있습니다.\n` +
                    noLot.map(i => `  • ${i.itemName}`).join('\n') +
                    `\n\nLOT 없이 입고하면 이 재고는 '(미지정)'으로 묶여 납품 LOT 대조가 안 됩니다.\n계속하시겠습니까?`
                );
                if (!ok) return;
            }
        }

        // 출고인데 거래처 비어있으면 사전 차단 (자동 매출 전표 생성 시 고아 voucher 방지)
        if (batchCommon.transactionType === 'OUT' && !batchCommon.client?.trim()) {
            return alert('출고 거래는 거래처를 반드시 선택/입력해야 합니다. (매출 전표 자동 생성용)');
        }

        const voucherFailures = [];
        const voucherSkipped = [];   // 중복으로 판단해 전표를 만들지 않은 출고 (사용자에게 알린다)
        const createdVoucherKeys = new Set(); // 한 배치 내 동일 전표 중복 방지
        const reconciledTgIds = new Set(); // 이번 등록에서 상쇄한 텔레그램 재고행 (중복매칭 방지)
        const reconciledLog = [];           // 상쇄 결과 안내용
        for (const item of validItems) {
            // 출고면 먼저 텔레그램 '예정 출고'와 자동 대사 (있으면 텔레그램 재고행+전표 제거)
            if (batchCommon.transactionType === 'OUT' && batchCommon.client) {
                const tgDup = findTelegramOutDup(item.itemName, item.quantity, batchCommon.client, batchCommon.transactionDate, reconciledTgIds);
                if (tgDup) {
                    reconciledTgIds.add(tgDup.id);
                    try {
                        const tgV = findTelegramVoucher(tgDup);
                        if (tgV && deleteVoucher) await deleteVoucher(tgV.id);
                        if (deleteInventoryTransaction) await deleteInventoryTransaction(tgDup.id);
                        reconciledLog.push(`${item.itemName} ${parseFloat(item.quantity).toLocaleString()}${item.unit} (텔레그램 ${tgDup.transaction_date} 요청분 상쇄)`);
                    } catch (e) {
                        console.error('텔레그램 출고 대사 실패:', e);
                    }
                }
            }
            const { data: txData } = await addInventoryTransaction({
                transaction_type: batchCommon.transactionType,
                item_name: item.itemName,
                item_code: item.itemCode,
                quantity: parseFloat(item.quantity),
                unit: item.unit,
                unit_price: parseFloat(item.unitPrice),
                transaction_date: batchCommon.transactionDate,
                client: batchCommon.client,
                notes: batchCommon.notes,
                lot_no: toStoredLot(item.lotNo),
                delivery_lot_no: batchCommon.transactionType === 'OUT'
                    ? (toStoredLot(item.deliveryLotNo))
                    : null,
                box_type: rowBoxType(item) || null,
                bag_count: calcPacking(item.productId, item.quantity, rowBoxType(item)).bagCount,
                box_count: calcPacking(item.productId, item.quantity, rowBoxType(item)).boxCount
            }, { context: `inventory:batch_${batchCommon.transactionType.toLowerCase()}` });
            const newTxId = txData && txData[0] ? txData[0].id : null;

            // 출고 → 매출 전표 자동 생성 (입고는 제품 입고이므로 매입 아님)
            if (addVoucher && batchCommon.transactionType === 'OUT') {
                // 중복 방지: 동일 (일자/품목/수량/거래처/시스템LOT/납품LOT) 전표가 이미 있거나
                // 이번 배치에서 이미 만들었으면 스킵. 납품 LOT가 키에 들어가므로, 시스템 LOT가 없고
                // 납품 LOT만 다른 두 출고(= 실제로 따로 나간 건)는 이제 각각 전표가 생긴다.
                const dupKey = `${batchCommon.transactionDate}|${item.itemName}|${parseFloat(item.quantity)}|${batchCommon.client || ''}|${normalizeLot(item.lotNo)}|${normalizeLot(item.deliveryLotNo)}`;
                const dupInDb = salesVoucherExists(
                    batchCommon.transactionDate, item.itemName, item.quantity,
                    batchCommon.client, item.lotNo, item.deliveryLotNo
                );
                if (dupInDb || createdVoucherKeys.has(dupKey)) {
                    // 조용히 넘기지 않는다 — 실제로는 따로 나간 출고일 수 있다(전표 누락 1,607,200원 사고)
                    voucherSkipped.push({
                        item: item.itemName,
                        qty: parseFloat(item.quantity),
                        unit: item.unit,
                        amount: parseFloat(item.quantity) * parseFloat(item.unitPrice || 0),
                        lot: item.lotNo || '',
                        dlv: item.deliveryLotNo || '',
                        where: dupInDb ? '기존 전표와 동일' : '이번 등록 안에서 동일'
                    });
                    continue;
                }
                createdVoucherKeys.add(dupKey);
                try {
                    const { error: vErr } = await addVoucher({
                        voucher_date: batchCommon.transactionDate,
                        voucher_type: '매출',
                        item_name: item.itemName,
                        item_code: item.itemCode,
                        quantity: parseFloat(item.quantity),
                        unit: item.unit,
                        unit_price: parseFloat(item.unitPrice),
                        client: batchCommon.client,
                        notes: `[자동-입출고${newTxId ? '#' + newTxId : ''}]`
                            + `${item.lotNo?.trim() ? ` [LOT:${item.lotNo.trim()}]` : ''}`
                            + `${item.deliveryLotNo?.trim() ? ` [납품LOT:${item.deliveryLotNo.trim()}]` : ''}`
                            + ` ${item.itemName} ${item.quantity}${item.unit} 출고`
                    }) || {};
                    if (vErr) voucherFailures.push({ item: item.itemName, error: vErr.message || String(vErr) });
                } catch (e) {
                    console.error('매출 전표 생성 실패:', e);
                    voucherFailures.push({ item: item.itemName, error: e.message || String(e) });
                }
            }
        }
        const reconMsg = reconciledLog.length > 0
            ? `\n\n🔄 텔레그램 예정출고 ${reconciledLog.length}건 자동 대사(중복 제거):\n` +
              reconciledLog.map(r => `  - ${r}`).join('\n')
            : '';
        const skipMsg = voucherSkipped.length > 0
            ? `\n\n⚠️ 매출 전표를 만들지 않은 출고 ${voucherSkipped.length}건 ` +
              `(합계 ₩${voucherSkipped.reduce((a, x) => a + x.amount, 0).toLocaleString()})\n` +
              voucherSkipped.map(x =>
                  `  - ${x.item} ${x.qty.toLocaleString()}${x.unit}` +
                  `${x.lot ? ` [LOT:${x.lot}]` : ''}${x.dlv ? ` [납품:${x.dlv}]` : ''}` +
                  ` → ${x.where}`
              ).join('\n') +
              `\n재고는 등록됐지만 매출 전표는 중복으로 판단해 건너뛰었습니다.\n` +
              `실제로 따로 나간 출고라면 매입매출 페이지에서 전표를 직접 추가하세요.`
            : '';
        if (voucherFailures.length > 0) {
            alert(`⚠️ ${validItems.length}건 입출고는 등록되었으나, 매출 전표 ${voucherFailures.length}건 생성 실패\n` +
                  voucherFailures.map(f => `  - ${f.item}: ${f.error}`).join('\n') +
                  '\n매입매출 페이지에서 수동 보충 필요.' + reconMsg + skipMsg);
        } else {
            alert(`${validItems.length}건의 거래가 등록되었습니다.` + reconMsg + skipMsg);
        }
        resetForm();
    };

    const handleEdit = (row) => {
        // 기존 거래의 item_code/item_name으로 products에서 product_id 역추적
        const matchedProduct = products.find(p =>
            (row.item_code && p.product_code === row.item_code) ||
            (row.item_name && p.name === row.item_name)
        );
        setNewItem({
            transactionType: row.transaction_type,
            productId: matchedProduct?.id || '',
            itemName: row.item_name,
            itemCode: row.item_code || '',
            quantity: row.quantity,
            unit: row.unit,
            unitPrice: row.unit_price || 0,
            transactionDate: row.transaction_date,
            client: row.client || '',
            notes: row.notes || '',
            lotNo: row.lot_no || '',
            deliveryLotNo: row.delivery_lot_no || '',
            boxType: row.box_type || '',
            boxCount: row.box_count ?? '',
            bagCount: row.bag_count ?? ''
        });
        // 거래처가 활성 거래처 목록에 없으면 직접입력 모드로 초기화
        const clientInList = !!row.client && activeSuppliers.some(s => s.name === row.client);
        setIsEditClientCustom(!!row.client && !clientInList);

        // 재고조정 수정 시 사유 코드 복원
        if (row.transaction_type === 'ADJUST' && row.notes) {
            const reasonMatch = row.notes.match(/\[재고조정:([A-Z_]+)\]/);
            if (reasonMatch && ADJUST_REASONS.some(r => r.code === reasonMatch[1])) {
                setAdjustReason(reasonMatch[1]);
            }
            // 재고조정 수정에서는 systemStock/actualStock 복원 (LOT 지정분은 LOT 잔량 기준)
            const stockNow = (row.lot_no || '').trim()
                ? getLotRemain(inventoryTransactions, row.item_name, row.lot_no)
                : getSystemStock(row.item_code, row.item_name);
            // 본인 거래 영향 제거: stockNow에서 row.quantity 빼야 진짜 "조정 전" 상태
            const stockBefore = stockNow - parseFloat(row.quantity);
            setSystemStock(stockBefore);
            setActualStock(stockBefore + parseFloat(row.quantity));
        }

        setEditingId(row.id);
        setIsEditMode(true);
        setIsModalOpen(true);
    };

    const handleDelete = async (row) => {
        if (window.confirm(`'${row.item_name}' 거래 내역을 삭제하시겠습니까?`)) {
            await deleteInventoryTransaction(row.id);
        }
    };

    const resetForm = () => {
        setIsModalOpen(false);
        setIsEditMode(false);
        setEditingId(null);
        setActualStock(0);
        setSystemStock(0);
        setNewItem({
            transactionType: 'IN',
            productId: '',
            itemName: '',
            itemCode: '',
            quantity: 0,
            unit: 'EA',
            unitPrice: 0,
            transactionDate: new Date().toISOString().split('T')[0],
            client: '',
            notes: '',
            lotNo: '',
            deliveryLotNo: ''
        });
        setBatchCommon({
            transactionType: 'IN',
            transactionDate: new Date().toISOString().split('T')[0],
            client: '',
            notes: '',
            boxType: ''
        });
        setBatchItems([{ ...emptyBatchItem }]);
        setActiveBatchDropdown(-1);
        setIsBatchClientCustom(false);
        setIsEditClientCustom(false);
        setAdjustReason('PHYSICAL_COUNT');
    };

    // 재고현황에서 직접 재고조정 시작
    const handleAdjust = (item) => {
        const stock = getSystemStock(item.itemCode, item.itemName);
        setSystemStock(stock);
        setActualStock(stock);
        setNewItem({
            transactionType: 'ADJUST',
            productId: '',
            itemName: item.itemName,
            itemCode: item.itemCode || '',
            quantity: 0,
            unit: item.unit || 'EA',
            unitPrice: parseFloat(item.lastPrice) || 0,
            transactionDate: new Date().toISOString().split('T')[0],
            client: '',
            notes: '',
            lotNo: item.lotNo && item.lotNo !== UNSPECIFIED_LOT ? item.lotNo : '',
            deliveryLotNo: ''
        });
        setIsModalOpen(true);
    };

    // Calculate summary statistics
    const getTodayStats = () => {
        const today = new Date().toISOString().split('T')[0];
        const todayTransactions = (inventoryTransactions || []).filter(
            t => t.transaction_date === today
        );

        const totalIn = todayTransactions
            .filter(t => t.transaction_type === 'IN')
            .reduce((sum, t) => sum + parseFloat(t.total_amount || 0), 0);

        const totalOut = todayTransactions
            .filter(t => t.transaction_type === 'OUT')
            .reduce((sum, t) => sum + parseFloat(t.total_amount || 0), 0);

        return { totalIn, totalOut, net: totalIn - totalOut };
    };

    const stats = getTodayStats();

    // 이번 달 매입/매출 합계
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const monthlyStats = (() => {
        const monthTxs = (inventoryTransactions || []).filter(t => (t.transaction_date || '').startsWith(currentMonth));
        const salesTotal = monthTxs.filter(t => t.transaction_type === 'OUT').reduce((sum, t) => sum + parseFloat(t.total_amount || 0), 0);
        const purchaseTotal = monthTxs.filter(t => t.transaction_type === 'IN').reduce((sum, t) => sum + parseFloat(t.total_amount || 0), 0);
        return { salesTotal, purchaseTotal };
    })();

    // Calculate current inventory status (item_name 기준 그룹핑)
    const getInventoryStatus = () => {
        const stockByName = {};

        (inventoryTransactions || []).forEach(trans => {
            // item_name을 기본 키로 사용하여 코드 유무와 관계없이 같은 품목 그룹핑
            const key = trans.item_name;
            if (!key) return;
            if (!stockByName[key]) {
                stockByName[key] = {
                    itemName: trans.item_name,
                    itemCode: trans.item_code,
                    stock: 0,
                    unit: trans.unit,
                    lastPrice: trans.unit_price
                };
            }

            // item_code가 있으면 업데이트 (빈 값보다 코드가 있는 게 우선)
            if (trans.item_code && !stockByName[key].itemCode) {
                stockByName[key].itemCode = trans.item_code;
            }

            if (trans.transaction_type === 'IN' || trans.transaction_type === 'ADJUST') {
                stockByName[key].stock += parseFloat(trans.quantity);
            } else if (trans.transaction_type === 'OUT') {
                stockByName[key].stock -= parseFloat(trans.quantity);
            }
            stockByName[key].lastPrice = trans.unit_price;
        });

        return Object.values(stockByName);
    };

    const inventoryStatus = getInventoryStatus();

    // LOT 현황 탭에 뿌릴 행 (검색어·잔량 필터 적용, 품목명 → 최초입고일 순)
    const lotRows = React.useMemo(() => {
        const q = lotSearch.trim().toLowerCase();
        return lotLedger
            .filter(r => (lotOnlyRemaining ? r.physicalRemain !== 0 : true))
            .filter(r => !q
                || r.itemName.toLowerCase().includes(q)
                || r.lotNo.toLowerCase().includes(q)
                || (r.itemCode || '').toLowerCase().includes(q))
            .sort((a, b) => {
                const byName = a.itemName.localeCompare(b.itemName, 'ko');
                if (byName !== 0) return byName;
                return (a.firstInDate || '9999').localeCompare(b.firstInDate || '9999');
            });
    }, [lotLedger, lotSearch, lotOnlyRemaining]);

    // ──────────────────────────────────────────────────────────────
    // 실사(재고조사) — LOT 단위로 세고 차이분만 한 번에 조정한다.
    // 품목 전체(LOT 미지정)로 조정하면 차이분이 '(미지정)' 덩어리로 들어가
    // 총 재고만 맞고 LOT별 잔량은 틀어지므로, 여기서는 항상 LOT를 지정해 조정한다.
    // ──────────────────────────────────────────────────────────────
    const [countDate, setCountDate] = useState(new Date().toISOString().split('T')[0]);
    const [countSearch, setCountSearch] = useState('');
    const [countOnlyRemaining, setCountOnlyRemaining] = useState(true);
    const [countInputs, setCountInputs] = useState({});   // key → { counted, note }
    const [isCountSaving, setIsCountSaving] = useState(false);

    const countKey = (r) => `${r.itemName}\u0000${canonicalLot(r.lotNo)}`;

    // 실사하다 장부에 없는 LOT를 발견하면 여기에 담아 표에 끼워 넣는다.
    // 장부수량 0 으로 두면 기존 '차이분 일괄 조정' 경로가 그대로 +수량 ADJUST 를 만든다.
    const [newLots, setNewLots] = useState([]);   // [{ itemName, itemCode, unit, lotNo }]

    const countRows = React.useMemo(() => {
        const q = countSearch.trim().toLowerCase();
        const known = new Set(lotLedger.map(r => countKey(r)));
        const extras = newLots
            .filter(r => !known.has(countKey(r)))   // 등록돼 원장에 생기면 중복으로 남지 않게
            .map(r => ({
                ...r, inQty: 0, outQty: 0, adjustQty: 0, remain: 0,
                physicalRemain: 0, scheduledOutQty: 0, scheduledInQty: 0,
                firstInDate: null, lastOutDate: null, lastPrice: r.lastPrice || 0,
                txCount: 0, isNew: true
            }));
        return [...lotLedger, ...extras]
            // 신규 행은 장부수량이 0 이라 '잔량 있는 LOT만' 필터에 걸리면 안 된다
            // 🔴 실사의 장부수량은 physicalRemain(실물) 이다. remain 은 예약 출고까지 빠진
            //    가용 잔량이라, 그걸로 대조하면 아직 나가지도 않은 물량만큼 '차이'가 생긴다.
            .filter(r => r.isNew || (countOnlyRemaining ? r.physicalRemain !== 0 : true))
            .filter(r => !q
                || r.itemName.toLowerCase().includes(q)
                || r.lotNo.toLowerCase().includes(q)
                || (r.itemCode || '').toLowerCase().includes(q))
            .sort((a, b) => {
                const byName = a.itemName.localeCompare(b.itemName, 'ko');
                if (byName !== 0) return byName;
                return (a.firstInDate || '9999').localeCompare(b.firstInDate || '9999');
            });
    }, [lotLedger, countSearch, countOnlyRemaining]);

    // 실사 시트 컬럼 (내보내기/가져오기 공용 — 라벨로 매칭하므로 양쪽이 같아야 한다)
    const countSheetColumns = [
        { key: 'itemCode', label: '품목코드' },
        { key: 'itemName', label: '품목명' },
        { key: 'lotNo', label: 'LOT' },
        { key: 'unit', label: '단위' },
        { key: 'bookQty', label: '장부수량', format: (v) => parseFloat(v || 0), parse: (v) => parseFloat(v) || 0 },
        { key: 'countedQty', label: '실사수량', parse: (v) => (v === '' || v === null || v === undefined ? '' : parseFloat(v)) },
        { key: 'note', label: '비고' }
    ];

    // 입력된 실사수량 → 차이 집계
    const countDiffs = React.useMemo(() => {
        const out = [];
        countRows.forEach(r => {
            const inp = countInputs[countKey(r)] || {};
            const raw = inp.counted;
            if (raw === '' || raw === null || raw === undefined) return;
            const counted = parseFloat(raw);
            if (!Number.isFinite(counted)) return;
            out.push({
                row: r,
                counted,
                diff: counted - r.physicalRemain,
                note: inp.note || '',
                invalid: counted < 0
            });
        });
        return out;
    }, [countRows, countInputs]);

    const countStats = React.useMemo(() => {
        const changed = countDiffs.filter(d => d.diff !== 0 && !d.invalid);
        return {
            entered: countDiffs.length,
            changed: changed.length,
            invalid: countDiffs.filter(d => d.invalid).length,
            plus: changed.filter(d => d.diff > 0).reduce((a, d) => a + d.diff, 0),
            minus: changed.filter(d => d.diff < 0).reduce((a, d) => a + d.diff, 0)
        };
    }, [countDiffs]);

    // 실사일 이후 거래 — 장부수량에 실사 이후 입출고가 섞여 있다는 뜻이라 경고한다
    const txAfterCountDate = React.useMemo(
        () => (inventoryTransactions || []).filter(t => (t.transaction_date || '') > countDate).length,
        [inventoryTransactions, countDate]
    );

    const setCountValue = (r, field, value) => {
        const k = countKey(r);
        setCountInputs(prev => ({ ...prev, [k]: { ...(prev[k] || {}), [field]: value } }));
    };

    // ── 장부에 없는 LOT 추가 ──
    const [isNewLotOpen, setIsNewLotOpen] = useState(false);
    const [newLotForm, setNewLotForm] = useState({ productId: '', lotNo: '', counted: '', note: '' });

    const openNewLot = () => {
        setNewLotForm({ productId: '', lotNo: suggestLotNo(countDate) || '', counted: '', note: '' });
        setIsNewLotOpen(true);
    };

    const addNewLot = () => {
        const product = (products || []).find(pp => pp.id === newLotForm.productId);
        if (!product) return alert('품목을 선택해주세요.');
        const lotNo = normalizeLot(newLotForm.lotNo);
        const counted = parseFloat(newLotForm.counted);
        if (!Number.isFinite(counted) || counted < 0) return alert('실사수량을 0 이상으로 입력해주세요.');

        const key = `${product.name}\u0000${canonicalLot(lotNo)}`;
        // 이미 장부에 있으면 새로 만들 게 아니라 그 행에 세야 한다
        const exists = lotLedger.find(r => countKey(r) === key);
        if (exists) {
            setIsNewLotOpen(false);
            setCountSearch(product.name);
            setCountOnlyRemaining(false);
            setCountInputs(prev => ({ ...prev, [key]: { counted, note: newLotForm.note } }));
            return alert(
                `이미 장부에 있는 LOT 입니다 (장부수량 ${exists.physicalRemain.toLocaleString()} ${exists.unit}).\n` +
                `새로 만들지 않고 그 행에 실사수량을 채웠습니다.`
            );
        }
        if (newLots.some(r => `${r.itemName}\u0000${canonicalLot(r.lotNo)}` === key)) {
            return alert('이미 추가한 LOT 입니다.');
        }

        setNewLots(prev => [...prev, {
            itemName: product.name,
            itemCode: product.product_code || '',
            unit: product.unit || 'EA',
            lotNo,
            lastPrice: parseFloat(product.unit_price) || 0
        }]);
        setCountInputs(prev => ({ ...prev, [key]: { counted, note: newLotForm.note } }));
        setIsNewLotOpen(false);
    };

    const removeNewLot = (r) => {
        const k = countKey(r);
        setNewLots(prev => prev.filter(x => `${x.itemName}\u0000${canonicalLot(x.lotNo)}` !== k));
        setCountInputs(prev => { const next = { ...prev }; delete next[k]; return next; });
    };

    // 실사 시트(엑셀) 가져오기 → 품목명+LOT으로 맞춰 실사수량을 채운다.
    // 시트에 직접 적어 온 '장부에 없는 LOT'은 신규 LOT 로 추가할지 물어본다.
    const handleCountImport = (rows) => {
        const byKey = {};
        countRows.forEach(r => { byKey[countKey(r)] = r; });
        let hit = 0;
        const missed = [];     // 품목을 못 찾았거나 실사수량이 없는 행
        const addable = [];    // 품목은 있는데 장부에 없는 LOT → 신규로 만들 수 있다
        const next = { ...countInputs };
        rows.forEach(row => {
            const name = (row.itemName || '').toString().trim();
            const code = (row.itemCode || '').toString().trim();
            const lot = normalizeLot(row.lotNo);
            const k = `${name}\u0000${canonicalLot(lot)}`;
            const c = row.countedQty;
            const hasQty = !(c === '' || c === null || c === undefined) && Number.isFinite(parseFloat(c));
            if (!byKey[k]) {
                if (!name) return;
                const prod = (products || []).find(pp => pp.name === name || (code && pp.product_code === code));
                if (prod && hasQty && parseFloat(c) >= 0) {
                    addable.push({ prod, lot, key: k, counted: parseFloat(c), note: (row.note || '').toString() });
                } else {
                    missed.push(`${name} [${lot}]${!hasQty ? ' — 실사수량 없음' : !prod ? ' — 등록되지 않은 품목' : ''}`);
                }
                return;
            }
            if (!hasQty) return;
            next[k] = { ...(next[k] || {}), counted: parseFloat(c), note: (row.note || '').toString() };
            hit += 1;
        });

        // 중복 제거 — 같은 LOT가 시트에 두 번 있거나 이미 추가해 둔 경우
        const seen = new Set(newLots.map(r => `${r.itemName}\u0000${canonicalLot(r.lotNo)}`));
        const fresh = [];
        addable.forEach(a => {
            if (seen.has(a.key)) return;
            seen.add(a.key);
            fresh.push(a);
        });

        let added = 0;
        if (fresh.length > 0) {
            const ok = window.confirm(
                `장부에 없는 LOT ${fresh.length}건이 시트에 있습니다. 신규 LOT 로 추가할까요?\n\n` +
                fresh.slice(0, 12).map(a => `  · ${a.prod.name} [${a.lot}]  ${a.counted.toLocaleString()}`).join('\n') +
                (fresh.length > 12 ? `\n  … 외 ${fresh.length - 12}건` : '') +
                `\n\n추가하면 장부수량 0 인 행으로 들어가고, 일괄 조정 때 그 수량만큼 증가로 등록됩니다.\n` +
                `LOT 번호 오타도 그대로 새 LOT가 되니 확인하세요.`
            );
            if (ok) {
                setNewLots(prev => [...prev, ...fresh.map(a => ({
                    itemName: a.prod.name,
                    itemCode: a.prod.product_code || '',
                    unit: a.prod.unit || 'EA',
                    lotNo: a.lot,
                    lastPrice: parseFloat(a.prod.unit_price) || 0
                }))]);
                fresh.forEach(a => { next[a.key] = { counted: a.counted, note: a.note }; });
                added = fresh.length;
            } else {
                fresh.forEach(a => missed.push(`${a.prod.name} [${a.lot}] — 추가 안 함`));
            }
        }

        setCountInputs(next);
        alert(
            `실사 시트 ${rows.length}행 중 ${hit}건의 실사수량을 채웠습니다.` +
            (added ? `\n신규 LOT ${added}건을 표에 추가했습니다.` : '') +
            (missed.length ? `\n\n건너뛴 행 ${missed.length}건:\n` +
                missed.slice(0, 10).map(m => `  - ${m}`).join('\n') +
                (missed.length > 10 ? `\n  … 외 ${missed.length - 10}건` : '') +
                `\n(검색어·'잔량 있는 LOT만' 필터 때문일 수도 있습니다)` : '')
        );
    };

    // 차이분을 LOT별 ADJUST 로 한 번에 등록
    const handleCountSubmit = async () => {
        if (isCountSaving) return;
        if (countStats.invalid > 0) {
            return alert('실사수량이 음수인 행이 있습니다. 0 이상으로 고쳐주세요.');
        }
        const targets = countDiffs.filter(d => d.diff !== 0);
        if (targets.length === 0) {
            return alert('차이가 있는 LOT가 없습니다.\n실사수량을 입력하면 장부수량과 비교해 차이분만 등록합니다.');
        }
        const reasonLabel = ADJUST_REASONS.find(r => r.code === 'PHYSICAL_COUNT')?.label || '실사 오차';
        const lines = targets.slice(0, 15).map(d =>
            `  - ${d.row.itemName} [${d.row.lotNo}] ${d.row.physicalRemain.toLocaleString()} → ${d.counted.toLocaleString()}` +
            ` (${d.diff > 0 ? '+' : ''}${d.diff.toLocaleString()}${d.row.unit})`
        ).join('\n');
        const ok = window.confirm(
            `실사일 ${countDate} 기준으로 ${targets.length}건의 재고조정을 등록합니다.\n\n` +
            lines + (targets.length > 15 ? `\n  … 외 ${targets.length - 15}건` : '') +
            `\n\n증가 +${countStats.plus.toLocaleString()} / 감소 ${countStats.minus.toLocaleString()}` +
            (txAfterCountDate > 0
                ? `\n\n⚠️ 실사일 이후 거래가 ${txAfterCountDate}건 있습니다. 장부수량에 그 거래가 포함돼 있으니,` +
                  `\n실사 시점 기준으로 맞추려면 실사일을 다시 확인하세요.`
                : '') +
            `\n\n등록할까요?`
        );
        if (!ok) return;

        setIsCountSaving(true);
        const fails = [];
        let done = 0;
        try {
            for (const d of targets) {
                const r = d.row;
                const product = products.find(pp =>
                    (r.itemCode && pp.product_code === r.itemCode) || pp.name === r.itemName
                );
                const price = parseFloat(product?.unit_price ?? r.lastPrice ?? 0) || 0;
                try {
                    await addInventoryTransaction({
                        transaction_type: 'ADJUST',
                        item_name: r.itemName,
                        item_code: r.itemCode || '',
                        quantity: d.diff,
                        unit: r.unit,
                        unit_price: price,
                        transaction_date: countDate,
                        client: '',
                        lot_no: toStoredLot(r.lotNo),
                        delivery_lot_no: null,
                        notes: `[재고조정:PHYSICAL_COUNT] [LOT:${r.lotNo}]${r.isNew ? ' [실사중 발견한 신규 LOT]' : ''} 시스템재고: ${r.physicalRemain} → `
                            + `실제재고: ${d.counted} (차이: ${d.diff > 0 ? '+' : ''}${d.diff})`
                            + ` / 사유: ${reasonLabel} / 실사일 ${countDate}`
                            + `${d.note ? ' / ' + d.note : ''}`
                    }, { reason: reasonLabel, context: 'inventory:physical_count' });
                    done += 1;
                } catch (e) {
                    console.error('실사 조정 등록 실패:', e);
                    fails.push({ item: `${r.itemName} [${r.lotNo}]`, error: e.message || String(e) });
                }
            }
        } finally {
            setIsCountSaving(false);
        }
        setCountInputs({});
        if (fails.length === 0) setNewLots([]);   // 전부 등록됐으면 원장에서 다시 올라온다
        alert(
            `실사 반영 완료 — ${done}건 등록${fails.length ? `, ${fails.length}건 실패` : ''}\n` +
            (fails.length ? fails.map(f => `  - ${f.item}: ${f.error}`).join('\n') + '\n' : '') +
            `\nLOT별로 조정했으므로 LOT 잔량과 총 재고가 함께 맞춰집니다.`
        );
    };

    // 드릴다운: 선택한 LOT의 입출고 이력 (최신순)
    const lotDetailTxs = React.useMemo(() => {
        if (!lotDetail) return [];
        return (inventoryTransactions || [])
            .filter(t => (t.item_name || '').trim() === lotDetail.itemName
                && normalizeLot(t.lot_no) === lotDetail.lotNo)
            .sort((a, b) => (b.transaction_date || '').localeCompare(a.transaction_date || '') || (b.id - a.id));
    }, [inventoryTransactions, lotDetail]);

    return (
        <div className="page-container">
            <div className="page-header-row">
                <div>
                    <h2 className="page-subtitle">입출고 관리</h2>
                    <p className="page-description">볼 조인트 베어링 제품의 입고/출고 현황을 관리합니다.</p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <ExcelToolbar
                        data={filteredTransactions}
                        columns={[
                            { key: 'transaction_date', label: '일자' },
                            { key: 'transaction_type', label: '구분', format: (v) => v === 'IN' ? '입고' : v === 'OUT' ? '출고' : '재고조정' },
                            { key: 'item_code', label: '품목코드' },
                            { key: 'item_name', label: '품목명' },
                            { key: 'lot_no', label: 'LOT', format: (v) => v || '(미지정)' },
                            { key: 'delivery_lot_no', label: '납품LOT' },
                            { key: 'quantity', label: '수량', format: (v) => parseFloat(v) },
                            { key: 'unit', label: '단위' },
                            { key: 'unit_price', label: '단가', format: (v) => parseFloat(v || 0) },
                            { key: 'total_amount', label: '금액', format: (v) => parseFloat(v || 0) },
                            { key: 'client', label: '거래처' },
                            { key: 'box_type', label: '박스종류' },
                            { key: 'box_count', label: '박스수', format: (v) => (v == null || v === '') ? '' : parseFloat(v) },
                            { key: 'bag_count', label: '봉지수', format: (v) => (v == null || v === '') ? '' : parseFloat(v) },
                            { key: 'notes', label: '비고' }
                        ]}
                        fileName="입출고내역"
                    />
                    {can('delivery', 'create') && (
                        <button className="btn-primary" onClick={() => setIsModalOpen(true)}>
                            <Plus size={18} /> 거래 등록
                        </button>
                    )}
                </div>
            </div>

            {/* Summary Cards */}
            <div className="summary-cards">
                <div className="stat-card stat-in">
                    <div className="stat-icon">
                        <TrendingUp size={24} />
                    </div>
                    <div className="stat-content">
                        <div className="stat-label">금일 입고 금액</div>
                        <div className="stat-value">₩{stats.totalIn.toLocaleString()}</div>
                    </div>
                </div>
                <div className="stat-card stat-out">
                    <div className="stat-icon">
                        <TrendingDown size={24} />
                    </div>
                    <div className="stat-content">
                        <div className="stat-label">금일 출고 금액</div>
                        <div className="stat-value">₩{stats.totalOut.toLocaleString()}</div>
                    </div>
                </div>
                <div className="stat-card stat-net">
                    <div className="stat-icon">
                        <Package size={24} />
                    </div>
                    <div className="stat-content">
                        <div className="stat-label">금일 순변동</div>
                        <div className="stat-value" style={{ color: stats.net >= 0 ? 'var(--primary)' : 'var(--accent-deep)' }}>
                            {stats.net >= 0 ? '+' : ''}₩{stats.net.toLocaleString()}
                        </div>
                    </div>
                </div>
            </div>

            {/* 이번 달 매입/매출 합계 */}
            <div className="summary-cards" style={{ marginBottom: '0.5rem' }}>
                <div className="stat-card stat-in">
                    <div className="stat-icon"><TrendingUp size={24} /></div>
                    <div className="stat-content">
                        <div className="stat-label">이번 달 총 매입 (입고)</div>
                        <div className="stat-value" style={{ color: 'var(--success)' }}>₩{monthlyStats.purchaseTotal.toLocaleString()}</div>
                    </div>
                </div>
                <div className="stat-card stat-out">
                    <div className="stat-icon"><TrendingDown size={24} /></div>
                    <div className="stat-content">
                        <div className="stat-label">이번 달 총 매출 (출고)</div>
                        <div className="stat-value" style={{ color: 'var(--success)' }}>₩{monthlyStats.salesTotal.toLocaleString()}</div>
                    </div>
                </div>
            </div>

            {/* 납품 LOT 불일치 경고 — 출고 LOT ≠ 납품서 LOT 인 건이 있으면 항상 띄운다 */}
            {lotMismatches.length > 0 && (
                <div className="lot-warn-banner">
                    <AlertTriangle size={18} />
                    <div style={{ flex: 1 }}>
                        <strong>납품 LOT 불일치 {lotMismatches.length}건</strong>
                        <div style={{ fontSize: '0.82rem', marginTop: '2px', opacity: 0.9 }}>
                            {lotMismatches.slice(0, 3).map(t => (
                                <div key={t.id}>
                                    {t.transaction_date} {t.item_name} — 시스템 [{normalizeLot(t.lot_no)}] ↔ 납품서 [{t.delivery_lot_no}]
                                </div>
                            ))}
                            {lotMismatches.length > 3 && <div>… 외 {lotMismatches.length - 3}건</div>}
                        </div>
                    </div>
                    <button className="adjust-btn" style={{ background: 'var(--bg-card)', color: 'var(--danger)', borderColor: 'var(--danger-soft)' }}
                        onClick={() => { setActiveTab('out'); setItemFilter('all'); }}>
                        출고 내역 보기
                    </button>
                </div>
            )}

            {/* Tabs */}
            <div className="tabs">
                <button
                    className={`tab ${activeTab === 'all' ? 'active' : ''}`}
                    onClick={() => setActiveTab('all')}
                >
                    전체
                </button>
                <button
                    className={`tab ${activeTab === 'in' ? 'active' : ''}`}
                    onClick={() => setActiveTab('in')}
                >
                    입고
                </button>
                <button
                    className={`tab ${activeTab === 'out' ? 'active' : ''}`}
                    onClick={() => setActiveTab('out')}
                >
                    출고
                </button>
                <button
                    className={`tab ${activeTab === 'adjust' ? 'active' : ''}`}
                    onClick={() => setActiveTab('adjust')}
                >
                    재고조정
                </button>
                <button
                    className={`tab ${activeTab === 'status' ? 'active' : ''}`}
                    onClick={() => setActiveTab('status')}
                >
                    재고현황
                </button>
                <button
                    className={`tab ${activeTab === 'lot' ? 'active' : ''}`}
                    onClick={() => setActiveTab('lot')}
                >
                    LOT 현황
                </button>
                <button
                    className={`tab ${activeTab === 'count' ? 'active' : ''}`}
                    onClick={() => setActiveTab('count')}
                >
                    실사
                </button>
                <button
                    className={`tab ${activeTab === 'valuation' ? 'active' : ''}`}
                    onClick={() => setActiveTab('valuation')}
                >
                    재고 평가
                </button>
            </div>

            {/* Date Range + Item Filter */}
            {activeTab !== 'status' && activeTab !== 'valuation' && activeTab !== 'lot' && activeTab !== 'count' && (
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <DateRangePicker onApply={handleDateRangeApply} />
                    <div className="item-filter">
                        <Search size={15} />
                        <select value={itemFilter} onChange={(e) => setItemFilter(e.target.value)} title="특정 품목만 조회">
                            <option value="all">전체 품목</option>
                            {itemOptions.map(name => (
                                <option key={name} value={name}>{name}</option>
                            ))}
                        </select>
                        {itemFilter !== 'all' && (
                            <button className="item-filter-clear" onClick={() => setItemFilter('all')} title="품목 필터 해제">✕</button>
                        )}
                    </div>
                    {itemFilter !== 'all' && (
                        <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                            「{itemFilter}」 {filteredTransactions.length}건
                        </span>
                    )}
                </div>
            )}

            {/* 조회 기간·품목 합계 (필터 결과 기준) */}
            {activeTab !== 'status' && activeTab !== 'valuation' && activeTab !== 'lot' && activeTab !== 'count' && filteredTransactions.length > 0 && (
                <div className="filtered-summary-bar" style={{
                    display: 'flex', gap: '1.5rem', flexWrap: 'wrap', alignItems: 'center',
                    padding: '0.65rem 1rem', margin: '0.5rem 0',
                    background: 'var(--surface, var(--bg-subtle))', border: '1px solid var(--border, var(--border))',
                    borderRadius: '8px', fontSize: '0.9rem'
                }}>
                    <span style={{ fontWeight: 700, color: 'var(--text-muted, var(--text-muted))' }}>
                        조회 합계 ({filteredTransactions.length}건)
                    </span>
                    {(activeTab === 'all' || activeTab === 'in') && (
                        <span style={{ color: 'var(--success)' }}>
                            입고 <strong>{filteredSummary.inQty.toLocaleString()}{filteredSummary.unit ? ' ' + filteredSummary.unit : ''}</strong>
                            {' / '}₩<strong>{filteredSummary.inAmount.toLocaleString()}</strong>
                        </span>
                    )}
                    {(activeTab === 'all' || activeTab === 'out') && (
                        <span style={{ color: 'var(--success)' }}>
                            출고 <strong>{filteredSummary.outQty.toLocaleString()}{filteredSummary.unit ? ' ' + filteredSummary.unit : ''}</strong>
                            {' / '}₩<strong>{filteredSummary.outAmount.toLocaleString()}</strong>
                        </span>
                    )}
                    {(activeTab === 'all' || activeTab === 'adjust') && filteredSummary.adjustQty !== 0 && (
                        <span style={{ color: 'var(--danger)' }}>
                            재고조정 <strong>{filteredSummary.adjustQty > 0 ? '+' : ''}{filteredSummary.adjustQty.toLocaleString()}{filteredSummary.unit ? ' ' + filteredSummary.unit : ''}</strong>
                        </span>
                    )}
                    {[
                        { label: '출고 박스', boxes: filteredSummary.boxesOut, bag: filteredSummary.bagOut, color: 'var(--primary)' },
                        { label: '입고 박스', boxes: filteredSummary.boxesIn, bag: filteredSummary.bagIn, color: 'var(--primary)' }
                    ].filter(g => Object.keys(g.boxes).length > 0).map(g => (
                        <span key={g.label} style={{ color: g.color }}>
                            {g.label}{' '}
                            {Object.entries(g.boxes)
                                .sort((a, b) => b[1] - a[1])
                                .map(([k, v]) => `${k}${FREE_BOX_TYPES.includes(k) ? '(무상)' : ''} ${v.toLocaleString()}개`)
                                .join(' · ')}
                            {g.bag > 0 && <> / 비닐 <strong>{g.bag.toLocaleString()}봉</strong></>}
                        </span>
                    ))}
                </div>
            )}

            {/* Transaction Table / Inventory Status / LOT / Valuation */}
            {activeTab === 'lot' ? (
                <div className="inventory-status-table">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
                        <h3 className="section-title" style={{ margin: 0 }}>
                            <Layers size={17} style={{ verticalAlign: '-3px', marginRight: '6px' }} />
                            LOT별 재고 현황
                        </h3>
                        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
                            <div className="item-filter">
                                <Search size={15} />
                                <input
                                    value={lotSearch}
                                    onChange={(e) => setLotSearch(e.target.value)}
                                    placeholder="품목명 / LOT 검색"
                                    style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: '0.9rem', width: '180px' }}
                                />
                                {lotSearch && (
                                    <button className="item-filter-clear" onClick={() => setLotSearch('')} title="검색 해제">✕</button>
                                )}
                            </div>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem', color: 'var(--text-muted)', cursor: 'pointer' }}>
                                <input type="checkbox" checked={lotOnlyRemaining} onChange={(e) => setLotOnlyRemaining(e.target.checked)} />
                                잔량 있는 LOT만
                            </label>
                            <ExcelToolbar
                                data={lotRows}
                                columns={[
                                    { key: 'itemCode', label: '품목코드' },
                                    { key: 'itemName', label: '품목명' },
                                    { key: 'lotNo', label: 'LOT' },
                                    { key: 'inQty', label: '입고', format: (v) => parseFloat(v || 0) },
                                    { key: 'outQty', label: '출고', format: (v) => parseFloat(v || 0) },
                                    { key: 'adjustQty', label: '조정', format: (v) => parseFloat(v || 0) },
                                    { key: 'physicalRemain', label: '잔량(실물)', format: (v) => parseFloat(v || 0) },
                                    { key: 'scheduledOutQty', label: '예약출고', format: (v) => parseFloat(v || 0) },
                                    { key: 'scheduledInQty', label: '예약입고', format: (v) => parseFloat(v || 0) },
                                    { key: 'remain', label: '가용잔량', format: (v) => parseFloat(v || 0) },
                                    { key: 'unit', label: '단위' },
                                    { key: 'firstInDate', label: '최초입고일' },
                                    { key: 'lastOutDate', label: '최근출고일' }
                                ]}
                                fileName="LOT별재고현황"
                                showTemplate={false}
                            />
                        </div>
                    </div>

                    {/* LOT 요약 */}
                    <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', padding: '0.65rem 1rem', marginBottom: '1rem', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '0.9rem' }}>
                        <span><strong>{lotRows.length}</strong> LOT</span>
                        <span style={{ color: 'var(--success)' }}>잔량 보유 <strong>{lotRows.filter(r => r.physicalRemain > 0).length}</strong></span>
                        <span style={{ color: 'var(--text-muted)' }}>소진 <strong>{lotRows.filter(r => r.physicalRemain === 0).length}</strong></span>
                        {lotRows.some(r => r.physicalRemain < 0) && (
                            <span style={{ color: 'var(--danger)' }}>마이너스 <strong>{lotRows.filter(r => r.physicalRemain < 0).length}</strong></span>
                        )}
                        <span style={{ color: 'var(--success)' }}>총 잔량 <strong>{lotRows.reduce((sum, r) => sum + r.physicalRemain, 0).toLocaleString()}</strong></span>
                    </div>

                    <div style={{ overflowX: 'auto' }}>
                        <table className="inv-status-tbl" style={{ width: '100%', borderCollapse: 'collapse', background: 'var(--bg-card)', fontSize: '0.9rem' }}>
                            <thead>
                                <tr style={{ background: 'var(--bg-subtle)', borderBottom: '2px solid var(--border)' }}>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>품목코드</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>품목명</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>LOT</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>입고</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>출고</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>조정</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>잔량</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 600 }}>최초입고</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 600 }}>경과</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 600 }}>상태</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'center', fontWeight: 600 }}>이력</th>
                                </tr>
                            </thead>
                            <tbody>
                                {lotRows.length === 0 && (
                                    <tr><td colSpan={11} style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-subtle)' }}>
                                        표시할 LOT가 없습니다. 입고 등록 시 LOT 번호를 입력하면 여기에 쌓입니다.
                                    </td></tr>
                                )}
                                {lotRows.map((r) => {
                                    const age = lotAgeDays(r.firstInDate);
                                    return (
                                        <tr key={`${r.itemName}|${r.lotNo}`} style={{ borderBottom: '1px solid var(--bg-subtle)' }}>
                                            <td style={{ padding: '0.7rem', color: 'var(--text-muted)' }}>{r.itemCode || '-'}</td>
                                            <td style={{ padding: '0.7rem', fontWeight: 600 }}>{r.itemName}</td>
                                            <td style={{ padding: '0.7rem' }}>
                                                <span className={`lot-chip ${r.lotNo === UNSPECIFIED_LOT ? 'lot-none' : ''}`}
                                                    title={lotDateLabel(r.lotNo) ? `제조 ${lotDateLabel(r.lotNo)}` : undefined}>{r.lotNo}</span>
                                                {lotDateLabel(r.lotNo) && (
                                                    <div style={{ fontSize: '0.7rem', color: 'var(--text-subtle)', marginTop: '2px' }}>제조 {lotDateLabel(r.lotNo)}</div>
                                                )}
                                            </td>
                                            <td style={{ padding: '0.7rem', textAlign: 'right', color: 'var(--success)' }}>{r.inQty.toLocaleString()}</td>
                                            <td style={{ padding: '0.7rem', textAlign: 'right', color: 'var(--success)' }}>{r.outQty.toLocaleString()}</td>
                                            <td style={{ padding: '0.7rem', textAlign: 'right', color: r.adjustQty ? 'var(--accent-deep)' : 'var(--border-strong)' }}>
                                                {r.adjustQty ? `${r.adjustQty > 0 ? '+' : ''}${r.adjustQty.toLocaleString()}` : '-'}
                                            </td>
                                            <td style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 700, color: r.physicalRemain > 0 ? 'var(--primary)' : r.physicalRemain < 0 ? 'var(--accent-deep)' : 'var(--text-subtle)' }}>
                                                {r.physicalRemain.toLocaleString()} {r.unit}
                                                {(r.scheduledOutQty > 0 || r.scheduledInQty > 0) && (
                                                    <div className="sched-note" style={{ fontSize: '0.7rem', fontWeight: 600, marginTop: 2 }}
                                                        title="아직 날짜가 오지 않은 예약 건입니다. 실물 잔량에는 포함돼 있고, 추가 출고 가능량에서는 빠져 있습니다.">
                                                        {r.scheduledOutQty > 0 && `예약출고 ${r.scheduledOutQty.toLocaleString()}`}
                                                        {r.scheduledOutQty > 0 && r.scheduledInQty > 0 && ' · '}
                                                        {r.scheduledInQty > 0 && `예약입고 ${r.scheduledInQty.toLocaleString()}`}
                                                        <br />가용 {r.remain.toLocaleString()}
                                                    </div>
                                                )}
                                            </td>
                                            <td style={{ padding: '0.7rem', textAlign: 'center', color: 'var(--text-muted)' }}>{r.firstInDate || '-'}</td>
                                            <td style={{ padding: '0.7rem', textAlign: 'center', color: age != null && age > 180 ? 'var(--accent-deep)' : 'var(--text-muted)' }}>
                                                {age != null ? `${age}일` : '-'}
                                            </td>
                                            <td style={{ padding: '0.7rem', textAlign: 'center' }}>
                                                {r.physicalRemain < 0
                                                    ? <span className="lot-status neg">마이너스</span>
                                                    : r.physicalRemain === 0
                                                        ? <span className="lot-status done">소진</span>
                                                        : <span className="lot-status live">잔량</span>}
                                            </td>
                                            <td style={{ padding: '0.7rem', textAlign: 'center' }}>
                                                <button className="adjust-btn" style={{ background: 'var(--primary-soft)', color: 'var(--primary)', borderColor: 'var(--primary-soft)' }}
                                                    onClick={() => setLotDetail({ itemName: r.itemName, lotNo: r.lotNo })} title="이 LOT의 입출고 이력">
                                                    <Layers size={13} /> 이력
                                                </button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : activeTab === 'count' ? (
                <div className="inventory-status-table">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
                        <h3 className="section-title" style={{ margin: 0 }}>
                            <ClipboardCheck size={17} style={{ verticalAlign: '-3px', marginRight: '6px' }} />
                            재고 실사 (LOT 단위)
                        </h3>
                        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                                실사일
                                <input type="date" className="form-input" value={countDate}
                                    onChange={(e) => setCountDate(e.target.value)}
                                    style={{ padding: '0.35rem 0.5rem', fontSize: '0.85rem' }} />
                            </label>
                            <div className="item-filter">
                                <Search size={15} />
                                <input value={countSearch} onChange={(e) => setCountSearch(e.target.value)}
                                    placeholder="품목·LOT 검색" style={{ border: 'none', outline: 'none', fontSize: '0.85rem', width: '150px' }} />
                                {countSearch && (
                                    <button className="item-filter-clear" onClick={() => setCountSearch('')} title="검색 해제">✕</button>
                                )}
                            </div>
                            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem', color: 'var(--text-muted)', cursor: 'pointer' }}>
                                <input type="checkbox" checked={countOnlyRemaining}
                                    onChange={(e) => setCountOnlyRemaining(e.target.checked)} />
                                잔량 있는 LOT만
                            </label>
                            {can('delivery', 'create') && (
                                <button className="btn-secondary" onClick={openNewLot}
                                    style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.85rem', padding: '0.4rem 0.7rem' }}>
                                    <Plus size={15} /> LOT 추가
                                </button>
                            )}
                            <ExcelToolbar
                                data={countRows.map(r => ({
                                    itemCode: r.itemCode, itemName: r.itemName, lotNo: r.lotNo, unit: r.unit,
                                    bookQty: r.physicalRemain,
                                    countedQty: (countInputs[countKey(r)] || {}).counted ?? '',
                                    note: (countInputs[countKey(r)] || {}).note ?? ''
                                }))}
                                columns={countSheetColumns}
                                fileName="재고실사시트"
                                onImport={handleCountImport}
                                showTemplate={false}
                            />
                        </div>
                    </div>

                    <div style={{ padding: '0.7rem 1rem', marginBottom: '1rem', background: 'var(--info-soft)', border: '1px solid var(--primary-soft)', borderRadius: 8, fontSize: '0.85rem', color: 'var(--info)', lineHeight: 1.7 }}>
                        <strong>진행 방법</strong> — ① 엑셀 내보내기로 실사 시트를 뽑아 현장에서 LOT별로 센다
                        (시트의 <strong>실사수량</strong> 열에 적는다) → ② 엑셀 가져오기로 올리거나 아래 표에 직접 입력
                        → ③ 차이 있는 LOT만 한 번에 등록. <strong>LOT를 지정해 조정</strong>하므로 LOT 잔량과 총 재고가 함께 맞습니다.
                        <br />LOT 표식이 없는 옛 재고는 <strong>(미지정)</strong> 행에 세면 됩니다. 센 결과가 장부와 같으면 등록되지 않습니다.
                        <br />현장에 <strong>장부에 없는 LOT</strong>가 있으면 <strong>[+ LOT 추가]</strong>로 만들어 세면 됩니다 (장부수량 0 → 실사수량만큼 증가 조정).
                    </div>

                    {txAfterCountDate > 0 && (
                        <div style={{ padding: '0.6rem 1rem', marginBottom: '1rem', background: 'var(--warning-soft)', border: '1px solid var(--accent-deep)', borderRadius: 8, fontSize: '0.85rem', color: 'var(--warning)' }}>
                            ⚠️ 실사일({countDate}) <strong>이후</strong> 거래가 {txAfterCountDate}건 있습니다.
                            아래 장부수량에는 그 거래가 포함돼 있으니, 실사 시점으로 맞추려면 실사일을 확인하세요.
                        </div>
                    )}

                    <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', padding: '0.65rem 1rem', marginBottom: '1rem', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 8, fontSize: '0.9rem' }}>
                        <span><strong>{countRows.length}</strong> LOT</span>
                        {newLots.length > 0 && <span style={{ color: 'var(--primary)' }}>신규 <strong>{newLots.length}</strong></span>}
                        <span style={{ color: 'var(--text-muted)' }}>입력 <strong>{countStats.entered}</strong></span>
                        <span style={{ color: countStats.changed ? 'var(--accent-deep)' : 'var(--text-subtle)' }}>차이 <strong>{countStats.changed}</strong></span>
                        {countStats.plus > 0 && <span style={{ color: 'var(--success)' }}>증가 <strong>+{countStats.plus.toLocaleString()}</strong></span>}
                        {countStats.minus < 0 && <span style={{ color: 'var(--danger)' }}>감소 <strong>{countStats.minus.toLocaleString()}</strong></span>}
                        {countStats.invalid > 0 && <span style={{ color: 'var(--danger)' }}>⚠ 음수 입력 <strong>{countStats.invalid}</strong></span>}
                        <span style={{ marginLeft: 'auto' }}>
                            {can('delivery', 'create') && (
                                <button className="btn-primary" disabled={isCountSaving || countStats.changed === 0}
                                    onClick={handleCountSubmit}
                                    style={{ opacity: (isCountSaving || countStats.changed === 0) ? 0.5 : 1 }}>
                                    {isCountSaving ? '등록 중...' : `차이 ${countStats.changed}건 일괄 조정`}
                                </button>
                            )}
                        </span>
                    </div>

                    <div style={{ overflowX: 'auto' }}>
                        <table className="inv-status-tbl" style={{ width: '100%', borderCollapse: 'collapse', background: 'var(--bg-card)', fontSize: '0.9rem' }}>
                            <thead>
                                <tr style={{ background: 'var(--bg-subtle)', borderBottom: '2px solid var(--border)' }}>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>품목코드</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>품목명</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>LOT</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>장부수량</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>실사수량</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'right', fontWeight: 600 }}>차이</th>
                                    <th style={{ padding: '0.7rem', textAlign: 'left', fontWeight: 600 }}>비고</th>
                                </tr>
                            </thead>
                            <tbody>
                                {countRows.length === 0 ? (
                                    <tr><td colSpan={7} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-subtle)' }}>
                                        표시할 LOT가 없습니다.
                                    </td></tr>
                                ) : countRows.map(r => {
                                    const inp = countInputs[countKey(r)] || {};
                                    const raw = inp.counted;
                                    const has = !(raw === '' || raw === null || raw === undefined);
                                    const counted = has ? parseFloat(raw) : null;
                                    const bad = has && (!Number.isFinite(counted) || counted < 0);
                                    const diff = (has && !bad) ? counted - r.physicalRemain : null;
                                    return (
                                        <tr key={countKey(r)} style={{ borderBottom: '1px solid var(--border)', background: diff ? 'var(--danger-soft)' : r.isNew ? 'var(--primary-soft)' : undefined }}>
                                            <td style={{ padding: '0.5rem 0.7rem', color: 'var(--text-muted)' }}>{r.itemCode || '-'}</td>
                                            <td style={{ padding: '0.5rem 0.7rem' }}>{r.itemName}</td>
                                            <td style={{ padding: '0.5rem 0.7rem' }}>
                                                {r.lotNo === UNSPECIFIED_LOT
                                                    ? <span style={{ color: 'var(--text-subtle)' }}>{r.lotNo}</span>
                                                    : <strong>{r.lotNo}</strong>}
                                                {lotDateLabel(r.lotNo) && (
                                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-subtle)' }}> ({lotDateLabel(r.lotNo)})</span>
                                                )}
                                                {r.isNew && (
                                                    <>
                                                        <span style={{ marginLeft: 6, fontSize: '0.7rem', fontWeight: 700, color: 'var(--primary)', background: 'var(--primary-soft)', border: '1px solid var(--primary-soft)', borderRadius: 4, padding: '1px 5px' }}>신규</span>
                                                        <button onClick={() => removeNewLot(r)} title="추가한 LOT 빼기"
                                                            style={{ marginLeft: 4, border: 'none', background: 'none', cursor: 'pointer', color: 'var(--text-subtle)', fontSize: '0.8rem' }}>✕</button>
                                                    </>
                                                )}
                                            </td>
                                            <td style={{ padding: '0.5rem 0.7rem', textAlign: 'right' }}>{r.physicalRemain.toLocaleString()} {r.unit}</td>
                                            <td style={{ padding: '0.5rem 0.7rem', textAlign: 'right' }}>
                                                <input type="number" min="0" className="form-input"
                                                    value={raw ?? ''}
                                                    onChange={(e) => setCountValue(r, 'counted', e.target.value)}
                                                    onFocus={(e) => e.target.select()}
                                                    placeholder="—"
                                                    style={{ width: '110px', textAlign: 'right', padding: '0.3rem 0.45rem', fontSize: '0.85rem', borderColor: bad ? 'var(--danger-soft)' : undefined }} />
                                            </td>
                                            <td style={{ padding: '0.5rem 0.7rem', textAlign: 'right', fontWeight: 700, color: diff > 0 ? 'var(--primary)' : diff < 0 ? 'var(--accent-deep)' : 'var(--text-subtle)' }}>
                                                {bad ? '입력오류' : diff == null ? '-' : `${diff > 0 ? '+' : ''}${diff.toLocaleString()}`}
                                            </td>
                                            <td style={{ padding: '0.5rem 0.7rem' }}>
                                                <input className="form-input" value={inp.note ?? ''}
                                                    onChange={(e) => setCountValue(r, 'note', e.target.value)}
                                                    placeholder="차이 사유 등"
                                                    style={{ width: '180px', padding: '0.3rem 0.45rem', fontSize: '0.85rem' }} />
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            ) : activeTab === 'valuation' ? (
                <InventoryValuation />
            ) : activeTab === 'status' ? (
                <div className="inventory-status-table">
                    <h3 className="section-title">현재 재고 현황</h3>
                    <div style={{ overflowX: 'auto' }}>
                    <table className="inv-status-tbl" style={{ width: '100%', borderCollapse: 'collapse', background: 'var(--bg-card)' }}>
                        <thead>
                            <tr style={{ background: 'var(--bg-subtle)', borderBottom: '2px solid var(--border)' }}>
                                <th style={{ padding: '0.75rem', textAlign: 'left', fontWeight: 600 }}>품목코드</th>
                                <th style={{ padding: '0.75rem', textAlign: 'left', fontWeight: 600 }}>품목명</th>
                                <th style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 600 }}>재고수량</th>
                                <th style={{ padding: '0.75rem', textAlign: 'right', fontWeight: 600 }}>최근단가</th>
                                <th style={{ padding: '0.75rem', textAlign: 'center', fontWeight: 600 }}>LOT</th>
                                <th style={{ padding: '0.75rem', textAlign: 'center', fontWeight: 600 }}>재고조정</th>
                            </tr>
                        </thead>
                        <tbody>
                            {inventoryStatus.map((item, idx) => (
                                <tr key={idx} style={{ borderBottom: '1px solid var(--bg-subtle)' }}>
                                    <td style={{ padding: '0.75rem' }}>{item.itemCode || '-'}</td>
                                    <td className="inv-item-name" style={{ padding: '0.75rem', fontWeight: 600 }}>{item.itemName}</td>
                                    <td style={{
                                        padding: '0.75rem',
                                        textAlign: 'right',
                                        fontWeight: 600,
                                        color: item.stock > 0 ? 'var(--primary)' : item.stock < 0 ? 'var(--accent-deep)' : 'var(--text-muted)'
                                    }}>
                                        {parseFloat(item.stock).toLocaleString()}<span className="inv-unit">{item.unit}</span>
                                    </td>
                                    <td style={{ padding: '0.75rem', textAlign: 'right', color: 'var(--text-muted)' }}>
                                        ₩{parseFloat(item.lastPrice || 0).toLocaleString()}
                                    </td>
                                    <td style={{ padding: '0.75rem', textAlign: 'center' }}>
                                        {(() => {
                                            const lots = getLotsForItem(lotLedger, item.itemName, { onlyRemaining: true });
                                            const named = lots.filter(l => l.lotNo !== UNSPECIFIED_LOT);
                                            return (
                                                <button className="adjust-btn" style={{ background: 'var(--primary-soft)', color: 'var(--primary)', borderColor: 'var(--primary-soft)' }}
                                                    onClick={() => { setActiveTab('lot'); setLotSearch(item.itemName); setLotOnlyRemaining(true); }}
                                                    title="이 품목의 LOT별 잔량 보기">
                                                    <Layers size={13} /> {named.length ? `${named.length}개` : '미지정'}
                                                </button>
                                            );
                                        })()}
                                    </td>
                                    <td style={{ padding: '0.75rem', textAlign: 'center' }}>
                                        <button
                                            className="adjust-btn"
                                            onClick={() => handleAdjust(item)}
                                            title="재고조정"
                                        >
                                            <RefreshCw size={14} /> 조정
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    </div>
                </div>
            ) : (
                <Table
                    columns={columns}
                    data={filteredTransactions}
                    pageSize={50}
                    actions={(row) => (
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                            {can('delivery', 'update') && (
                                <button className="icon-btn" onClick={() => handleEdit(row)} title="수정">
                                    <Edit size={16} />
                                </button>
                            )}
                            {can('delivery', 'delete') && (
                                <button className="icon-btn delete-btn" onClick={() => handleDelete(row)} title="삭제">
                                    <Trash2 size={16} />
                                </button>
                            )}
                        </div>
                    )}
                />
            )}

            {/* LOT 이력 모달 — 이 LOT로 들어오고 나간 내역 전체 */}
            <Modal
                title={lotDetail ? `LOT 이력 — ${lotDetail.itemName} [${lotDetail.lotNo}]` : 'LOT 이력'}
                isOpen={!!lotDetail}
                onClose={() => setLotDetail(null)}
            >
                {lotDetail && (() => {
                    const inQty = lotDetailTxs.filter(t => t.transaction_type === 'IN').reduce((a, t) => a + (parseFloat(t.quantity) || 0), 0);
                    const outQty = lotDetailTxs.filter(t => t.transaction_type === 'OUT').reduce((a, t) => a + (parseFloat(t.quantity) || 0), 0);
                    const adjQty = lotDetailTxs.filter(t => t.transaction_type === 'ADJUST').reduce((a, t) => a + (parseFloat(t.quantity) || 0), 0);
                    const unit = lotDetailTxs[0]?.unit || 'EA';
                    return (
                        <>
                            <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', padding: '0.7rem 1rem', marginBottom: '0.9rem', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: '8px', fontSize: '0.9rem' }}>
                                <span style={{ color: 'var(--success)' }}>입고 <strong>{inQty.toLocaleString()}</strong></span>
                                <span style={{ color: 'var(--success)' }}>출고 <strong>{outQty.toLocaleString()}</strong></span>
                                {adjQty !== 0 && <span style={{ color: 'var(--danger)' }}>조정 <strong>{adjQty > 0 ? '+' : ''}{adjQty.toLocaleString()}</strong></span>}
                                <span style={{ fontWeight: 700 }}>잔량 <strong>{(inQty - outQty + adjQty).toLocaleString()} {unit}</strong></span>
                            </div>
                            <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.86rem' }}>
                                    <thead>
                                        <tr style={{ background: 'var(--bg-subtle)', borderBottom: '2px solid var(--border)' }}>
                                            <th style={{ padding: '0.5rem', textAlign: 'left' }}>일자</th>
                                            <th style={{ padding: '0.5rem', textAlign: 'center' }}>구분</th>
                                            <th style={{ padding: '0.5rem', textAlign: 'right' }}>수량</th>
                                            <th style={{ padding: '0.5rem', textAlign: 'left' }}>거래처</th>
                                            <th style={{ padding: '0.5rem', textAlign: 'left' }}>납품LOT</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {lotDetailTxs.map(t => (
                                            <tr key={t.id} style={{ borderBottom: '1px solid var(--bg-subtle)' }}>
                                                <td style={{ padding: '0.5rem' }}>{t.transaction_date}</td>
                                                <td style={{ padding: '0.5rem', textAlign: 'center' }}>
                                                    <span className={`type-badge ${t.transaction_type === 'IN' ? 'type-in' : t.transaction_type === 'ADJUST' ? 'type-adjust' : 'type-out'}`} style={{ fontSize: '0.75rem' }}>
                                                        {t.transaction_type === 'IN' ? '입고' : t.transaction_type === 'ADJUST' ? '조정' : '출고'}
                                                    </span>
                                                </td>
                                                <td style={{ padding: '0.5rem', textAlign: 'right', fontWeight: 600 }}>
                                                    {parseFloat(t.quantity).toLocaleString()} {t.unit}
                                                </td>
                                                <td style={{ padding: '0.5rem', color: 'var(--text-muted)' }}>{t.client || '-'}</td>
                                                <td style={{ padding: '0.5rem' }}>
                                                    {(() => {
                                                        const st = deliveryLotStatus(t);
                                                        if (st === 'ok') return <span className="lot-match ok"><CheckCircle2 size={13} /> {t.delivery_lot_no}</span>;
                                                        if (st === 'mismatch') return <span className="lot-match bad"><AlertTriangle size={13} /> {t.delivery_lot_no}</span>;
                                                        if (st === 'pending') return <span className="lot-match wait">{t.delivery_lot_no} 대조대기</span>;
                                                        return <span style={{ color: 'var(--text-subtle)' }}>-</span>;
                                                    })()}
                                                </td>
                                            </tr>
                                        ))}
                                        {lotDetailTxs.length === 0 && (
                                            <tr><td colSpan={5} style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--text-subtle)' }}>이력이 없습니다.</td></tr>
                                        )}
                                    </tbody>
                                </table>
                            </div>
                            <div className="modal-actions">
                                <button className="btn-cancel" onClick={() => setLotDetail(null)}>닫기</button>
                            </div>
                        </>
                    );
                })()}
            </Modal>

            {/* 바코드 스캐너 모달 (Phase 4b) */}
            <BarcodeScannerModal
                isOpen={isScannerOpen}
                onClose={() => { setIsScannerOpen(false); setScannerTargetIdx(-1); }}
                onScan={handleScanResult}
                title="제품 바코드/QR 스캔"
            />

            {/* Transaction Modal */}
            <Modal
                title={isEditMode ? '거래 수정' : '거래 일괄 등록'}
                isOpen={isModalOpen}
                onClose={resetForm}
            >
                {isEditMode ? (
                    /* ──── 수정 모드: 단일 품목 ──── */
                    <>
                        <div className="form-group">
                            <label className="form-label">거래 구분</label>
                            <select className="form-input" value={newItem.transactionType}
                                onChange={(e) => setNewItem({ ...newItem, transactionType: e.target.value, productId: '', itemName: '', itemCode: '', unitPrice: 0, lotNo: '', deliveryLotNo: '' })}>
                                <option value="IN">입고</option>
                                <option value="OUT">출고</option>
                                <option value="ADJUST">재고조정</option>
                            </select>
                        </div>
                        <div className="form-group">
                            <label className="form-label">제품 선택 *</label>
                            <select className="form-input" value={newItem.productId}
                                onChange={(e) => {
                                    handleProductSelect(e.target.value);
                                    if (newItem.transactionType === 'ADJUST') {
                                        const product = products.find(p => p.id === e.target.value);
                                        if (product) {
                                            const stock = getSystemStock(product.product_code, product.name);
                                            setSystemStock(stock);
                                            setActualStock(stock);
                                        }
                                    }
                                }}>
                                <option value="">제품을 선택하세요</option>
                                {products.filter(p => p.status !== '단종').map(p => (
                                    <option key={p.id} value={p.id}>
                                        {p.product_code ? `[${p.product_code}] ` : ''}{p.name} ({p.model || '규격 없음'}) {p.unit_price ? `- ₩${Number(p.unit_price).toLocaleString()}` : ''}
                                    </option>
                                ))}
                            </select>
                        </div>
                        {newItem.transactionType === 'ADJUST' ? (
                            <>
                                <div className="form-group">
                                    <label className="form-label">조정 대상 LOT</label>
                                    <select className="form-input" value={newItem.lotNo}
                                        onChange={(e) => {
                                            const lot = e.target.value;
                                            setNewItem(prev => ({ ...prev, lotNo: lot }));
                                            setAdjustStockFor(newItem.itemName, newItem.itemCode, lot);
                                        }}>
                                        <option value="">품목 전체 (LOT 미지정)</option>
                                        {getLotsForItem(lotLedger, newItem.itemName)
                                            .filter(l => l.lotNo !== UNSPECIFIED_LOT)
                                            .map(l => (
                                                <option key={l.lotNo} value={l.lotNo}>
                                                    {l.lotNo} — 잔량 {l.remain.toLocaleString()}{l.unit}
                                                </option>
                                            ))}
                                    </select>
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                                        {newItem.lotNo
                                            ? `LOT [${newItem.lotNo}] 잔량만 조정합니다.`
                                            : "LOT를 비우면 품목 전체 기준으로 조정되고, 조정분은 '(미지정)' LOT로 들어갑니다."}
                                    </div>
                                </div>
                                <div className="adjust-info-card">
                                    <div className="adjust-info-row">
                                        <span className="adjust-label">📦 시스템 재고</span>
                                        <span className="adjust-system-value">{systemStock.toLocaleString()} {newItem.unit}</span>
                                    </div>
                                    <div className="adjust-info-row">
                                        <span className="adjust-label">✏️ 실제 재고</span>
                                        <input type="number" className="form-input adjust-actual-input" value={actualStock}
                                            onChange={(e) => setActualStock(parseFloat(e.target.value) || 0)}
                                            style={{ width: '120px', textAlign: 'right', fontWeight: 700 }} />
                                    </div>
                                    <div className="adjust-info-row adjust-diff-row">
                                        <span className="adjust-label">📊 조정 수량</span>
                                        <span className={`adjust-diff-value ${(actualStock - systemStock) > 0 ? 'positive' : (actualStock - systemStock) < 0 ? 'negative' : ''}`}>
                                            {(actualStock - systemStock) > 0 ? '+' : ''}{(actualStock - systemStock).toLocaleString()} {newItem.unit}
                                        </span>
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">조정 사유 *</label>
                                    <select className="form-input" value={adjustReason}
                                        onChange={(e) => setAdjustReason(e.target.value)}>
                                        {ADJUST_REASONS.map(r => (
                                            <option key={r.code} value={r.code}>{r.label}</option>
                                        ))}
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">단가</label>
                                    <input type="number" className="form-input" value={newItem.unitPrice}
                                        onChange={(e) => setNewItem({ ...newItem, unitPrice: parseFloat(e.target.value) || 0 })} placeholder="0" />
                                </div>
                            </>
                        ) : (
                            <>
                                {/* 수량 — LOT보다 먼저. 수량이 있어야 LOT 잔량 확인이 된다 */}
                                <div className="form-group">
                                    <label className="form-label">수량 *</label>
                                    <input type="number" className="form-input" value={newItem.quantity}
                                        onChange={(e) => setNewItem({ ...newItem, quantity: parseFloat(e.target.value) || 0 })} />
                                </div>
                                {/* LOT */}
                                {newItem.transactionType === 'OUT' ? (
                                    <>
                                        <div className="form-group">
                                            <label className="form-label">출고 LOT *</label>
                                            <select className="form-input" value={newItem.lotNo}
                                                onChange={(e) => setNewItem({ ...newItem, lotNo: e.target.value })}>
                                                <option value="">LOT 선택...</option>
                                                {getLotsForItem(lotLedger, newItem.itemName).map(l => (
                                                    <option key={l.lotNo} value={l.lotNo}>
                                                        {l.lotNo} — 잔량 {l.remain.toLocaleString()}{l.unit}{l.firstInDate ? ` (입고 ${l.firstInDate})` : ''}
                                                    </option>
                                                ))}
                                                {newItem.lotNo && !getLotsForItem(lotLedger, newItem.itemName).some(l => isSameLot(l.lotNo, newItem.lotNo)) && (
                                                    <option value={newItem.lotNo}>{newItem.lotNo}</option>
                                                )}
                                            </select>
                                            {newItem.itemName && newItem.lotNo && (
                                                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                                                    이 거래를 뺀 LOT 잔량: {getLotRemain(inventoryTransactions, newItem.itemName, newItem.lotNo, editingId).toLocaleString()} {newItem.unit}
                                                </div>
                                            )}
                                        </div>
                                        <div className="form-group">
                                            <label className="form-label">납품서 LOT (대조용)</label>
                                            <input className="form-input" value={newItem.deliveryLotNo}
                                                placeholder="납품서에 적힌 LOT"
                                                onChange={(e) => setNewItem({ ...newItem, deliveryLotNo: e.target.value })} />
                                            {(newItem.deliveryLotNo || '').trim() && (
                                                <div style={{ marginTop: '0.3rem' }}>
                                                    {isSameLot(newItem.deliveryLotNo, newItem.lotNo)
                                                        ? <span className="lot-match ok"><CheckCircle2 size={13} /> 시스템 LOT와 일치</span>
                                                        : <span className="lot-match bad"><AlertTriangle size={13} /> 시스템 LOT와 불일치</span>}
                                                </div>
                                            )}
                                        </div>
                                    </>
                                ) : (
                                    <div className="form-group">
                                        <label className="form-label">입고 LOT</label>
                                        <div style={{ display: 'flex', gap: '0.4rem' }}>
                                            <input className="form-input" value={newItem.lotNo}
                                                placeholder={`예: ${suggestLotNo(newItem.transactionDate) || 'VKW'}`}
                                                onChange={(e) => setNewItem({ ...newItem, lotNo: e.target.value })} />
                                            <button type="button" className="btn-cancel" style={{ whiteSpace: 'nowrap' }}
                                                onClick={() => setNewItem({ ...newItem, lotNo: suggestLotNo(newItem.transactionDate) })}>
                                                일자 LOT
                                            </button>
                                        </div>
                                        {(newItem.lotNo || '').trim() && lotDateLabel(newItem.lotNo) && (
                                            <div style={{ fontSize: '0.75rem', marginTop: '4px', color: 'var(--success)' }}>
                                                {newItem.lotNo.trim().toUpperCase()} = 제조 {lotDateLabel(newItem.lotNo)}
                                            </div>
                                        )}
                                    </div>
                                )}
                                <div className="form-group">
                                    <label className="form-label">단가</label>
                                    <input type="number" className="form-input" value={newItem.unitPrice}
                                        onChange={(e) => setNewItem({ ...newItem, unitPrice: parseFloat(e.target.value) || 0 })} placeholder="0" />
                                </div>
                            </>
                        )}
                        <div className="form-group">
                            <label className="form-label">거래일자</label>
                            <input type="date" className="form-input" value={newItem.transactionDate}
                                onChange={(e) => setNewItem({ ...newItem, transactionDate: e.target.value })} />
                        </div>
                        {newItem.transactionType !== 'ADJUST' && (
                            <div className="form-group">
                                <label className="form-label">거래처</label>
                                <select className="form-input"
                                    value={isEditClientCustom ? '__custom__' : newItem.client}
                                    onChange={(e) => {
                                        if (e.target.value === '__custom__') {
                                            setIsEditClientCustom(true);
                                            setNewItem({ ...newItem, client: '' });
                                        } else {
                                            setIsEditClientCustom(false);
                                            setNewItem({ ...newItem, client: e.target.value });
                                        }
                                    }}>
                                    <option value="">거래처를 선택하세요</option>
                                    {activeSuppliers.map(s => (
                                        <option key={s.id} value={s.name}>
                                            {s.name}
                                        </option>
                                    ))}
                                    <option value="__custom__">+ 직접 입력</option>
                                </select>
                                {isEditClientCustom && (
                                    <input className="form-input" value={newItem.client}
                                        onChange={(e) => setNewItem({ ...newItem, client: e.target.value })}
                                        placeholder="거래처명을 직접 입력하세요"
                                        style={{ marginTop: '0.5rem' }} />
                                )}
                                {activeSuppliers.length === 0 && !isEditClientCustom && (
                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-subtle)', marginTop: '0.35rem' }}>
                                        등록된 거래처가 없습니다. '거래처 관리'에서 먼저 등록하거나 '직접 입력'을 선택하세요.
                                    </div>
                                )}
                            </div>
                        )}
                        {newItem.transactionType !== 'ADJUST' && (
                            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                                <label className="form-label">포장 (박스 종류 / 박스 수 / 비닐 봉지 수)</label>
                                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                    <select className="form-input" style={{ flex: '1 1 140px' }}
                                        value={newItem.boxType}
                                        onChange={(e) => {
                                            const boxType = e.target.value;
                                            const c = calcPacking(newItem.productId, newItem.quantity, boxType);
                                            setNewItem({
                                                ...newItem,
                                                boxType,
                                                boxCount: c.boxCount ?? newItem.boxCount,
                                                bagCount: c.bagCount ?? newItem.bagCount
                                            });
                                        }}>
                                        <option value="">박스 종류</option>
                                        {[...new Set([...boxOptionsFor(newItem.productId), ...BOX_TYPES])].map(bt => (
                                            <option key={bt} value={bt}>
                                                {bt}{boxOptionsFor(newItem.productId).includes(bt) ? ' ✔ 포장표준' : ''}
                                            </option>
                                        ))}
                                    </select>
                                    <input type="number" min="0" className="form-input" style={{ flex: '1 1 100px' }}
                                        value={newItem.boxCount} placeholder="박스 수"
                                        onChange={(e) => setNewItem({ ...newItem, boxCount: e.target.value })} />
                                    <input type="number" min="0" className="form-input" style={{ flex: '1 1 100px' }}
                                        value={newItem.bagCount} placeholder="봉지 수"
                                        onChange={(e) => setNewItem({ ...newItem, bagCount: e.target.value })} />
                                    <button type="button" className="btn-cancel" style={{ padding: '0.5rem 0.75rem', fontSize: '0.85rem' }}
                                        onClick={() => {
                                            const c = calcPacking(newItem.productId, newItem.quantity, newItem.boxType);
                                            if (!c.pkg) return alert('이 품목의 포장표준이 없습니다. 포장표준관리에서 먼저 등록해주세요.');
                                            // 계산 가능한 값은 채우고, 박스 수를 못 구했으면 그 이유를 알린다
                                            setNewItem({ ...newItem, boxCount: c.boxCount ?? '', bagCount: c.bagCount ?? '' });
                                            if (!c.boxMatched) {
                                                alert(`'${newItem.boxType}'의 포장표준(박스당 수량)이 없어 박스 수는 계산하지 못했습니다.\n` +
                                                      `비닐 봉지 수만 채웠습니다. 박스 수는 직접 입력하거나, 포장표준관리에 이 박스를 등록해주세요.`);
                                            }
                                        }}>
                                        수량으로 자동계산
                                    </button>
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-subtle)', marginTop: '0.35rem' }}>
                                    귤박스는 무상입니다. 비워두면 기록하지 않습니다.
                                </div>
                            </div>
                        )}
                        <div className="form-group">
                            <label className="form-label">비고</label>
                            <textarea className="form-input" value={newItem.notes}
                                onChange={(e) => setNewItem({ ...newItem, notes: e.target.value })} rows="2" placeholder="메모사항" />
                        </div>
                    </>
                ) : (
                    /* ──── 신규 등록 모드: 다건 배치 ──── */
                    <>
                        {/* 공통 정보 */}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '1rem' }}>
                            <div className="form-group" style={{ margin: 0 }}>
                                <label className="form-label">거래 구분 *</label>
                                <select className="form-input" value={batchCommon.transactionType}
                                    onChange={(e) => {
                                        const type = e.target.value;
                                        setBatchCommon({ ...batchCommon, transactionType: type });
                                        // 구분이 바뀌면 LOT 의미가 달라지므로 초기화 (입고=부여 / 출고=선택)
                                        setBatchItems(prev => prev.map(it => ({
                                            ...it,
                                            lotNo: type === 'IN' && it.itemName ? suggestLotNo(batchCommon.transactionDate) : '',
                                            deliveryLotNo: ''
                                        })));
                                    }}>
                                    <option value="IN">입고</option>
                                    <option value="OUT">출고</option>
                                    <option value="ADJUST">재고조정</option>
                                </select>
                            </div>
                            <div className="form-group" style={{ margin: 0 }}>
                                <label className="form-label">거래일자 *</label>
                                <input type="date" className="form-input" value={batchCommon.transactionDate}
                                    onChange={(e) => {
                                        const date = e.target.value;
                                        const prevSuggest = suggestLotNo(batchCommon.transactionDate);
                                        setBatchCommon({ ...batchCommon, transactionDate: date });
                                        // 자동 제안값(년월일 코드)을 그대로 쓰던 입고 행만 새 일자로 갱신
                                        if (batchCommon.transactionType === 'IN') {
                                            setBatchItems(prev => prev.map(it => (
                                                it.lotNo === prevSuggest ? { ...it, lotNo: suggestLotNo(date) } : it
                                            )));
                                        }
                                    }} />
                            </div>
                        </div>
                        {batchCommon.transactionType !== 'ADJUST' && (
                            <div className="form-group">
                                <label className="form-label">거래처</label>
                                <select className="form-input"
                                    value={isBatchClientCustom ? '__custom__' : batchCommon.client}
                                    onChange={(e) => {
                                        if (e.target.value === '__custom__') {
                                            setIsBatchClientCustom(true);
                                            setBatchCommon({ ...batchCommon, client: '' });
                                        } else {
                                            setIsBatchClientCustom(false);
                                            setBatchCommon({ ...batchCommon, client: e.target.value });
                                        }
                                    }}>
                                    <option value="">거래처를 선택하세요</option>
                                    {activeSuppliers.map(s => (
                                        <option key={s.id} value={s.name}>
                                            {s.name}
                                        </option>
                                    ))}
                                    <option value="__custom__">+ 직접 입력</option>
                                </select>
                                {isBatchClientCustom && (
                                    <input className="form-input" value={batchCommon.client}
                                        onChange={(e) => setBatchCommon({ ...batchCommon, client: e.target.value })}
                                        placeholder="거래처명을 직접 입력하세요"
                                        style={{ marginTop: '0.5rem' }} />
                                )}
                                {activeSuppliers.length === 0 && !isBatchClientCustom && (
                                    <div style={{ fontSize: '0.75rem', color: 'var(--text-subtle)', marginTop: '0.35rem' }}>
                                        등록된 거래처가 없습니다. '거래처 관리'에서 먼저 등록하거나 '직접 입력'을 선택하세요.
                                    </div>
                                )}
                            </div>
                        )}

                        {batchCommon.transactionType !== 'ADJUST' && (
                            <div className="form-group">
                                <label className="form-label">박스 종류 (기본값)</label>
                                <div style={{ display: 'flex', gap: '4px' }}>
                                    <select className="form-input" value={batchCommon.boxType} style={{ flex: 1 }}
                                        onChange={(e) => setBatchCommon({ ...batchCommon, boxType: e.target.value })}>
                                        <option value="">선택 안 함</option>
                                        {BOX_TYPES.map(b => <option key={b} value={b}>{b}</option>)}
                                    </select>
                                    <button type="button"
                                        onClick={() => {
                                            if (!batchCommon.boxType) return alert('먼저 기본 박스 종류를 선택하세요.');
                                            setBatchItems(prev => prev.map(it => ({ ...it, boxType: batchCommon.boxType })));
                                        }}
                                        style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: '8px', padding: '0 0.7rem', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700, whiteSpace: 'nowrap' }}
                                        title="아래 모든 품목의 박스 종류를 이 값으로 덮어씁니다">
                                        전체 적용
                                    </button>
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-subtle)', marginTop: '0.35rem' }}>
                                    품목마다 박스가 다르면 아래 각 행에서 따로 고르세요. 행에서 고른 값이 우선이고, 비워둔 행에만 이 기본값이 적용됩니다.
                                    귤박스는 무상이며, 박스·봉지 수는 포장표준에서 수량에 맞춰 자동 계산됩니다.
                                </div>
                            </div>
                        )}

                        {batchCommon.transactionType !== 'ADJUST' && (() => {
                            const rowsWithPkg = batchItems
                                .filter(it => it.productId && parseFloat(it.quantity) > 0)
                                .map(it => ({ it, box: rowBoxType(it), ...calcPacking(it.productId, it.quantity, rowBoxType(it)) }))
                                .filter(x => x.pkg);
                            if (!rowsWithPkg.length) return null;
                            const totalBags = rowsWithPkg.reduce((a, x) => a + (x.bagCount || 0), 0);
                            const totalBoxes = rowsWithPkg.reduce((a, x) => a + (x.boxCount || 0), 0);
                            return (
                                <div style={{ gridColumn: '1 / -1', marginTop: '0.5rem', padding: '0.6rem 0.8rem', background: 'var(--bg-subtle)', borderRadius: 6, fontSize: '0.8rem' }}>
                                    <strong>포장 소요량(자동)</strong>
                                    <div style={{ marginTop: '0.35rem', display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
                                        {rowsWithPkg.map((x, i) => (
                                            <span key={i} style={{ color: 'var(--text-muted)' }}>
                                                {x.it.itemName}: {x.pkg.vinyl_spec ? `${x.pkg.vinyl_spec} ` : ''}
                                                {x.bagCount != null ? `${x.bagCount.toLocaleString()}봉` : '봉지?'}
                                                {x.boxCount != null ? ` / ${x.boxCount.toLocaleString()}박스${x.box ? `(${x.box})` : ''}` : ''}
                                            </span>
                                        ))}
                                    </div>
                                    <div style={{ marginTop: '0.35rem', color: 'var(--text-main)' }}>
                                        합계 : 비닐 {totalBags.toLocaleString()}봉 · 박스 {totalBoxes.toLocaleString()}개
                                    </div>
                                    {(() => {
                                        const byBox = {};
                                        rowsWithPkg.forEach(x => {
                                            if (!x.boxCount) return;
                                            const k = x.box || '(박스 미지정)';
                                            byBox[k] = (byBox[k] || 0) + x.boxCount;
                                        });
                                        const keys = Object.keys(byBox);
                                        if (keys.length === 0) return null;
                                        return (
                                            <div style={{ marginTop: '0.25rem', color: 'var(--text-muted)' }}>
                                                박스 종류별 : {keys.map(k => `${k} ${byBox[k].toLocaleString()}개`).join(' · ')}
                                            </div>
                                        );
                                    })()}
                                    {batchItems.some(it => it.productId && parseFloat(it.quantity) > 0 && !findPackaging(it.productId, rowBoxType(it))) && (
                                        <div style={{ marginTop: '0.35rem', color: 'var(--warning)' }}>
                                            ⚠ 포장표준이 없는 품목이 있어 일부는 계산되지 않았습니다. (포장표준관리에서 등록)
                                        </div>
                                    )}
                                    {rowsWithPkg.some(x => !x.boxMatched) && (
                                        <div style={{ marginTop: '0.35rem', color: 'var(--warning)' }}>
                                            ⚠ 고른 박스의 포장표준이 없는 품목({rowsWithPkg.filter(x => !x.boxMatched).map(x => x.it.itemName).join(', ')})은 박스 수가 비어 있습니다.
                                        </div>
                                    )}
                                </div>
                            );
                        })()}

                        {batchCommon.transactionType === 'ADJUST' ? (
                            /* 재고조정은 단일 품목만 */
                            <>
                                <div className="form-group">
                                    <label className="form-label">제품 선택 *</label>
                                    <select className="form-input" value={newItem.productId}
                                        onChange={(e) => {
                                            handleProductSelect(e.target.value);
                                            const product = products.find(p => p.id === e.target.value);
                                            if (product) {
                                                const stock = getSystemStock(product.product_code, product.name);
                                                setSystemStock(stock);
                                                setActualStock(stock);
                                            }
                                        }}>
                                        <option value="">제품을 선택하세요</option>
                                        {products.filter(p => p.status !== '단종').map(p => (
                                            <option key={p.id} value={p.id}>
                                                {p.product_code ? `[${p.product_code}] ` : ''}{p.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">조정 대상 LOT</label>
                                    <select className="form-input" value={newItem.lotNo}
                                        onChange={(e) => {
                                            const lot = e.target.value;
                                            setNewItem(prev => ({ ...prev, lotNo: lot }));
                                            setAdjustStockFor(newItem.itemName, newItem.itemCode, lot);
                                        }}>
                                        <option value="">품목 전체 (LOT 미지정)</option>
                                        {getLotsForItem(lotLedger, newItem.itemName)
                                            .filter(l => l.lotNo !== UNSPECIFIED_LOT)
                                            .map(l => (
                                                <option key={l.lotNo} value={l.lotNo}>
                                                    {l.lotNo} — 잔량 {l.remain.toLocaleString()}{l.unit}
                                                </option>
                                            ))}
                                    </select>
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                                        {newItem.lotNo
                                            ? `LOT [${newItem.lotNo}] 잔량만 조정합니다.`
                                            : "LOT를 비우면 품목 전체 기준으로 조정되고, 조정분은 '(미지정)' LOT로 들어갑니다."}
                                    </div>
                                </div>
                                <div className="adjust-info-card">
                                    <div className="adjust-info-row">
                                        <span className="adjust-label">📦 시스템 재고</span>
                                        <span className="adjust-system-value">{systemStock.toLocaleString()} {newItem.unit}</span>
                                    </div>
                                    <div className="adjust-info-row">
                                        <span className="adjust-label">✏️ 실제 재고</span>
                                        <input type="number" className="form-input adjust-actual-input" value={actualStock}
                                            onChange={(e) => setActualStock(parseFloat(e.target.value) || 0)}
                                            style={{ width: '120px', textAlign: 'right', fontWeight: 700 }} />
                                    </div>
                                    <div className="adjust-info-row adjust-diff-row">
                                        <span className="adjust-label">📊 조정 수량</span>
                                        <span className={`adjust-diff-value ${(actualStock - systemStock) > 0 ? 'positive' : (actualStock - systemStock) < 0 ? 'negative' : ''}`}>
                                            {(actualStock - systemStock) > 0 ? '+' : ''}{(actualStock - systemStock).toLocaleString()} {newItem.unit}
                                        </span>
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">조정 사유 *</label>
                                    <select className="form-input" value={adjustReason}
                                        onChange={(e) => setAdjustReason(e.target.value)}>
                                        {ADJUST_REASONS.map(r => (
                                            <option key={r.code} value={r.code}>{r.label}</option>
                                        ))}
                                    </select>
                                </div>
                            </>
                        ) : (
                            /* 입고/출고: 다건 품목 */
                            <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0.75rem 0 0.5rem' }}>
                                    <label className="form-label" style={{ margin: 0, fontWeight: 700, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                        📦 제품 목록 ({batchItems.filter(i => i.itemName).length}건)
                                        {missingBoxRows.length > 0 && (
                                            <span style={{ background: 'var(--warning-soft)', color: 'var(--warning)', borderRadius: '999px', padding: '0.1rem 0.5rem', fontSize: '0.72rem', fontWeight: 700 }}
                                                title={`박스 종류를 골라야 등록됩니다: ${missingBoxRows.map(m => m.itemName).join(', ')}`}>
                                                박스 미지정 {missingBoxRows.length}건 — 등록 불가
                                            </span>
                                        )}
                                    </label>
                                    <button type="button" onClick={addBatchItemRow}
                                        style={{ background: 'var(--primary)', color: 'var(--primary-text)', border: 'none', borderRadius: '6px', padding: '0.35rem 0.75rem', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Plus size={14} /> 제품 추가
                                    </button>
                                </div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '340px', overflowY: 'auto', paddingRight: '4px' }}>
                                    {batchItems.map((item, idx) => {
                                        const isOutRow = batchCommon.transactionType === 'OUT';
                                        const lotsForRow = isOutRow && item.itemName ? availableLots(item.itemName) : [];
                                        // 같은 배치의 앞뒤 행이 이미 쓴 같은 LOT 수량 (중복 출고 방지용 표시)
                                        const usedElsewhere = batchItems.reduce((sum, it, i) =>
                                            (i !== idx && it.itemName === item.itemName && normalizeLot(it.lotNo) === normalizeLot(item.lotNo))
                                                ? sum + (parseFloat(it.quantity) || 0) : sum, 0);
                                        const lotRemain = (item.itemName && item.lotNo)
                                            ? getLotRemain(inventoryTransactions, item.itemName, item.lotNo) - usedElsewhere
                                            : null;
                                        const dlvTrim = (item.deliveryLotNo || '').trim();
                                        const dlvMatch = dlvTrim ? isSameLot(dlvTrim, item.lotNo) : null;
                                        const overDraw = isOutRow && lotRemain != null && (parseFloat(item.quantity) || 0) > lotRemain;
                                        // 포장표준에 박스가 있는데 행에도 공통값에도 박스가 없으면 등록이 막힌다 → 테두리로 미리 표시
                                        const boxMissing = missingBoxRows.some(m => m.idx === idx);
                                        const rowBorder = !item.itemName ? 'var(--danger-soft)' : (boxMissing ? 'var(--accent-deep)' : 'var(--border)');
                                        return (
                                        <div key={idx} style={{ background: item.itemName ? 'var(--bg-subtle)' : '#fff', border: `1px solid ${rowBorder}`, borderRadius: '10px', padding: '0.6rem 0.75rem', position: 'relative' }}>
                                            {batchItems.length > 1 && (
                                                <button type="button" onClick={() => removeBatchItemRow(idx)}
                                                    style={{ position: 'absolute', top: '4px', right: '4px', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-subtle)', padding: '2px' }} title="삭제">
                                                    <X size={14} />
                                                </button>
                                            )}
                                            <div style={{ fontSize: '0.7rem', color: 'var(--text-subtle)', fontWeight: 700, marginBottom: '0.35rem' }}>#{idx + 1}</div>
                                            {/* 제품 드롭다운 + 바코드 스캔 버튼 */}
                                            <div style={{ display: 'flex', gap: '4px', marginBottom: '0.4rem' }}>
                                                <select className="form-input" value={item.productId} style={{ fontSize: '0.85rem', padding: '0.4rem 0.6rem', flex: 1 }}
                                                    onChange={(e) => {
                                                        const product = products.find(p => p.id === e.target.value);
                                                        if (product) selectBatchProduct(idx, product);
                                                        else updateBatchItem(idx, 'productId', '');
                                                    }}>
                                                    <option value="">제품 선택...</option>
                                                    {products.filter(p => p.status !== '단종').map(p => (
                                                        <option key={p.id} value={p.id}>
                                                            {p.product_code ? `[${p.product_code}] ` : ''}{p.name} {p.unit_price ? `₩${Number(p.unit_price).toLocaleString()}` : ''}
                                                        </option>
                                                    ))}
                                                </select>
                                                <button type="button" onClick={() => openScanner(idx)}
                                                    style={{ background: 'var(--primary)', color: 'var(--primary-text)', border: 'none', borderRadius: '8px', padding: '0 0.6rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', fontWeight: 600 }}
                                                    title="바코드/QR 스캔">
                                                    <Camera size={14} />
                                                </button>
                                            </div>
                                            {/* 수량 / 단가 / 금액 — LOT보다 먼저. 수량이 있어야 LOT 잔량 계산·분할이 동작한다 */}
                                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.4rem', alignItems: 'center', marginBottom: '0.45rem' }}>
                                                <div>
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', marginBottom: '2px' }}>수량</div>
                                                    <input type="number" className="form-input" value={item.quantity}
                                                        style={{ fontSize: '0.85rem', padding: '0.35rem 0.5rem' }}
                                                        onFocus={(e) => e.target.select()}
                                                        onChange={(e) => updateBatchItem(idx, 'quantity', parseFloat(e.target.value) || 0)} />
                                                </div>
                                                <div>
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', marginBottom: '2px' }}>단가</div>
                                                    <input type="number" className="form-input" value={item.unitPrice}
                                                        style={{ fontSize: '0.85rem', padding: '0.35rem 0.5rem' }}
                                                        onFocus={(e) => e.target.select()}
                                                        onChange={(e) => updateBatchItem(idx, 'unitPrice', parseFloat(e.target.value) || 0)} />
                                                </div>
                                                <div>
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', marginBottom: '2px' }}>금액</div>
                                                    <div style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--success)', padding: '0.35rem 0' }}>
                                                        ₩{(item.quantity * item.unitPrice).toLocaleString()}
                                                    </div>
                                                </div>
                                            </div>
                                            {/* LOT */}
                                            {isOutRow ? (
                                                <div style={{ marginBottom: '0.45rem' }}>
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', marginBottom: '2px' }}>출고 LOT *</div>
                                                    <div style={{ display: 'flex', gap: '4px' }}>
                                                        <select className="form-input" value={item.lotNo}
                                                            style={{ fontSize: '0.85rem', padding: '0.35rem 0.5rem', flex: 1, borderColor: item.lotNo ? 'var(--border)' : 'var(--danger-soft)' }}
                                                            onChange={(e) => updateBatchItem(idx, 'lotNo', e.target.value)}>
                                                            <option value="">LOT 선택...</option>
                                                            {lotsForRow.map(l => (
                                                                <option key={l.lotNo} value={l.lotNo}>
                                                                    {l.lotNo === UNSPECIFIED_LOT ? 'LOT 없는 기존 재고' : l.lotNo} — 잔량 {l.remain.toLocaleString()}{l.unit}{l.firstInDate ? ` (입고 ${l.firstInDate})` : ''}
                                                                </option>
                                                            ))}
                                                            {/* 잔량 0이 된 LOT를 수정 중일 때 선택값 유지 */}
                                                            {item.lotNo && !lotsForRow.some(l => isSameLot(l.lotNo, item.lotNo)) && (
                                                                <option value={item.lotNo}>{item.lotNo} (잔량 없음)</option>
                                                            )}
                                                        </select>
                                                        <button type="button" onClick={() => splitRowByFifo(idx)}
                                                            style={{ background: 'var(--primary)', color: 'var(--primary-text)', border: 'none', borderRadius: '8px', padding: '0 0.55rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '3px', fontSize: '0.72rem', fontWeight: 700 }}
                                                            title="수량을 오래된 LOT부터 자동 분할 (FIFO)">
                                                            <Split size={13} /> 분할
                                                        </button>
                                                    </div>
                                                    {item.itemName && lotsForRow.length === 0 && (
                                                        <div style={{ fontSize: '0.72rem', color: 'var(--danger)', marginTop: '3px' }}>
                                                            잔량 있는 LOT가 없습니다. 입고를 먼저 등록하세요.
                                                        </div>
                                                    )}
                                                    {item.lotNo === UNSPECIFIED_LOT && (
                                                        <div style={{ fontSize: '0.72rem', color: 'var(--warning)', marginTop: '3px' }}>
                                                            LOT 적용 전 재고라 시스템 LOT가 없습니다 — 납품서 LOT는 「대조대기」로만 기록됩니다.
                                                        </div>
                                                    )}
                                                    {item.lotNo && lotRemain != null && (
                                                        <div style={{ fontSize: '0.72rem', marginTop: '3px', color: overDraw ? 'var(--accent-deep)' : 'var(--text-muted)', fontWeight: overDraw ? 700 : 400 }}>
                                                            LOT 잔량 {lotRemain.toLocaleString()}{item.unit}
                                                            {(parseFloat(item.quantity) || 0) > 0 && ` → 출고 후 ${(lotRemain - (parseFloat(item.quantity) || 0)).toLocaleString()}${item.unit}`}
                                                            {overDraw && ' ⚠ 잔량 초과'}
                                                        </div>
                                                    )}
                                                    {/* 납품서(출하요청서·현품표)에 적힌 LOT — 시스템 LOT와 대조 */}
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', margin: '0.35rem 0 2px' }}>납품서 LOT (대조용, 선택)</div>
                                                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                                        <input className="form-input" value={item.deliveryLotNo}
                                                            style={{ fontSize: '0.85rem', padding: '0.35rem 0.5rem', flex: 1, borderColor: dlvMatch === false ? 'var(--danger-soft)' : 'var(--border)' }}
                                                            placeholder="납품서에 적힌 LOT를 입력해 대조"
                                                            onChange={(e) => updateBatchItem(idx, 'deliveryLotNo', e.target.value)} />
                                                        {dlvMatch === true && <span className="lot-match ok"><CheckCircle2 size={13} /> 일치</span>}
                                                        {dlvMatch === false && <span className="lot-match bad"><AlertTriangle size={13} /> 불일치</span>}
                                                    </div>
                                                    {(item.deliveryLotNo || '').trim() && lotDateLabel(item.deliveryLotNo) && (
                                                        <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--text-muted)' }}>
                                                            납품서 LOT 제조일 {lotDateLabel(item.deliveryLotNo)}
                                                        </div>
                                                    )}
                                                </div>
                                            ) : (
                                                <div style={{ marginBottom: '0.45rem' }}>
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-subtle)', marginBottom: '2px' }}>입고 LOT</div>
                                                    <div style={{ display: 'flex', gap: '4px' }}>
                                                        <input className="form-input" value={item.lotNo}
                                                            style={{ fontSize: '0.85rem', padding: '0.35rem 0.5rem', flex: 1 }}
                                                            placeholder={`예: ${suggestLotNo(batchCommon.transactionDate) || 'VKW'}`}
                                                            onChange={(e) => updateBatchItem(idx, 'lotNo', e.target.value)} />
                                                        <button type="button"
                                                            onClick={() => updateBatchItem(idx, 'lotNo', suggestLotNo(batchCommon.transactionDate))}
                                                            style={{ background: 'var(--bg-subtle)', color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: '8px', padding: '0 0.55rem', cursor: 'pointer', fontSize: '0.72rem', fontWeight: 700 }}
                                                            title="거래일자로 LOT 채우기 (년월일 코드)">
                                                            일자
                                                        </button>
                                                    </div>
                                                    {(item.lotNo || '').trim() && (
                                                        lotDateLabel(item.lotNo)
                                                            ? <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--success)' }}>
                                                                {item.lotNo.trim().toUpperCase()} = 제조 {lotDateLabel(item.lotNo)}
                                                            </div>
                                                            : <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--text-subtle)' }}>
                                                                회사 LOT 체계(년월일 3자리)가 아닙니다 — 그대로 저장됩니다.
                                                            </div>
                                                    )}
                                                    {item.itemName && item.lotNo && lotRemain != null && lotRemain !== 0 && (
                                                        <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--danger)' }}>
                                                            이미 있는 LOT입니다 (현재 잔량 {lotRemain.toLocaleString()}{item.unit}) — 같은 LOT에 합산됩니다.
                                                        </div>
                                                    )}
                                                </div>
                                            )}

                                            {/* 박스 종류 — 품목마다 다르므로 행별로 지정 (비우면 상단 기본값) */}
                                            {(() => {
                                                const opts = boxOptionsFor(item.productId);
                                                const effective = rowBoxType(item);
                                                const pk = calcPacking(item.productId, item.quantity, effective);
                                                const merged = [...new Set([...opts, ...BOX_TYPES])];
                                                return (
                                                    <div>
                                                        <div style={{ fontSize: '0.68rem', color: boxMissing ? 'var(--accent-deep)' : 'var(--text-subtle)', marginBottom: '2px', fontWeight: boxMissing ? 700 : 400 }}>
                                                            박스 종류{boxMissing ? ' * (필수)' : ''}
                                                        </div>
                                                        <select className="form-input" value={item.boxType}
                                                            style={{ fontSize: '0.85rem', padding: '0.35rem 0.5rem', width: '100%', borderColor: boxMissing ? 'var(--accent-deep)' : 'var(--border)' }}
                                                            onChange={(e) => updateBatchItem(idx, 'boxType', e.target.value)}>
                                                            <option value="">
                                                                {batchCommon.boxType ? `기본값 사용 (${batchCommon.boxType})` : '선택 안 함'}
                                                            </option>
                                                            {merged.map(b => (
                                                                <option key={b} value={b}>
                                                                    {b}{opts.includes(b) ? ' ✔ 포장표준' : ''}
                                                                </option>
                                                            ))}
                                                        </select>
                                                        {boxMissing && (
                                                            <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--warning)' }}>
                                                                {opts.length > 1
                                                                    ? `포장표준에 박스가 ${opts.length}종(${opts.join(', ')}) 등록돼 있습니다 — 어느 박스인지 골라주세요.`
                                                                    : `포장표준 박스: ${opts.join(', ')} — 골라야 등록됩니다.`}
                                                            </div>
                                                        )}
                                                        {item.productId && effective && !pk.boxMatched && pk.pkg && (
                                                            <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--warning)' }}>
                                                                '{effective}'의 포장표준이 없어 박스 수는 계산되지 않습니다 (비닐만 계산).
                                                            </div>
                                                        )}
                                                        {item.productId && pk.boxCount != null && (
                                                            <div style={{ fontSize: '0.72rem', marginTop: '3px', color: 'var(--text-muted)' }}>
                                                                {effective || '박스 미지정'} {pk.boxCount.toLocaleString()}박스
                                                                {pk.bagCount != null ? ` · 비닐 ${pk.bagCount.toLocaleString()}봉` : ''}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })()}

                                        </div>
                                        );
                                    })}
                                </div>

                                {/* 합계 */}
                                {batchItems.some(i => i.itemName) && (
                                    <div style={{ marginTop: '0.75rem', padding: '0.75rem 1rem', background: batchCommon.transactionType === 'OUT' ? 'var(--primary-soft)' : 'var(--primary-soft)', borderRadius: '10px', border: `1px solid ${batchCommon.transactionType === 'OUT' ? 'var(--primary-soft)' : 'var(--primary)'}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-main)' }}>
                                            총 {batchItems.filter(i => i.itemName).length}건
                                        </span>
                                        <span style={{ fontWeight: 800, fontSize: '1.15rem', color: batchCommon.transactionType === 'OUT' ? 'var(--primary)' : 'var(--primary)' }}>
                                            ₩{batchItems.reduce((sum, i) => sum + (i.quantity * i.unitPrice), 0).toLocaleString()}
                                        </span>
                                    </div>
                                )}
                            </>
                        )}

                        <div className="form-group" style={{ marginTop: '0.75rem' }}>
                            <label className="form-label">비고</label>
                            <textarea className="form-input" value={batchCommon.notes}
                                onChange={(e) => setBatchCommon({ ...batchCommon, notes: e.target.value })} rows="2" placeholder="메모사항" />
                        </div>
                    </>
                )}

                <div className="modal-actions">
                    <button className="btn-cancel" onClick={resetForm}>취소</button>
                    <button className="btn-submit" onClick={handleSave} disabled={isSaving}>
                        {isSaving ? '처리 중...' : (isEditMode ? '수정' : (batchCommon.transactionType === 'ADJUST' ? '조정' : `${batchItems.filter(i => i.itemName && i.quantity > 0).length}건 일괄 등록`))}
                    </button>
                </div>
            </Modal>

            {/* 장부에 없는 LOT 추가 — 실사 중 발견한 LOT */}
            <Modal
                title="LOT 추가 (장부에 없는 LOT)"
                isOpen={isNewLotOpen}
                onClose={() => setIsNewLotOpen(false)}
            >
                <div style={{ padding: '0.7rem 1rem', marginBottom: '1rem', background: 'var(--primary-soft)', border: '1px solid var(--primary-mid)', borderRadius: 8, fontSize: '0.85rem', color: 'var(--primary)', lineHeight: 1.7 }}>
                    실사하다 <strong>장부에 없는 LOT</strong>를 발견했을 때 씁니다. 장부수량 0 인 행으로 표에 들어가고,
                    <strong> 차이 일괄 조정</strong>을 누르면 실사수량만큼 증가(ADJUST)로 등록됩니다.
                    <br />이미 장부에 있는 LOT를 넣으면 새로 만들지 않고 그 행에 수량을 채웁니다.
                </div>
                <div className="form-group">
                    <label className="form-label">품목 *</label>
                    <select className="form-input" value={newLotForm.productId}
                        onChange={(e) => setNewLotForm({ ...newLotForm, productId: e.target.value })}>
                        <option value="">품목을 선택하세요</option>
                        {(products || []).filter(Boolean).slice()
                            .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'))
                            .map(pp => (
                                <option key={pp.id} value={pp.id}>
                                    {pp.name}{pp.product_code ? ` (${pp.product_code})` : ''}
                                </option>
                            ))}
                    </select>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                    <div className="form-group">
                        <label className="form-label">LOT 번호 *</label>
                        <input className="form-input" value={newLotForm.lotNo}
                            onChange={(e) => setNewLotForm({ ...newLotForm, lotNo: e.target.value })}
                            placeholder="예: VLX" />
                        <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                            실사일 기준 추천 <strong>{suggestLotNo(countDate) || '-'}</strong>
                            {lotDateLabel(newLotForm.lotNo) && ` · 입력값 = ${lotDateLabel(newLotForm.lotNo)}`}
                            <br />LOT를 모르면 비워두세요 — {UNSPECIFIED_LOT} 로 들어갑니다.
                        </p>
                    </div>
                    <div className="form-group">
                        <label className="form-label">실사수량 *</label>
                        <input type="number" min="0" className="form-input" value={newLotForm.counted}
                            onChange={(e) => setNewLotForm({ ...newLotForm, counted: e.target.value })}
                            placeholder="현장에서 센 수량" />
                    </div>
                </div>
                <div className="form-group">
                    <label className="form-label">비고</label>
                    <input className="form-input" value={newLotForm.note}
                        onChange={(e) => setNewLotForm({ ...newLotForm, note: e.target.value })}
                        placeholder="예: 창고 뒤편에서 발견" />
                </div>
                <div className="modal-actions">
                    <button className="btn-cancel" onClick={() => setIsNewLotOpen(false)}>취소</button>
                    <button className="btn-submit" onClick={addNewLot}>표에 추가</button>
                </div>
            </Modal>


            <style>{`
                .page-container { padding: 0 1rem; }
                .page-header-row { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 2rem; }
                .page-subtitle { font-size: 1.25rem; font-weight: 700; margin-bottom: 0.5rem; }
                .page-description { color: var(--text-muted); font-size: 0.9rem; }
                .btn-primary { background: var(--accent); color: var(--accent-text); padding: 0.6rem 1.2rem; border-radius: var(--radius-md); display: flex; align-items: center; gap: 0.5rem; font-weight: 500; transition: all 0.2s; }
                .btn-primary:hover { transform: translateY(-1px); box-shadow: 0 4px 12px rgba(11, 31, 59, 0.3); }

                .summary-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(250px, 100%), 1fr)); gap: 1rem; margin-bottom: 2rem; }
                .stat-card { background: var(--bg-card); padding: 1.5rem; border-radius: var(--radius-lg); box-shadow: 0 1px 3px rgba(0,0,0,0.1); display: flex; gap: 1rem; align-items: center; }
                .stat-icon { width: 48px; height: 48px; border-radius: 12px; display: flex; align-items: center; justify-content: center; }
                .stat-in .stat-icon { background: var(--success-soft); color: var(--success); }
                .stat-out .stat-icon { background: var(--danger-soft); color: var(--danger); }
                .stat-net .stat-icon { background: var(--info-soft); color: var(--success); }
                .stat-label { font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.25rem; }
                .stat-value { font-size: 1.5rem; font-weight: 700; }

                .item-filter { display: flex; align-items: center; gap: 0.4rem; padding: 0.4rem 0.7rem; background: var(--bg-card); border: 1px solid var(--border, var(--border)); border-radius: var(--radius-sm); box-shadow: 0 1px 3px rgba(0,0,0,0.06); }
                .item-filter select { border: none; background: transparent; outline: none; font-size: 0.9rem; color: var(--text-main); max-width: 260px; cursor: pointer; }
                .item-filter-clear { border: none; background: var(--bg-subtle); color: var(--text-muted); border-radius: 50%; width: 20px; height: 20px; font-size: 0.75rem; cursor: pointer; line-height: 1; }
                .item-filter-clear:hover { background: var(--border); color: var(--danger); }

                .tabs { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.5rem; background: var(--bg-card); padding: 0.5rem; border-radius: var(--radius-md); box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
                @media (max-width: 768px) { .tab { padding: 0.6rem 0.9rem; font-size: 0.9rem; } }
                .tab { padding: 0.75rem 1.5rem; border-radius: var(--radius-sm); font-weight: 500; color: var(--text-muted); transition: all 0.2s; }
                .tab:hover { background: var(--bg-subtle); color: var(--text-main); }
                .tab.active { background: var(--primary); color: var(--primary-text); box-shadow: 0 2px 8px rgba(11, 31, 59, 0.3); }

                .type-badge { padding: 0.25rem 0.75rem; border-radius: 999px; font-size: 0.85rem; font-weight: 600; }
                /* 미래 날짜 = 아직 재고에 반영 안 된 건 */
                .sched-badge { margin-left: 6px; padding: 1px 7px; border-radius: 999px; font-size: 0.68rem;
                    font-weight: 800; background: var(--info-soft); color: var(--info); border: 1px solid var(--primary-soft); }
                .sched-note { color: var(--info); font-weight: 700; }
                .type-in { background: var(--success-soft); color: var(--success); }
                .type-out { background: var(--danger-soft); color: var(--danger); }
                .type-adjust { background: var(--warning-soft); color: var(--danger); }

                .adjust-btn { display: inline-flex; align-items: center; gap: 4px; padding: 0.35rem 0.75rem; border-radius: 6px; font-size: 0.8rem; font-weight: 600; background: var(--warning-soft); color: var(--danger); border: 1px solid var(--danger-soft); transition: all 0.2s; cursor: pointer; }
                .adjust-btn:hover { background: var(--danger-soft); color: var(--warning); transform: translateY(-1px); box-shadow: 0 2px 8px rgba(194, 86, 12, 0.2); }

                .adjust-info-card { background: linear-gradient(135deg, var(--danger-soft) 0%, var(--danger-soft) 100%); border: 1px solid var(--danger-soft); border-radius: 12px; padding: 1rem; margin-bottom: 1rem; }
                .adjust-info-row { display: flex; justify-content: space-between; align-items: center; padding: 0.5rem 0; }
                .adjust-info-row + .adjust-info-row { border-top: 1px dashed var(--danger-soft); }
                .adjust-label { font-size: 0.9rem; font-weight: 600; color: var(--warning); }
                .adjust-system-value { font-size: 1.1rem; font-weight: 700; color: var(--text-muted); }
                .adjust-diff-row { margin-top: 0.25rem; padding-top: 0.75rem !important; border-top: 2px solid var(--accent-deep) !important; }
                .adjust-diff-value { font-size: 1.2rem; font-weight: 800; color: var(--text-muted); }
                .adjust-diff-value.positive { color: var(--success); }
                .adjust-diff-value.negative { color: var(--danger); }
                .adjust-actual-input { border: 2px solid var(--accent-deep) !important; border-radius: 8px; }

                .icon-btn { padding: 0.5rem; border-radius: var(--radius-sm); color: var(--text-muted); transition: all 0.2s; }
                .icon-btn:hover { background: var(--bg-subtle); color: var(--primary); }
                .delete-btn:hover { color: var(--danger); background: var(--danger-soft); }

                .lot-chip { display: inline-block; padding: 0.2rem 0.55rem; border-radius: 6px; background: var(--primary-soft); color: var(--primary); font-size: 0.82rem; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.02em; }
                .lot-chip.lot-none { background: var(--bg-subtle); color: var(--text-subtle); font-weight: 600; }
                .lot-match { display: inline-flex; align-items: center; gap: 3px; padding: 0.15rem 0.45rem; border-radius: 999px; font-size: 0.75rem; font-weight: 700; }
                .lot-match.ok { background: var(--success-soft); color: var(--success); }
                .lot-match.bad { background: var(--danger-soft); color: var(--danger); }
                .lot-match.wait { background: var(--warning-soft); color: var(--warning); }
                .lot-status { padding: 0.18rem 0.55rem; border-radius: 999px; font-size: 0.75rem; font-weight: 700; }
                .lot-status.live { background: var(--success-soft); color: var(--success); }
                .lot-status.done { background: var(--bg-subtle); color: var(--text-subtle); }
                .lot-status.neg { background: var(--danger-soft); color: var(--danger); }
                .lot-warn-banner { display: flex; align-items: flex-start; gap: 0.7rem; padding: 0.85rem 1rem; margin-bottom: 1rem; background: var(--danger-soft); border: 1px solid var(--danger-soft); border-left: 4px solid var(--accent-deep); border-radius: 8px; color: var(--danger); }

                .inventory-status-table { background: var(--bg-card); padding: 1.5rem; border-radius: var(--radius-lg); box-shadow: 0 1px 3px rgba(0,0,0,0.1); }

                /* 재고현황 표 — 폰에서 '108,000 EA' 가 세 줄로 쪼개지던 것.
                   숫자는 어떤 칸 폭에서도 통째로 붙여 쓰고, 그래서 모자라면
                   표만 가로로 민다(표 바깥 화면은 그대로). 품목명만 줄바꿈 허용. */
                .inv-status-tbl th, .inv-status-tbl td { white-space: nowrap; }
                .inv-status-tbl td.inv-item-name { white-space: normal; word-break: keep-all; min-width: 6.5rem; }
                .inv-unit { font-size: 0.78em; font-weight: 600; color: var(--text-muted); margin-left: 3px; }
                @media (max-width: 768px) {
                    .inventory-status-table { padding: 0.9rem; }
                    .inv-status-tbl { font-size: 0.82rem; }
                    .inv-status-tbl th, .inv-status-tbl td { padding: 0.5rem 0.45rem !important; }

                    /* 품목명 칸을 왼쪽에 붙박는다 — 칸이 7~11개라 옆으로 밀면
                       어느 품목 줄인지 알 수 없었다(잔량만 보이고 품목명은 화면 밖).
                       🔴 배경을 고정색으로 칠하면 실사 탭의 차이(살구)·신규(남색) 줄이
                          이 칸에서만 끊긴다. tr 에 기본 바탕을 주고 inherit 으로 물려받을 것. */
                    .inv-status-tbl tbody tr { background: var(--bg-card); }
                    .inv-status-tbl th:nth-child(2),
                    .inv-status-tbl td:nth-child(2) {
                        position: sticky; left: 0; z-index: 2;
                        background: inherit;
                        box-shadow: 1px 0 0 var(--border);
                        max-width: 6.6rem; white-space: normal; word-break: keep-all;
                    }
                    .inv-status-tbl thead th:nth-child(2) { z-index: 3; }
                }
                .section-title { font-size: 1.1rem; font-weight: 700; margin-bottom: 1rem; }
            `}</style>
        </div>
    );
};

export default InventoryInOut;
