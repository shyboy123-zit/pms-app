import React, { useState, useMemo, useEffect } from 'react';
import { useData } from '../context/DataContext';
import Modal from './Modal';
import { Wallet, AlertCircle, CheckCircle2, DollarSign, X, Calendar } from 'lucide-react';
import DonutKpi from './viz/DonutKpi';
import MiniBar from './viz/MiniBar';

/**
 * 결제 관리 탭
 * - 미수금 (매출 전표 중 결제 안 끝난 것)
 * - 미지급금 (매입 전표 중 결제 안 끝난 것)
 * - 거래처별 잔액 요약
 * - 결제 입력 모달 (paid_amount, paid_date, payment_notes)
 */
const PaymentTab = () => {
    const { vouchers, updateVoucher, taxInvoices, saveTaxInvoice } = useData();

    const [filter, setFilter] = useState('receivable'); // 'receivable'(미수금) | 'payable'(미지급)
    const [view, setView] = useState('outstanding');    // 'outstanding'(미결제) | 'paid'(결제완료)
    const [clientFilter, setClientFilter] = useState('all');
    const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
    const [editingVoucher, setEditingVoucher] = useState(null);
    const [paymentForm, setPaymentForm] = useState({
        paid_amount: 0,
        paid_date: new Date().toISOString().split('T')[0],
        payment_notes: ''
    });

    const [monthFilter, setMonthFilter] = useState('all');  // 'all' | 'YYYY-MM' (전표 발행월)

    // 일괄 결제용 — 선택된 전표 id 집합 + 결제일
    const [selectedIds, setSelectedIds] = useState(new Set());
    const [bulkDate, setBulkDate] = useState(new Date().toISOString().split('T')[0]);

    // 이월용 — 선택한 전표를 어느 청구월로 넘길지
    const [carryTo, setCarryTo] = useState('');
    const [carryBusy, setCarryBusy] = useState(false);

    // 세금계산서 금액 — 월 마감 때 우리 매출과 맞는지 대조하는 용도.
    // tax_invoices 테이블에 (구분 × 거래처 × 월) 1건으로 저장한다. 전표 데이터는 건드리지 않는다.
    // 입력 중에는 draft 에 들고 있다가 포커스를 벗어날 때(onBlur) 한 번만 저장한다.
    const [taxDraft, setTaxDraft] = useState({});
    const [taxSaving, setTaxSaving] = useState('');
    const taxType = filter === 'payable' ? '매입' : '매출';
    const taxClient = clientFilter === 'all' ? '전체' : clientFilter;
    const draftKey = (month) => `${taxType}|${taxClient}|${month}`;

    const taxStored = (month) => {
        const row = (taxInvoices || []).find(x =>
            x.voucher_type === taxType && (x.client || '전체') === taxClient && x.month === month);
        return row ? String(row.amount ?? '') : '';
    };
    const taxValue = (month) => {
        const k = draftKey(month);
        return (k in taxDraft) ? taxDraft[k] : taxStored(month);
    };
    const onTaxChange = (month, value) =>
        setTaxDraft(prev => ({ ...prev, [draftKey(month)]: value }));

    const onTaxCommit = async (month) => {
        const k = draftKey(month);
        if (!(k in taxDraft)) return;                 // 손대지 않았으면 저장하지 않는다
        const value = taxDraft[k];
        if (String(value) === String(taxStored(month))) {
            setTaxDraft(prev => { const n = { ...prev }; delete n[k]; return n; });
            return;
        }
        setTaxSaving(month);
        const res = await saveTaxInvoice({
            voucher_type: taxType, client: taxClient, month,
            amount: value === '' ? '' : value
        });
        setTaxSaving('');
        if (res?.error) {
            alert(
                `세금계산서 금액 저장 실패: ${res.error.message || res.error}\n\n` +
                `tax_invoices 테이블이 없으면 Supabase SQL Editor에서 ` +
                `pms-app/tax_invoices_schema.sql 을 1회 실행해야 합니다.`
            );
            return;                                   // draft 를 남겨 입력값이 사라지지 않게 한다
        }
        setTaxDraft(prev => { const n = { ...prev }; delete n[k]; return n; });
    };

    // payment_status가 없는 옛 데이터(컬럼 추가 전)는 paid_amount/total_amount로 계산
    const getPaymentStatus = (v) => {
        if (v.payment_status) return v.payment_status;
        const paid = parseFloat(v.paid_amount || 0);
        const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
        if (paid === 0) return '미결제';
        if (paid >= total) return '결제완료';
        return '부분결제';
    };

    // ── 청구월 ──────────────────────────────────────────────
    // 출고일(voucher_date)은 재고·실적의 근거라 절대 바꾸지 않는다.
    // 거래처가 "이 건은 다음 달로 넘겨 달라"고 하면 billing_month 만 옮긴다.
    // billing_month 가 비어 있으면 출고일의 월이 곧 청구월.
    const issueMonth   = (v) => (v.voucher_date || '').slice(0, 7);
    const billingMonth = (v) => (v.billing_month || issueMonth(v));
    const isCarried    = (v) => !!v.billing_month && v.billing_month !== issueMonth(v);
    const shiftMonth = (ym, n) => {
        const [y, m] = (ym || '').split('-').map(Number);
        if (!y || !m) return '';
        const d = new Date(y, m - 1 + n, 1);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    };

    const getOutstanding = (v) => {
        const paid = parseFloat(v.paid_amount || 0);
        const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
        return Math.max(0, total - paid);
    };

    // 필터링: 미결제(미수금/미지급) 또는 결제완료 (보기 모드에 따라)
    const filteredVouchers = useMemo(() => {
        return (vouchers || []).filter(v => {
            const status = getPaymentStatus(v);
            if (view === 'outstanding' && status === '결제완료') return false;
            if (view === 'paid' && status !== '결제완료') return false;
            if (filter === 'receivable' && v.voucher_type !== '매출') return false;
            if (filter === 'payable' && v.voucher_type !== '매입') return false;
            if (clientFilter !== 'all' && (v.client || '미지정') !== clientFilter) return false;
            if (monthFilter !== 'all' && billingMonth(v) !== monthFilter) return false;
            return true;
        }).sort((a, b) => {
            // 결제완료 보기에선 결제일 내림차순, 미결제 보기에선 발행일 내림차순
            if (view === 'paid') {
                const ad = a.paid_date || a.voucher_date;
                const bd = b.paid_date || b.voucher_date;
                return ad < bd ? 1 : -1;
            }
            return a.voucher_date < b.voucher_date ? 1 : -1;
        });
    }, [vouchers, filter, clientFilter, view, monthFilter]);

    // 결제완료 합계 (보기 모드에 따라 노출)
    const paidTotals = useMemo(() => {
        const arr = (vouchers || []).filter(v => getPaymentStatus(v) === '결제완료');
        const salesPaid = arr.filter(v => v.voucher_type === '매출').reduce((s, v) => s + parseFloat(v.paid_amount || 0), 0);
        const purchasePaid = arr.filter(v => v.voucher_type === '매입').reduce((s, v) => s + parseFloat(v.paid_amount || 0), 0);
        return { salesPaid, purchasePaid, salesCount: arr.filter(v => v.voucher_type === '매출').length, purchaseCount: arr.filter(v => v.voucher_type === '매입').length };
    }, [vouchers]);

    // 거래처별 잔액 집계
    const clientBalances = useMemo(() => {
        const balances = {};
        (vouchers || []).forEach(v => {
            const status = getPaymentStatus(v);
            if (status === '결제완료') return;
            const isReceivable = v.voucher_type === '매출';
            const isPayable = v.voucher_type === '매입';
            if (!isReceivable && !isPayable) return;
            const key = v.client || '(거래처 미지정)';
            if (!balances[key]) {
                balances[key] = { client: key, receivable: 0, payable: 0, receivableCount: 0, payableCount: 0 };
            }
            const outstanding = getOutstanding(v);
            if (isReceivable) {
                balances[key].receivable += outstanding;
                balances[key].receivableCount += 1;
            } else {
                balances[key].payable += outstanding;
                balances[key].payableCount += 1;
            }
        });
        return Object.values(balances)
            .filter(b => b.receivable > 0 || b.payable > 0)
            .sort((a, b) => (b.receivable + b.payable) - (a.receivable + a.payable));
    }, [vouchers]);

    // 전체 합계
    const totals = useMemo(() => {
        return clientBalances.reduce((acc, b) => ({
            receivable: acc.receivable + b.receivable,
            payable: acc.payable + b.payable
        }), { receivable: 0, payable: 0 });
    }, [clientBalances]);

    // ── 월별 마감 집계 ──────────────────────────────────────────
    // 세금계산서는 '그 달에 발행한 전표 전체' 기준이므로 미결제/결제완료를 가리지 않는다.
    // (목록 쪽 filteredVouchers 는 view 로 걸러지므로 집계에 쓰면 안 된다)
    const monthlyRows = useMemo(() => {
        const type = filter === 'payable' ? '매입' : '매출';
        const map = {};
        (vouchers || []).forEach(v => {
            if (v.voucher_type !== type) return;
            if (clientFilter !== 'all' && (v.client || '미지정') !== clientFilter) return;
            const m = billingMonth(v);
            if (!m) return;
            const mk = (k) => {
                if (!map[k]) map[k] = { month: k, count: 0, total: 0, paid: 0, outstanding: 0, unpaidCount: 0, unpaidIds: [], carriedIn: 0, carriedInCount: 0, carriedOut: 0, carriedOutCount: 0 };
                return map[k];
            };
            const row = mk(m);
            const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
            const out = getOutstanding(v);
            row.count += 1;
            row.total += total;
            row.paid += parseFloat(v.paid_amount || 0);
            row.outstanding += out;
            if (out > 0) { row.unpaidCount += 1; row.unpaidIds.push(v.id); }
            // 이월된 건이면: 들어온 달에 '이월 유입', 원래 달에 '이월 유출'로 따로 적어 둔다
            // (원래 달 행은 그 달에 다른 전표가 없어도 보이도록 만들어 준다)
            if (isCarried(v)) {
                row.carriedIn += total;
                row.carriedInCount += 1;
                const from = mk(issueMonth(v));
                from.carriedOut += total;
                from.carriedOutCount += 1;
            }
        });
        return Object.values(map).sort((a, b) => b.month.localeCompare(a.month));
    }, [vouchers, filter, clientFilter]);

    const monthOptions = useMemo(() => monthlyRows.map(r => r.month), [monthlyRows]);

    // 그 달 미결제 전표를 한 번에 선택 (목록도 그 달로 맞춘다)
    const selectMonthUnpaid = (row) => {
        setView('outstanding');
        setMonthFilter(row.month);
        setSelectedIds(new Set(row.unpaidIds));
    };

    // 거래처 목록 (필터 드롭다운용)
    const allClients = useMemo(() => {
        const set = new Set();
        (vouchers || []).forEach(v => {
            const status = getPaymentStatus(v);
            if (status !== '결제완료' && (v.voucher_type === '매출' || v.voucher_type === '매입')) {
                set.add(v.client || '미지정');
            }
        });
        return Array.from(set).sort();
    }, [vouchers]);

    const openPaymentModal = (v) => {
        setEditingVoucher(v);
        const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
        const paid = parseFloat(v.paid_amount || 0);
        setPaymentForm({
            paid_amount: total - paid,  // 잔액 전액 결제 default
            paid_date: new Date().toISOString().split('T')[0],
            payment_notes: ''
        });
        setIsPaymentModalOpen(true);
    };

    const handlePaymentSubmit = async () => {
        if (!editingVoucher) return;
        const additional = parseFloat(paymentForm.paid_amount) || 0;
        if (additional <= 0) return alert('결제 금액은 0보다 커야 합니다.');

        const currentPaid = parseFloat(editingVoucher.paid_amount || 0);
        const total = parseFloat(editingVoucher.total_amount || editingVoucher.quantity * editingVoucher.unit_price || 0);
        const newPaid = currentPaid + additional;

        if (newPaid > total + 0.01) {
            if (!window.confirm(`결제 합계가 청구금액(₩${total.toLocaleString()})을 초과합니다.\n과결제로 기록하시겠습니까?`)) return;
        }

        const existingNote = editingVoucher.payment_notes || '';
        const newNote = paymentForm.payment_notes
            ? `${existingNote}${existingNote ? '\n' : ''}[${paymentForm.paid_date}] ₩${additional.toLocaleString()} — ${paymentForm.payment_notes}`
            : `${existingNote}${existingNote ? '\n' : ''}[${paymentForm.paid_date}] ₩${additional.toLocaleString()}`;

        await updateVoucher(editingVoucher.id, {
            paid_amount: newPaid,
            paid_date: paymentForm.paid_date,
            payment_notes: newNote
        });

        setIsPaymentModalOpen(false);
        setEditingVoucher(null);
    };

    const handleCancelPayment = async (v) => {
        if (!window.confirm(`'${v.item_name}' 전표의 결제를 취소하시겠습니까?\n(paid_amount가 0으로 되돌아가며 다시 미결제 상태가 됩니다)`)) return;
        const today = new Date().toISOString().split('T')[0];
        const existingNote = v.payment_notes || '';
        await updateVoucher(v.id, {
            paid_amount: 0,
            paid_date: null,
            payment_notes: `${existingNote}${existingNote ? '\n' : ''}[${today}] 결제 취소`
        });
    };

    const handleMarkFullyPaid = async (v) => {
        const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
        if (!window.confirm(`'${v.item_name}' 전표를 결제완료로 처리합니다. (₩${total.toLocaleString()})`)) return;
        const today = new Date().toISOString().split('T')[0];
        const existingNote = v.payment_notes || '';
        await updateVoucher(v.id, {
            paid_amount: total,
            paid_date: today,
            payment_notes: `${existingNote}${existingNote ? '\n' : ''}[${today}] 결제완료 일괄 처리`
        });
    };

    // ===== 일괄 결제 =====
    // 구분/거래처가 바뀌면 선택 초기화 (다른 목록의 선택이 남지 않도록).
    // view·monthFilter 는 '월 전체 선택'이 같은 렌더에서 함께 바꾸므로 여기에 넣지 않는다.
    // (선택 id가 현재 목록에 없으면 selectedVouchers 에서 자동으로 빠진다)
    useEffect(() => { setSelectedIds(new Set()); }, [filter, clientFilter]);

    const selectedVouchers = useMemo(
        () => filteredVouchers.filter(v => selectedIds.has(v.id)),
        [filteredVouchers, selectedIds]
    );
    const selectedTotal = useMemo(
        () => selectedVouchers.reduce((s, v) => s + getOutstanding(v), 0),
        [selectedVouchers]
    );
    const allVisibleSelected = filteredVouchers.length > 0 && filteredVouchers.every(v => selectedIds.has(v.id));

    const toggleAll = () => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (filteredVouchers.every(v => next.has(v.id))) {
                filteredVouchers.forEach(v => next.delete(v.id)); // 전체 해제
            } else {
                filteredVouchers.forEach(v => next.add(v.id));    // 전체 선택
            }
            return next;
        });
    };
    const toggleOne = (id) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });
    };

    // ── 이월 처리 ───────────────────────────────────────────
    // 거래처가 "이 건은 다음 달로 넘겨 달라"고 할 때, 선택한 전표의 청구월만 옮긴다.
    // 출고일·수량·금액은 그대로. 재고와 생산실적에 영향 없음.
    const handleBulkCarryover = async () => {
        if (selectedVouchers.length === 0) return;
        const target = carryTo || shiftMonth(billingMonth(selectedVouchers[0]), 1);
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(target)) {
            alert('이월할 청구월을 YYYY-MM 형식으로 지정해 주세요.');
            return;
        }
        const sum = selectedVouchers.reduce((a, v) => a + parseFloat(v.total_amount || v.quantity * v.unit_price || 0), 0);
        const froms = [...new Set(selectedVouchers.map(billingMonth))].sort().join(', ');
        if (!window.confirm(
            `전표 ${selectedVouchers.length}건 (₩${sum.toLocaleString()}) 의 청구월을\n` +
            `${froms}  →  ${target} 로 이월합니다.\n\n` +
            `출고일·수량·금액은 그대로이고, 청구월만 바뀝니다.\n` +
            `(재고와 생산실적에는 영향이 없습니다)`
        )) return;

        setCarryBusy(true);
        const stamp = new Date().toISOString().split('T')[0];
        let ok = 0, fail = 0;
        for (const v of selectedVouchers) {
            const prev = v.carryover_notes ? v.carryover_notes + '\n' : '';
            const { error } = await updateVoucher(v.id, {
                billing_month: target,
                carryover_notes: `${prev}[${stamp}] 청구월 ${billingMonth(v)} → ${target} 이월`
            });
            if (error) { fail += 1; console.error('이월 실패', v.id, error); } else { ok += 1; }
        }
        setCarryBusy(false);
        setSelectedIds(new Set());
        if (fail > 0) alert(`${ok}건 이월 완료, ${fail}건 실패했습니다. 콘솔을 확인해 주세요.`);
    };

    // 이월 되돌리기 — billing_month 를 지우면 출고일의 월로 돌아간다
    const handleUncarry = async (v) => {
        if (!window.confirm(`${v.item_name} 의 이월을 취소하고 청구월을 ${issueMonth(v)} (출고일 기준) 으로 되돌립니다.`)) return;
        const prev = v.carryover_notes ? v.carryover_notes + '\n' : '';
        const stamp = new Date().toISOString().split('T')[0];
        await updateVoucher(v.id, {
            billing_month: null,
            carryover_notes: `${prev}[${stamp}] 이월 취소 → ${issueMonth(v)} 로 복귀`
        });
    };

    const handleBulkPay = async () => {
        if (selectedVouchers.length === 0) return;
        const dates = selectedVouchers.map(v => v.voucher_date).filter(Boolean).sort();
        const span = dates.length ? `${dates[0]} ~ ${dates[dates.length - 1]}` : '-';
        const clients = Array.from(new Set(selectedVouchers.map(v => v.client || '(미지정)')));
        if (!window.confirm(
            `선택한 ${selectedVouchers.length}건을 ${bulkDate} 자로 일괄 결제 처리합니다.\n\n` +
            `전표 기간 : ${span}\n` +
            `거래처    : ${clients.join(', ')}\n` +
            `합계      : ₩${selectedTotal.toLocaleString()}\n\n진행하시겠습니까?`
        )) return;

        await Promise.all(selectedVouchers.map(v => {
            const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
            const existingNote = v.payment_notes || '';
            return updateVoucher(v.id, {
                paid_amount: total,
                paid_date: bulkDate,
                payment_notes: `${existingNote}${existingNote ? '\n' : ''}[${bulkDate}] 일괄 결제`
            });
        }));
        setSelectedIds(new Set());
        alert(`✅ ${selectedVouchers.length}건 일괄 결제 완료 (합계 ₩${selectedTotal.toLocaleString()})`);
    };

    return (
        <div className="payment-tab">
            {/* 전체 잔액 요약 */}
            <div className="balance-cards">
                <div className="balance-card receivable">
                    <div className="card-icon"><AlertCircle size={22} /></div>
                    <div className="card-body">
                        <span className="card-label">미수금 합계 (받을 돈)</span>
                        <span className="card-value">₩{totals.receivable.toLocaleString()}</span>
                        <span className="card-sub">{clientBalances.filter(b => b.receivable > 0).length}개 거래처</span>
                    </div>
                </div>
                <div className="balance-card payable">
                    <div className="card-icon"><Wallet size={22} /></div>
                    <div className="card-body">
                        <span className="card-label">미지급금 합계 (줄 돈)</span>
                        <span className="card-value">₩{totals.payable.toLocaleString()}</span>
                        <span className="card-sub">{clientBalances.filter(b => b.payable > 0).length}개 거래처</span>
                    </div>
                </div>
                <div className="balance-card net">
                    <div className="card-icon"><DollarSign size={22} /></div>
                    <div className="card-body">
                        <span className="card-label">순잔액 (받을 - 줄)</span>
                        <span className={`card-value ${(totals.receivable - totals.payable) >= 0 ? 'positive' : 'negative'}`}>
                            {(totals.receivable - totals.payable) >= 0 ? '+' : ''}₩{(totals.receivable - totals.payable).toLocaleString()}
                        </span>
                    </div>
                </div>
            </div>

            {/* 미결제 시각화 — 미수/미지급 도넛 + 거래처별 순잔액 막대 */}
            {clientBalances.length > 0 && (
                <div className="section-card">
                    <h3 className="section-title">미결제 시각화</h3>
                    <div style={{ display: 'flex', gap: '1.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                            <DonutKpi size={120}
                                segments={[{ value: totals.receivable, color: 'var(--danger)' }, { value: totals.payable, color: 'var(--success)' }]}
                                centerValue={`${(totals.receivable - totals.payable) >= 0 ? '+' : '-'}${Math.abs(Math.round((totals.receivable - totals.payable) / 10000)).toLocaleString()}만`}
                                centerLabel="순잔액" />
                            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                                <span><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'var(--accent-deep)', marginRight: 5 }} />미수금 ₩{totals.receivable.toLocaleString()}</span>
                                <span><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: 'var(--primary)', marginRight: 5 }} />미지급 ₩{totals.payable.toLocaleString()}</span>
                            </div>
                        </div>
                        <div style={{ flex: 1, minWidth: 260 }}>
                            <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: 10, color: 'var(--text-main)' }}>
                                거래처별 순잔액 TOP <span style={{ fontWeight: 500, color: 'var(--text-muted)', fontSize: '0.72rem' }}>(🟢받을 · 🔴줄)</span>
                            </div>
                            <MiniBar unit="원"
                                items={clientBalances
                                    .map(b => ({ label: b.client, net: b.receivable - b.payable }))
                                    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
                                    .slice(0, 6)
                                    .map(b => ({ label: b.label, value: Math.abs(b.net), color: b.net >= 0 ? 'var(--primary)' : 'var(--accent-deep)' }))} />
                        </div>
                    </div>
                </div>
            )}

            {/* 거래처별 잔액 표 */}
            <div className="section-card">
                <h3 className="section-title">거래처별 미결제 잔액</h3>
                {clientBalances.length > 0 ? (
                    <table className="balance-table">
                        <thead>
                            <tr>
                                <th>거래처</th>
                                <th style={{ textAlign: 'right' }}>미수금 (건수)</th>
                                <th style={{ textAlign: 'right' }}>미지급 (건수)</th>
                                <th style={{ textAlign: 'right' }}>순잔액</th>
                            </tr>
                        </thead>
                        <tbody>
                            {clientBalances.map((b, i) => (
                                <tr key={i}>
                                    <td className="client-cell">{b.client}</td>
                                    <td style={{ textAlign: 'right', color: b.receivable > 0 ? 'var(--accent-deep)' : 'var(--text-subtle)' }}>
                                        ₩{b.receivable.toLocaleString()}
                                        {b.receivableCount > 0 && <span className="count-badge">{b.receivableCount}</span>}
                                    </td>
                                    <td style={{ textAlign: 'right', color: b.payable > 0 ? 'var(--primary)' : 'var(--text-subtle)' }}>
                                        ₩{b.payable.toLocaleString()}
                                        {b.payableCount > 0 && <span className="count-badge">{b.payableCount}</span>}
                                    </td>
                                    <td style={{ textAlign: 'right', fontWeight: 700, color: (b.receivable - b.payable) >= 0 ? 'var(--primary)' : 'var(--accent-deep)' }}>
                                        {(b.receivable - b.payable) >= 0 ? '+' : ''}₩{(b.receivable - b.payable).toLocaleString()}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                ) : (
                    <div className="empty-msg">결제 미완료 전표가 없습니다. 🎉</div>
                )}
            </div>

            {/* 월별 마감 집계 — 세금계산서 대조 + 월 단위 일괄 결제 */}
            <div className="section-card">
                <div className="section-header">
                    <h3 className="section-title" style={{ margin: 0 }}>
                        <Calendar size={16} style={{ verticalAlign: '-2px', marginRight: '6px' }} />
                        월별 마감 집계 ({filter === 'payable' ? '매입' : '매출'}
                        {clientFilter !== 'all' ? ` · ${clientFilter}` : ' · 전체 거래처'})
                    </h3>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        세금계산서 금액을 넣으면 차액을 바로 보여줍니다 (입력 후 Enter 또는 다른 곳 클릭 시 저장).
                        거래처를 고르면 그 거래처 기준으로 바뀝니다.
                        <br />
                        <b>집계 기준은 청구월</b>입니다. 거래처가 특정 건을 다음 달로 넘겨 달라고 하면,
                        미결제 목록에서 그 전표를 골라 <b>선택 이월</b>을 누르세요.
                        출고일은 그대로 두고 청구월만 옮기므로 재고·생산실적에는 영향이 없습니다.
                    </div>
                </div>
                {monthlyRows.length === 0 ? (
                    <div className="empty-msg">집계할 전표가 없습니다.</div>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table className="voucher-table">
                            <thead>
                                <tr>
                                    <th>월</th>
                                    <th style={{ textAlign: 'right' }}>건수</th>
                                    <th style={{ textAlign: 'right' }}>청구 합계</th>
                                    <th style={{ textAlign: 'right' }}>결제완료</th>
                                    <th style={{ textAlign: 'right' }}>미수 잔액</th>
                                    <th style={{ textAlign: 'right' }}>세금계산서 금액</th>
                                    <th style={{ textAlign: 'right' }}>차액</th>
                                    <th style={{ textAlign: 'center' }}>월 단위 처리</th>
                                </tr>
                            </thead>
                            <tbody>
                                {monthlyRows.slice(0, 18).map(r => {
                                    const raw = taxValue(r.month);
                                    const taxNum = raw === '' ? null : parseFloat(String(raw).replace(/,/g, ''));
                                    const gap = (taxNum == null || !Number.isFinite(taxNum)) ? null : taxNum - r.total;
                                    return (
                                        <tr key={r.month} style={{ background: monthFilter === r.month ? 'var(--primary-soft)' : undefined }}>
                                            <td style={{ fontWeight: 700, cursor: 'pointer' }}
                                                onClick={() => { setMonthFilter(r.month); setSelectedIds(new Set()); }}
                                                title="이 달만 목록에 보기">
                                                {r.month}
                                                {r.carriedInCount > 0 && (
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--warning, var(--accent-deep))', fontWeight: 600, whiteSpace: 'nowrap' }}
                                                        title={`다른 달 출고분 ${r.carriedInCount}건이 이 달로 이월되어 청구 합계에 포함돼 있습니다`}>
                                                        ↪ 이월 유입 {r.carriedInCount}건 ₩{r.carriedIn.toLocaleString()}
                                                    </div>
                                                )}
                                                {r.carriedOutCount > 0 && (
                                                    <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 600, whiteSpace: 'nowrap' }}
                                                        title={`이 달 출고분 ${r.carriedOutCount}건이 다른 달로 이월되어 청구 합계에서 빠져 있습니다`}>
                                                        ↩ 이월 유출 {r.carriedOutCount}건 ₩{r.carriedOut.toLocaleString()}
                                                    </div>
                                                )}
                                            </td>
                                            <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{r.count}건</td>
                                            <td style={{ textAlign: 'right', fontWeight: 700 }}>₩{r.total.toLocaleString()}</td>
                                            <td style={{ textAlign: 'right', color: 'var(--success)' }}>₩{r.paid.toLocaleString()}</td>
                                            <td style={{ textAlign: 'right', color: r.outstanding > 0 ? 'var(--danger)' : 'var(--text-muted)' }}>
                                                ₩{r.outstanding.toLocaleString()}
                                                {r.unpaidCount > 0 && <span style={{ fontSize: '0.75rem' }}> ({r.unpaidCount}건)</span>}
                                            </td>
                                            <td style={{ textAlign: 'right' }}>
                                                <input type="number" value={raw}
                                                    onChange={(e) => onTaxChange(r.month, e.target.value)}
                                                    onBlur={() => onTaxCommit(r.month)}
                                                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                                    placeholder={taxSaving === r.month ? '저장 중...' : '입력'}
                                                    disabled={taxSaving === r.month}
                                                    style={{ width: '130px', textAlign: 'right', padding: '0.3rem 0.45rem', fontSize: '0.85rem', border: '1px solid var(--border)', borderRadius: '4px' }} />
                                            </td>
                                            <td style={{ textAlign: 'right', fontWeight: 700, color: gap === null ? 'var(--text-muted)' : gap === 0 ? 'var(--success)' : 'var(--danger)' }}>
                                                {gap === null ? '-' : gap === 0 ? '✅ 일치' : `${gap > 0 ? '+' : ''}₩${gap.toLocaleString()}`}
                                            </td>
                                            <td style={{ textAlign: 'center' }}>
                                                {r.unpaidCount > 0 ? (
                                                    <button className="bulk-pay-btn" style={{ padding: '0.3rem 0.6rem', fontSize: '0.78rem' }}
                                                        onClick={() => selectMonthUnpaid(r)}
                                                        title="이 달 미결제 전표를 모두 선택합니다 (결제일 지정 후 아래 '선택 일괄 결제')">
                                                        미결제 {r.unpaidCount}건 선택
                                                    </button>
                                                ) : (
                                                    <span style={{ fontSize: '0.8rem', color: 'var(--success)' }}>전액 결제됨</span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* 전표 리스트 (미결제 / 결제완료 보기) */}
            <div className="section-card">
                <div className="section-header">
                    <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                        <h3 className="section-title" style={{ margin: 0 }}>{view === 'outstanding' ? '미결제 전표 목록' : '결제 완료 이력'}</h3>
                        <div className="filter-tabs">
                            <button className={`filter-btn ${view === 'outstanding' ? 'active' : ''}`} onClick={() => setView('outstanding')}>
                                미결제
                            </button>
                            <button className={`filter-btn ${view === 'paid' ? 'active' : ''}`} onClick={() => setView('paid')}>
                                결제완료
                            </button>
                        </div>
                    </div>
                    <div className="filter-controls">
                        <div className="filter-tabs">
                            <button className={`filter-btn ${filter === 'receivable' ? 'active' : ''}`} onClick={() => setFilter('receivable')}>
                                {view === 'outstanding' ? '미수금 (매출)' : '매출'}
                            </button>
                            <button className={`filter-btn ${filter === 'payable' ? 'active' : ''}`} onClick={() => setFilter('payable')}>
                                {view === 'outstanding' ? '미지급 (매입)' : '매입'}
                            </button>
                        </div>
                        <select className="client-select" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)}>
                            <option value="all">전체 거래처</option>
                            {allClients.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <select className="client-select" value={monthFilter}
                            onChange={(e) => { setMonthFilter(e.target.value); setSelectedIds(new Set()); }}>
                            <option value="all">전체 기간</option>
                            {monthOptions.map(m => <option key={m} value={m}>{m.replace('-', '년 ')}월</option>)}
                        </select>
                    </div>
                </div>

                {/* 결제완료 보기 요약 */}
                {view === 'paid' && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))', gap: '0.5rem', marginBottom: '0.75rem', padding: '0.75rem 1rem', background: 'var(--bg-subtle)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }}>
                        <div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>매출 결제완료 합계</div>
                            <div style={{ fontWeight: 700, color: 'var(--success)' }}>₩{paidTotals.salesPaid.toLocaleString()} ({paidTotals.salesCount}건)</div>
                        </div>
                        <div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>매입 결제완료 합계</div>
                            <div style={{ fontWeight: 700, color: 'var(--info)' }}>₩{paidTotals.purchasePaid.toLocaleString()} ({paidTotals.purchaseCount}건)</div>
                        </div>
                    </div>
                )}

                {view === 'outstanding' && (
                    <div className="bulk-bar">
                        <label className="bulk-all">
                            <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll}
                                disabled={filteredVouchers.length === 0} />
                            전체 선택
                        </label>
                        <div className="bulk-info">
                            선택 <b>{selectedVouchers.length}</b>건 · 합계 <b>₩{selectedTotal.toLocaleString()}</b>
                        </div>
                        <div className="bulk-right">
                            <label className="bulk-date-label">결제일
                                <input type="date" className="bulk-date" value={bulkDate}
                                    onChange={(e) => setBulkDate(e.target.value)} />
                            </label>
                            <button className="bulk-pay-btn" onClick={handleBulkPay} disabled={selectedVouchers.length === 0}>
                                <CheckCircle2 size={15} /> 선택 일괄 결제
                            </button>
                            <label className="bulk-date-label" title="거래처가 '이 건은 다음 달로 넘겨 달라'고 할 때. 출고일은 그대로 두고 청구월만 옮깁니다.">이월 청구월
                                <input type="month" className="bulk-date"
                                    value={carryTo || (selectedVouchers.length > 0 ? shiftMonth(billingMonth(selectedVouchers[0]), 1) : '')}
                                    onChange={(e) => setCarryTo(e.target.value)} />
                            </label>
                            <button className="bulk-pay-btn" onClick={handleBulkCarryover}
                                disabled={selectedVouchers.length === 0 || carryBusy}
                                style={{ background: 'var(--warning-soft, var(--danger-soft))', color: 'var(--warning, var(--accent-deep))' }}
                                title="선택한 전표의 청구월만 옮깁니다 (출고일·재고 영향 없음)">
                                <Calendar size={15} /> {carryBusy ? '이월 중…' : '선택 이월'}
                            </button>
                            {selectedVouchers.length > 0 && (
                                <button className="bulk-clear" onClick={() => setSelectedIds(new Set())}>해제</button>
                            )}
                        </div>
                    </div>
                )}

                {filteredVouchers.length > 0 ? (
                    <table className="voucher-table">
                        <thead>
                            <tr>
                                {view === 'outstanding' && (
                                    <th style={{ width: '36px', textAlign: 'center' }}>
                                        <input type="checkbox" checked={allVisibleSelected} onChange={toggleAll} />
                                    </th>
                                )}
                                <th>{view === 'paid' ? '결제일' : '일자'}</th>
                                <th>거래처</th>
                                <th>품목</th>
                                <th style={{ textAlign: 'right' }}>청구금액</th>
                                <th style={{ textAlign: 'right' }}>{view === 'paid' ? '결제액' : '기결제'}</th>
                                <th style={{ textAlign: 'right' }}>{view === 'paid' ? '메모' : '잔액'}</th>
                                <th>상태</th>
                                <th style={{ textAlign: 'center' }}>{view === 'paid' ? '취소' : '결제 입력'}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredVouchers.map(v => {
                                const status = getPaymentStatus(v);
                                const outstanding = getOutstanding(v);
                                const total = parseFloat(v.total_amount || v.quantity * v.unit_price || 0);
                                const paid = parseFloat(v.paid_amount || 0);
                                return (
                                    <tr key={v.id} className={selectedIds.has(v.id) ? 'row-selected' : ''}>
                                        {view === 'outstanding' && (
                                            <td style={{ textAlign: 'center' }}>
                                                <input type="checkbox" checked={selectedIds.has(v.id)} onChange={() => toggleOne(v.id)} />
                                            </td>
                                        )}
                                        <td>
                                            {view === 'paid' ? (v.paid_date || v.voucher_date) : v.voucher_date}
                                            {isCarried(v) && (
                                                <div style={{ fontSize: '0.68rem', color: 'var(--warning, var(--accent-deep))', fontWeight: 700, whiteSpace: 'nowrap' }}
                                                    title={v.carryover_notes || ''}>
                                                    ↪ {v.billing_month} 청구
                                                </div>
                                            )}
                                        </td>
                                        <td className="client-cell">{v.client || '-'}</td>
                                        <td>
                                            <div className="item-name">{v.item_name}</div>
                                            {v.item_code && <div className="item-code">[{v.item_code}]</div>}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>₩{total.toLocaleString()}</td>
                                        <td style={{ textAlign: 'right', color: view === 'paid' ? 'var(--success)' : 'var(--text-muted)', fontWeight: view === 'paid' ? 700 : 400 }}>
                                            ₩{paid.toLocaleString()}
                                        </td>
                                        <td style={{ textAlign: view === 'paid' ? 'left' : 'right', fontWeight: view === 'paid' ? 400 : 700, color: view === 'paid' ? 'var(--text-muted)' : (filter === 'receivable' ? 'var(--danger)' : 'var(--info)'), fontSize: view === 'paid' ? '0.78rem' : 'inherit' }}>
                                            {view === 'paid'
                                                ? (v.payment_notes ? <span title={v.payment_notes}>{v.payment_notes.split('\n').slice(-1)[0].slice(0, 40)}</span> : '-')
                                                : `₩${outstanding.toLocaleString()}`}
                                        </td>
                                        <td>
                                            <span className={`status-badge status-${status === '미결제' ? 'unpaid' : status === '부분결제' ? 'partial' : 'paid'}`}>
                                                {status}
                                            </span>
                                        </td>
                                        <td style={{ textAlign: 'center' }}>
                                            {view === 'paid' ? (
                                                <button className="full-pay-btn" onClick={() => handleCancelPayment(v)}
                                                    style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}
                                                    title="결제 취소 (paid_amount=0으로 되돌림)">
                                                    <X size={14} />
                                                </button>
                                            ) : (
                                                <>
                                                    <button className="pay-btn" onClick={() => openPaymentModal(v)}>
                                                        <DollarSign size={14} /> 결제
                                                    </button>
                                                    <button className="full-pay-btn" onClick={() => handleMarkFullyPaid(v)} title="전액 결제 처리">
                                                        <CheckCircle2 size={14} />
                                                    </button>
                                                    {isCarried(v) && (
                                                        <button className="full-pay-btn" onClick={() => handleUncarry(v)}
                                                            style={{ background: 'var(--warning-soft, var(--danger-soft))', color: 'var(--warning, var(--accent-deep))' }}
                                                            title={`이월 취소 → 청구월을 ${issueMonth(v)} 로 되돌림`}>
                                                            <X size={14} />
                                                        </button>
                                                    )}
                                                </>
                                            )}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                ) : (
                    <div className="empty-msg">
                        {view === 'paid' ? '결제 완료된 전표가 없습니다.' : '조건에 맞는 미결제 전표가 없습니다.'}
                    </div>
                )}
            </div>

            {/* 결제 입력 모달 */}
            <Modal title="결제 기록 입력" isOpen={isPaymentModalOpen} onClose={() => setIsPaymentModalOpen(false)}>
                {editingVoucher && (
                    <div className="payment-form">
                        <div className="voucher-info">
                            <div><strong>품목:</strong> {editingVoucher.item_name}</div>
                            <div><strong>거래처:</strong> {editingVoucher.client || '-'}</div>
                            <div><strong>청구금액:</strong> ₩{parseFloat(editingVoucher.total_amount || editingVoucher.quantity * editingVoucher.unit_price || 0).toLocaleString()}</div>
                            <div><strong>기결제액:</strong> ₩{parseFloat(editingVoucher.paid_amount || 0).toLocaleString()}</div>
                            <div><strong>잔액:</strong> <span style={{ color: 'var(--danger)', fontWeight: 700 }}>₩{getOutstanding(editingVoucher).toLocaleString()}</span></div>
                        </div>

                        <div className="form-group">
                            <label>결제 금액 *</label>
                            <input
                                type="number"
                                className="form-input"
                                value={paymentForm.paid_amount}
                                onFocus={(e) => e.target.select()}
                                onChange={(e) => setPaymentForm({ ...paymentForm, paid_amount: parseFloat(e.target.value) || 0 })}
                                placeholder="0"
                            />
                        </div>

                        <div className="form-group">
                            <label>결제일</label>
                            <input
                                type="date"
                                className="form-input"
                                value={paymentForm.paid_date}
                                onChange={(e) => setPaymentForm({ ...paymentForm, paid_date: e.target.value })}
                            />
                        </div>

                        <div className="form-group">
                            <label>결제 메모 (선택)</label>
                            <input
                                type="text"
                                className="form-input"
                                value={paymentForm.payment_notes}
                                onChange={(e) => setPaymentForm({ ...paymentForm, payment_notes: e.target.value })}
                                placeholder="예: 계좌이체, 신한 1234, 어음 등"
                            />
                        </div>

                        <div className="modal-actions">
                            <button className="btn-cancel" onClick={() => setIsPaymentModalOpen(false)}>취소</button>
                            <button className="btn-submit" onClick={handlePaymentSubmit}>결제 기록</button>
                        </div>
                    </div>
                )}
            </Modal>

            <style>{`
                .payment-tab { padding: 1rem 0; color: var(--text-main); }
                .balance-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
                .balance-card { background: var(--bg-card); padding: 1.25rem; border-radius: var(--radius-md); box-shadow: var(--shadow-sm); border: 1px solid var(--border); display: flex; gap: 1rem; align-items: center; border-left: 4px solid; }
                .balance-card.receivable { border-left-color: var(--danger); }
                .balance-card.payable { border-left-color: var(--info); }
                .balance-card.net { border-left-color: var(--success); }
                .balance-card .card-icon { width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--bg-subtle); color: var(--text-muted); }
                .balance-card.receivable .card-icon { background: var(--danger-soft); color: var(--danger); }
                .balance-card.payable .card-icon { background: var(--info-soft); color: var(--info); }
                .balance-card.net .card-icon { background: var(--success-soft); color: var(--success); }
                .balance-card .card-body { display: flex; flex-direction: column; flex: 1; }
                .card-label { font-size: 0.8rem; color: var(--text-muted); }
                .card-value { font-size: 1.35rem; font-weight: 700; color: var(--text-main); margin-top: 2px; }
                .card-value.positive { color: var(--success); }
                .card-value.negative { color: var(--danger); }
                .card-sub { font-size: 0.75rem; color: var(--text-subtle); margin-top: 2px; }

                .section-card { background: var(--bg-card); padding: 1.25rem; border-radius: var(--radius-md); box-shadow: var(--shadow-sm); border: 1px solid var(--border); margin-bottom: 1rem; }
                .section-title { font-size: 1rem; font-weight: 700; color: var(--text-main); margin: 0 0 0.75rem; letter-spacing: -0.01em; }
                .section-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.75rem; flex-wrap: wrap; gap: 0.5rem; }
                .filter-controls { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
                .filter-tabs { display: flex; background: var(--bg-subtle); border-radius: var(--radius-sm); padding: 3px; }
                .filter-btn { padding: 0.4rem 0.85rem; border: none; background: transparent; border-radius: var(--radius-xs); cursor: pointer; font-size: 0.85rem; color: var(--text-muted); transition: all var(--transition-base); font-weight: 600; }
                .filter-btn.active { background: var(--bg-card); color: var(--primary); box-shadow: var(--shadow-xs); }
                .client-select { padding: 0.4rem 0.65rem; border: 1px solid var(--border); border-radius: var(--radius-sm); font-size: 0.85rem; background: var(--bg-elevated); color: var(--text-main); cursor: pointer; }

                .balance-table, .voucher-table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
                .balance-table th, .voucher-table th { text-align: left; padding: 0.65rem 0.5rem; border-bottom: 1px solid var(--border); color: var(--text-muted); font-weight: 600; font-size: 0.78rem; background: var(--bg-subtle); }
                .balance-table td, .voucher-table td { padding: 0.7rem 0.5rem; border-bottom: 1px solid var(--border); color: var(--text-main); }
                .client-cell { font-weight: 600; color: var(--text-main); }
                .item-name { font-weight: 600; color: var(--text-main); }
                .item-code { font-size: 0.72rem; color: var(--text-subtle); }
                .count-badge { display: inline-block; background: var(--bg-subtle); color: var(--text-muted); padding: 1px 6px; border-radius: 9px; font-size: 0.7rem; margin-left: 4px; font-weight: 600; }

                .status-badge { display: inline-block; padding: 0.2rem 0.55rem; border-radius: 9px; font-size: 0.72rem; font-weight: 600; }
                .status-unpaid { background: var(--danger-soft); color: var(--danger); }
                .status-partial { background: var(--warning-soft); color: var(--warning); }
                .status-paid { background: var(--success-soft); color: var(--success); }

                .pay-btn { display: inline-flex; align-items: center; gap: 4px; background: var(--gradient-primary); color: var(--primary-text); padding: 0.35rem 0.65rem; border: none; border-radius: var(--radius-sm); cursor: pointer; font-size: 0.78rem; font-weight: 600; margin-right: 4px; transition: all var(--transition-base); }
                .pay-btn:hover { transform: translateY(-1px); box-shadow: var(--shadow-md); }
                .full-pay-btn { background: var(--success-soft); color: var(--success); border: none; padding: 0.35rem; border-radius: var(--radius-sm); cursor: pointer; transition: all var(--transition-base); }
                .full-pay-btn:hover { opacity: 0.85; }

                .empty-msg { padding: 2.5rem; text-align: center; color: var(--text-subtle); }

                /* 일괄 결제 바 */
                .bulk-bar { display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; padding: 0.65rem 0.9rem; margin-bottom: 0.75rem; background: var(--primary-soft); border: 1px solid var(--primary); border-radius: var(--radius-sm); }
                .bulk-all { display: inline-flex; align-items: center; gap: 0.4rem; font-size: 0.85rem; font-weight: 600; color: var(--text-main); cursor: pointer; }
                .bulk-all input { width: 16px; height: 16px; cursor: pointer; }
                .bulk-info { font-size: 0.88rem; color: var(--text-main); }
                .bulk-info b { color: var(--primary); font-weight: 800; }
                .bulk-right { margin-left: auto; display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; }
                .bulk-date-label { font-size: 0.8rem; color: var(--text-muted); display: inline-flex; align-items: center; gap: 0.35rem; }
                .bulk-date { padding: 0.35rem 0.5rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg-elevated); color: var(--text-main); font-size: 0.82rem; }
                .bulk-pay-btn { display: inline-flex; align-items: center; gap: 5px; background: var(--gradient-primary); color: var(--primary-text); padding: 0.45rem 0.9rem; border: none; border-radius: var(--radius-sm); cursor: pointer; font-size: 0.85rem; font-weight: 700; transition: all var(--transition-base); }
                .bulk-pay-btn:hover:not(:disabled) { transform: translateY(-1px); box-shadow: var(--shadow-md); }
                .bulk-pay-btn:disabled { opacity: 0.45; cursor: not-allowed; }
                .bulk-clear { background: transparent; border: 1px solid var(--border); color: var(--text-muted); padding: 0.45rem 0.7rem; border-radius: var(--radius-sm); cursor: pointer; font-size: 0.82rem; }
                .voucher-table tr.row-selected td { background: var(--primary-soft); }
                .voucher-table input[type="checkbox"] { width: 16px; height: 16px; cursor: pointer; }

                .voucher-info { background: var(--bg-subtle); padding: 1rem; border-radius: var(--radius-sm); margin-bottom: 1rem; display: flex; flex-direction: column; gap: 0.4rem; font-size: 0.9rem; color: var(--text-main); border: 1px solid var(--border); }
                .voucher-info strong { color: var(--text-muted); font-weight: 600; margin-right: 0.5rem; }

                .form-group { margin-bottom: 0.85rem; }
                .form-group label { display: block; font-size: 0.85rem; font-weight: 600; color: var(--text-main); margin-bottom: 0.35rem; }

                .modal-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }

                @media (max-width: 768px) {
                    .balance-table, .voucher-table { font-size: 0.78rem; }
                    .balance-table td, .voucher-table td { padding: 0.5rem 0.35rem; }
                    .item-code { display: none; }
                }
            `}</style>
        </div>
    );
};

export default PaymentTab;
