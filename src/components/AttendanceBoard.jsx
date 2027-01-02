import React, { useState } from 'react';
import { useData } from '../context/DataContext';
import Modal from './Modal';

/**
 * 근태 관리 (달력)
 *
 * 원래 직원관리 화면 맨 아래에 있었는데, 급여를 만지다가 근태를 고치려면
 * 화면을 옮겨 다녀야 해서 찾기가 어려웠다. 그래서 공용 컴포넌트로 빼고
 * **급여관리**에 두었다 (급여 계산과 같은 화면에서 근태를 고칠 수 있게).
 *
 * 🔑 연차·여름휴가=1일, 반차=0.5일로 employees.used_leave 를 자동 가감한다.
 *    저장이 성공했을 때만 차감하므로 '저장 실패인데 연차만 깎임'이 없다.
 * 🔑 work_hours 는 '실제 일한 시간'(휴게 제외). 급여관리 근무 달력의
 *    칸 숫자와 뜻이 같아야 해서 유급휴가분은 여기에 넣지 않는다.
 */
const AttendanceBoard = () => {
    const { employees, attendance, addAttendance, updateAttendance, deleteAttendance, updateEmployee } = useData();
    const [attEmpId, setAttEmpId] = useState(null);
    const [attMonth, setAttMonth] = useState(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    });

    // ── 연차 ──────────────────────────────────────────────
    // 직원관리 표의 작은 아이콘 안에 숨어 있어 찾아 들어가기 번거로웠다.
    // 근태를 넣으면 연차가 자동 차감되므로, 같은 화면에 두는 게 자연스럽다.
    const [leaveTarget, setLeaveTarget] = useState(null);   // 사용 처리할 직원
    const [leaveForm, setLeaveForm] = useState({ days: 1, startDate: '', reason: '' });

    const openLeave = (emp) => {
        setLeaveTarget(emp);
        setLeaveForm({ days: 1, startDate: new Date().toISOString().split('T')[0], reason: '' });
    };

    const submitLeave = async () => {
        if (!leaveTarget) return;
        const days = parseFloat(leaveForm.days) || 0;
        if (!leaveForm.startDate || days <= 0) return alert('사용일자와 일수를 입력해주세요.');
        const total = parseFloat(leaveTarget.total_leave) || 0;
        const used = parseFloat(leaveTarget.used_leave) || 0;
        const remaining = total - used;
        if (days > remaining) return alert(`잔여 연차(${remaining}일)가 부족합니다.`);
        const { error } = await updateEmployee(leaveTarget.id, { used_leave: used + days }) || {};
        if (error) return alert('연차 처리에 실패했습니다.\n' + (error.message || ''));
        alert(`${leaveTarget.name}님의 연차 ${days}일이 사용 처리되었습니다.\n(사용 ${used + days}일 / 잔여 ${remaining - days}일)`);
        setLeaveTarget(null);
    };

    // 근태 기록을 진짜 기준으로 사용연차 재계산 (연차·여름휴가 1일 + 반차 0.5일, 그 해 기록 합산)
    // 자동차감 누락/표류를 한 번에 보정한다.
    const recomputeLeaveFromAttendance = async (emp) => {
        if (!emp) return;
        const yr = String(new Date().getFullYear());
        const recs = (attendance || []).filter(a => a.employee_id === emp.id && a.date && a.date.startsWith(yr));
        const used = recs.reduce((s, a) => s + ((a.status === '연차' || a.status === '여름휴가') ? 1 : a.status === '반차' ? 0.5 : 0), 0);
        const rounded = Math.round(used * 2) / 2;
        const cur = parseFloat(emp.used_leave) || 0;
        const detail = `연차 ${recs.filter(a => a.status === '연차').length}일`
            + ` + 여름휴가 ${recs.filter(a => a.status === '여름휴가').length}일`
            + ` + 반차 ${recs.filter(a => a.status === '반차').length}개×0.5`;
        if (rounded === cur) { alert(`이미 일치합니다.\n${yr}년 근태기준 사용연차 = ${rounded}일 (${detail})`); return; }
        if (!window.confirm(`${emp.name} 사용연차를 근태기준으로 보정합니다.\n${cur}일 → ${rounded}일\n(${yr}년: ${detail})\n\n진행할까요?`)) return;
        await updateEmployee(emp.id, { used_leave: rounded });
        alert(`✅ 보정 완료: 사용연차 ${cur}일 → ${rounded}일`);
    };


    const activeEmployees = employees.filter(e => e.status === '재직');

    const attEmp = employees.find(e => e.id === attEmpId);

    const STATUS_MAP = {
        '출근': { color: 'var(--success)', bg: 'var(--primary-soft)', icon: '✅' },
        '지각': { color: 'var(--danger)', bg: 'var(--danger-soft)', icon: '⏰' },
        '조퇴': { color: 'var(--danger)', bg: 'var(--danger-soft)', icon: '🚪' },
        '결근': { color: 'var(--danger)', bg: 'var(--danger-soft)', icon: '❌' },
        '연차': { color: 'var(--primary)', bg: 'var(--primary-soft)', icon: '🌴' },
        '반차': { color: 'var(--success)', bg: 'var(--primary-soft)', icon: '🌗' },
        '여름휴가': { color: 'var(--primary)', bg: 'var(--primary-soft)', icon: '⛱️' },
        '휴가': { color: 'var(--primary)', bg: 'var(--primary-soft)', icon: '🏝️' },
        '공휴일': { color: 'var(--text-muted)', bg: 'var(--bg-subtle)', icon: '🏖️' }
    };

    // Get days in month
    const [year, month] = attMonth.split('-').map(Number);
    const daysInMonth = new Date(year, month, 0).getDate();
    const firstDay = new Date(year, month - 1, 1).getDay(); // 0=Sun

    // Filter attendance for this employee+month
    const empAttendance = (attendance || []).filter(a =>
        a.employee_id === attEmpId && a.date?.startsWith(attMonth)
    );

    const getStatusForDate = (day) => {
        const dateStr = `${attMonth}-${String(day).padStart(2, '0')}`;
        return empAttendance.find(a => a.date === dateStr);
    };

    const handleAttClick = async (day) => {
        if (!attEmpId) return alert('직원을 선택해주세요.');
        const dateStr = `${attMonth}-${String(day).padStart(2, '0')}`;
        const existing = empAttendance.find(a => a.date === dateStr);

        const statusList = Object.keys(STATUS_MAP);
        const choice = prompt(
            `${attEmp?.name} - ${dateStr}\n근태 상태를 선택하세요:\n${statusList.map((s, i) => `${i + 1}. ${STATUS_MAP[s].icon} ${s}`).join('\n')}\n\n번호를 입력하세요 (삭제: 0):`,
            existing ? String(statusList.indexOf(existing.status) + 1) : '1'
        );
        if (choice === null) return;
        const num = parseInt(choice);

        // 연차 차감 일수: 연차·여름휴가=1일, 반차=0.5일 (여름휴가는 연차로 사용)
        const leaveDays = (s) => ((s === '연차' || s === '여름휴가') ? 1 : s === '반차' ? 0.5 : 0);
        // 연차 일수 동기화: oldStatus→newStatus 변화분만큼 used_leave 가감
        const syncLeave = async (oldStatus, newStatusVal) => {
            const delta = leaveDays(newStatusVal) - leaveDays(oldStatus);
            if (delta === 0) return;
            const cur = parseFloat(attEmp?.used_leave) || 0;
            const next = Math.max(0, Math.round((cur + delta) * 2) / 2);
            await updateEmployee(attEmpId, { used_leave: next });
            const remain = (parseFloat(attEmp?.total_leave) || 0) - next;
            if (delta > 0) alert(`연차 ${delta}일 차감되었습니다. (사용 ${next}일 / 잔여 ${remain}일)`);
            else alert(`연차 ${-delta}일 복원되었습니다. (사용 ${next}일 / 잔여 ${remain}일)`);
        };

        if (num === 0 && existing) {
            await deleteAttendance(existing.id);
            await syncLeave(existing.status, null); // 삭제 → 연차였으면 복원
            return;
        }
        if (num < 1 || num > statusList.length) return;

        const newStatus = statusList[num - 1];

        // 실 근무시간(휴게 제외) 입력 — 근무로 인정되는 상태만
        const WORKED = ['출근', '지각', '조퇴', '반차'];
        const DEFAULT_HOURS = { 출근: 8, 지각: 8, 조퇴: 4, 반차: 4 };
        let workHours = 0;
        if (WORKED.includes(newStatus)) {
            const def = existing?.work_hours != null ? String(existing.work_hours) : String(DEFAULT_HOURS[newStatus] ?? 8);
            const hStr = prompt(`${dateStr} · ${newStatus}\n실 근무시간(휴게 제외, 시간)을 입력하세요:`, def);
            if (hStr === null) return;
            workHours = parseFloat(hStr) || 0;
        }

        let saveErr;
        if (existing) {
            ({ error: saveErr } = await updateAttendance(existing.id, { status: newStatus, work_hours: workHours }));
        } else {
            ({ error: saveErr } = await addAttendance({
                employee_id: attEmpId,
                employee_name: attEmp?.name,
                date: dateStr,
                status: newStatus,
                work_hours: workHours
            }));
        }
        if (saveErr) {
            alert('❌ 근태 저장에 실패했습니다.\n' + (saveErr.message || '') + '\n\n연차 차감도 하지 않았습니다. 잠시 후 다시 시도해주세요.');
            return;
        }
        // 저장 성공 시에만 연차/반차 일수 자동 가감 (저장-차감 불일치 방지)
        await syncLeave(existing?.status || null, newStatus);
    };

    // Summary stats
    const stats = {};
    Object.keys(STATUS_MAP).forEach(s => { stats[s] = empAttendance.filter(a => a.status === s).length; });

    const dayNames = ['일', '월', '화', '수', '목', '금', '토'];

    return (
      <>
        <div style={{
            marginTop: '2rem', background: 'var(--bg-card)', padding: '1.5rem',
            borderRadius: '12px', border: '1px solid var(--border)',
            boxShadow: '0 4px 6px -1px rgba(0,0,0,0.08)'
        }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1.25rem', paddingBottom: '0.75rem', borderBottom: '2px solid var(--border)' }}>
                <h3 style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-main)', margin: 0 }}>
                    📅 근태 관리
                </h3>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                    <select
                        value={attEmpId || ''}
                        onChange={(e) => setAttEmpId(e.target.value)}
                        style={{ padding: '0.4rem 0.6rem', borderRadius: '8px', border: '1px solid var(--border)', fontSize: '0.9rem', fontWeight: 600, maxWidth: '100%' }}
                    >
                        <option value="">직원 선택</option>
                        {activeEmployees.map(emp => (
                            <option key={emp.id} value={emp.id}>{emp.name} ({emp.department})</option>
                        ))}
                    </select>
                    <button
                        onClick={() => {
                            const d = new Date(year, month - 2);
                            setAttMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
                        }}
                        style={{ padding: '0.3rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg-card)', cursor: 'pointer' }}
                    >◀</button>
                    <span style={{ fontWeight: 700, fontSize: '1rem', minWidth: '100px', textAlign: 'center' }}>
                        {year}년 {month}월
                    </span>
                    <button
                        onClick={() => {
                            const d = new Date(year, month);
                            setAttMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
                        }}
                        style={{ padding: '0.3rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--bg-card)', cursor: 'pointer' }}
                    >▶</button>
                </div>
            </div>

            {attEmpId ? (
                <>
                    {/* Summary cards */}
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                        {Object.entries(STATUS_MAP).map(([status, s]) => (
                            <div key={status} style={{
                                background: s.bg, padding: '0.5rem 0.75rem', borderRadius: '8px',
                                display: 'flex', alignItems: 'center', gap: '0.3rem',
                                fontSize: '0.8rem', fontWeight: 600, color: s.color,
                                border: `1px solid ${s.color}22`
                            }}>
                                {s.icon} {status}: <strong>{stats[status]}일</strong>
                            </div>
                        ))}
                    </div>

                    {/* Calendar grid */}
                    <div style={{
                        display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px',
                        background: 'var(--border)', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--border)'
                    }}>
                        {/* Day headers */}
                        {dayNames.map(d => (
                            <div key={d} style={{
                                background: 'var(--bg-subtle)', padding: '0.5rem', textAlign: 'center',
                                fontWeight: 700, fontSize: '0.8rem',
                                color: d === '일' ? 'var(--accent-deep)' : d === '토' ? 'var(--primary)' : 'var(--text-muted)'
                            }}>
                                {d}
                            </div>
                        ))}
                        {/* Empty cells before first day */}
                        {Array.from({ length: firstDay }).map((_, i) => (
                            <div key={`empty-${i}`} style={{ background: 'var(--bg-subtle)', padding: '0.5rem' }} />
                        ))}
                        {/* Day cells */}
                        {Array.from({ length: daysInMonth }).map((_, i) => {
                            const day = i + 1;
                            const record = getStatusForDate(day);
                            const dayOfWeek = (firstDay + i) % 7;
                            const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
                            const statusInfo = record ? STATUS_MAP[record.status] : null;
                            const todayStr = new Date().toISOString().split('T')[0];
                            const dateStr = `${attMonth}-${String(day).padStart(2, '0')}`;
                            const isToday = dateStr === todayStr;

                            return (
                                <div
                                    key={day}
                                    onClick={() => handleAttClick(day)}
                                    style={{
                                        background: statusInfo ? statusInfo.bg : 'white',
                                        padding: '0.4rem',
                                        textAlign: 'center',
                                        cursor: 'pointer',
                                        minHeight: '52px',
                                        display: 'flex', flexDirection: 'column',
                                        alignItems: 'center', justifyContent: 'center',
                                        transition: 'all 0.15s',
                                        border: isToday ? '2px solid var(--primary)' : 'none',
                                        borderRadius: isToday ? '4px' : '0'
                                    }}
                                    title={record ? `${record.status}` : '클릭하여 근태 등록'}
                                >
                                    <div style={{
                                        fontSize: '0.8rem', fontWeight: isToday ? 800 : 500,
                                        color: dayOfWeek === 0 ? 'var(--accent-deep)' : dayOfWeek === 6 ? 'var(--primary)' : 'var(--text-main)',
                                        marginBottom: '2px'
                                    }}>
                                        {day}
                                    </div>
                                    {record && (
                                        <div style={{
                                            fontSize: '0.65rem', fontWeight: 700,
                                            color: statusInfo?.color, lineHeight: 1.2
                                        }}>
                                            {statusInfo?.icon}
                                            {record.work_hours > 0 && (
                                                <div style={{ fontSize: '0.6rem', marginTop: '1px' }}>{record.work_hours}h</div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    <div style={{ marginTop: '0.75rem', fontSize: '0.75rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                        💡 날짜를 클릭하여 근태를 등록/수정하세요 (0 입력 시 삭제)
                    </div>
                </>
            ) : (
                <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                    👆 직원을 선택하면 월별 근태 현황이 표시됩니다.
                </div>
            )}
        </div>

            {/* ===== 연차 현황 — 직원관리 아이콘 안에 숨어 있던 것을 표로 펼쳤다 ===== */}
            <div style={{
                marginTop: '2rem', background: 'var(--bg-card)', padding: '1.25rem',
                borderRadius: '12px', border: '1px solid var(--border)'
            }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem', paddingBottom: '0.6rem', borderBottom: '2px solid var(--border)' }}>
                    <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-main)', margin: 0 }}>🌴 연차 현황</h3>
                    <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                        위 달력에 연차·여름휴가·반차를 넣으면 사용 연차가 자동으로 깎입니다
                    </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem', minWidth: 520 }}>
                        <thead>
                            <tr style={{ background: 'var(--bg-subtle)' }}>
                                {['직원', '부여', '사용', '잔여', ''].map((h, i) => (
                                    <th key={h + i} style={{ padding: '8px 10px', textAlign: i === 0 ? 'left' : i === 4 ? 'right' : 'right', color: 'var(--text-muted)', fontWeight: 700, whiteSpace: 'nowrap' }}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {activeEmployees.map(emp => {
                                const total = parseFloat(emp.total_leave) || 0;
                                const used = parseFloat(emp.used_leave) || 0;
                                const remain = total - used;
                                return (
                                    <tr key={emp.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                        <td style={{ padding: '8px 10px', fontWeight: 700, color: 'var(--text-main)', whiteSpace: 'nowrap' }}>
                                            {emp.name} <span style={{ fontWeight: 500, color: 'var(--text-muted)', fontSize: '0.76rem' }}>{emp.department}</span>
                                        </td>
                                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>{total}일</td>
                                        <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--accent-deep)', fontWeight: 700 }}>{used}일</td>
                                        <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: remain <= 0 ? 'var(--danger)' : 'var(--primary)' }}>{remain}일</td>
                                        <td style={{ padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                            <button type="button" onClick={() => openLeave(emp)}
                                                style={{ padding: '4px 10px', marginRight: 4, borderRadius: 6, border: '1px solid var(--primary)', background: 'var(--primary-soft)', color: 'var(--primary)', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer' }}>
                                                연차 사용
                                            </button>
                                            <button type="button" onClick={() => recomputeLeaveFromAttendance(emp)}
                                                title="올해 근태기록(연차1·여름휴가1·반차0.5)으로 사용 연차를 다시 셉니다"
                                                style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-muted)', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer' }}>
                                                🔄 재계산
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* 연차 사용 처리 */}
            <Modal title={`연차 사용 처리 - ${leaveTarget?.name || ''}`} isOpen={!!leaveTarget} onClose={() => setLeaveTarget(null)}>
                {leaveTarget && (() => {
                    const total = parseFloat(leaveTarget.total_leave) || 0;
                    const used = parseFloat(leaveTarget.used_leave) || 0;
                    const remaining = total - used;
                    return (
                        <>
                            <div style={{ background: 'var(--primary-soft)', padding: '1rem', borderRadius: '8px', marginBottom: '1rem' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                                    <span style={{ color: 'var(--text-muted)' }}>부여 연차</span>
                                    <span style={{ fontWeight: 700 }}>{total}일</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                                    <span style={{ color: 'var(--text-muted)' }}>사용 연차</span>
                                    <span style={{ fontWeight: 700, color: 'var(--accent-deep)' }}>{used}일</span>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '0.4rem', borderTop: '1px solid var(--border)' }}>
                                    <span style={{ fontWeight: 600 }}>잔여 연차</span>
                                    <span style={{ fontWeight: 700, color: 'var(--primary)', fontSize: '1.1rem' }}>{remaining}일</span>
                                </div>
                            </div>
                            <div className="form-group">
                                <label className="form-label">사용 일수</label>
                                <input type="number" className="form-input" min="0.5" step="0.5" max={remaining}
                                    value={leaveForm.days}
                                    onChange={(e) => setLeaveForm({ ...leaveForm, days: parseFloat(e.target.value) || 0 })} />
                            </div>
                            <div className="form-group">
                                <label className="form-label">사용 시작일</label>
                                <input type="date" className="form-input" value={leaveForm.startDate}
                                    onChange={(e) => setLeaveForm({ ...leaveForm, startDate: e.target.value })} />
                            </div>
                            <div className="form-group">
                                <label className="form-label">사유 (선택)</label>
                                <textarea className="form-input" rows="3" placeholder="예: 개인 사유, 가족 행사 등"
                                    value={leaveForm.reason}
                                    onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })} />
                            </div>
                        </>
                    );
                })()}
                <div className="modal-actions">
                    <button className="btn-cancel" onClick={() => setLeaveTarget(null)}>취소</button>
                    <button className="btn-submit" onClick={submitLeave}>사용 처리</button>
                </div>
            </Modal>
      </>
    );
};

export default AttendanceBoard;
