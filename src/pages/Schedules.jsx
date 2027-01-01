import React, { useState, useMemo } from 'react';
import Modal from '../components/Modal';
import ExcelToolbar from '../components/ExcelToolbar';
import { useData } from '../context/DataContext';
import { useAuth } from '../context/AuthContext';
import {
    CATEGORIES, catStyle, todayKst, daysLeft, ddayText, isDue,
    REPEAT_MODES, repeatDates, MAX_REPEAT
} from '../lib/scheduleUtils';
import {
    CalendarDays, ChevronLeft, ChevronRight, Plus, Trash2, Check, RotateCcw, AlertTriangle, List, Search
} from 'lucide-react';

/**
 * 일정 관리 — 달력에 직접 등록하고, 대시보드가 D-N 부터 띄운다.
 *
 * 박스 발주서처럼 "날짜를 놓치면 안 되는 일"을 손으로 적어 두는 곳.
 * 봇(이미지 OCR)이 나중에 붙어도 결국 여기 schedules 테이블에 행을 넣는 구조라,
 * 봇이 멈춰 있어도 사람이 직접 등록해 쓸 수 있다.
 */

const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

const Schedules = () => {
    const { schedules, addSchedule, updateSchedule, deleteSchedule } = useData();
    const { can, user } = useAuth();

    const today = todayKst();
    const [cursor, setCursor] = useState(() => {
        const [y, m] = today.split('-').map(Number);
        return { y, m: m - 1 };   // m 은 0-based
    });
    const [isOpen, setIsOpen] = useState(false);
    const [editing, setEditing] = useState(null);
    const emptyForm = () => ({
        title: '', category: '박스발주', due_date: today, remind_days: 3,
        item: '', qty: '', client: '', notes: '',
        repeat_mode: 'none', repeat_count: 3   // 신규 등록에서만 쓴다
    });
    const [form, setForm] = useState(emptyForm);

    // 달력 / 목록(이력)
    const [view, setView] = useState('calendar');
    const [histQ, setHistQ] = useState('');
    const [histCat, setHistCat] = useState('');
    const [histFrom, setHistFrom] = useState('');
    const [histTo, setHistTo] = useState('');
    const [histStatus, setHistStatus] = useState('');

    const canEdit = can('schedules', 'create');

    // 날짜 → 그 날 일정 목록
    const byDate = useMemo(() => {
        const m = {};
        (schedules || []).forEach(s => {
            if (!s.due_date) return;
            (m[s.due_date] = m[s.due_date] || []).push(s);
        });
        return m;
    }, [schedules]);

    // 달력 격자 (앞뒤 달 칸 포함 6주)
    const cells = useMemo(() => {
        const first = new Date(cursor.y, cursor.m, 1);
        const start = new Date(first);
        start.setDate(1 - first.getDay());            // 그 주 일요일부터
        return Array.from({ length: 42 }, (_, i) => {
            const d = new Date(start);
            d.setDate(start.getDate() + i);
            return {
                date: ymd(d.getFullYear(), d.getMonth(), d.getDate()),
                day: d.getDate(),
                inMonth: d.getMonth() === cursor.m,
                dow: d.getDay()
            };
        });
    }, [cursor]);

    // 다가오는 일정 (알림 대상) — 지난 것 포함
    const upcoming = useMemo(
        () => (schedules || []).filter(s => isDue(s, today))
            .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || '')),
        [schedules, today]
    );

    // 이력 목록 — 완료분까지 전부. 발주한 사실이 남아야 하므로 기본은 '전체'.
    const history = useMemo(() => {
        const q = histQ.trim().toLowerCase();
        return (schedules || [])
            .filter(s => !histCat || s.category === histCat)
            .filter(s => !histStatus || s.status === histStatus)
            .filter(s => !histFrom || (s.due_date || '') >= histFrom)
            .filter(s => !histTo || (s.due_date || '') <= histTo)
            .filter(s => !q
                || (s.title || '').toLowerCase().includes(q)
                || (s.item || '').toLowerCase().includes(q)
                || (s.client || '').toLowerCase().includes(q)
                || (s.notes || '').toLowerCase().includes(q))
            .sort((a, b) => (b.due_date || '').localeCompare(a.due_date || ''));   // 최근 순
    }, [schedules, histQ, histCat, histStatus, histFrom, histTo]);

    const histTotalQty = useMemo(
        () => history.reduce((a, s) => a + (parseFloat(s.qty) || 0), 0), [history]);

    const historyColumns = [
        { key: 'due_date', label: '날짜' },
        { key: 'category', label: '종류' },
        { key: 'title', label: '내용' },
        { key: 'item', label: '품목' },
        { key: 'qty', label: '수량', format: (v) => (v == null || v === '' ? '' : parseFloat(v)) },
        { key: 'client', label: '발주처' },
        { key: 'status', label: '상태' },
        { key: 'completed_at', label: '완료일', format: (v) => (v ? String(v).slice(0, 10) : '') },
        { key: 'created_by', label: '등록자' },
        { key: 'notes', label: '메모' },
    ];

    const moveMonth = (delta) => setCursor(c => {
        const d = new Date(c.y, c.m + delta, 1);
        return { y: d.getFullYear(), m: d.getMonth() };
    });

    const openNew = (date) => {
        setEditing(null);
        setForm({ ...emptyForm(), due_date: date || today });
        setIsOpen(true);
    };

    const openEdit = (s) => {
        setEditing(s);
        setForm({
            ...emptyForm(),
            title: s.title || '', category: s.category || '기타', due_date: s.due_date,
            remind_days: s.remind_days ?? 3,
            item: s.item || '', qty: s.qty ?? '', client: s.client || '',
            notes: s.notes || ''
            // repeat_* 는 emptyForm 의 기본값('none') 그대로 — 수정은 항상 1건만 건드린다
        });
        setIsOpen(true);
    };

    const save = async () => {
        if (!form.title.trim()) return alert('일정 내용을 입력해주세요.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(form.due_date)) return alert('날짜를 선택해주세요.');
        const remind = parseInt(form.remind_days, 10);
        if (!Number.isFinite(remind) || remind < 0 || remind > 365) {
            return alert('알림 시작일을 0~365 사이로 입력해주세요.');
        }
        const qty = form.qty === '' || form.qty === null ? null : parseFloat(form.qty);
        if (qty !== null && (!Number.isFinite(qty) || qty < 0)) {
            return alert('수량을 0 이상의 숫자로 입력해주세요.');
        }
        const payload = {
            title: form.title.trim(),
            category: form.category,
            due_date: form.due_date,
            remind_days: remind,
            item: form.item.trim() || null,
            qty,
            client: form.client.trim() || null,
            notes: form.notes.trim() || null
        };
        if (editing) {
            const res = await updateSchedule(editing.id, payload);
            if (res && res.error) return;
            setIsOpen(false);
            return;
        }

        // 신규 — 반복이면 날짜만 바꿔 여러 건을 만든다 (각자 독립된 일정)
        const dates = repeatDates(form.due_date, form.repeat_mode, form.repeat_count);
        if (!dates.length) return alert('날짜를 선택해주세요.');
        if (dates.length > 1 &&
            !window.confirm(`${dates.length}건을 등록합니다.\n\n${dates.join('\n')}\n\n진행할까요?`)) {
            return;
        }

        let ok = 0;
        for (const d of dates) {
            const res = await addSchedule({
                ...payload, due_date: d, status: '예정', created_by: user?.name || null
            });
            if (res && res.error) {
                // 중간에 끊겼으면 몇 건이 들어갔는지 반드시 알린다 (조용히 닫으면 중복 등록을 부른다)
                alert(ok > 0
                    ? `${dates.length}건 중 ${ok}건만 등록됐습니다. 목록을 확인하고 나머지만 추가해주세요.`
                    : '등록에 실패했습니다.');
                setIsOpen(false);
                return;
            }
            ok++;
        }
        setIsOpen(false);
    };

    const toggleDone = async (s) => {
        const done = s.status === '완료';
        await updateSchedule(s.id, {
            status: done ? '예정' : '완료',
            completed_at: done ? null : new Date().toISOString()
        });
    };

    const remove = async (s) => {
        if (!window.confirm(
            `'${s.title}' 을(를) 삭제할까요?\n\n` +
            `삭제하면 이력에서도 사라집니다. 끝난 일이라면 삭제 대신 '완료'를 쓰세요 — 완료한 건은 목록에 그대로 남습니다.`
        )) return;
        await deleteSchedule(s.id);
        setIsOpen(false);
    };

    const monthLabel = `${cursor.y}년 ${cursor.m + 1}월`;

    return (
        <div className="schedules-page">
            <div className="sch-head">
                <h2 className="page-title">
                    <CalendarDays size={20} style={{ verticalAlign: '-4px', marginRight: 8 }} />
                    일정 관리
                </h2>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <div className="sch-tabs">
                        <button className={view === 'calendar' ? 'on' : ''} onClick={() => setView('calendar')}>
                            <CalendarDays size={15} /> 달력
                        </button>
                        <button className={view === 'history' ? 'on' : ''} onClick={() => setView('history')}>
                            <List size={15} /> 목록·이력
                        </button>
                    </div>
                    {canEdit && (
                        <button className="btn-primary" onClick={() => openNew(today)}>
                            <Plus size={16} style={{ verticalAlign: '-3px', marginRight: 4 }} /> 일정 등록
                        </button>
                    )}
                </div>
            </div>

            <p className="sch-help">
                날짜를 놓치면 안 되는 일을 적어 두세요. <strong>알림 시작일(D-N)</strong>이 되면
                대시보드 맨 위에 뜹니다. 날짜 칸을 누르면 그 날짜로 바로 등록됩니다.
            </p>

            {upcoming.length > 0 && (
                <div className="sch-alert">
                    <AlertTriangle size={17} />
                    <div style={{ flex: 1 }}>
                        <strong>지금 챙겨야 할 일정 {upcoming.length}건</strong>
                        <div className="sch-alert-list">
                            {upcoming.map(s => {
                                const d = daysLeft(s.due_date, today);
                                return (
                                    <button key={s.id} className="sch-chip" onClick={() => openEdit(s)}>
                                        <span className="sch-dday" style={{ color: d < 0 ? 'var(--accent-deep)' : d === 0 ? 'var(--accent-deep)' : 'var(--accent-deep)' }}>
                                            {ddayText(d)}
                                        </span>
                                        <span>{s.title}</span>
                                        <span className="sch-date">{s.due_date.slice(5)}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {view === 'calendar' && (
            <div className="sch-card">
                <div className="sch-nav">
                    <button className="sch-navbtn" onClick={() => moveMonth(-1)} title="이전 달"><ChevronLeft size={18} /></button>
                    <strong>{monthLabel}</strong>
                    <button className="sch-navbtn" onClick={() => moveMonth(1)} title="다음 달"><ChevronRight size={18} /></button>
                    <button className="sch-today" onClick={() => {
                        const [y, m] = today.split('-').map(Number);
                        setCursor({ y, m: m - 1 });
                    }}>오늘</button>
                    <span className="sch-legend">
                        {CATEGORIES.map(c => (
                            <span key={c.key} className="sch-leg" style={{ background: c.bg, color: c.color }}>{c.key}</span>
                        ))}
                    </span>
                </div>

                <div className="sch-grid sch-dow">
                    {['일', '월', '화', '수', '목', '금', '토'].map((d, i) => (
                        <div key={d} className="sch-dowcell" style={{ color: i === 0 ? 'var(--warning)' : i === 6 ? 'var(--primary)' : 'var(--text-muted)' }}>{d}</div>
                    ))}
                </div>

                <div className="sch-grid">
                    {cells.map(c => {
                        const list = byDate[c.date] || [];
                        return (
                            <div
                                key={c.date}
                                className={`sch-cell${c.inMonth ? '' : ' out'}${c.date === today ? ' today' : ''}`}
                                onClick={() => canEdit && openNew(c.date)}
                                title={canEdit ? '눌러서 이 날짜에 일정 등록' : ''}
                            >
                                <div className="sch-daynum" style={{ color: c.dow === 0 ? 'var(--warning)' : c.dow === 6 ? 'var(--primary)' : undefined }}>
                                    {c.day}
                                </div>
                                {list.slice(0, 3).map(s => {
                                    const st = catStyle(s.category);
                                    const done = s.status === '완료';
                                    return (
                                        <div
                                            key={s.id}
                                            className={`sch-item${done ? ' done' : ''}`}
                                            style={{ background: done ? 'var(--bg-subtle)' : st.bg, color: done ? 'var(--text-subtle)' : st.color }}
                                            onClick={(e) => { e.stopPropagation(); openEdit(s); }}
                                            title={`${s.category} · ${s.title}${s.notes ? '\n' + s.notes : ''}`}
                                        >
                                            {done && <Check size={11} style={{ verticalAlign: '-1px' }} />} {s.title}
                                        </div>
                                    );
                                })}
                                {list.length > 3 && <div className="sch-more">+{list.length - 3}건</div>}
                            </div>
                        );
                    })}
                </div>
            </div>
            )}

            {view === 'history' && (
            <div className="sch-card">
                <div className="sch-filters">
                    <div className="item-filter">
                        <Search size={15} />
                        <input value={histQ} onChange={(e) => setHistQ(e.target.value)}
                            placeholder="내용·품목·발주처 검색"
                            style={{ border: 'none', outline: 'none', fontSize: '0.85rem', width: 170 }} />
                        {histQ && <button className="item-filter-clear" onClick={() => setHistQ('')}>✕</button>}
                    </div>
                    <select className="form-input sch-f" value={histCat} onChange={(e) => setHistCat(e.target.value)}>
                        <option value="">종류 전체</option>
                        {CATEGORIES.map(c => <option key={c.key} value={c.key}>{c.key}</option>)}
                    </select>
                    <select className="form-input sch-f" value={histStatus} onChange={(e) => setHistStatus(e.target.value)}>
                        <option value="">상태 전체</option>
                        <option value="예정">예정</option>
                        <option value="완료">완료</option>
                    </select>
                    <input type="date" className="form-input sch-f" value={histFrom} onChange={(e) => setHistFrom(e.target.value)} title="시작일" />
                    <span style={{ color: 'var(--text-subtle)' }}>~</span>
                    <input type="date" className="form-input sch-f" value={histTo} onChange={(e) => setHistTo(e.target.value)} title="종료일" />
                    {(histQ || histCat || histStatus || histFrom || histTo) && (
                        <button className="sch-today" onClick={() => { setHistQ(''); setHistCat(''); setHistStatus(''); setHistFrom(''); setHistTo(''); }}>
                            필터 해제
                        </button>
                    )}
                    <span style={{ marginLeft: 'auto' }}>
                        <ExcelToolbar data={history} columns={historyColumns} fileName="일정이력" showTemplate={false} />
                    </span>
                </div>

                <div className="sch-sum">
                    <span><strong>{history.length}</strong>건</span>
                    {histTotalQty > 0 && <span>수량 합계 <strong>{histTotalQty.toLocaleString()}</strong></span>}
                    <span style={{ color: 'var(--text-subtle)' }}>완료한 건도 지워지지 않고 여기 남습니다.</span>
                </div>

                <div style={{ overflowX: 'auto' }}>
                    <table className="sch-table">
                        <thead>
                            <tr>
                                <th>날짜</th><th>종류</th><th>내용</th><th>품목</th>
                                <th style={{ textAlign: 'right' }}>수량</th><th>발주처</th>
                                <th>상태</th><th>등록자</th><th>메모</th>
                            </tr>
                        </thead>
                        <tbody>
                            {history.length === 0 ? (
                                <tr><td colSpan={9} className="sch-empty">기록이 없습니다.</td></tr>
                            ) : history.map(s => {
                                const st = catStyle(s.category);
                                const done = s.status === '완료';
                                const d = daysLeft(s.due_date, today);
                                return (
                                    <tr key={s.id} onClick={() => openEdit(s)} className="sch-trow">
                                        <td style={{ whiteSpace: 'nowrap' }}>
                                            {s.due_date}
                                            {!done && <span className="sch-tdday" style={{ color: d < 0 ? 'var(--accent-deep)' : d <= (s.remind_days ?? 3) ? 'var(--accent-deep)' : 'var(--text-subtle)' }}>{ddayText(d)}</span>}
                                        </td>
                                        <td><span className="sch-leg" style={{ background: st.bg, color: st.color }}>{s.category}</span></td>
                                        <td style={{ fontWeight: 600 }}>{s.title}</td>
                                        <td>{s.item || '-'}</td>
                                        <td style={{ textAlign: 'right' }}>{s.qty == null || s.qty === '' ? '-' : parseFloat(s.qty).toLocaleString()}</td>
                                        <td>{s.client || '-'}</td>
                                        <td>
                                            <span className={`sch-st ${done ? 'done' : 'plan'}`}>{s.status}</span>
                                            {done && s.completed_at && <span className="sch-cdate">{String(s.completed_at).slice(0, 10)}</span>}
                                        </td>
                                        <td style={{ color: 'var(--text-subtle)' }}>{s.created_by || '-'}</td>
                                        <td style={{ color: 'var(--text-muted)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.notes || ''}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
            )}

            <Modal
                title={editing ? '일정 수정' : '일정 등록'}
                isOpen={isOpen}
                onClose={() => setIsOpen(false)}
            >
                <div className="form-group">
                    <label className="form-label">내용 *</label>
                    <input className="form-input" value={form.title} autoFocus
                        onChange={(e) => setForm({ ...form, title: e.target.value })}
                        placeholder="예: 종이박스(대) 발주 넣기" />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                    <div className="form-group">
                        <label className="form-label">종류</label>
                        <select className="form-input" value={form.category}
                            onChange={(e) => setForm({ ...form, category: e.target.value })}>
                            {CATEGORIES.map(c => <option key={c.key} value={c.key}>{c.key}</option>)}
                        </select>
                    </div>
                    <div className="form-group">
                        <label className="form-label">날짜 *</label>
                        <input type="date" className="form-input" value={form.due_date}
                            onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
                    </div>
                </div>
                <div className="form-group">
                    <label className="form-label">알림 시작 (며칠 전부터)</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input type="number" min="0" max="365" className="form-input" value={form.remind_days}
                            onChange={(e) => setForm({ ...form, remind_days: e.target.value })} style={{ width: 100 }} />
                        <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                            일 전부터 대시보드에 뜹니다 (0이면 당일에만)
                        </span>
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                        {[1, 3, 7, 14, 30].map(d => (
                            <button key={d} type="button" className="sch-preset"
                                onClick={() => setForm({ ...form, remind_days: d })}
                                style={{ fontWeight: String(form.remind_days) === String(d) ? 800 : 500 }}>
                                D-{d}
                            </button>
                        ))}
                    </div>
                </div>

                {/* 반복 — 수정할 때는 숨긴다. 수정은 언제나 그 한 건만 바꾼다. */}
                {!editing && (
                    <div className="form-group">
                        <label className="form-label">반복</label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <select className="form-input" style={{ width: 150 }} value={form.repeat_mode}
                                onChange={(e) => setForm({ ...form, repeat_mode: e.target.value })}>
                                {REPEAT_MODES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
                            </select>
                            {form.repeat_mode !== 'none' && (
                                <>
                                    <input type="number" min="2" max={MAX_REPEAT} className="form-input"
                                        style={{ width: 90 }} value={form.repeat_count}
                                        onChange={(e) => setForm({ ...form, repeat_count: e.target.value })} />
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>회</span>
                                </>
                            )}
                        </div>
                        {form.repeat_mode !== 'none' && (() => {
                            const ds = repeatDates(form.due_date, form.repeat_mode, form.repeat_count);
                            if (!ds.length) return null;
                            return (
                                <div className="sch-repeat-preview">
                                    <strong>{ds.length}건</strong>이 만들어집니다 —{' '}
                                    {ds.slice(0, 6).join(', ')}{ds.length > 6 ? ` … ${ds[ds.length - 1]}` : ''}
                                    <div style={{ marginTop: 4, color: 'var(--text-muted)' }}>
                                        각각 따로 등록되므로 날짜·수량은 나중에 한 건씩 고칠 수 있습니다.
                                        {form.repeat_mode === 'monthly' && ' (그 달에 없는 날이면 말일로 당겨집니다)'}
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                )}

                <div className="sch-detail">
                    <div className="sch-detail-head">
                        발주 이력용 (선택) — 적어두면 <strong>목록·이력</strong> 탭에서 품목별로 모아 보고 엑셀로 뽑을 수 있습니다.
                        {!editing && form.repeat_mode !== 'none' && ' 반복으로 만든 일정에는 같은 값이 들어갑니다.'}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr', gap: '0.6rem' }}>
                        <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label">품목</label>
                            <input className="form-input" value={form.item}
                                onChange={(e) => setForm({ ...form, item: e.target.value })}
                                placeholder="예: 종이박스(대)" />
                        </div>
                        <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label">수량</label>
                            <input type="number" min="0" className="form-input" value={form.qty}
                                onChange={(e) => setForm({ ...form, qty: e.target.value })}
                                placeholder="예: 50" />
                        </div>
                        <div className="form-group" style={{ marginBottom: 0 }}>
                            <label className="form-label">발주처</label>
                            <input className="form-input" value={form.client}
                                onChange={(e) => setForm({ ...form, client: e.target.value })}
                                placeholder="예: 비나" />
                        </div>
                    </div>
                </div>

                <div className="form-group">
                    <label className="form-label">메모</label>
                    <textarea className="form-input" rows="3" value={form.notes}
                        onChange={(e) => setForm({ ...form, notes: e.target.value })}
                        placeholder="수량, 담당, 연락처 등" />
                </div>

                {editing && (
                    <div className="sch-editinfo">
                        <span style={{ color: 'var(--success)' }}>완료해도 기록은 목록·이력에 남습니다.</span>{' · '}
                        {editing.status === '완료'
                            ? <>완료 처리됨{editing.completed_at ? ` · ${editing.completed_at.slice(0, 10)}` : ''}</>
                            : <>남은 일수 <strong>{ddayText(daysLeft(editing.due_date, today))}</strong></>}
                        {editing.created_by ? ` · 등록 ${editing.created_by}` : ''}
                    </div>
                )}

                <div className="modal-actions" style={{ justifyContent: 'space-between' }}>
                    <span>
                        {editing && can('schedules', 'delete') && (
                            <button className="btn-cancel" onClick={() => remove(editing)}
                                style={{ color: 'var(--danger)' }}>
                                <Trash2 size={15} style={{ verticalAlign: '-3px', marginRight: 4 }} /> 삭제
                            </button>
                        )}
                    </span>
                    <span style={{ display: 'flex', gap: '0.5rem' }}>
                        {editing && (
                            <button className="btn-cancel" onClick={() => { toggleDone(editing); setIsOpen(false); }}>
                                {editing.status === '완료'
                                    ? <><RotateCcw size={15} style={{ verticalAlign: '-3px', marginRight: 4 }} />되돌리기</>
                                    : <><Check size={15} style={{ verticalAlign: '-3px', marginRight: 4 }} />완료</>}
                            </button>
                        )}
                        <button className="btn-cancel" onClick={() => setIsOpen(false)}>취소</button>
                        {canEdit && <button className="btn-submit" onClick={save}>{editing ? '저장' : '등록'}</button>}
                    </span>
                </div>
            </Modal>

            <style>{`
                .schedules-page { padding: 1.5rem; }
                .sch-head { display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap; margin-bottom: 0.5rem; }
                .page-title { font-size: 1.3rem; font-weight: 800; margin: 0; }
                .sch-help { font-size: 0.86rem; color: var(--text-muted); line-height: 1.7; margin: 0 0 1rem; }

                .sch-alert { display: flex; gap: 0.7rem; align-items: flex-start; padding: 0.85rem 1rem; margin-bottom: 1rem;
                    background: var(--warning-soft); border: 1px solid var(--accent-deep); border-left: 4px solid var(--accent-deep); border-radius: 10px; color: var(--warning); }
                .sch-alert-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
                .sch-chip { display: inline-flex; align-items: center; gap: 7px; padding: 5px 10px; background: var(--bg-card);
                    border: 1px solid var(--danger-soft); border-radius: 999px; font-size: 0.82rem; color: var(--warning); cursor: pointer; }
                .sch-chip:hover { border-color: var(--danger); }
                .sch-dday { font-weight: 800; }
                .sch-date { color: var(--text-muted); font-size: 0.76rem; }

                .sch-card { background: var(--bg-card); border-radius: var(--radius-lg); box-shadow: 0 1px 3px rgba(0,0,0,0.1); padding: 1rem 1.2rem 1.2rem; }
                .sch-nav { display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.8rem; flex-wrap: wrap; }
                .sch-nav strong { font-size: 1.05rem; min-width: 110px; text-align: center; }
                .sch-navbtn { border: 1px solid var(--border); background: var(--bg-card); border-radius: 8px; padding: 4px 6px; cursor: pointer; color: var(--text-muted); display: flex; }
                .sch-navbtn:hover { background: var(--bg-subtle); }
                .sch-today { border: 1px solid var(--border); background: var(--bg-card); border-radius: 8px; padding: 4px 12px; cursor: pointer; font-size: 0.82rem; color: var(--text-muted); }
                .sch-today:hover { background: var(--bg-subtle); }
                .sch-legend { margin-left: auto; display: flex; gap: 5px; flex-wrap: wrap; }
                .sch-leg { font-size: 0.72rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; }

                .sch-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
                .sch-dow { margin-bottom: 4px; }
                .sch-dowcell { text-align: center; font-size: 0.8rem; font-weight: 700; padding: 4px 0; }
                .sch-cell { min-height: 92px; border: 1px solid var(--border); border-radius: 8px; padding: 5px; cursor: pointer; transition: background 0.15s; }
                .sch-cell:hover { background: var(--bg-subtle); }
                /* 🔴 고정 흰색이면 밤모드에서 달력 빈칸만 하얗게 뜨고 글자가 사라진다 */
                .sch-cell.out { background: var(--bg-subtle); opacity: 0.55; }
                .sch-cell.today { border-color: var(--success); box-shadow: inset 0 0 0 1px var(--primary); }
                .sch-daynum { font-size: 0.8rem; font-weight: 700; color: var(--text-muted); margin-bottom: 3px; }
                .sch-item { font-size: 0.74rem; font-weight: 600; padding: 2px 6px; border-radius: 5px; margin-bottom: 2px;
                    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
                .sch-item.done { text-decoration: line-through; }
                .sch-more { font-size: 0.7rem; color: var(--text-subtle); padding-left: 4px; }

                .sch-tabs { display: flex; border: 1px solid var(--border); border-radius: 9px; overflow: hidden; background: var(--bg-card); }
                .sch-tabs button { display: flex; align-items: center; gap: 5px; border: none; background: var(--bg-card); padding: 7px 14px;
                    font-size: 0.85rem; color: var(--text-muted); cursor: pointer; }
                .sch-tabs button.on { background: var(--primary-soft); color: var(--primary); font-weight: 700; }

                .sch-filters { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-bottom: 0.8rem; }
                .sch-f { padding: 0.35rem 0.5rem; font-size: 0.85rem; width: auto; }
                .sch-sum { display: flex; gap: 1.2rem; flex-wrap: wrap; padding: 0.6rem 1rem; margin-bottom: 0.8rem;
                    background: var(--bg-subtle); border: 1px solid var(--border); border-radius: 8px; font-size: 0.88rem; }

                .sch-table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
                .sch-table th { background: var(--bg-subtle); border-bottom: 2px solid var(--border); padding: 0.6rem 0.7rem; text-align: left; font-weight: 600; white-space: nowrap; }
                .sch-table td { border-bottom: 1px solid var(--bg-subtle); padding: 0.55rem 0.7rem; }
                .sch-trow { cursor: pointer; }
                .sch-trow:hover { background: var(--bg-subtle); }
                .sch-tdday { margin-left: 7px; font-size: 0.74rem; font-weight: 800; }
                .sch-st { font-size: 0.72rem; font-weight: 800; padding: 2px 8px; border-radius: 999px; }
                .sch-st.plan { background: var(--warning-soft); color: var(--warning); }
                .sch-st.done { background: var(--success-soft); color: var(--success); }
                .sch-cdate { margin-left: 6px; font-size: 0.72rem; color: var(--text-subtle); }
                .sch-empty { padding: 2rem; text-align: center; color: var(--text-subtle); }

                .sch-detail { border: 1px dashed var(--border-strong); border-radius: 10px; padding: 0.8rem; margin-bottom: 1rem; background: #fbfdff; }
                .sch-detail-head { font-size: 0.8rem; color: var(--text-muted); line-height: 1.6; margin-bottom: 0.6rem; }

                .sch-preset { border: 1px solid var(--border); background: var(--bg-card); border-radius: 7px; padding: 4px 12px; cursor: pointer; font-size: 0.82rem; color: var(--text-muted); }
                .sch-preset:hover { background: var(--bg-subtle); }
                .sch-repeat-preview { margin-top: 8px; padding: 8px 10px; border-radius: 8px;
                    background: var(--primary-soft); border: 1px solid var(--primary-mid); color: var(--primary);
                    font-size: 0.82rem; line-height: 1.6; word-break: keep-all; }
                .sch-editinfo { font-size: 0.82rem; color: var(--text-muted); padding: 0.6rem 0.8rem; background: var(--bg-subtle); border-radius: 8px; margin-bottom: 0.5rem; }

                @media (max-width: 768px) {
                    .schedules-page { padding: 1rem 0.6rem; }
                    .sch-cell { min-height: 72px; padding: 3px; }
                    .sch-item { font-size: 0.66rem; padding: 1px 4px; }
                    .sch-legend { width: 100%; margin-left: 0; }
                }
            `}</style>
        </div>
    );
};

export default Schedules;
