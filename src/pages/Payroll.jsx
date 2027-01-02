import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useData } from '../context/DataContext';
import { Calculator, Download, Users, ChevronDown, ChevronUp, DollarSign, Clock, Save, History, Trash2, FileSpreadsheet } from 'lucide-react';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { exportToExcel } from '../lib/excel';
import DonutKpi from '../components/viz/DonutKpi';
import MiniBar from '../components/viz/MiniBar';
import AttendanceBoard from '../components/AttendanceBoard';
import Modal from '../components/Modal';
import { computePayroll, getMonthlyContractHours } from '../lib/payrollCalc';

// ===== 4대보험 요율 (근로자 부담분) =====
//
// 🔴 해마다 1월에 바뀐다. 새 연도를 추가할 때 이 네 줄을 반드시 공식 고시로 확인할 것.
//    국민연금 → 국민연금공단 / 건강보험·장기요양 → 건강보험공단 / 고용보험 → 고용노동부.
//    아래 '적용연도가 없으면 가장 최근 연도를 쓴다' 규칙 때문에, 빠뜨려도 에러가 나지 않고
//    조용히 옛 요율로 계산된다. 그래서 화면 상단에 '○○년 요율 적용'을 항상 띄워 둔다.
export const INSURANCE_RATES = {
    2025: {
        nationalPension: 0.045,       // 국민연금 근로자 4.5%
        healthInsurance: 0.03545,     // 건강보험 근로자 3.545%
        longTermCare: 0.1295,         // 장기요양 건강보험료의 12.95%
        employmentInsurance: 0.009,   // 고용보험 근로자 0.9%
        label: '2025년'
    },
    2026: {
        nationalPension: 0.0475,      // 국민연금 근로자 4.75%
        healthInsurance: 0.03595,     // 건강보험 근로자 3.595%
        longTermCare: 0.1314,         // 장기요양 건강보험료의 13.14%
        employmentInsurance: 0.009,   // 고용보험 근로자 0.9% (실업급여 1.8%)
        label: '2026년'
    },
    2027: {
        nationalPension: 0.05,        // 국민연금 근로자 5.0% (연금개혁: 총 9.5%→10%, 2033년 13%까지 매년 +0.5%p)
        healthInsurance: 0.03595,     // 건강보험 근로자 3.595% (7.19% 동결 — 2026-09-08 건정심 의결)
        longTermCare: 0.1390,         // 장기요양 건강보험료의 13.90% (13.14%→13.90%, 소득대비 0.9994%)
        employmentInsurance: 0.010,   // 고용보험 근로자 1.0% (실업급여 1.8%→2.0%)
        label: '2027년'
    }
};

// ===== 최저임금 (시급 기준, 고용노동부 고시) =====
const MINIMUM_WAGE = {
    2025: 10030,   // 2025년 최저시급
    2026: 10320,   // 2026년 최저시급 (2.9%↑) — 이전에 10,360원으로 잘못 들어가 있었다
    2027: 10700,   // 2027년 최저시급 (3.7%↑, 월 2,236,300원 / 209h)
};

// ===== 국민연금 기준소득월액 상·하한 =====
// 🔴 1월이 아니라 매년 7월 1일에 바뀐다 (공단이 전체 가입자 평균소득 변동률로 고시).
//    그래서 연도가 아니라 '연-월'로 찾아야 한다.
export const PENSION_BASE_LIMITS = [
    { from: '2025-07', min: 400000, max: 6370000 },
    { from: '2026-07', min: 410000, max: 6590000 },  // 2026.7 ~ 2027.6 적용
];

// ===== 적용 기준 찾기 =====
// 해당 연도가 표에 없으면 '그보다 앞선 가장 최근 연도'를 쓴다.
// (새 연도를 아직 안 넣었어도 계산이 멈추지 않도록. 대신 화면에 적용연도를 표시해 둔다)
const pickByYear = (table, year) => {
    const years = Object.keys(table).map(Number).filter(y => y <= year).sort((a, b) => b - a);
    return table[years[0] ?? Math.min(...Object.keys(table).map(Number))];
};
const getPensionLimits = (year, month) => {
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    let cur = PENSION_BASE_LIMITS[0];
    PENSION_BASE_LIMITS.forEach(p => { if (p.from <= ym) cur = p; });
    return cur;
};



// ===== 연차 발생일수 (근속연수 기준, 근로기준법 제60조) =====
//
// [법적 근거] 근로기준법 제60조 (연차 유급휴가)
// - 입사 1년 미만: 1개월 개근 시 1일씩 발생 (최대 11일)
// - 1년 이상(만 1~2년): 15일
// - 3년 이상: 최초 1년을 초과하는 매 2년마다 1일씩 가산 (가산 한도 10일 → 최대 25일)
//   예) 1년 15일 · 3년 16일 · 5년 17일 · … · 21년 25일
//
// 월급제에서 연차를 사용하기 어려운 직원에게 미사용 연차를 수당으로 보상할 때,
// 근속연수에 따라 발생 연차일수가 다르므로 이를 자동으로 산정한다.
const getServiceInfo = (joinDate, refDate = new Date()) => {
    if (!joinDate) return null;
    const join = new Date(joinDate);
    if (isNaN(join.getTime())) return null;
    const ms = refDate - join;
    if (ms < 0) return { years: 0, months: 0, grantedLeave: 0 };

    const dayMs = 1000 * 60 * 60 * 24;
    const totalDays = ms / dayMs;
    const totalYears = totalDays / 365.25;
    const fullYears = Math.floor(totalYears);
    const remMonths = Math.floor((totalDays - fullYears * 365.25) / 30.4375);

    let grantedLeave;
    if (totalYears < 1) {
        // 1개월 개근당 1일, 최대 11일
        grantedLeave = Math.min(Math.floor(totalDays / 30.4375), 11);
    } else {
        // 15일 + (근속 3년차부터 2년마다 1일), 최대 25일
        grantedLeave = Math.min(15 + Math.floor((fullYears - 1) / 2), 25);
    }
    return { years: fullYears, months: remMonths, grantedLeave };
};


// ===== 해당 월과 겹치는 실제 주(월~일) 목록 =====
// 주휴수당은 1주 단위 개근으로 판정하므로, 월 경계를 걸친 주는 전/다음 달 날짜까지 포함해야 한다.
// 주휴 귀속: 그 주의 일요일(주휴일)이 속한 달에 지급 → sundayInMonth로 표시.
const ymdStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const getMonthWeeks = (year, month /* 1-based */) => {
    const last = new Date(year, month, 0);
    const first = new Date(year, month - 1, 1);
    const dow = first.getDay();                 // 0(일)~6(토)
    const offMon = (dow === 0) ? -6 : (1 - dow); // 1일이 속한 주의 월요일
    let mon = new Date(year, month - 1, 1 + offMon);
    const weeks = [];
    while (mon <= last) {
        const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
        const days = [];
        for (let i = 0; i < 7; i++) { const d = new Date(mon); d.setDate(mon.getDate() + i); days.push(ymdStr(d)); }
        weeks.push({
            days, sundayInMonth: (sun.getFullYear() === year && sun.getMonth() === month - 1),
            label: `${mon.getMonth() + 1}/${mon.getDate()}~${sun.getDate()}`
        });
        mon = new Date(mon); mon.setDate(mon.getDate() + 7);
    }
    return weeks;
};

// ===== 근태 상태별 유급시간 =====
// 실제 일한 시간(work_hours) 위에 더해지는 '일 안 했지만 돈은 나가는' 시간.
// 🔑 반차는 4h 일하고 4h 유급 → 합이 하루치 8h 가 된다. 그래서 4.
//    달력 칸에 적는 숫자도 언제나 '실제 일한 시간'이어야 근태기록과 뜻이 같아진다.
//    (여기에 유급분까지 적으면 근태로 저장했다가 다시 읽을 때 두 번 더해진다)
const PAID_LEAVE_HOURS = { '연차': 8, '여름휴가': 8, '반차': 4, '공휴일': 8 };
// 주휴수당 '개근' 판정에 출근으로 치는 상태
const ATTEND_STATUSES = ['출근', '지각', '조퇴', '반차', '연차', '여름휴가', '공휴일'];

// 달력에서 날짜를 눌렀을 때 돌아가는 순서. 고를 때 '실제 일한 시간' 칸을 이 값으로 채운다.
const DAY_STATUS_CYCLE = [
    { st: '', short: '', fill: null },
    { st: '출근', short: '출', fill: '8' },
    { st: '연차', short: '연', fill: '0' },
    { st: '반차', short: '반', fill: '4' },
    { st: '공휴일', short: '휴', fill: '0' },
    { st: '결근', short: '결', fill: '0' },
];
const statusShort = (st) => DAY_STATUS_CYCLE.find(s => s.st === st)?.short
    || ({ '지각': '지', '조퇴': '조' }[st]) || (st ? st.slice(0, 1) : '');

// 달력 한 칸의 유급시간 = 적어 넣은 '일한 시간' + 상태별 유급분
const cellPaidHours = (h, st) => (parseFloat(h) || 0) + (PAID_LEAVE_HOURS[st] || 0);

// dayHours → 주(월~일) 단위 묶음.
// 이 달 칸은 화면에 적은 값, 전/다음 달 칸은 근태기록에서 읽는다(주휴는 월 경계를 넘어 판정하므로).
// 🔴 화면과 '전 직원 한번에 만들기'가 이 한 함수를 같이 쓴다. 고칠 땐 여기만.
const buildWeeksCore = (year, month, yearMonth, attByDate, dh) => getMonthWeeks(year, month).map(w => {
    let monthHours = 0, monthDays = 0, fullHours = 0, fullDays = 0;
    const cells = w.days.map(ds => {
        const inMonth = ds.startsWith(yearMonth);
        let h = '', st = '';
        if (inMonth) {
            const c = (dh || {})[ds] || {};
            h = c.h ?? ''; st = c.st || '';
        } else {
            const a = (attByDate || {})[ds];
            if (a) { h = a.work_hours ?? ''; st = a.status || ''; }
        }
        const paid = cellPaidHours(h, st);
        // 상태를 골랐으면 그 상태로, 안 골랐으면 시간이 있는지로 출근 여부를 센다
        const counts = st ? ATTEND_STATUSES.includes(st) : paid > 0;
        fullHours += paid; if (counts) fullDays += 1;
        if (inMonth) { monthHours += paid; if (counts) monthDays += 1; }
        const d = new Date(`${ds}T00:00:00`);
        return { ds, inMonth, h, st, paid, counts, day: d.getDate(), dow: d.getDay() };
    });
    return { ...w, cells, monthHours: Math.round(monthHours * 10) / 10, monthDays, fullHours: Math.round(fullHours * 10) / 10, fullDays };
});

// 주 묶음 → 계산식이 읽는 배열들. 빈 주도 자리를 지켜야 주차와 칸이 어긋나지 않는다.
const weeklyArraysFrom = (weeks) => ({
    weeklyWorkedHours: weeks.map(x => x.monthHours > 0 ? String(x.monthHours) : ''),
    weeklyWorkedDays: weeks.map(x => x.monthDays > 0 ? String(x.monthDays) : ''),
    weeklyFullHours: weeks.map(x => x.fullHours),
    weeklyFullDays: weeks.map(x => x.fullDays),
    weeklyHolidayMonth: weeks.map(x => x.sundayInMonth),
    weeklyLabel: weeks.map(x => x.label),
});

// ===== 급여대장 컬럼 (회계사무소 제출용 — 지급/공제 전 항목) =====
const LEDGER_COLUMNS = [
    { key: 'emp_id', label: '사번' },
    { key: 'name', label: '성명' },
    { key: 'department', label: '부서' },
    { key: 'position', label: '직급' },
    { key: 'payTypeLabel', label: '급여형태' },
    { key: 'baseSalary', label: '기본급', num: true },
    { key: 'overtimePay', label: '연장수당', num: true },
    { key: 'nightPay', label: '야간수당', num: true },
    { key: 'holidayPay', label: '휴일·특근수당', num: true },
    { key: 'weeklyHolidayPay', label: '주휴수당', num: true },
    { key: 'bonus', label: '상여금', num: true },
    { key: 'annualLeavePay', label: '연차수당', num: true },
    { key: 'holidayBonus', label: '명절수당', num: true },
    { key: 'performanceBonus', label: '성과금', num: true },
    { key: 'mealAllowance', label: '식대(비과세)', num: true },
    { key: 'transportAllowance', label: '교통비(비과세)', num: true },
    { key: 'totalPay', label: '지급총액', num: true },
    { key: 'nationalPension', label: '국민연금', num: true },
    { key: 'healthInsurance', label: '건강보험', num: true },
    { key: 'longTermCare', label: '장기요양', num: true },
    { key: 'employmentInsurance', label: '고용보험', num: true },
    { key: 'incomeTax', label: '소득세', num: true },
    { key: 'localIncomeTax', label: '지방소득세', num: true },
    { key: 'yearEndAdjust', label: '연말정산', num: true },
    { key: 'totalDeduction', label: '공제총액', num: true },
    { key: 'netPay', label: '실수령액', num: true },
];


// 빈 급여 입력값. 화면의 초기값이자 '전 직원 한번에 만들기'의 출발점이다.
export const EMPTY_PAY_DATA = {
    baseSalary: '',       // 기본급 (월급제)
    targetTotal: '',      // 월급 총액 목표 (역산 모드)
    hourlyWage: '',       // 시급 (시급제)
    workedHours: '',      // 근무시간 (시급제 - 직접입력 모드)
    weeklyWorkedHours: ['', '', '', '', ''],  // 주별 근무시간 (시급제 - 주별입력 모드)
    weeklyWorkedDays: ['', '', '', '', ''],    // 주별 출근일수
    weeklyHours: '40',    // 주간 소정근로시간 (주휴수당 계산용)
    scheduledDays: '5',   // 주간 소정근로일수 (개근 판단용, 기본 5일)
    overtimeHours: '',    // 연장근로시간 (월, 약정)
    dailyWorkHours: '',   // 1일 근무시간(휴게 제외) — 약정 연장 자동환산용
    workDays: '5',        // 주 근무일수
    nightHours: '',       // 야간근로시간
    holidayHours: '',     // 휴일근로시간
    bonus: '',            // 상여금
    annualLeavePay: '',   // 연차수당 (직접입력 시)
    annualLeaveDays: '',  // 미사용 연차일수 (자동계산용)
    leavePromotion: false,// 연차사용촉진 시행 여부 (시행 시 수당 미지급)
    holidayBonus: '',     // 명절수당 (설날/추석)
    performanceBonus: '', // 성과금
    mealAllowance: '',    // 식대 (비과세)
    transportAllowance: '',// 교통비 (비과세)
    dependents: '1',      // 부양가족 수
    childDependents: '0', // 자녀 수
    yearEndTax: '',       // 연말정산 정산세액 (2월)
    yearEndType: 'refund',// refund(환급) | pay(추가납부)
    // 시급제 달력 입력: { 'YYYY-MM-DD': { h: '8', st: '출근' } }
    // h 는 '실제 일한 시간'. 유급휴가분은 st 로 따로 붙는다 (PAID_LEAVE_HOURS 주석 참고)
    dayHours: {},
    // 직원·달마다 다른 항목을 직접 만들어 쓰는 칸.
    // 지급: { id, label, amount, nonTax } / 공제: { id, label, amount }
    customPayItems: [],
    customDeductItems: []
};



const Payroll = () => {
    const { employees, payrollRecords, addPayrollRecord, deletePayrollRecord,
        attendance, addAttendance, updateAttendance } = useData();
    const [selectedEmpId, setSelectedEmpId] = useState('');
    const [payType, setPayType] = useState('monthly'); // monthly | hourly
    const [showHistory, setShowHistory] = useState(false);
    const [showLedger, setShowLedger] = useState(true);
    const [isSaving, setIsSaving] = useState(false);
    const [yearMonth, setYearMonth] = useState(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    });
    const [payData, setPayData] = useState(EMPTY_PAY_DATA);
    const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
    const [showPaystub, setShowPaystub] = useState(false);
    // 월급제 입력 방식: manual(기본급 직접) | reverse(총액→기본급 역산) | bonusFlex(기본급 고정+나머지 상여)
    const [monthlyMode, setMonthlyMode] = useState('manual');
    const paystubRef = useRef(null);

    const activeEmployees = useMemo(() =>
        (employees || []).filter(e => e.status === '재직'),
        [employees]);

    const selectedEmp = useMemo(() =>
        activeEmployees.find(e => e.id === selectedEmpId),
        [activeEmployees, selectedEmpId]);

    const year = parseInt(yearMonth.split('-')[0]);
    const month = parseInt(yearMonth.split('-')[1]);
    const rates = pickByYear(INSURANCE_RATES, year);
    const minWage = pickByYear(MINIMUM_WAGE, year);
    const pensionLimits = getPensionLimits(year, month);
    // 급여월이 요율표에 없는 해라 옛 요율로 계산 중인지 (예: 2028년 급여를 2027 요율로)
    const ratesStale = !INSURANCE_RATES[year];

    // 선택 직원의 근속연수 → 발생 연차 / 미사용 연차 산정 (급여 월 말일 기준)
    const serviceInfo = useMemo(() => {
        if (!selectedEmp?.join_date) return null;
        const ref = new Date(year, month, 0); // 해당 급여월 말일
        return getServiceInfo(selectedEmp.join_date, ref);
    }, [selectedEmp, year, month]);

    const remainingLeave = useMemo(() => {
        if (!serviceInfo) return null;
        const used = parseInt(selectedEmp?.used_leave) || 0;
        return Math.max(0, serviceInfo.grantedLeave - used);
    }, [serviceInfo, selectedEmp]);

    // 최저임금 검증
    const minWageWarning = useMemo(() => {
        if (payType === 'hourly') {
            const hw = parseFloat(payData.hourlyWage) || 0;
            if (hw > 0 && hw < minWage) return `시급 ${hw.toLocaleString()}원은 ${year}년 최저임금 ${minWage.toLocaleString()}원 미만입니다!`;
        } else {
            const bs = parseFloat(payData.baseSalary) || 0;
            // 월급제: 기본급 / 월 소정근로시간 으로 환산 시급 계산
            const mch = getMonthlyContractHours(payData.weeklyHours);
            if (bs > 0) {
                const converted = Math.round(bs / mch);
                if (converted < minWage) return `기본급 환산 시급 ${converted.toLocaleString()}원은 ${year}년 최저임금 ${minWage.toLocaleString()}원 미만입니다! (기본급 ÷ ${mch}시간)`;
            }
        }
        return null;
    }, [payData.hourlyWage, payData.baseSalary, payData.weeklyHours, payType, minWage, year]);

    // === 급여 계산 ===
    const calculation = useMemo(
        () => computePayroll(payData, payType, rates, pensionLimits),
        [payData, payType, rates, pensionLimits]);

    const fmt = (n) => Math.round(n).toLocaleString();

    // 직접 만든 지급 항목의 합 — 총액 역산에서 목표액을 먼저 덜어내야 합계가 목표와 맞는다
    const customPayTotal = useMemo(() => (payData.customPayItems || [])
        .filter(it => (it.label || '').trim() !== '')
        .reduce((s, it) => s + (parseFloat(it.amount) || 0), 0), [payData.customPayItems]);

    // === 월급 총액 → 기본급 역산 (포괄임금 분해) ===
    // 총액과 법정 근로시간(소정 + 약정 연장/야간/휴일)을 고정하고 통상시급을 역산하여
    // 기본급·연장수당 등을 자동 분해한다. 시간을 임의로 끼워맞추는 왜곡을 방지.
    const reverseCalc = useMemo(() => {
        if (payType !== 'monthly' || monthlyMode !== 'reverse') return null;
        const target = parseFloat(payData.targetTotal) || 0;
        if (target <= 0) return null;

        const ot = parseFloat(payData.overtimeHours) || 0; // 약정 연장시간 (매월 고정)
        const meal = Math.min(parseFloat(payData.mealAllowance) || 0, 200000);
        const transport = Math.min(parseFloat(payData.transportAllowance) || 0, 200000);

        const monthlyContractHours = getMonthlyContractHours(payData.weeklyHours);
        // 고정 월급 = 기본급(소정) + 약정 연장수당. 주말 특근·야간은 역산에 포함하지 않고 별도 가산.
        const divisor = monthlyContractHours + 1.5 * ot;
        if (divisor <= 0) return null;

        // 비과세(식대·교통비)와 직접 만든 항목은 통상임금 분해 대상에서 제외 후 역산
        const wageForSplit = Math.max(0, target - meal - transport - customPayTotal);
        const hourly = wageForSplit / divisor; // 통상시급

        const baseSalary = Math.round(hourly * monthlyContractHours);
        const overtimePay = Math.round(hourly * 1.5 * ot);
        const sum = baseSalary + overtimePay + meal + transport + customPayTotal;

        // 연장근로 법정 한도(주 12h ≒ 월 52h) 초과 여부
        const weeklyOt = ot / 4.345;
        const otOverLimit = weeklyOt > 12;

        return {
            target, hourly, monthlyContractHours, baseSalary, overtimePay,
            meal, transport, custom: customPayTotal, sum, ot, weeklyOt,
            belowMinWage: hourly > 0 && hourly < minWage,
            otOverLimit
        };
    }, [payData.targetTotal, payData.weeklyHours, payData.overtimeHours,
        payData.mealAllowance, payData.transportAllowance, customPayTotal, payType, monthlyMode, minWage]);

    // 역산 결과를 실제 급여 항목(기본급)에 적용
    const applyReverse = () => {
        if (!reverseCalc) return;
        setPayData(prev => ({ ...prev, baseSalary: String(reverseCalc.baseSalary), annualLeavePay: '' }));
    };

    // === 기본급 고정 + 나머지 상여 (bonusFlex) ===
    // 기본급은 직접 입력(고정), 월급 총액 목표에서 기본급·약정연장·비과세를 뺀 잔액을 상여로 배정.
    // 상여는 경영성과·회사사정에 따라 조정 가능하여 인건비 유연성을 확보.
    const bonusCalc = useMemo(() => {
        if (payType !== 'monthly' || monthlyMode !== 'bonusFlex') return null;
        const target = parseFloat(payData.targetTotal) || 0;
        const base = parseFloat(payData.baseSalary) || 0;
        if (target <= 0 || base <= 0) return null;

        const ot = parseFloat(payData.overtimeHours) || 0;
        const meal = Math.min(parseFloat(payData.mealAllowance) || 0, 200000);
        const transport = Math.min(parseFloat(payData.transportAllowance) || 0, 200000);

        const monthlyContractHours = getMonthlyContractHours(payData.weeklyHours);
        const hourly = base / monthlyContractHours; // 통상시급 (기본급 기준)
        const overtimePay = Math.round(hourly * 1.5 * ot);
        const bonus = Math.round(target - base - overtimePay - meal - transport - customPayTotal);

        return {
            target, base, hourly, monthlyContractHours, ot, overtimePay, meal, transport,
            custom: customPayTotal, bonus,
            belowMinWage: hourly > 0 && hourly < minWage,
            negativeBonus: bonus < 0
        };
    }, [payData.targetTotal, payData.baseSalary, payData.weeklyHours, payData.overtimeHours,
        payData.mealAllowance, payData.transportAllowance, customPayTotal, payType, monthlyMode, minWage]);

    // === 직접 만드는 항목 편집 ===
    // id 는 지우기·다시 그리기 때 칸이 엉키지 않게 쓰는 열쇠일 뿐, 저장 뒤 의미는 없다.
    const addCustomItem = (field) => setPayData(prev => ({
        ...prev,
        [field]: [...(prev[field] || []), {
            id: `c${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
            label: '', amount: '', ...(field === 'customPayItems' ? { nonTax: false } : {})
        }]
    }));
    const updateCustomItem = (field, idx, patch) => setPayData(prev => {
        const arr = [...(prev[field] || [])];
        arr[idx] = { ...arr[idx], ...patch };
        return { ...prev, [field]: arr };
    });
    const removeCustomItem = (field, idx) => setPayData(prev => ({
        ...prev, [field]: (prev[field] || []).filter((_, i) => i !== idx)
    }));

    // 잔액 상여를 상여금 항목에 적용
    const applyBonus = () => {
        if (!bonusCalc) return;
        setPayData(prev => ({ ...prev, bonus: String(Math.max(0, bonusCalc.bonus)), annualLeavePay: '' }));
    };

    // (근태기록 → 주별 자동집계는 아래 달력 입력(buildWeeks)이 대신한다.
    //  달력이 근태기록을 직접 읽고 쓰므로 따로 '불러오기'용 집계를 둘 필요가 없어졌다.)

    // ===== 시급제 달력 입력 =====
    //
    // 주별 5칸(시간/일수를 위아래로 쌓은 것)은 어느 날이 어땠는지 알 수가 없어서
    // 날짜를 눈으로 보고 넣도록 달력으로 바꿨다. 계산식은 그대로 두고
    // 달력이 기존의 주별 배열(weeklyWorkedHours 등)을 채워 주는 구조라
    // 주휴 판정·월 경계 귀속 로직은 손대지 않았다.

    // 선택 직원의 근태기록 색인 — 달력의 전/다음 달 칸(월 경계 주)을 채우는 데 쓴다
    const attendanceByDate = useMemo(() => {
        const m = {};
        (attendance || []).forEach(a => { if (a.employee_id === selectedEmpId && a.date) m[a.date] = a; });
        return m;
    }, [attendance, selectedEmpId]);

    // dayHours → 주(월~일) 단위 묶음 (실제 계산은 모듈 수준 buildWeeksCore 가 한다.
    // 화면과 '전 직원 한번에 만들기'가 같은 식을 써야 숫자가 어긋나지 않는다)
    const buildWeeks = useCallback(
        (dh) => buildWeeksCore(year, month, yearMonth, attendanceByDate, dh),
        [year, month, yearMonth, attendanceByDate]);

    const calendarWeeks = useMemo(() => buildWeeks(payData.dayHours), [buildWeeks, payData.dayHours]);
    const calendarHasInput = useMemo(
        () => Object.values(payData.dayHours || {}).some(c => (c.h !== '' && c.h != null) || c.st),
        [payData.dayHours]);

    // 달력 입력 → 계산식이 읽는 주별 배열을 다시 채운다.
    // 🔴 setDay 안에서 같이 계산하면 안 된다. 직원이나 달이 바뀌면 월 경계 칸(전/다음 달)을
    //    옛 직원의 근태로 판정한 값이 그대로 남는다. 달력이 다시 그려진 뒤에 맞추도록
    //    여기서 한 번에 따라가게 한다. prev 를 그대로 돌려주면 다시 안 돈다(무한루프 방지).
    useEffect(() => {
        if (payType !== 'hourly' || !calendarHasInput) return;
        const next = weeklyArraysFrom(calendarWeeks);
        setPayData(prev => {
            const same = ['weeklyWorkedHours', 'weeklyWorkedDays', 'weeklyFullHours', 'weeklyFullDays', 'weeklyLabel']
                .every(k => JSON.stringify(prev[k]) === JSON.stringify(next[k]));
            return same ? prev : { ...prev, ...next, workedHours: '' };
        });
    }, [calendarWeeks, calendarHasInput, payType]);

    const setDay = (ds, patch) => setPayData(prev => {
        const dh = { ...(prev.dayHours || {}) };
        dh[ds] = { h: '', st: '', ...(dh[ds] || {}), ...patch };
        // 시간도 상태도 없으면 칸 자체를 지운다 (빈 칸이 쌓이면 '입력 있음'으로 잘못 잡힌다)
        if ((dh[ds].h === '' || dh[ds].h == null) && !dh[ds].st) delete dh[ds];
        return { ...prev, dayHours: dh };
    });

    // 날짜를 누르면 상태가 한 칸씩 돌아간다 (없음 → 출근 → 연차 → 반차 → 공휴일 → 결근 → 없음)
    const cycleDayStatus = (ds) => {
        const cur = (payData.dayHours || {})[ds]?.st || '';
        const i = DAY_STATUS_CYCLE.findIndex(s => s.st === cur);
        const next = DAY_STATUS_CYCLE[(i < 0 ? 0 : i + 1) % DAY_STATUS_CYCLE.length];
        setDay(ds, { st: next.st, ...(next.fill !== null ? { h: next.fill } : { h: '' }) });
    };

    // 평일(월~금) 중 아직 안 적은 날을 한꺼번에 채운다. 이미 적은 날은 건드리지 않는다.
    const fillWeekdays = (hours) => setPayData(prev => {
        const dh = { ...(prev.dayHours || {}) };
        buildWeeks(dh).forEach(w => w.cells.forEach(c => {
            if (!c.inMonth) return;
            if (c.dow === 0 || c.dow === 6) return;
            if (c.st || (c.h !== '' && c.h != null)) return;
            dh[c.ds] = { h: String(hours), st: '출근' };
        }));
        return { ...prev, dayHours: dh };
    });

    const clearCalendar = () => setPayData(prev => ({
        ...prev, dayHours: {},
        weeklyWorkedHours: ['', '', '', '', ''], weeklyWorkedDays: ['', '', '', '', ''],
        weeklyFullHours: undefined, weeklyFullDays: undefined,
        weeklyHolidayMonth: undefined, weeklyLabel: undefined
    }));

    // 근태기록 → 달력 (이 달 칸만 채운다)
    const loadCalendarFromAttendance = () => {
        if (!selectedEmpId) { alert('직원을 먼저 선택하세요.\n달력은 직원마다 따로입니다.'); return; }
        const thisMonth = Object.keys(attendanceByDate).filter(ds => ds.startsWith(yearMonth));
        if (thisMonth.length === 0) {
            alert(`${selectedEmp?.name || '이 직원'}의 ${year}년 ${month}월 근태기록이 없습니다.\n\n` +
                `아래 '📅 근태 관리'에서 먼저 등록하거나,\n달력에 직접 넣은 뒤 '📤 근태에 저장'을 누르세요.`);
            return;
        }
        setPayData(prev => {
            const dh = { ...(prev.dayHours || {}) };
            Object.entries(attendanceByDate).forEach(([ds, a]) => {
                if (!ds.startsWith(yearMonth)) return;
                dh[ds] = { h: a.work_hours == null ? '' : String(a.work_hours), st: a.status || '' };
            });
            return { ...prev, dayHours: dh };
        });
        alert(`${year}년 ${month}월 근태기록 ${thisMonth.length}일치를 달력에 불러왔습니다.`);
    };

    // 달력 → 근태기록 (한 번 적어 두면 다음 달부터는 불러오기만 하면 된다)
    const [isSyncingAtt, setIsSyncingAtt] = useState(false);
    const saveCalendarToAttendance = async () => {
        if (!selectedEmpId) { alert('직원을 먼저 선택하세요.\n근태기록은 직원마다 따로 쌓입니다.'); return; }
        const entries = Object.entries(payData.dayHours || {})
            .filter(([ds, c]) => ds.startsWith(yearMonth) && ((c.h !== '' && c.h != null) || c.st));
        if (entries.length === 0) { alert('달력이 비어 있습니다.\n\n\'평일 8h 채우기\'를 누르거나 날짜 칸에 시간을 넣은 뒤 저장하세요.'); return; }
        if (!confirm(`${selectedEmp?.name} ${yearMonth} 근태기록 ${entries.length}일치를 저장(덮어쓰기)합니다. 계속할까요?`)) return;

        setIsSyncingAtt(true);
        let added = 0, updated = 0, failed = 0;
        for (const [ds, c] of entries) {
            const fields = {
                status: c.st || '출근',
                work_hours: c.h === '' || c.h == null ? null : parseFloat(c.h)
            };
            const exist = attendanceByDate[ds];
            try {
                if (exist) {
                    const { error } = await updateAttendance(exist.id, fields);
                    if (error) failed += 1; else updated += 1;
                } else {
                    const { error } = await addAttendance({
                        employee_id: selectedEmpId, employee_name: selectedEmp?.name || '',
                        date: ds, ...fields
                    });
                    if (error) failed += 1; else added += 1;
                }
            } catch { failed += 1; }
        }
        setIsSyncingAtt(false);
        alert(`근태기록 저장 완료 — 새로 ${added}일 · 수정 ${updated}일${failed ? ` · 실패 ${failed}일` : ''}`);
    };

    // === 급여대장: 선택월 전체 직원 급여 일람 ===
    const ledgerRows = useMemo(() => {
        const recs = (payrollRecords || []).filter(r => r.year_month === yearMonth);
        return recs.map(r => {
            let c = {};
            try { c = JSON.parse(r.calculation) || {}; } catch { c = {}; }
            const emp = (employees || []).find(e => e.id === r.employee_id) || {};
            return {
                emp_id: emp.emp_id || '',
                name: r.employee_name || emp.name || '',
                department: emp.department || '',
                position: emp.position || '',
                payTypeLabel: r.pay_type === 'hourly' ? '시급제' : '월급제',
                baseSalary: c.grossBase || 0,
                overtimePay: c.overtimePay || 0,
                nightPay: c.nightPay || 0,
                holidayPay: c.holidayPay || 0,
                weeklyHolidayPay: c.weeklyHolidayPay || 0,
                bonus: c.bonus || 0,
                annualLeavePay: c.annualLeavePay || 0,
                holidayBonus: c.holidayBonus || 0,
                performanceBonus: c.performanceBonus || 0,
                mealAllowance: c.nonTaxMeal || 0,
                transportAllowance: c.nonTaxTransport || 0,
                totalPay: c.totalPay ?? r.total_pay ?? 0,
                nationalPension: c.nationalPension || 0,
                healthInsurance: c.healthInsurance || 0,
                longTermCare: c.longTermCare || 0,
                employmentInsurance: c.employmentInsurance || 0,
                incomeTax: c.incomeTax || 0,
                localIncomeTax: c.localIncomeTax || 0,
                yearEndAdjust: c.yearEndAdjust || 0,
                totalDeduction: c.totalDeduction ?? r.total_deduction ?? 0,
                netPay: c.netPay ?? r.net_pay ?? 0,
                // 직접 만든 항목은 직원마다 이름이 달라 고정 칸에 못 넣는다.
                // 항목 이름을 그대로 키로 깔아 두고, 엑셀 칸은 이 달에 실제로 쓰인 이름만 모아 만든다.
                ...Object.fromEntries([
                    ...(c.customPay || []).map(it => [`cx지급:${it.label}`, it.amount || 0]),
                    ...(c.customDeduct || []).map(it => [`cx공제:${it.label}`, it.amount || 0]),
                ]),
            };
        }).sort((a, b) => (a.department || '').localeCompare(b.department || '') || (a.name || '').localeCompare(b.name || ''));
    }, [payrollRecords, yearMonth, employees]);

    // 이 달 급여대장에 실제로 쓰인 '직접 만든 항목' 이름 → 엑셀 칸
    // (지급 먼저, 그다음 공제. 아무도 안 썼으면 칸 자체가 생기지 않는다)
    const customLedgerColumns = useMemo(() => {
        const keys = new Set();
        ledgerRows.forEach(r => Object.keys(r).forEach(k => { if (k.startsWith('cx')) keys.add(k); }));
        return [...keys]
            .sort((a, b) => (a.startsWith('cx지급') === b.startsWith('cx지급') ? a.localeCompare(b) : (a.startsWith('cx지급') ? -1 : 1)))
            .map(k => ({ key: k, label: k.slice(2), num: true }));
    }, [ledgerRows]);

    const ledgerColumns = useMemo(() => {
        // 직접 만든 칸은 '실수령액' 바로 앞에 끼운다 (합계·실수령액이 맨 끝에 남도록)
        const at = LEDGER_COLUMNS.findIndex(c => c.key === 'totalDeduction');
        const i = at < 0 ? LEDGER_COLUMNS.length : at;
        return [...LEDGER_COLUMNS.slice(0, i), ...customLedgerColumns, ...LEDGER_COLUMNS.slice(i)];
    }, [customLedgerColumns]);

    const ledgerTotals = useMemo(() => {
        const t = {};
        ledgerColumns.forEach(col => { if (col.num) t[col.key] = ledgerRows.reduce((s, r) => s + (r[col.key] || 0), 0); });
        return t;
    }, [ledgerRows, ledgerColumns]);

    const exportLedger = () => {
        if (ledgerRows.length === 0) { alert('해당 월에 저장된 급여 기록이 없습니다.'); return; }
        const totalRow = { emp_id: '', name: '합계', department: '', position: '', payTypeLabel: `${ledgerRows.length}명`, ...ledgerTotals };
        const data = [...ledgerRows, totalRow];
        const columns = ledgerColumns.map(c => ({
            key: c.key, label: c.label,
            format: c.num ? (v) => (typeof v === 'number' ? Math.round(v) : (v || '')) : undefined
        }));
        exportToExcel(data, columns, `급여대장_${yearMonth}`, `${yearMonth} 급여대장`);
    };

    // 1일 근무시간 → 월 약정 연장시간 자동환산: (1일근무 − 8) × 주근무일 × 4.345
    const setDailyWork = (field, val) => {
        setPayData(prev => {
            const next = { ...prev, [field]: val };
            const d = parseFloat(next.dailyWorkHours) || 0;
            const wd = parseFloat(next.workDays) || 5;
            if (d > 0) {
                const monthlyOt = Math.round(Math.max(0, d - 8) * wd * 4.345 * 10) / 10;
                next.overtimeHours = String(monthlyOt);
            }
            return next;
        });
    };

    // 1일근무→약정연장 자동환산 입력 행 (역산·기본급+상여 패널 공용)
    const dailyOtRow = (accent) => {
        const lbl = { fontSize: '0.7rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' };
        const inp = { width: '100%', padding: '7px 9px', borderRadius: '8px', border: `1px solid ${accent}`, background: 'white', color: 'var(--text-main)', fontSize: '0.82rem' };
        return (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px', marginTop: '8px' }}>
                <div>
                    <label style={lbl}>1일 근무(휴게제외)</label>
                    <input type="number" placeholder="예: 9" value={payData.dailyWorkHours}
                        onChange={(e) => setDailyWork('dailyWorkHours', e.target.value)} style={inp} />
                </div>
                <div>
                    <label style={lbl}>주 근무일수</label>
                    <input type="number" placeholder="5" min="1" max="7" value={payData.workDays}
                        onChange={(e) => setDailyWork('workDays', e.target.value)} style={inp} />
                </div>
                <div>
                    <label style={lbl}>월 약정연장(h)</label>
                    <input type="number" placeholder="자동" value={payData.overtimeHours}
                        onChange={(e) => setPayData({ ...payData, overtimeHours: e.target.value })}
                        style={{ ...inp, fontWeight: 700 }} />
                </div>
            </div>
        );
    };

    const handleEmpSelect = (empId) => {
        setSelectedEmpId(empId);
        setShowPaystub(false);

        const emp = activeEmployees.find(e => e.id === empId);
        if (!emp) return;

        // ① 직전 급여 기록에서 고정 항목(기본급·시급·수당·부양가족 등)을 자동 승계
        //    → 매월 동일 직원의 급여를 백지에서 재입력하던 불편 해소
        const prev = (payrollRecords || [])
            .filter(r => r.employee_id === empId && r.year_month !== yearMonth)
            .sort((a, b) => (b.year_month || '').localeCompare(a.year_month || ''))[0];

        let carried = {};
        if (prev) {
            try {
                const p = JSON.parse(prev.pay_data) || {};
                setPayType(prev.pay_type || 'monthly');
                // 직전에 쓰던 입력 방식 복원
                setMonthlyMode(p.monthlyMode || (p.targetTotal ? 'reverse' : 'manual'));
                carried = {
                    baseSalary: p.baseSalary || '',
                    targetTotal: p.targetTotal || '',     // 월급 총액 (고정)
                    overtimeHours: p.overtimeHours || '', // 약정 연장시간 (매월 고정)
                    dailyWorkHours: p.dailyWorkHours || '', // 1일 근무시간 (고정)
                    workDays: p.workDays || '5',          // 주 근무일수 (고정)
                    hourlyWage: p.hourlyWage || '',
                    weeklyHours: p.weeklyHours || '40',
                    scheduledDays: p.scheduledDays || '5',
                    mealAllowance: p.mealAllowance || '',
                    transportAllowance: p.transportAllowance || '',
                    dependents: p.dependents || '1',
                    childDependents: p.childDependents || '0',
                    leavePromotion: !!p.leavePromotion, // 연차사용촉진 시행 여부 (고정)
                    // 직접 만든 항목은 대개 매월 같은 이름·같은 금액이라 그대로 물려받는다.
                    // (다르면 그 자리에서 고치면 된다. 빈 배열로 리셋하면 매달 다시 만들어야 한다)
                    customPayItems: Array.isArray(p.customPayItems) ? p.customPayItems : [],
                    customDeductItems: Array.isArray(p.customDeductItems) ? p.customDeductItems : []
                };
            } catch { /* 손상된 기록은 무시하고 빈 폼 */ }
        }

        // ② 근속연수 기준 미사용 연차를 연차수당 일수에 자동 반영
        //    단, 연차사용촉진을 시행하는 직원은 수당 지급 의무가 없으므로 0 처리(제61조)
        const ref = new Date(year, month, 0);
        const svc = getServiceInfo(emp.join_date, ref);
        const remaining = svc ? Math.max(0, svc.grantedLeave - (parseInt(emp.used_leave) || 0)) : 0;
        const promo = !!carried.leavePromotion;

        setPayData(prevData => ({
            ...prevData,
            // 월별 변동 항목만 초기화 (약정 연장·월급총액 등 고정값은 위에서 승계)
            workedHours: '',
            dayHours: {}, // 달력은 직원마다 다르다 — 안 비우면 앞 직원 근무일이 그대로 남는다
            weeklyWorkedHours: ['', '', '', '', ''],
            weeklyWorkedDays: ['', '', '', '', ''],
            weeklyFullHours: undefined, weeklyFullDays: undefined, weeklyHolidayMonth: undefined, weeklyLabel: undefined,
            nightHours: '', holidayHours: '', // 주말 특근·야간은 실제 근무분만 매월 입력
            bonus: '', performanceBonus: '', holidayBonus: '', annualLeavePay: '',
            yearEndTax: '', // 연말정산은 2월에만 직접 입력
            // 직전 기록이 없는 직원이면 빈 칸으로 — 안 비우면 앞서 고른 직원의 항목이 따라온다
            customPayItems: [], customDeductItems: [],
            ...carried,
            annualLeaveDays: promo ? '0' : (remaining ? String(remaining) : '')
        }));
    };

    const generatePdf = async () => {
        if (!paystubRef.current) return;
        setIsGeneratingPdf(true);
        setShowPaystub(true);
        await new Promise(r => setTimeout(r, 500));

        try {
            const element = paystubRef.current;
            const canvas = await html2canvas(element, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
            const imgData = canvas.toDataURL('image/png');
            const pdf = new jsPDF('p', 'mm', 'a4');
            const pdfWidth = pdf.internal.pageSize.getWidth();
            const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
            pdf.addImage(imgData, 'PNG', 0, 0, pdfWidth, pdfHeight);

            const empName = selectedEmp?.name || '직원';
            const fileName = `급여명세서_${empName}_${yearMonth}.pdf`;
            pdf.save(fileName);
        } catch (err) {
            console.error('PDF 생성 실패:', err);
            alert('PDF 생성에 실패했습니다.');
        } finally {
            setIsGeneratingPdf(false);
        }
    };


    // ── 이번 달 진행 현황 ────────────────────────────────
    // 누구 급여가 아직인지 매번 기억해 둘 수가 없어서, 칩으로 펼쳐 놓고
    // 누르면 바로 그 직원으로 넘어가게 했다.
    const monthProgress = useMemo(() => {
        const done = new Set((payrollRecords || [])
            .filter(r => r.year_month === yearMonth)
            .map(r => r.employee_id));
        return activeEmployees.map(e => ({ emp: e, saved: done.has(e.id) }));
    }, [activeEmployees, payrollRecords, yearMonth]);
    const remainCount = monthProgress.filter(p => !p.saved).length;

    // ── 전 직원 한번에 만들기 ────────────────────────────
    // 직원마다 [선택 → 승계 확인 → 근태 가져오기 → 저장]을 반복하던 것을 한 번으로.
    // 근거는 화면에서 혼자 할 때와 똑같다: 직전 급여의 고정값 + 이 달 근태.
    // 🔑 바로 저장하지 않고 먼저 표로 보여 준다. 숫자를 보고 납득한 뒤 저장한다.
    const [batchRows, setBatchRows] = useState(null);   // null = 닫힘
    const [batchBusy, setBatchBusy] = useState(false);

    const buildOneEmployee = useCallback((emp) => {
        // ① 직전 급여에서 고정 항목 승계 (handleEmpSelect 와 같은 규칙)
        const prev = (payrollRecords || [])
            .filter(r => r.employee_id === emp.id && r.year_month !== yearMonth)
            .sort((x, y) => (y.year_month || '').localeCompare(x.year_month || ''))[0];
        if (!prev) return { emp, skip: '직전 급여 기록이 없어 승계할 값이 없습니다' };

        let p;
        try { p = JSON.parse(prev.pay_data) || {}; }
        catch { return { emp, skip: '직전 급여 기록이 손상되어 읽을 수 없습니다' }; }

        const pType = prev.pay_type || 'monthly';

        // ② 이 달 근태 → 달력
        const attByDate = {};
        (attendance || []).forEach(a => {
            if (a.employee_id === emp.id && a.date) attByDate[a.date] = a;
        });
        const dayHours = {};
        Object.entries(attByDate).forEach(([ds, a]) => {
            if (!ds.startsWith(yearMonth)) return;
            dayHours[ds] = { h: a.work_hours == null ? '' : String(a.work_hours), st: a.status || '' };
        });
        const attDays = Object.keys(dayHours).length;

        // ③ 근속 기준 미사용 연차 (연차사용촉진 중이면 0 — 제61조)
        const ref = new Date(year, month, 0);
        const svc = getServiceInfo(emp.join_date, ref);
        const promo = !!p.leavePromotion;
        const remainLeave = svc ? Math.max(0, svc.grantedLeave - (parseInt(emp.used_leave) || 0)) : 0;

        const pd = {
            ...EMPTY_PAY_DATA,
            baseSalary: p.baseSalary || '', targetTotal: p.targetTotal || '',
            hourlyWage: p.hourlyWage || '', weeklyHours: p.weeklyHours || '40',
            scheduledDays: p.scheduledDays || '5',
            overtimeHours: p.overtimeHours || '', dailyWorkHours: p.dailyWorkHours || '',
            workDays: p.workDays || '5',
            mealAllowance: p.mealAllowance || '', transportAllowance: p.transportAllowance || '',
            dependents: p.dependents || '1', childDependents: p.childDependents || '0',
            leavePromotion: promo,
            annualLeaveDays: promo ? '' : (remainLeave ? String(remainLeave) : ''),
            customPayItems: Array.isArray(p.customPayItems) ? p.customPayItems : [],
            customDeductItems: Array.isArray(p.customDeductItems) ? p.customDeductItems : [],
            dayHours,
        };

        // ④ 시급제면 달력으로 주별 배열을 채운다 (월급제는 달력과 무관)
        if (pType === 'hourly' && attDays > 0) {
            Object.assign(pd, weeklyArraysFrom(buildWeeksCore(year, month, yearMonth, attByDate, dayHours)));
            pd.workedHours = '';
        }

        const calc = computePayroll(pd, pType, rates, pensionLimits);
        const warn = pType === 'hourly' && attDays === 0
            ? '이 달 근태기록이 없어 근무시간이 0입니다'
            : (calc.totalPay <= 0 ? '지급액이 0원입니다' : null);
        return { emp, payType: pType, monthlyMode: p.monthlyMode || (p.targetTotal ? 'reverse' : 'manual'),
                 payData: pd, calc, attDays, warn, from: prev.year_month };
    }, [payrollRecords, attendance, yearMonth, year, month, rates, pensionLimits]);

    const previewBatch = () => {
        const targets = monthProgress.filter(p => !p.saved).map(p => p.emp);
        if (targets.length === 0) { alert(`${yearMonth} 급여는 이미 전원 작성되어 있습니다.`); return; }
        setBatchRows(targets.map(buildOneEmployee));
    };

    const commitBatch = async () => {
        const ok = (batchRows || []).filter(r => !r.skip && r.calc && r.calc.totalPay > 0);
        if (ok.length === 0) { alert('저장할 수 있는 건이 없습니다.'); return; }
        if (!confirm(`${yearMonth} 급여 ${ok.length}명분을 저장합니다.\n\n` +
            ok.map(r => `· ${r.emp.name}  실수령 ${fmt(r.calc.netPay)}원`).join('\n') +
            `\n\n진행할까요?`)) return;
        setBatchBusy(true);
        let saved = 0, failed = [];
        for (const r of ok) {
            try {
                const { error } = await addPayrollRecord({
                    employee_id: r.emp.id, employee_name: r.emp.name, year_month: yearMonth,
                    pay_type: r.payType,
                    pay_data: JSON.stringify({ ...r.payData, monthlyMode: r.monthlyMode }),
                    calculation: JSON.stringify(r.calc),
                    total_pay: r.calc.totalPay, net_pay: r.calc.netPay,
                    total_deduction: r.calc.totalDeduction
                });
                if (error) throw error;
                saved += 1;
            } catch (e) { failed.push(`${r.emp.name}: ${e.message || e}`); }
        }
        setBatchBusy(false);
        setBatchRows(null);
        alert(`저장 ${saved}명` + (failed.length ? `\n실패 ${failed.length}명\n` + failed.join('\n') : '') +
            `\n\n금액을 고칠 직원은 위에서 골라 수정한 뒤 다시 저장하면 덮어쓰입니다.`);
    };

    // === 급여 저장 ===
    const savePayroll = async () => {
        if (!selectedEmpId || calculation.totalPay <= 0) {
            alert('직원을 선택하고 급여를 입력해주세요.');
            return;
        }
        setIsSaving(true);
        try {
            // Check for existing record
            const existing = (payrollRecords || []).find(r => r.employee_id === selectedEmpId && r.year_month === yearMonth);
            if (existing) {
                if (!confirm(`${selectedEmp?.name}의 ${yearMonth} 급여가 이미 존재합니다. 덮어쓰시겠습니까?`)) {
                    setIsSaving(false);
                    return;
                }
                await deletePayrollRecord(existing.id);
            }
            const record = {
                employee_id: selectedEmpId,
                employee_name: selectedEmp?.name || '',
                year_month: yearMonth,
                pay_type: payType,
                pay_data: JSON.stringify({ ...payData, monthlyMode }),
                calculation: JSON.stringify(calculation),
                total_pay: calculation.totalPay,
                net_pay: calculation.netPay,
                total_deduction: calculation.totalDeduction
            };
            const { error } = await addPayrollRecord(record);
            if (error) throw error;
            alert(`${selectedEmp?.name} ${yearMonth} 급여가 저장되었습니다.`);
        } catch (err) {
            console.error('급여 저장 실패:', err);
            alert('급여 저장에 실패했습니다.');
        } finally {
            setIsSaving(false);
        }
    };

    // === 저장된 급여 불러오기 ===
    const loadPayroll = (record) => {
        try {
            const savedData = JSON.parse(record.pay_data);
            setSelectedEmpId(record.employee_id);
            setPayType(record.pay_type || 'monthly');
            setMonthlyMode(savedData.monthlyMode || (savedData.targetTotal ? 'reverse' : 'manual'));
            setYearMonth(record.year_month);
            // Ensure weeklyWorkedHours/Days arrays exist
            setPayData({
                ...savedData,
                weeklyWorkedHours: savedData.weeklyWorkedHours || ['', '', '', '', ''],
                weeklyWorkedDays: savedData.weeklyWorkedDays || ['', '', '', '', ''],
                scheduledDays: savedData.scheduledDays || '5',
                // 이 기능이 생기기 전에 저장된 기록에는 없는 칸들
                customPayItems: Array.isArray(savedData.customPayItems) ? savedData.customPayItems : [],
                customDeductItems: Array.isArray(savedData.customDeductItems) ? savedData.customDeductItems : [],
                dayHours: savedData.dayHours && typeof savedData.dayHours === 'object' ? savedData.dayHours : {}
            });
            setShowHistory(false);
        } catch (err) {
            console.error('불러오기 실패:', err);
            alert('급여 데이터를 불러올 수 없습니다.');
        }
    };



    const monthNames = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];

    return (
        <div style={{ padding: '0 1rem' }}>
            {/* 헤더 */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                    <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '0.5rem' }}>급여 관리</h2>
                    <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                        월급제/시급제 급여 계산 · 4대보험 공제 · 급여명세서 PDF
                    </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', color: 'var(--success)', fontWeight: 600, background: 'var(--primary-soft)', padding: '6px 14px', borderRadius: '8px', border: '1px solid var(--primary-soft)' }}>
                    📋 {rates.label || year + '년'} 보험요율 적용
                </div>
            </div>

            {/* 4대보험 요율 표시 */}
            <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(140px, 100%), 1fr))',
                gap: '8px', marginBottom: '1.5rem'
            }}>
                {[
                    { label: '국민연금', rate: `${(rates.nationalPension * 100).toFixed(2)}%`, icon: '🏛️', color: 'var(--success)' },
                    { label: '건강보험', rate: `${(rates.healthInsurance * 100).toFixed(3)}%`, icon: '🏥', color: 'var(--success)' },
                    { label: '장기요양', rate: `건보 ${(rates.longTermCare * 100).toFixed(2)}%`, icon: '👴', color: 'var(--danger)' },
                    { label: '고용보험', rate: `${(rates.employmentInsurance * 100).toFixed(1)}%`, icon: '💼', color: 'var(--danger)' }
                ].map(item => (
                    <div key={item.label} style={{
                        background: 'var(--bg-card)', borderRadius: '12px', padding: '12px 14px',
                        border: '1px solid var(--border)', textAlign: 'center'
                    }}>
                        <div style={{ fontSize: '1rem', marginBottom: '4px' }}>{item.icon}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{item.label}</div>
                        <div style={{ fontSize: '0.9rem', fontWeight: 700, color: item.color }}>{item.rate}</div>
                    </div>
                ))}
            </div>

            {/* 🔴 급여월이 요율표에 없는 해일 때 — 조용히 옛 요율로 계산되는 것을 막는 경고 */}
            {ratesStale && (
                <div style={{
                    padding: '10px 14px', borderRadius: '10px', marginBottom: '1.5rem',
                    background: 'var(--danger-soft)', color: 'var(--danger)',
                    border: '1px solid var(--danger-soft)', fontSize: '0.8rem', fontWeight: 600, lineHeight: 1.6
                }}>
                    ⚠️ {year}년 보험요율이 아직 등록되지 않아 <strong>{rates.label}</strong> 요율로 계산하고 있습니다.
                    공단 고시를 확인해 요율을 갱신하기 전까지 이 달 급여는 참고용으로만 쓰세요.
                </div>
            )}

            {/* 인건비 시각화 — 부서별 도넛(선택월) + 월별 추이 */}
            {(() => {
                const monthRecords = (payrollRecords || []).filter(r => r.year_month === yearMonth);
                const byDept = {};
                monthRecords.forEach(r => {
                    const emp = employees.find(e => e.id === r.employee_id);
                    const d = emp?.department || '미지정';
                    byDept[d] = (byDept[d] || 0) + (parseFloat(r.net_pay || 0) || 0);
                });
                const byMonth = {};
                (payrollRecords || []).forEach(r => {
                    if (!r.year_month) return;
                    byMonth[r.year_month] = (byMonth[r.year_month] || 0) + (parseFloat(r.net_pay || 0) || 0);
                });
                const months = Object.keys(byMonth).sort().slice(-6);
                if (monthRecords.length === 0 && months.length === 0) return null;
                const palette = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];
                const deptEntries = Object.entries(byDept).sort((a, b) => b[1] - a[1]);
                const monthTotal = monthRecords.reduce((s, r) => s + (parseFloat(r.net_pay || 0) || 0), 0);
                return (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(300px, 100%), 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
                        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 14, padding: '16px 18px' }}>
                            <div style={{ fontSize: '0.85rem', fontWeight: 800, marginBottom: 12 }}>부서별 실수령액 ({yearMonth})</div>
                            {deptEntries.length > 0 ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                                    <DonutKpi size={112}
                                        segments={deptEntries.map(([, v], i) => ({ value: v, color: palette[i % palette.length] }))}
                                        centerValue={`${Math.round(monthTotal / 10000).toLocaleString()}만`} centerLabel="합계" />
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: '0.82rem' }}>
                                        {deptEntries.map(([d, v], i) => (
                                            <span key={d} style={{ color: 'var(--text-muted)' }}>
                                                <i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 3, background: palette[i % palette.length], marginRight: 5 }} />
                                                {d} <b style={{ color: 'var(--text-main)' }}>₩{Math.round(v).toLocaleString()}</b>
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            ) : <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', padding: '1rem 0' }}>해당 월 급여 기록이 없습니다.</div>}
                        </div>
                        <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 14, padding: '16px 18px' }}>
                            <div style={{ fontSize: '0.85rem', fontWeight: 800, marginBottom: 12 }}>월별 인건비 추이</div>
                            {months.length > 0
                                ? <MiniBar unit="원" barColor="var(--primary)" items={months.map(m => ({ label: m.slice(2), value: Math.round(byMonth[m]) }))} />
                                : <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', padding: '1rem 0' }}>급여 기록이 없습니다.</div>}
                        </div>
                    </div>
                );
            })()}

            {/* 설정 영역 */}
            <div style={{
                background: 'var(--bg-card)', borderRadius: '14px', padding: '18px 20px',
                border: '1px solid var(--border)', marginBottom: '1rem'
            }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: '14px' }}>
                    {/* 직원 선택 */}
                    <div>
                        <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px', display: 'block' }}>
                            👤 직원 선택
                        </label>
                        <select value={selectedEmpId} onChange={(e) => handleEmpSelect(e.target.value)}
                            style={{
                                width: '100%', padding: '10px 12px', borderRadius: '8px',
                                border: '1px solid var(--border)', background: 'var(--bg-card)',
                                color: 'var(--text-main)', fontSize: '0.85rem'
                            }}>
                            <option value="">-- 직원을 선택하세요 --</option>
                            {activeEmployees.map(emp => (
                                <option key={emp.id} value={emp.id}>
                                    {emp.name} ({emp.department} / {emp.position})
                                </option>
                            ))}
                        </select>
                    </div>

                    {/* 급여 월 */}
                    <div>
                        <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px', display: 'block' }}>
                            📅 급여 월
                        </label>
                        <input type="month" value={yearMonth} onChange={(e) => setYearMonth(e.target.value)}
                            style={{
                                width: '100%', padding: '10px 12px', borderRadius: '8px',
                                border: '1px solid var(--border)', background: 'var(--bg-card)',
                                color: 'var(--text-main)', fontSize: '0.85rem'
                            }} />
                    </div>

                    {/* 급여 유형 */}
                    <div>
                        <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: '6px', display: 'block' }}>
                            💰 급여 유형
                        </label>
                        <div style={{ display: 'flex', gap: '6px' }}>
                            {[
                                { key: 'monthly', label: '월급제', icon: <DollarSign size={14} /> },
                                { key: 'hourly', label: '시급제', icon: <Clock size={14} /> }
                            ].map(t => (
                                <button key={t.key} onClick={() => setPayType(t.key)}
                                    style={{
                                        flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                                        padding: '10px', borderRadius: '8px', cursor: 'pointer',
                                        fontWeight: 600, fontSize: '0.82rem', transition: 'all 0.2s',
                                        background: payType === t.key ? 'var(--primary)' : 'var(--bg-card)',
                                        color: payType === t.key ? 'var(--primary-text)' : 'var(--text-muted)',
                                        border: `1px solid ${payType === t.key ? 'var(--primary)' : 'var(--border)'}`
                                    }}>
                                    {t.icon} {t.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            </div>


            {/* ===== 이번 달 진행 현황 =====
                누구 급여가 아직인지 매번 기억할 수가 없어서 칩으로 펼쳐 놓았다.
                누르면 바로 그 직원으로 넘어간다. */}
            <div style={{
                background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '10px',
                padding: '12px 14px', marginBottom: '12px'
            }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-main)' }}>
                        🗓 {yearMonth} 진행 현황
                        <span style={{ fontWeight: 600, fontSize: '0.74rem', marginLeft: 8, color: remainCount > 0 ? 'var(--warning)' : 'var(--primary)' }}>
                            {monthProgress.length - remainCount} / {monthProgress.length}명 작성
                            {remainCount > 0 ? ` · 남은 ${remainCount}명` : ' · 전원 완료'}
                        </span>
                    </span>
                    {remainCount > 0 && (
                        <button type="button" onClick={previewBatch}
                            title="남은 직원을 직전 급여의 고정값 + 이 달 근태로 한번에 계산합니다 (바로 저장하지 않고 먼저 보여 줍니다)"
                            style={{
                                padding: '7px 13px', borderRadius: '8px', border: '1px solid var(--primary)',
                                background: 'var(--primary)', color: 'var(--primary-text)',
                                fontWeight: 700, fontSize: '0.76rem', cursor: 'pointer', whiteSpace: 'nowrap'
                            }}>
                            ⚡ 남은 {remainCount}명 한번에 만들기
                        </button>
                    )}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                    {monthProgress.map(({ emp, saved }) => (
                        <button key={emp.id} type="button" onClick={() => handleEmpSelect(emp.id)}
                            title={saved ? '작성 완료 — 눌러서 열기' : '아직 작성 전 — 눌러서 작성'}
                            style={{
                                padding: '4px 10px', borderRadius: 999, cursor: 'pointer',
                                fontSize: '0.74rem', fontWeight: 700, whiteSpace: 'nowrap',
                                border: `1px solid ${emp.id === selectedEmpId ? 'var(--primary)' : saved ? 'var(--border)' : 'var(--accent-deep)'}`,
                                background: emp.id === selectedEmpId ? 'var(--primary-soft)' : 'var(--bg-card)',
                                color: saved ? 'var(--text-muted)' : 'var(--warning)'
                            }}>
                            {saved ? '✅' : '⬜'} {emp.name}
                        </button>
                    ))}
                </div>
            </div>

            {/* 급여 입력 — 폰에서는 한 칸으로 내려온다(payroll-2col).
                2칸을 유지하면 칸이 115px 로 눌려 '기본급 직접' 같은 버튼이
                세 줄로 쪼개진다. */}
            <div className="payroll-2col" style={{
                display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '1rem', marginBottom: '1.5rem'
            }}>
                {/* 지급 항목 */}
                <div style={{
                    background: 'var(--bg-card)', borderRadius: '14px', padding: '18px 20px',
                    border: '1px solid var(--border)'
                }}>
                    <div style={{ fontSize: '0.9rem', fontWeight: 700, marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--success)' }}>
                        💵 지급 항목
                    </div>

                    {payType === 'monthly' ? (
                        <div style={{ marginBottom: '10px' }}>
                            {/* 입력 방식 토글: 직접입력 / 총액 역산 / 기본급 고정+상여 */}
                            <div style={{ display: 'flex', gap: '6px', marginBottom: '10px' }}>
                                {[
                                    { key: 'manual', label: '기본급 직접' },
                                    { key: 'reverse', label: '💡 총액 역산' },
                                    { key: 'bonusFlex', label: '🔧 기본급+상여' }
                                ].map(t => (
                                    <button key={t.key} type="button" onClick={() => setMonthlyMode(t.key)}
                                        style={{
                                            flex: 1, padding: '8px 4px', borderRadius: '8px', cursor: 'pointer',
                                            fontWeight: 700, fontSize: '0.73rem',
                                            background: monthlyMode === t.key ? 'var(--primary)' : 'var(--bg-card)',
                                            color: monthlyMode === t.key ? 'var(--primary-text)' : 'var(--text-muted)',
                                            border: `1px solid ${monthlyMode === t.key ? 'var(--primary)' : 'var(--border)'}`
                                        }}>
                                        {t.label}
                                    </button>
                                ))}
                            </div>

                            {monthlyMode === 'manual' && (
                                <div className="form-group">
                                    <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>기본급 (월)</label>
                                    <input type="number" placeholder="0" value={payData.baseSalary}
                                        onChange={(e) => setPayData({ ...payData, baseSalary: e.target.value })}
                                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.85rem' }} />
                                </div>
                            )}

                            {/* 🔧 기본급 고정 + 나머지 상여 (인건비 유연성) */}
                            {monthlyMode === 'bonusFlex' && (
                                <div style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger-soft)', borderRadius: '10px', padding: '12px' }}>
                                    <div style={{ fontSize: '0.72rem', color: 'var(--danger)', lineHeight: 1.5, marginBottom: '10px' }}>
                                        <strong>기본급은 직접 고정</strong>하고, 월급 총액에서 기본급·약정연장·비과세를 뺀 <strong>나머지를 상여(변동)</strong>로 배정합니다.
                                        상여는 경영성과에 따라 조정 가능해 인건비 유연성을 확보합니다.
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' }}>
                                        <div>
                                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>기본급 (고정)</label>
                                            <input type="number" placeholder="예: 2200000" value={payData.baseSalary}
                                                onChange={(e) => setPayData({ ...payData, baseSalary: e.target.value })}
                                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--accent-deep)', background: 'white', color: 'var(--text-main)', fontSize: '0.85rem', fontWeight: 700 }} />
                                        </div>
                                        <div>
                                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>월급 총액 (목표)</label>
                                            <input type="number" placeholder="예: 4400000" value={payData.targetTotal}
                                                onChange={(e) => setPayData({ ...payData, targetTotal: e.target.value })}
                                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--accent-deep)', background: 'white', color: 'var(--text-main)', fontSize: '0.85rem', fontWeight: 700 }} />
                                        </div>
                                    </div>
                                    {/* 1일 근무시간 → 월 약정연장 자동환산 */}
                                    {dailyOtRow('var(--accent-deep)')}

                                    {/* 입력이 덜 됐을 때 안내 */}
                                    {!bonusCalc && (
                                        <div style={{ marginTop: '10px', padding: '8px 10px', background: 'var(--warning-soft)', border: '1px solid var(--danger-soft)', borderRadius: '8px', fontSize: '0.7rem', color: 'var(--warning)', lineHeight: 1.5 }}>
                                            {!(parseFloat(payData.baseSalary) > 0)
                                                ? '👉 기본급을 입력하세요.'
                                                : !(parseFloat(payData.targetTotal) > 0)
                                                    ? '👉 월급 총액(목표)도 입력하면 상여 잔액이 자동 계산됩니다. (상여 = 총액 − 기본급 − 약정연장 − 비과세)'
                                                    : '👉 입력값을 확인하세요.'}
                                            {' '}약정 연장시간은 아래 <strong>연장근로(시간)</strong> 칸에 입력합니다.
                                        </div>
                                    )}

                                    {bonusCalc && (
                                        <div style={{ marginTop: '10px', background: 'white', borderRadius: '8px', padding: '10px 12px', fontSize: '0.74rem', color: 'var(--text-main)' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: 'var(--danger)', borderBottom: '1px solid var(--border)', paddingBottom: '4px', marginBottom: '5px' }}>
                                                <span>통상시급</span>
                                                <span>{fmt(bonusCalc.hourly)}원 <span style={{ fontWeight: 500, color: 'var(--text-subtle)' }}>(기본급÷{bonusCalc.monthlyContractHours}h)</span></span>
                                            </div>
                                            {[
                                                { label: `기본급 (고정)`, value: bonusCalc.base },
                                                { label: `약정 연장수당 (${bonusCalc.ot || 0}h ×1.5)`, value: bonusCalc.overtimePay },
                                                { label: '식대 (비과세)', value: bonusCalc.meal },
                                                { label: '교통비 (비과세)', value: bonusCalc.transport },
                                                { label: '직접 만든 지급항목', value: bonusCalc.custom }
                                            ].filter(r => r.value > 0).map(r => (
                                                <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                                                    <span style={{ color: 'var(--text-muted)' }}>{r.label}</span>
                                                    <span style={{ fontWeight: 600 }}>{fmt(r.value)}원</span>
                                                </div>
                                            ))}
                                            <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--border)', marginTop: '4px', paddingTop: '4px', fontWeight: 700 }}>
                                                <span>→ 상여(잔액)</span>
                                                <span style={{ color: bonusCalc.negativeBonus ? 'var(--accent-deep)' : 'var(--accent-deep)' }}>{fmt(bonusCalc.bonus)}원</span>
                                            </div>

                                            {bonusCalc.negativeBonus && (
                                                <div style={{ marginTop: '6px', padding: '6px 8px', background: 'var(--danger-soft)', border: '1px solid var(--danger-soft)', borderRadius: '6px', color: 'var(--danger)', fontWeight: 600, fontSize: '0.68rem' }}>
                                                    ⚠️ 기본급+연장수당이 목표 총액을 초과합니다. 기본급을 낮추거나 총액을 높이세요.
                                                </div>
                                            )}
                                            {bonusCalc.belowMinWage && (
                                                <div style={{ marginTop: '6px', padding: '6px 8px', background: 'var(--danger-soft)', border: '1px solid var(--danger-soft)', borderRadius: '6px', color: 'var(--danger)', fontWeight: 600, fontSize: '0.68rem' }}>
                                                    ⚠️ 기본급 환산 통상시급이 {year}년 최저임금({minWage.toLocaleString()}원) 미만입니다. 상여는 최저임금 보전에 한계가 있으니 기본급을 높이세요.
                                                </div>
                                            )}

                                            <button type="button" onClick={applyBonus} disabled={bonusCalc.negativeBonus}
                                                style={{ width: '100%', marginTop: '8px', padding: '8px', borderRadius: '7px', border: 'none', cursor: bonusCalc.negativeBonus ? 'not-allowed' : 'pointer', background: bonusCalc.negativeBonus ? 'var(--border-strong)' : 'var(--accent-deep)', color: 'var(--text-muted)', fontWeight: 700, fontSize: '0.76rem' }}>
                                                ↓ 상여금 {fmt(Math.max(0, bonusCalc.bonus))}원 자동 입력
                                            </button>
                                            <div style={{ marginTop: '8px', padding: '6px 8px', background: 'var(--warning-soft)', border: '1px solid var(--danger-soft)', borderRadius: '6px', color: 'var(--warning)', fontSize: '0.66rem', lineHeight: 1.5 }}>
                                                ⚖️ 상여를 줄이거나 늘리려면 근로계약서·취업규칙에 상여가 <strong>“경영성과·회사사정에 따른 변동 상여”</strong>로 규정돼야 합니다. 매월 정기·고정 지급 시 통상임금에 포함되어 조정이 어려워집니다.
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {monthlyMode === 'reverse' && (
                                <div style={{ background: 'var(--primary-soft)', border: '1px solid var(--primary-soft)', borderRadius: '10px', padding: '12px' }}>
                                    <div style={{ fontSize: '0.72rem', color: 'var(--primary)', lineHeight: 1.5, marginBottom: '10px' }}>
                                        월급 총액과 <strong>주간 소정근로 + 약정 연장시간</strong>(매월 고정)을 기준으로 통상시급을 역산해
                                        기본급·연장수당으로 자동 분해합니다. <strong>주말 특근비·야간수당은 역산에 포함하지 않고</strong> 실제 근무한 만큼 별도로 가산됩니다.
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' }}>
                                        <div>
                                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>월급 총액 (목표)</label>
                                            <input type="number" placeholder="예: 4400000" value={payData.targetTotal}
                                                onChange={(e) => setPayData({ ...payData, targetTotal: e.target.value })}
                                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--primary-soft)', background: 'white', color: 'var(--text-main)', fontSize: '0.85rem', fontWeight: 700 }} />
                                        </div>
                                        <div>
                                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>주간 소정근로 (h)</label>
                                            <input type="number" placeholder="40" value={payData.weeklyHours}
                                                onChange={(e) => setPayData({ ...payData, weeklyHours: e.target.value })}
                                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--primary-soft)', background: 'white', color: 'var(--text-main)', fontSize: '0.85rem' }} />
                                        </div>
                                    </div>
                                    {/* 1일 근무시간 → 월 약정연장 자동환산 */}
                                    {dailyOtRow('var(--primary-soft)')}

                                    {/* 역산 결과 미리보기 */}
                                    {reverseCalc && (
                                        <div style={{ marginTop: '10px', background: 'white', borderRadius: '8px', padding: '10px 12px', fontSize: '0.74rem', color: 'var(--text-main)' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: 'var(--primary)', borderBottom: '1px solid var(--border)', paddingBottom: '4px', marginBottom: '5px' }}>
                                                <span>통상시급</span>
                                                <span>{fmt(reverseCalc.hourly)}원 <span style={{ fontWeight: 500, color: 'var(--text-subtle)' }}>(÷{reverseCalc.monthlyContractHours}h)</span></span>
                                            </div>
                                            {[
                                                { label: `기본급 (${reverseCalc.monthlyContractHours}h)`, value: reverseCalc.baseSalary },
                                                { label: `약정 연장수당 (${reverseCalc.ot || 0}h ×1.5)`, value: reverseCalc.overtimePay },
                                                { label: '식대 (비과세)', value: reverseCalc.meal },
                                                { label: '교통비 (비과세)', value: reverseCalc.transport },
                                                { label: '직접 만든 지급항목', value: reverseCalc.custom }
                                            ].filter(r => r.value > 0).map(r => (
                                                <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                                                    <span style={{ color: 'var(--text-muted)' }}>{r.label}</span>
                                                    <span style={{ fontWeight: 600 }}>{fmt(r.value)}원</span>
                                                </div>
                                            ))}
                                            <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--border)', marginTop: '4px', paddingTop: '4px', fontWeight: 700 }}>
                                                <span>합계</span>
                                                <span style={{ color: reverseCalc.sum === reverseCalc.target ? 'var(--primary)' : 'var(--accent-deep)' }}>
                                                    {fmt(reverseCalc.sum)}원 / 목표 {fmt(reverseCalc.target)}원
                                                </span>
                                            </div>

                                            {reverseCalc.belowMinWage && (
                                                <div style={{ marginTop: '6px', padding: '6px 8px', background: 'var(--danger-soft)', border: '1px solid var(--danger-soft)', borderRadius: '6px', color: 'var(--danger)', fontWeight: 600, fontSize: '0.68rem' }}>
                                                    ⚠️ 통상시급이 {year}년 최저임금({minWage.toLocaleString()}원) 미만입니다.
                                                </div>
                                            )}
                                            {reverseCalc.otOverLimit && (
                                                <div style={{ marginTop: '6px', padding: '6px 8px', background: 'var(--warning-soft)', border: '1px solid var(--accent-deep)', borderRadius: '6px', color: 'var(--warning)', fontWeight: 600, fontSize: '0.68rem' }}>
                                                    ⚠️ 연장근로 약 주 {reverseCalc.weeklyOt.toFixed(1)}h — 법정 한도(주 12h)를 초과합니다.
                                                </div>
                                            )}

                                            <button type="button" onClick={applyReverse}
                                                style={{ width: '100%', marginTop: '8px', padding: '8px', borderRadius: '7px', border: 'none', cursor: 'pointer', background: 'var(--primary)', color: 'var(--primary-text)', fontWeight: 700, fontSize: '0.76rem' }}>
                                                ↓ 급여 항목에 기본급 {fmt(reverseCalc.baseSalary)}원 자동 입력
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    ) : (
                        <>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px', marginBottom: '10px' }}>
                                <div>
                                    <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>시급</label>
                                    <input type="number" placeholder="0" value={payData.hourlyWage}
                                        onChange={(e) => setPayData({ ...payData, hourlyWage: e.target.value })}
                                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.85rem' }} />
                                </div>
                                <div>
                                    <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>주간 소정근로 (h)</label>
                                    <input type="number" placeholder="40" value={payData.weeklyHours}
                                        onChange={(e) => setPayData({ ...payData, weeklyHours: e.target.value })}
                                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.85rem' }} />
                                </div>
                                <div>
                                    <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>주간 소정근로일수</label>
                                    <input type="number" placeholder="5" min="1" max="7" value={payData.scheduledDays}
                                        onChange={(e) => setPayData({ ...payData, scheduledDays: e.target.value })}
                                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.85rem' }} />
                                </div>
                            </div>

                            {/* ===== 달력으로 근무시간 입력 =====
                                전에는 '1주상~5주상' 다섯 칸에 시간과 출근일수를 위아래로 쌓아 넣었는데,
                                어느 날이 어땠는지 볼 수가 없어 고치기도 맞추기도 어려웠다.
                                이제 날짜를 그대로 보고 넣는다. 주별 합계·주휴 판정은 아래 줄에 자동으로 뜬다. */}
                            <div style={{
                                background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '10px',
                                padding: '12px', marginBottom: '10px'
                            }}>
                                <div className="cal-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
                                    <label style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-main)' }}>
                                        📅 {month}월 근무 달력
                                    </label>
                                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                                        이 달 유급 ∑ {Math.round(calendarWeeks.reduce((s, w) => s + w.monthHours, 0) * 10) / 10}h
                                        {' · '}{calendarWeeks.reduce((s, w) => s + w.monthDays, 0)}일
                                    </span>
                                </div>

                                {/* 한꺼번에 채우기 / 근태기록 주고받기 */}
                                <div className="cal-tools" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '5px', marginBottom: '8px' }}>
                                    <button type="button" onClick={() => fillWeekdays(8)}
                                        style={{ padding: '7px 4px', borderRadius: '7px', border: '1px solid var(--primary)', background: 'var(--primary-soft)', color: 'var(--primary)', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                                        평일 8h 채우기
                                    </button>
                                    {/* 🔴 예전에는 직원 미선택이면 disabled 라 눌러도 아무 일도 안 났고,
                                        색도 거의 그대로여서 "왜 안 되지?" 하게 됐다. 이제 눌리고, 이유를 말해 준다. */}
                                    <button type="button" onClick={loadCalendarFromAttendance}
                                        title={selectedEmpId ? '이 달 근태기록을 달력으로 불러옵니다' : '직원을 먼저 선택하세요'}
                                        style={{ padding: '7px 4px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-muted)', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer', opacity: selectedEmpId ? 1 : 0.5 }}>
                                        📥 근태에서 가져오기
                                    </button>
                                    <button type="button" onClick={saveCalendarToAttendance}
                                        disabled={isSyncingAtt}
                                        title={!selectedEmpId ? '직원을 먼저 선택하세요' : !calendarHasInput ? '달력에 근무시간을 먼저 넣으세요' : '달력 내용을 근태기록에 저장합니다'}
                                        style={{ padding: '7px 4px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-muted)', fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer', opacity: (selectedEmpId && calendarHasInput) ? 1 : 0.5 }}>
                                        {isSyncingAtt ? '저장 중…' : '📤 근태에 저장'}
                                    </button>
                                    <button type="button" onClick={clearCalendar}
                                        disabled={!calendarHasInput}
                                        style={{ padding: '7px 4px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--danger)', fontWeight: 700, fontSize: '0.72rem', cursor: calendarHasInput ? 'pointer' : 'not-allowed' }}>
                                        달력 비우기
                                    </button>
                                </div>

                                {/* 요일 머리 */}
                                <div className="cal-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: '3px', marginBottom: '3px' }}>
                                    {/* 🔴 월요일부터다. getMonthWeeks() 가 주휴(월~일) 기준으로 주를 만들기 때문.
                                        예전에 여기만 '일'부터여서 1/1(금)이 '목' 칸에 보이는 등 한 칸씩 밀려 있었다. */}
                                    {['월', '화', '수', '목', '금', '토', '일'].map((d, i) => (
                                        <div key={d} style={{
                                            textAlign: 'center', fontSize: '0.64rem', fontWeight: 700, padding: '2px 0',
                                            color: i === 6 ? 'var(--danger)' : i === 5 ? 'var(--primary)' : 'var(--text-muted)'
                                        }}>{d}</div>
                                    ))}
                                </div>

                                {/* 주 단위로 한 줄씩 — 줄 끝에 그 주의 합계와 주휴 판정을 붙인다 */}
                                {calendarWeeks.map((w, wi) => {
                                    const scheduled = parseInt(payData.scheduledDays) || 5;
                                    const hoursOk = w.fullHours >= 15;
                                    const daysOk = w.fullDays >= scheduled;
                                    const holidayHere = !!w.sundayInMonth;
                                    const qualifies = hoursOk && daysOk && holidayHere;
                                    const touched = w.fullHours > 0 || w.fullDays > 0;
                                    const dailyScheduled = Math.min(parseFloat(payData.weeklyHours) || 40, 40) / 5;
                                    const weekPay = qualifies ? Math.round(dailyScheduled * (parseFloat(payData.hourlyWage) || 0)) : 0;
                                    return (
                                        <div key={wi} style={{ marginBottom: '5px' }}>
                                            <div className="cal-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: '3px' }}>
                                                {w.cells.map(c => {
                                                    const dimmed = !c.inMonth;
                                                    const hasVal = c.st || (c.h !== '' && c.h != null);
                                                    // 상태가 '결근'이면 붉게, 유급휴가면 살구, 일한 날은 남색 테두리
                                                    const edge = !hasVal ? 'var(--border)'
                                                        : c.st === '결근' ? 'var(--danger)'
                                                            : PAID_LEAVE_HOURS[c.st] ? 'var(--accent-deep)'
                                                                : 'var(--primary)';
                                                    return (
                                                        <div key={c.ds} className="cal-cell" style={{
                                                            border: `1.5px solid ${edge}`, borderRadius: '6px',
                                                            padding: '2px', opacity: dimmed ? 0.45 : 1,
                                                            background: dimmed ? 'var(--bg-subtle)' : 'var(--bg-card)'
                                                        }}>
                                                            {/* 날짜를 누르면 상태가 돌아간다 */}
                                                            <button type="button"
                                                                onClick={() => !dimmed && cycleDayStatus(c.ds)}
                                                                disabled={dimmed}
                                                                title={dimmed ? '이 달이 아닌 날 (근태기록에서 읽음)' : '눌러서 상태 바꾸기: 출근→연차→반차→공휴일→결근'}
                                                                style={{
                                                                    width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                                                    border: 'none', background: 'transparent', padding: '0 1px', cursor: dimmed ? 'default' : 'pointer',
                                                                    fontSize: '0.6rem', lineHeight: 1.4
                                                                }}>
                                                                <span style={{
                                                                    fontWeight: 700,
                                                                    color: c.dow === 0 ? 'var(--danger)' : c.dow === 6 ? 'var(--primary)' : 'var(--text-muted)'
                                                                }}>{c.day}</span>
                                                                <span style={{
                                                                    fontWeight: 700,
                                                                    color: c.st === '결근' ? 'var(--danger)' : PAID_LEAVE_HOURS[c.st] ? 'var(--accent-deep)' : 'var(--primary)'
                                                                }}>{statusShort(c.st)}</span>
                                                            </button>
                                                            <input
                                                                type="number" step="0.5" min="0" max="24"
                                                                inputMode="decimal"
                                                                placeholder="-"
                                                                value={c.h}
                                                                readOnly={dimmed}
                                                                onChange={(e) => setDay(c.ds, { h: e.target.value })}
                                                                title={PAID_LEAVE_HOURS[c.st] ? `실근무 ${c.h || 0}h + ${c.st} 유급 ${PAID_LEAVE_HOURS[c.st]}h = 유급 ${c.paid}h` : '실제 일한 시간'}
                                                                style={{
                                                                    width: '100%', padding: '2px 1px', borderRadius: '4px',
                                                                    border: 'none', background: 'transparent', color: 'var(--text-main)',
                                                                    fontSize: '0.74rem', fontWeight: 700, textAlign: 'center'
                                                                }}
                                                            />
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            {/* 그 주의 판정 */}
                                            <div className="cal-wsum" style={{
                                                display: 'flex', justifyContent: 'space-between', gap: '6px',
                                                fontSize: '0.63rem', padding: '2px 3px',
                                                color: !touched ? 'var(--text-subtle)' : qualifies ? 'var(--primary)' : 'var(--accent-deep)',
                                                fontWeight: 600
                                            }}>
                                                <span style={{ whiteSpace: 'nowrap' }}>
                                                    {w.label} · 유급 {w.fullHours}h · {w.fullDays}일
                                                    {w.monthHours !== w.fullHours && ` (이 달 ${w.monthHours}h)`}
                                                </span>
                                                <span style={{ whiteSpace: 'nowrap' }}>
                                                    {!touched ? '—'
                                                        : !holidayHere ? '주휴일 타월귀속'
                                                            : !hoursOk ? '15h미만'
                                                                : !daysOk ? `${w.fullDays}/${scheduled}일 미개근`
                                                                    : `✅ 주휴 ${weekPay.toLocaleString()}원`}
                                                </span>
                                            </div>
                                        </div>
                                    );
                                })}

                                <div style={{ fontSize: '0.63rem', color: 'var(--text-muted)', lineHeight: 1.6, marginTop: '4px', paddingTop: '6px', borderTop: '1px solid var(--border)' }}>
                                    <div>· 칸에 적는 숫자는 <strong>실제 일한 시간</strong>입니다. 날짜를 누르면 상태가 바뀌고(출 연 반 휴 결), 연차·공휴일 유급분은 자동으로 더해집니다.</div>
                                    <div>· 흐린 칸은 이 달이 아닌 날입니다. 주휴는 1주(월~일) 단위로 따지기 때문에 보여만 주고, <strong>근태기록</strong>에서 읽어 판정에만 씁니다.</div>
                                    <div>· 주 15h 이상 + {payData.scheduledDays || 5}일 개근이면 주휴수당이 붙고, 주휴일(일요일)이 속한 달에 지급됩니다.</div>
                                </div>
                            </div>

                            {/* 또는 월 총시간 직접입력 */}
                            {!payData.weeklyWorkedHours.some(h => parseFloat(h) > 0) && (
                                <div style={{ marginBottom: '10px' }}>
                                    <label style={{ fontSize: '0.78rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                                        또는 월 총 근무시간 직접입력
                                    </label>
                                    <input type="number" placeholder="예: 174 (주휴 미포함) 또는 209 (주휴 포함)" value={payData.workedHours}
                                        onChange={(e) => setPayData({ ...payData, workedHours: e.target.value })}
                                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.85rem' }} />
                                </div>
                            )}
                        </>
                    )}

                    {/* 최저임금 경고 */}
                    {minWageWarning && (
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: '8px',
                            padding: '10px 14px', borderRadius: '10px', marginBottom: '10px',
                            background: 'var(--danger-soft)', color: 'var(--danger)', fontSize: '0.78rem',
                            border: '1px solid var(--danger-soft)', fontWeight: 600
                        }}>
                            ⚠️ {minWageWarning}
                        </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px', marginBottom: '10px' }}>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>
                                {payType === 'monthly' && monthlyMode !== 'manual' ? '약정 연장근로 (시간/월·고정)' : '연장근로 (시간)'}
                            </label>
                            <input type="number" placeholder="0" value={payData.overtimeHours}
                                onChange={(e) => setPayData({ ...payData, overtimeHours: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: `1px solid ${payType === 'monthly' && monthlyMode !== 'manual' ? 'var(--primary-soft)' : 'var(--border)'}`, background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>야간근로 (시간)</label>
                            <input type="number" placeholder="0" value={payData.nightHours}
                                onChange={(e) => setPayData({ ...payData, nightHours: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>주말특근·휴일근로 (시간)</label>
                            <input type="number" placeholder="0" value={payData.holidayHours}
                                onChange={(e) => setPayData({ ...payData, holidayHours: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                            {calculation.holidayPay > 0 && (
                                <div style={{ fontSize: '0.62rem', color: 'var(--success)', marginTop: '3px', fontWeight: 600 }}>
                                    특근비 +{fmt(calculation.holidayPay)}원 (통상시급×1.5, 별도 가산)
                                </div>
                            )}
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px', marginBottom: '10px' }}>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>상여금</label>
                            <input type="number" placeholder="0" value={payData.bonus}
                                onChange={(e) => setPayData({ ...payData, bonus: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>미사용 연차 (일수)</label>
                            <input type="number" placeholder="0" min="0" value={payData.annualLeaveDays}
                                disabled={!!payData.leavePromotion}
                                onChange={(e) => setPayData({ ...payData, annualLeaveDays: e.target.value, annualLeavePay: '' })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: payData.leavePromotion ? 'var(--bg-subtle)' : 'var(--bg-card)', color: payData.leavePromotion ? 'var(--text-subtle)' : 'var(--text-main)', fontSize: '0.82rem' }} />
                            {/* 근속연수 기준 발생/미사용 연차 안내 + 자동입력 */}
                            {serviceInfo && (
                                <div style={{
                                    fontSize: '0.65rem', marginTop: '4px', padding: '5px 7px', borderRadius: '6px',
                                    background: 'var(--primary-soft)', border: '1px solid var(--primary-soft)', color: 'var(--primary)', lineHeight: 1.5
                                }}>
                                    <div style={{ fontWeight: 700 }}>
                                        🗓️ 근속 {serviceInfo.years}년 {serviceInfo.months}개월
                                        <span style={{ fontWeight: 500, color: 'var(--success)' }}>
                                            {' '}· 발생연차 {serviceInfo.grantedLeave}일 · 사용 {parseInt(selectedEmp?.used_leave) || 0}일
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '2px' }}>
                                        <span>→ 미사용 <strong style={{ color: 'var(--danger)' }}>{remainingLeave}일</strong></span>
                                        {!payData.leavePromotion && remainingLeave > 0 && String(remainingLeave) !== String(payData.annualLeaveDays) && (
                                            <button type="button"
                                                onClick={() => setPayData({ ...payData, annualLeaveDays: String(remainingLeave), annualLeavePay: '' })}
                                                style={{ padding: '2px 8px', borderRadius: '5px', border: '1px solid var(--primary)', background: 'var(--primary)', color: 'var(--primary-text)', fontSize: '0.62rem', fontWeight: 700, cursor: 'pointer' }}>
                                                {remainingLeave}일 자동입력
                                            </button>
                                        )}
                                    </div>
                                    {/* 연차사용촉진 시행 시 미사용 연차수당 지급 의무 면제 (근로기준법 제61조) */}
                                    <label style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '6px', paddingTop: '5px', borderTop: '1px dashed var(--primary-soft)', cursor: 'pointer' }}>
                                        <input type="checkbox" checked={!!payData.leavePromotion}
                                            onChange={(e) => setPayData({ ...payData, leavePromotion: e.target.checked, annualLeaveDays: e.target.checked ? '0' : '', annualLeavePay: '' })} />
                                        <span style={{ fontWeight: 700 }}>연차사용촉진 시행 (수당 미지급)</span>
                                    </label>
                                    {payData.leavePromotion && (
                                        <div style={{ marginTop: '4px', color: 'var(--success)', fontWeight: 600 }}>
                                            ✅ 사용촉진(제61조) 시행 → 미사용 연차수당 지급 의무 면제. 연차수당 0 처리.
                                        </div>
                                    )}
                                </div>
                            )}
                            {calculation.dailyWage > 0 && (
                                <div style={{ fontSize: '0.65rem', color: 'var(--success)', marginTop: '3px', fontWeight: 600 }}>
                                    1일급: {fmt(calculation.dailyWage)}원
                                    {payData.annualLeaveDays > 0 && ` × ${payData.annualLeaveDays}일 = ${fmt(calculation.annualLeavePay)}원`}
                                </div>
                            )}
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>성과금</label>
                            <input type="number" placeholder="0" value={payData.performanceBonus}
                                onChange={(e) => setPayData({ ...payData, performanceBonus: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>명절수당</label>
                            <input type="number" placeholder="0" value={payData.holidayBonus}
                                onChange={(e) => setPayData({ ...payData, holidayBonus: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>식대 (비과세)</label>
                            <input type="number" placeholder="200000" value={payData.mealAllowance}
                                onChange={(e) => setPayData({ ...payData, mealAllowance: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>교통비 (비과세)</label>
                            <input type="number" placeholder="100000" value={payData.transportAllowance}
                                onChange={(e) => setPayData({ ...payData, transportAllowance: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px', marginTop: '10px' }}>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>부양가족 수</label>
                            <input type="number" min="1" placeholder="1" value={payData.dependents}
                                onChange={(e) => setPayData({ ...payData, dependents: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                        <div>
                            <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>20세 이하 자녀 수</label>
                            <input type="number" min="0" placeholder="0" value={payData.childDependents}
                                onChange={(e) => setPayData({ ...payData, childDependents: e.target.value })}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                        </div>
                    </div>

                    {/* 연말정산 (2월 급여 반영) */}
                    <div style={{ marginTop: '12px', padding: '10px 12px', background: month === 2 ? 'var(--primary-soft)' : 'var(--bg-card)', border: `1px solid ${month === 2 ? 'var(--primary-soft)' : 'var(--border)'}`, borderRadius: '10px' }}>
                        <label style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--info)', display: 'block', marginBottom: '6px' }}>
                            🧾 연말정산 정산세액 {month === 2 ? '(2월 — 해당월)' : '(보통 2월 급여 반영)'}
                        </label>
                        {/* minmax(0,..) — 그냥 fr 만 쓰면 칸이 내용 너비 밑으로 안 줄어서 폰에서 넘친다 */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)', gap: '8px' }}>
                            <div>
                                <select value={payData.yearEndType}
                                    onChange={(e) => setPayData({ ...payData, yearEndType: e.target.value })}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }}>
                                    <option value="refund">환급 (+, 돌려받음)</option>
                                    <option value="pay">추가납부 (−, 더 냄)</option>
                                </select>
                            </div>
                            <div>
                                <input type="number" placeholder="0" min="0" value={payData.yearEndTax}
                                    onChange={(e) => setPayData({ ...payData, yearEndTax: e.target.value })}
                                    style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.82rem' }} />
                            </div>
                        </div>
                        {calculation.yearEndAmount > 0 && (
                            <div style={{ fontSize: '0.66rem', marginTop: '5px', fontWeight: 600, color: payData.yearEndType === 'pay' ? 'var(--accent-deep)' : 'var(--primary)' }}>
                                {payData.yearEndType === 'pay'
                                    ? `추가납부 −${fmt(calculation.yearEndAmount)}원 → 실수령액 차감`
                                    : `환급 +${fmt(calculation.yearEndAmount)}원 → 실수령액 가산`}
                            </div>
                        )}
                    </div>

                    {/* ===== 직접 만드는 항목 =====
                        정해진 칸(기본급·상여·식대…)만으로는 직원·달마다 다른 항목을 담을 수 없어
                        이름부터 직접 붙여 쓰는 칸을 둔다. 지급은 과세/비과세를 골라야 하고,
                        공제는 법정 4대보험·세금 외의 것(기숙사비·가불금 등)을 넣는다. */}
                    <div style={{ marginTop: '12px', border: '1px dashed var(--border-strong)', borderRadius: '10px', padding: '12px' }}>
                        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-main)', marginBottom: '8px' }}>
                            ✏️ 직접 만드는 항목
                            <span style={{ fontWeight: 500, fontSize: '0.68rem', color: 'var(--text-muted)' }}> · 이름을 붙여 쓰는 칸입니다. 급여명세서·급여대장에 그대로 나옵니다</span>
                        </div>

                        {/* --- 지급 --- */}
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--success)', marginBottom: '5px' }}>＋ 지급</div>
                        {(payData.customPayItems || []).map((it, idx) => (
                            <div key={it.id} className="pay-custom-row pay-custom-row--pay" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1.2fr) minmax(0, 0.9fr) 30px', gap: '5px', marginBottom: '5px' }}>
                                <input type="text" placeholder="항목 이름 (예: 자격수당)" value={it.label}
                                    onChange={(e) => updateCustomItem('customPayItems', idx, { label: e.target.value })}
                                    style={{ width: '100%', padding: '7px 9px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.78rem' }} />
                                <input type="number" placeholder="금액" value={it.amount}
                                    onChange={(e) => updateCustomItem('customPayItems', idx, { amount: e.target.value })}
                                    style={{ width: '100%', padding: '7px 9px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.78rem', textAlign: 'right' }} />
                                <select value={it.nonTax ? 'non' : 'tax'}
                                    onChange={(e) => updateCustomItem('customPayItems', idx, { nonTax: e.target.value === 'non' })}
                                    style={{ width: '100%', padding: '7px 4px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.72rem' }}>
                                    <option value="tax">과세</option>
                                    <option value="non">비과세</option>
                                </select>
                                <button type="button" onClick={() => removeCustomItem('customPayItems', idx)}
                                    title="이 항목 지우기"
                                    style={{ padding: 0, borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--danger)', cursor: 'pointer', fontSize: '0.8rem' }}>×</button>
                            </div>
                        ))}
                        <button type="button" onClick={() => addCustomItem('customPayItems')}
                            style={{ width: '100%', padding: '7px', borderRadius: '7px', border: '1px dashed var(--primary)', background: 'var(--primary-soft)', color: 'var(--primary)', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer', marginBottom: '10px' }}>
                            + 지급 항목 추가
                        </button>

                        {/* 비과세로 잡은 항목이 있으면 — 임의 비과세는 탈세가 된다 */}
                        {(payData.customPayItems || []).some(it => it.nonTax && (it.label || '').trim() !== '') && (
                            <div style={{ padding: '7px 9px', borderRadius: '7px', background: 'var(--warning-soft)', border: '1px solid var(--accent-deep)', color: 'var(--warning)', fontSize: '0.68rem', lineHeight: 1.55, marginBottom: '10px' }}>
                                ⚠️ <strong>비과세는 소득세법 시행령 제12조에 적힌 항목만</strong> 됩니다 (식대 월 20만 · 자가운전보조금 월 20만 · 출산보육수당 월 20만 · 연구보조비 등).
                                여기 없는 수당을 비과세로 잡으면 4대보험료와 세금이 줄어드는 만큼 <strong>추후 추징 대상</strong>이 됩니다. 확실하지 않으면 과세로 두세요.
                            </div>
                        )}

                        {/* --- 공제 --- */}
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--danger)', marginBottom: '5px' }}>－ 공제 (4대보험·세금 외)</div>
                        {(payData.customDeductItems || []).map((it, idx) => (
                            <div key={it.id} className="pay-custom-row pay-custom-row--ded" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1.2fr) 30px', gap: '5px', marginBottom: '5px' }}>
                                <input type="text" placeholder="항목 이름 (예: 기숙사비)" value={it.label}
                                    onChange={(e) => updateCustomItem('customDeductItems', idx, { label: e.target.value })}
                                    style={{ width: '100%', padding: '7px 9px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.78rem' }} />
                                <input type="number" placeholder="금액" value={it.amount}
                                    onChange={(e) => updateCustomItem('customDeductItems', idx, { amount: e.target.value })}
                                    style={{ width: '100%', padding: '7px 9px', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--text-main)', fontSize: '0.78rem', textAlign: 'right' }} />
                                <button type="button" onClick={() => removeCustomItem('customDeductItems', idx)}
                                    title="이 항목 지우기"
                                    style={{ padding: 0, borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--danger)', cursor: 'pointer', fontSize: '0.8rem' }}>×</button>
                            </div>
                        ))}
                        <button type="button" onClick={() => addCustomItem('customDeductItems')}
                            style={{ width: '100%', padding: '7px', borderRadius: '7px', border: '1px dashed var(--danger)', background: 'var(--danger-soft)', color: 'var(--danger)', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer' }}>
                            + 공제 항목 추가
                        </button>

                        {calculation.customDeductTotal > 0 && (
                            <div style={{ marginTop: '8px', padding: '7px 9px', borderRadius: '7px', background: 'var(--warning-soft)', border: '1px solid var(--accent-deep)', color: 'var(--warning)', fontSize: '0.68rem', lineHeight: 1.55 }}>
                                ⚖️ 임금은 전액 지급이 원칙입니다 (근로기준법 제43조). 4대보험·세금이 아닌 공제는
                                <strong> 근로자 동의서나 단체협약이 있어야</strong> 합니다. 동의 없이 빼면 임금체불이 됩니다.
                            </div>
                        )}
                    </div>
                </div>

                {/* 계산 결과 */}
                <div style={{
                    background: 'var(--bg-card)', borderRadius: '14px', padding: '18px 20px',
                    border: '1px solid var(--border)', display: 'flex', flexDirection: 'column'
                }}>
                    <div style={{ fontSize: '0.9rem', fontWeight: 700, marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--success)' }}>
                        📊 급여 계산 결과
                    </div>

                    {/* 지급 합계 */}
                    <div style={{ marginBottom: '14px' }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--success)', fontWeight: 600, marginBottom: '6px' }}>[ 지급 합계 ]</div>
                        {[
                            {
                                label: payType === 'monthly' ? '기본급' : (() => {
                                    const weeklySum = payData.weeklyWorkedHours.reduce((s, h) => s + (parseFloat(h) || 0), 0);
                                    const displayHours = weeklySum > 0 ? weeklySum : (payData.workedHours || 0);
                                    return `기본급 (${fmt(calculation.effectiveHourly)}원 × ${displayHours}h)`;
                                })(), value: calculation.grossBase
                            },
                            { label: '연장근로수당 (×1.5)', value: calculation.overtimePay },
                            { label: '야간근로수당 (×0.5 가산)', value: calculation.nightPay },
                            { label: '휴일근로수당 (×1.5)', value: calculation.holidayPay },
                            {
                                label: (() => {
                                    if (calculation.weeklyBreakdown?.length > 0) {
                                        const eligible = calculation.weeklyBreakdown.filter(w => w.qualifies).length;
                                        return `주휴수당 (${eligible}/${calculation.weeklyBreakdown.length}주 해당)`;
                                    }
                                    if (calculation.is209Pattern) return `주휴수당 (${payData.workedHours}h에 주휴 포함)`;
                                    return `주휴수당 (주${payData.weeklyHours || 40}h)`;
                                })(), value: calculation.weeklyHolidayPay
                            },
                            { label: '상여금', value: calculation.bonus },
                            { label: `연차수당${calculation.annualLeaveDays > 0 ? ` (1일급 ${fmt(calculation.dailyWage)}원×${calculation.annualLeaveDays}일)` : ''}`, value: calculation.annualLeavePay },
                            { label: '명절수당', value: calculation.holidayBonus },
                            { label: '성과금', value: calculation.performanceBonus },
                            { label: '식대 (비과세)', value: calculation.nonTaxMeal },
                            { label: '교통비 (비과세)', value: calculation.nonTaxTransport },
                            // 직접 만든 지급 항목 (이름 그대로)
                            ...(calculation.customPay || []).map(it => ({
                                label: it.nonTax ? `${it.label} (비과세)` : it.label, value: it.amount
                            }))
                            // 이름이 겹칠 수 있으므로 key 는 label 이 아니라 순번으로 잡는다
                        ].filter(r => r.value > 0).map((row, ri) => (
                            <div key={`p${ri}-${row.label}`} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontSize: '0.8rem' }}>
                                <span style={{ color: 'var(--text-muted)' }}>{row.label}</span>
                                <span style={{ fontWeight: 600 }}>{fmt(row.value)}원</span>
                            </div>
                        ))}

                        {/* 주별 주휴수당 상세 */}
                        {calculation.weeklyBreakdown?.length > 0 && (
                            <div style={{
                                background: 'var(--success-soft)', border: '1px solid var(--primary-soft)', borderRadius: '8px',
                                padding: '8px 10px', marginTop: '6px', fontSize: '0.72rem'
                            }}>
                                <div style={{ fontWeight: 700, color: 'var(--success)', marginBottom: '4px' }}>📊 주별 주휴수당 상세</div>
                                {calculation.weeklyBreakdown.map(w => (
                                    <div key={w.week} style={{ display: 'flex', justifyContent: 'space-between', padding: '1px 0', color: w.qualifies ? 'var(--primary)' : 'var(--accent-deep)' }}>
                                        <span>{w.label || `${w.week}주차`}: {w.hours}h / {w.days || 0}일{w.label ? ' (전체주)' : ''} {w.qualifies ? '✅' : `❌(${w.reason})`}</span>
                                        <span style={{ fontWeight: 600 }}>{w.qualifies ? `${fmt(w.pay)}원` : '미지급'}</span>
                                    </div>
                                ))}
                                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--primary-soft)', paddingTop: '3px', marginTop: '3px', fontWeight: 700, color: 'var(--success)' }}>
                                    <span>주휴수당 합계</span>
                                    <span>{fmt(calculation.weeklyHolidayPay)}원</span>
                                </div>
                            </div>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: '0.85rem', borderTop: '1px solid var(--border)', marginTop: '4px', fontWeight: 700, color: 'var(--success)' }}>
                            <span>지급총액</span>
                            <span>{fmt(calculation.totalPay)}원</span>
                        </div>
                    </div>

                    {calculation.is209Pattern && (
                        <div style={{
                            background: 'var(--warning-soft)', border: '1px solid var(--accent-deep)', borderRadius: '8px',
                            padding: '0.6rem 0.8rem', marginBottom: '14px', fontSize: '0.78rem', color: 'var(--warning)'
                        }}>
                            ⚠️ <strong>근무시간 {payData.workedHours}h</strong>는 주휴시간이 포함된 시간입니다 (주{payData.weeklyHours || 40}h × 52주 ÷ 12개월).
                            주휴수당이 이중 계산되지 않도록 별도 주휴수당을 ₩0으로 처리했습니다.
                        </div>
                    )}

                    {/* 공제 합계 */}
                    <div style={{ marginBottom: '14px' }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--danger)', fontWeight: 600, marginBottom: '6px' }}>[ 공제 합계 ]</div>
                        {[
                            { label: `국민연금 (${(rates.nationalPension * 100).toFixed(2)}%)`, value: calculation.nationalPension },
                            { label: `건강보험 (${(rates.healthInsurance * 100).toFixed(3)}%)`, value: calculation.healthInsurance },
                            { label: `장기요양보험 (건보×${(rates.longTermCare * 100).toFixed(2)}%)`, value: calculation.longTermCare },
                            { label: `고용보험 (${(rates.employmentInsurance * 100).toFixed(1)}%)`, value: calculation.employmentInsurance },
                            { label: '소득세 (갑근세)', value: calculation.incomeTax },
                            { label: '지방소득세 (소득세×10%)', value: calculation.localIncomeTax },
                            // 직접 만든 공제 항목 (이름 그대로)
                            ...(calculation.customDeduct || []).map(it => ({ label: it.label, value: it.amount }))
                        ].map((row, ri) => (
                            <div key={`d${ri}-${row.label}`} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontSize: '0.8rem' }}>
                                <span style={{ color: 'var(--text-muted)' }}>{row.label}</span>
                                <span style={{ fontWeight: 600, color: 'var(--danger)' }}>-{fmt(row.value)}원</span>
                            </div>
                        ))}
                        {/* 연말정산 — 환급(+)/추가납부(−) */}
                        {calculation.yearEndAmount > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontSize: '0.8rem' }}>
                                <span style={{ color: 'var(--text-muted)' }}>
                                    연말정산 {calculation.yearEndType === 'pay' ? '추가납부' : '환급'}
                                </span>
                                <span style={{ fontWeight: 600, color: calculation.yearEndType === 'pay' ? 'var(--accent-deep)' : 'var(--primary)' }}>
                                    {calculation.yearEndType === 'pay' ? '-' : '+'}{fmt(calculation.yearEndAmount)}원
                                </span>
                            </div>
                        )}
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', fontSize: '0.85rem', borderTop: '1px solid var(--border)', marginTop: '4px', fontWeight: 700, color: 'var(--danger)' }}>
                            <span>공제총액</span>
                            <span>-{fmt(calculation.totalDeduction)}원</span>
                        </div>
                    </div>

                    {/* 실수령액 */}
                    <div style={{
                        background: 'linear-gradient(135deg, var(--primary-soft), var(--primary-soft))', borderRadius: '12px',
                        padding: '16px', textAlign: 'center', border: '2px solid var(--primary)', marginTop: 'auto'
                    }}>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '4px' }}>실수령액</div>
                        <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--success)' }}>{fmt(calculation.netPay)}원</div>
                    </div>

                    {/* PDF 버튼 */}
                    {selectedEmp && calculation.totalPay > 0 && (
                        <>
                            <button onClick={generatePdf} disabled={isGeneratingPdf}
                                style={{
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                                    width: '100%', marginTop: '12px', padding: '12px',
                                    borderRadius: '10px', border: 'none', cursor: 'pointer',
                                    background: 'var(--primary)', color: 'var(--primary-text)', fontWeight: 700, fontSize: '0.9rem',
                                    opacity: isGeneratingPdf ? 0.7 : 1
                                }}>
                                <Download size={16} />
                                {isGeneratingPdf ? '생성 중...' : '급여명세서 PDF 다운로드'}
                            </button>
                            <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                                <button onClick={savePayroll} disabled={isSaving}
                                    style={{
                                        flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                                        padding: '10px', borderRadius: '10px', border: '1px solid var(--primary)',
                                        cursor: 'pointer', background: 'var(--success-soft)', color: 'var(--success)',
                                        fontWeight: 700, fontSize: '0.85rem', opacity: isSaving ? 0.7 : 1
                                    }}>
                                    <Save size={14} />
                                    {isSaving ? '저장 중...' : 'DB에 저장'}
                                </button>
                            </div>
                        </>
                    )}
                    {!selectedEmp && (
                        <div style={{ fontSize: '0.78rem', color: 'var(--danger)', textAlign: 'center', marginTop: '8px', fontWeight: 500 }}>
                            ⚠️ PDF 생성을 위해 직원을 선택해주세요
                        </div>
                    )}
                </div>
            </div>

            {/* 주휴수당 법적 안내 */}
            <div style={{
                background: 'var(--bg-card)', borderRadius: '14px', padding: '18px 20px',
                border: '1px solid var(--border)', marginBottom: '1.5rem', fontSize: '0.78rem',
                lineHeight: 1.7, color: 'var(--text-muted)'
            }}>
                <div style={{ fontSize: '0.88rem', fontWeight: 700, marginBottom: '12px', color: 'var(--text-main)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    📜 주휴수당 계산 방식 및 법적 근거
                </div>

                <div style={{ marginBottom: '10px' }}>
                    <span style={{ fontWeight: 700, color: 'var(--success)' }}>■ 법적 근거</span>
                    <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                        <li><strong>근로기준법 제55조 (휴일)</strong>: 사용자는 1주간 소정근로일을 개근한 근로자에게 1주일에 평균 1회 이상의 유급휴일을 주어야 한다.</li>
                        <li><strong>근로기준법 시행령 제30조</strong>: 1주간 소정근로시간이 <span style={{ color: 'var(--danger)', fontWeight: 600 }}>15시간 미만</span>인 근로자에 대해서는 제55조를 적용하지 아니한다.</li>
                    </ul>
                </div>

                <div style={{ marginBottom: '10px' }}>
                    <span style={{ fontWeight: 700, color: 'var(--success)' }}>■ 계산 공식</span>
                    <div style={{ background: 'var(--bg-subtle)', padding: '10px 14px', borderRadius: '8px', margin: '6px 0', border: '1px solid var(--border)', fontFamily: 'monospace', fontSize: '0.76rem' }}>
                        • 1일 소정근로시간 = 주간 소정근로시간 ÷ 5일<br />
                        • 주휴수당(주) = 1일 소정근로시간 × 시급<br />
                        • 주휴수당(월) = 주휴수당(주) × 4.345 (= 52주 ÷ 12개월)<br />
                        • 예시) 주 40시간, 시급 10,360원 → (40÷5) × 10,360 × 4.345 = <strong>360,109원/월</strong>
                    </div>
                </div>

                <div style={{ marginBottom: '10px' }}>
                    <span style={{ fontWeight: 700, color: 'var(--danger)' }}>■ 적용 조건</span>
                    <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                        <li>주 <strong>15시간 이상</strong> 근무하는 근로자에게만 지급</li>
                        <li>해당 주의 소정근로일을 <strong>개근</strong>해야 지급</li>
                        <li><strong>월급제</strong>의 경우 기본급에 주휴수당이 이미 포함되어 있으므로 별도 계산 불필요</li>
                    </ul>
                </div>

                <div style={{
                    background: 'var(--danger-soft)', padding: '10px 14px', borderRadius: '8px',
                    border: '1px solid var(--danger-soft)', color: 'var(--danger)'
                }}>
                    <span style={{ fontWeight: 700 }}>⚠️ 위반 시 제재</span>: 주휴수당 미지급 시 <strong>근로기준법 제109조</strong>에 따라 <strong>3년 이하의 징역</strong> 또는 <strong>3천만원 이하의 벌금</strong>에 처할 수 있습니다.
                </div>
            </div>

            {/* ===== 급여명세서 PDF 템플릿 (숨김) ===== */}
            <div style={{ position: 'absolute', left: '-9999px', top: 0 }}>
                <div ref={paystubRef} style={{
                    width: '800px', padding: '40px', fontFamily: "'Malgun Gothic', '맑은 고딕', sans-serif",
                    background: 'white', color: 'var(--text-main)'
                }}>
                    {/* PDF 헤더 */}
                    <div style={{ textAlign: 'center', marginBottom: '30px' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: 'var(--text-main)', marginBottom: '6px' }}>급 여 명 세 서</div>
                        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{year}년 {month}월분</div>
                    </div>

                    {/* 직원 정보 */}
                    {selectedEmp && (
                        <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', fontSize: '12px' }}>
                            <tbody>
                                <tr>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600, width: '15%' }}>성명</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)', width: '35%' }}>{selectedEmp.name}</td>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600, width: '15%' }}>사번</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)', width: '35%' }}>{selectedEmp.employee_id || '-'}</td>
                                </tr>
                                <tr>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600 }}>부서</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)' }}>{selectedEmp.department}</td>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600 }}>직급</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)' }}>{selectedEmp.position}</td>
                                </tr>
                                <tr>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600 }}>입사일</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)' }}>{selectedEmp.join_date}</td>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600 }}>급여형태</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)' }}>{payType === 'monthly' ? '월급제' : '시급제'}</td>
                                </tr>
                                <tr>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600 }}>임금계산기간</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)' }}>{year}.{String(month).padStart(2, '0')}.01 ~ {year}.{String(month).padStart(2, '0')}.{new Date(year, month, 0).getDate()}</td>
                                    <td style={{ padding: '8px 12px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', fontWeight: 600 }}>임금지급일</td>
                                    <td style={{ padding: '8px 12px', border: '1px solid var(--border)' }}>{(() => { const d = new Date(year, month, 15); return `${d.getFullYear()}년 ${d.getMonth() + 1}월 15일`; })()} (익월 15일)</td>
                                </tr>
                            </tbody>
                        </table>
                    )}

                    {/* 지급/공제 테이블 — 근로기준법 제48조 제2항: 시간 수·계산방법 명시 */}
                    {(() => {
                        const eh = calculation.effectiveHourly || 0;
                        const otH = parseFloat(payData.overtimeHours) || 0;
                        const ntH = parseFloat(payData.nightHours) || 0;
                        const hdH = parseFloat(payData.holidayHours) || 0;
                        const leaveD = calculation.annualLeaveDays || 0;
                        const hourlyW = parseFloat(payData.hourlyWage) || 0;
                        const payRows = [
                            {
                                label: '기본급',
                                calc: payType === 'monthly'
                                    ? `통상시급 ${fmt(eh)}원 × ${calculation.monthlyContractHours}h`
                                    : `시급 ${fmt(hourlyW)}원 기준`,
                                value: calculation.grossBase, always: true
                            },
                            { label: '연장근로수당', calc: `${otH}시간 × ${fmt(eh)}원 × 1.5`, value: calculation.overtimePay },
                            { label: '야간근로수당', calc: `${ntH}시간 × ${fmt(eh)}원 × 0.5`, value: calculation.nightPay },
                            { label: '휴일·주말특근수당', calc: `${hdH}시간 × ${fmt(eh)}원 × 1.5`, value: calculation.holidayPay },
                            { label: '주휴수당', calc: '유급주휴 (주 15h 이상)', value: calculation.weeklyHolidayPay },
                            { label: '상여금', calc: '정액', value: calculation.bonus },
                            { label: '연차수당', calc: `1일급 ${fmt(calculation.dailyWage)}원 × ${leaveD}일`, value: calculation.annualLeavePay },
                            { label: '명절수당', calc: '정액', value: calculation.holidayBonus },
                            { label: '성과금', calc: '정액', value: calculation.performanceBonus },
                            { label: '식대 (비과세)', calc: '월정액 (비과세)', value: calculation.nonTaxMeal },
                            { label: '교통비 (비과세)', calc: '월정액 (비과세)', value: calculation.nonTaxTransport },
                            // 직접 만든 지급 항목 — 명세서에도 이름 그대로 실린다
                            ...(calculation.customPay || []).map(it => ({
                                label: it.label, calc: it.nonTax ? '정액 (비과세)' : '정액', value: it.amount
                            }))
                        ].filter(r => r.always || r.value > 0);

                        const dedRows = [
                            { label: '국민연금', calc: `${(rates.nationalPension * 100).toFixed(2)}%`, value: calculation.nationalPension },
                            { label: '건강보험', calc: `${(rates.healthInsurance * 100).toFixed(3)}%`, value: calculation.healthInsurance },
                            { label: '장기요양보험', calc: `건강보험료 × ${(rates.longTermCare * 100).toFixed(2)}%`, value: calculation.longTermCare },
                            { label: '고용보험', calc: `${(rates.employmentInsurance * 100).toFixed(1)}%`, value: calculation.employmentInsurance },
                            { label: '소득세 (갑근세)', calc: '간이세액표', value: calculation.incomeTax },
                            { label: '지방소득세', calc: '소득세 × 10%', value: calculation.localIncomeTax },
                            ...(calculation.yearEndAmount > 0 ? [{
                                label: `연말정산 ${calculation.yearEndType === 'pay' ? '추가납부' : '환급'}`,
                                calc: calculation.yearEndType === 'pay' ? '추가 징수' : '환급 (공제 차감)',
                                value: calculation.yearEndAdjust
                            }] : []),
                            // 직접 만든 공제 항목 — 근로기준법 제48조②는 공제 항목과 금액을 적도록 한다
                            ...(calculation.customDeduct || []).map(it => ({
                                label: it.label, calc: '정액 (근로자 동의)', value: it.amount
                            }))
                        ];

                        const th = { padding: '7px 8px', background: 'var(--success-soft)', border: '1px solid var(--border)', fontWeight: 600 };
                        const td = { padding: '6px 8px', border: '1px solid var(--border)' };
                        return (
                            <div style={{ marginBottom: '20px' }}>
                                {/* 지급 항목 */}
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px', marginBottom: '14px' }}>
                                    <thead>
                                        <tr>
                                            <th colSpan="3" style={{ padding: '9px', background: 'var(--primary)', color: 'var(--primary-text)', border: '1px solid var(--border)', textAlign: 'center', fontSize: '13px' }}>지급 항목</th>
                                        </tr>
                                        <tr>
                                            <th style={{ ...th, textAlign: 'left', width: '26%' }}>항목</th>
                                            <th style={{ ...th, textAlign: 'left', width: '48%' }}>산출내역 (시간 수 · 계산방법)</th>
                                            <th style={{ ...th, textAlign: 'right', width: '26%' }}>금액</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {payRows.map((row, ri) => (
                                            <tr key={ri + row.label}>
                                                <td style={td}>{row.label}</td>
                                                <td style={{ ...td, color: 'var(--text-muted)' }}>{row.calc}</td>
                                                <td style={{ ...td, textAlign: 'right' }}>{fmt(row.value)}</td>
                                            </tr>
                                        ))}
                                        <tr style={{ fontWeight: 700 }}>
                                            <td style={{ ...td, background: 'var(--success-soft)' }} colSpan="2">지급 합계</td>
                                            <td style={{ ...td, background: 'var(--success-soft)', textAlign: 'right', color: 'var(--success)' }}>{fmt(calculation.totalPay)}</td>
                                        </tr>
                                    </tbody>
                                </table>

                                {/* 공제 항목 */}
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11px' }}>
                                    <thead>
                                        <tr>
                                            <th colSpan="3" style={{ padding: '9px', background: 'var(--accent-deep)', color: 'var(--on-accent-deep)', border: '1px solid var(--border)', textAlign: 'center', fontSize: '13px' }}>공제 항목</th>
                                        </tr>
                                        <tr>
                                            <th style={{ ...th, background: 'var(--danger-soft)', textAlign: 'left', width: '26%' }}>항목</th>
                                            <th style={{ ...th, background: 'var(--danger-soft)', textAlign: 'left', width: '48%' }}>계산방법</th>
                                            <th style={{ ...th, background: 'var(--danger-soft)', textAlign: 'right', width: '26%' }}>금액</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {dedRows.map((row, ri) => (
                                            <tr key={ri + row.label}>
                                                <td style={td}>{row.label}</td>
                                                <td style={{ ...td, color: 'var(--text-muted)' }}>{row.calc}</td>
                                                <td style={{ ...td, textAlign: 'right' }}>{fmt(row.value)}</td>
                                            </tr>
                                        ))}
                                        <tr style={{ fontWeight: 700 }}>
                                            <td style={{ ...td, background: 'var(--danger-soft)' }} colSpan="2">공제 합계</td>
                                            <td style={{ ...td, background: 'var(--danger-soft)', textAlign: 'right', color: 'var(--danger)' }}>{fmt(calculation.totalDeduction)}</td>
                                        </tr>
                                    </tbody>
                                </table>
                            </div>
                        );
                    })()}

                    {/* 실수령액 */}
                    <div style={{
                        background: 'var(--primary-soft)', border: '2px solid var(--primary)', borderRadius: '10px',
                        padding: '18px', textAlign: 'center', marginBottom: '24px'
                    }}>
                        <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>실수령액 (지급총액 - 공제총액)</div>
                        <div style={{ fontSize: '26px', fontWeight: 800, color: 'var(--success)' }}>
                            ₩ {fmt(calculation.netPay)}
                        </div>
                    </div>

                    {/* 적용 보험요율 안내 */}
                    <div style={{ fontSize: '10px', color: 'var(--text-subtle)', marginBottom: '16px', padding: '10px 12px', background: 'var(--bg-subtle)', borderRadius: '6px', border: '1px solid var(--border)' }}>
                        <div style={{ fontWeight: 600, marginBottom: '4px', color: 'var(--text-muted)' }}>■ {year}년 적용 4대보험 요율 (근로자 부담분)</div>
                        <div>• 국민연금: {(rates.nationalPension * 100).toFixed(2)}% | 건강보험: {(rates.healthInsurance * 100).toFixed(3)}% | 장기요양: 건보의 {(rates.longTermCare * 100).toFixed(2)}% | 고용보험: {(rates.employmentInsurance * 100).toFixed(1)}%</div>
                        <div style={{ marginTop: '4px' }}>• 국민연금 기준소득월액: 하한 {pensionLimits.min.toLocaleString()}원 · 상한 {pensionLimits.max.toLocaleString()}원 (매년 7월 1일 변경)</div>
                        <div style={{ marginTop: '4px' }}>• 비과세 항목(식대·교통비)은 4대보험료 및 소득세 산정 시 제외됩니다.</div>
                        <div>• 소득세는 간이세액표 기준이며, 실제 세액과 차이가 있을 수 있습니다.</div>
                    </div>

                    {/* 서명란 */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '30px', fontSize: '11px' }}>
                        <div style={{ textAlign: 'center' }}>
                            <div style={{ marginBottom: '6px', color: 'var(--text-muted)' }}>위 내용을 확인합니다.</div>
                            <div style={{ fontSize: '12px', color: 'var(--text-subtle)' }}>{(() => { const d = new Date(year, month, 15); return `${d.getFullYear()}년 ${d.getMonth() + 1}월 15일`; })()}</div>
                        </div>
                        <div style={{ display: 'flex', gap: '40px' }}>
                            <div style={{ textAlign: 'center' }}>
                                <div style={{ width: '80px', borderBottom: '1px solid var(--border-strong)', marginBottom: '6px', height: '40px' }}></div>
                                <div style={{ color: 'var(--text-muted)' }}>대표이사</div>
                            </div>
                            <div style={{ textAlign: 'center' }}>
                                <div style={{ width: '80px', borderBottom: '1px solid var(--border-strong)', marginBottom: '6px', height: '40px' }}></div>
                                <div style={{ color: 'var(--text-muted)' }}>수령인</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>



            {/* ===== 급여대장 (회계사무소 제출용) ===== */}
            <div style={{
                background: 'var(--bg-card)', borderRadius: '14px', padding: '18px 20px',
                border: '1px solid var(--border)', marginBottom: '1.5rem'
            }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                    <div onClick={() => setShowLedger(!showLedger)} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.95rem', cursor: 'pointer' }}>
                        <FileSpreadsheet size={18} /> 📒 급여대장 <span style={{ color: 'var(--success)' }}>({yearMonth})</span>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 500 }}>{ledgerRows.length}명</span>
                        {showLedger ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                    </div>
                    <button onClick={exportLedger} disabled={ledgerRows.length === 0}
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '9px 14px', borderRadius: '9px', border: 'none', cursor: ledgerRows.length === 0 ? 'not-allowed' : 'pointer', background: ledgerRows.length === 0 ? 'var(--border-strong)' : 'var(--primary)', color: 'var(--text-muted)', fontWeight: 700, fontSize: '0.82rem' }}>
                        <Download size={15} /> 엑셀 다운로드 (전 항목)
                    </button>
                </div>

                {showLedger && (
                    <div style={{ marginTop: '12px' }}>
                        {ledgerRows.length === 0 ? (
                            <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                                {yearMonth}에 저장된 급여가 없습니다. 직원별로 급여 계산 후 <strong>"DB에 저장"</strong>하면 여기에 모입니다.
                            </div>
                        ) : (
                            <>
                                <div style={{ overflowX: 'auto', border: '1px solid var(--border)', borderRadius: '10px' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                                        <thead>
                                            <tr style={{ background: 'var(--bg-subtle)' }}>
                                                {['성명', '부서', '형태', '지급총액', '4대보험', '소득세계', '공제총액', '실수령액'].map((h, i) => (
                                                    <th key={h} style={{ padding: '8px 10px', borderBottom: '2px solid var(--border)', textAlign: i < 3 ? 'left' : 'right', fontWeight: 700, color: 'var(--text-muted)' }}>{h}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {ledgerRows.map((r, idx) => {
                                                const ins4 = r.nationalPension + r.healthInsurance + r.longTermCare + r.employmentInsurance;
                                                const taxSum = r.incomeTax + r.localIncomeTax + (r.yearEndAdjust || 0);
                                                return (
                                                    <tr key={idx} style={{ borderBottom: '1px solid var(--border)' }}>
                                                        <td style={{ padding: '7px 10px', fontWeight: 600 }}>{r.name}</td>
                                                        <td style={{ padding: '7px 10px', color: 'var(--text-muted)' }}>{r.department}</td>
                                                        <td style={{ padding: '7px 10px', color: 'var(--text-muted)' }}>{r.payTypeLabel}</td>
                                                        <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--success)', fontWeight: 600 }}>{fmt(r.totalPay)}</td>
                                                        <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--danger)' }}>{fmt(ins4)}</td>
                                                        <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--danger)' }}>{fmt(taxSum)}</td>
                                                        <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--danger)' }}>{fmt(r.totalDeduction)}</td>
                                                        <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700, color: 'var(--success)' }}>{fmt(r.netPay)}</td>
                                                    </tr>
                                                );
                                            })}
                                            <tr style={{ background: 'var(--primary-soft)', fontWeight: 700 }}>
                                                <td style={{ padding: '8px 10px' }} colSpan={3}>합계 ({ledgerRows.length}명)</td>
                                                <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--success)' }}>{fmt(ledgerTotals.totalPay)}</td>
                                                <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--danger)' }}>{fmt(ledgerTotals.nationalPension + ledgerTotals.healthInsurance + ledgerTotals.longTermCare + ledgerTotals.employmentInsurance)}</td>
                                                <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--danger)' }}>{fmt(ledgerTotals.incomeTax + ledgerTotals.localIncomeTax + ledgerTotals.yearEndAdjust)}</td>
                                                <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--danger)' }}>{fmt(ledgerTotals.totalDeduction)}</td>
                                                <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--success)' }}>{fmt(ledgerTotals.netPay)}</td>
                                            </tr>
                                        </tbody>
                                    </table>
                                </div>
                                <div style={{ marginTop: '8px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                                    💡 화면은 요약입니다. <strong>엑셀 다운로드</strong>에는 기본급·연장·야간·주휴·상여·연차·명절·식대·교통·4대보험 항목별·소득세·연말정산까지 <strong>전 항목</strong>이 직원별로 포함됩니다 (맨 아래 합계행 포함).
                                </div>
                            </>
                        )}
                    </div>
                )}
            </div>

            {/* ===== 급여 이력 조회 ===== */}
            <div style={{
                background: 'var(--bg-card)', borderRadius: '14px', padding: '18px 20px',
                border: '1px solid var(--border)', marginBottom: '1.5rem'
            }}>
                <div
                    onClick={() => setShowHistory(!showHistory)}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, fontSize: '0.95rem' }}>
                        <History size={18} /> 📋 급여 이력 조회
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 500 }}>({(payrollRecords || []).length}건)</span>
                    </div>
                    {showHistory ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </div>

                {showHistory && (
                    <div style={{ marginTop: '12px' }}>
                        {(payrollRecords || []).length === 0 ? (
                            <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
                                저장된 급여 이력이 없습니다. 급여 계산 후 "DB에 저장" 버튼을 눌러주세요.
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                {(payrollRecords || []).map(record => (
                                    <div key={record.id} style={{
                                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                        padding: '10px 14px', borderRadius: '10px',
                                        background: 'var(--bg)', border: '1px solid var(--border)',
                                        fontSize: '0.82rem'
                                    }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                            <span style={{ fontWeight: 700, color: 'var(--success)', minWidth: '70px' }}>{record.year_month}</span>
                                            <span style={{ fontWeight: 600 }}>{record.employee_name}</span>
                                            <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>
                                                {record.pay_type === 'monthly' ? '월급제' : '시급제'}
                                            </span>
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                            <div style={{ textAlign: 'right' }}>
                                                <div style={{ fontWeight: 700, color: 'var(--success)' }}>{fmt(record.net_pay || 0)}원</div>
                                                <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>
                                                    지급 {fmt(record.total_pay || 0)} / 공제 {fmt(record.total_deduction || 0)}
                                                </div>
                                            </div>
                                            <button onClick={() => loadPayroll(record)}
                                                style={{ padding: '4px 10px', borderRadius: '6px', border: '1px solid var(--primary)', background: 'var(--primary-soft)', color: 'var(--success)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}>
                                                불러오기
                                            </button>
                                            <button onClick={() => { if (confirm('삭제하시겠습니까?')) deletePayrollRecord(record.id); }}
                                                style={{ padding: '4px 6px', borderRadius: '6px', border: '1px solid var(--danger-soft)', background: 'var(--danger-soft)', color: 'var(--danger)', cursor: 'pointer' }}>
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>


            {/* 전 직원 한번에 만들기 — 미리보기 후 저장 */}
            <Modal title={`⚡ ${yearMonth} 급여 한번에 만들기`} isOpen={!!batchRows} onClose={() => setBatchRows(null)}>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', lineHeight: 1.7, marginBottom: '0.9rem' }}>
                    각 직원의 <b>직전 급여에서 고정 항목</b>(기본급·시급·수당·부양가족 등)을 가져오고,
                    <b> 이 달 근태기록</b>으로 근무시간을 채워 계산한 결과입니다.
                    <br />아직 저장하지 않았습니다 — 숫자를 확인한 뒤 아래에서 저장하세요.
                </div>
                <div style={{ maxHeight: '48vh', overflowY: 'auto', overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem', minWidth: 420 }}>
                        <thead>
                            <tr style={{ background: 'var(--bg-subtle)' }}>
                                <th style={{ padding: '7px 8px', textAlign: 'left', color: 'var(--text-muted)' }}>직원</th>
                                <th style={{ padding: '7px 8px', textAlign: 'right', color: 'var(--text-muted)' }}>지급</th>
                                <th style={{ padding: '7px 8px', textAlign: 'right', color: 'var(--text-muted)' }}>공제</th>
                                <th style={{ padding: '7px 8px', textAlign: 'right', color: 'var(--text-muted)' }}>실수령</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(batchRows || []).map(r => (
                                <tr key={r.emp.id} style={{ borderBottom: '1px solid var(--border)' }}>
                                    <td style={{ padding: '7px 8px', fontWeight: 700, color: 'var(--text-main)' }}>
                                        {r.emp.name}
                                        <div style={{ fontWeight: 500, fontSize: '0.68rem', color: r.skip || r.warn ? 'var(--warning)' : 'var(--text-muted)' }}>
                                            {r.skip ? `⚠ ${r.skip}`
                                                : r.warn ? `⚠ ${r.warn}`
                                                    : `${r.payType === 'hourly' ? '시급제' : '월급제'} · ${r.from} 기준 · 근태 ${r.attDays}일`}
                                        </div>
                                    </td>
                                    {r.skip ? (
                                        <td colSpan={3} style={{ padding: '7px 8px', textAlign: 'right', color: 'var(--text-subtle)' }}>건너뜀</td>
                                    ) : (
                                        <>
                                            <td style={{ padding: '7px 8px', textAlign: 'right' }}>{fmt(r.calc.totalPay)}</td>
                                            <td style={{ padding: '7px 8px', textAlign: 'right', color: 'var(--accent-deep)' }}>{fmt(r.calc.totalDeduction)}</td>
                                            <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700, color: 'var(--primary)' }}>{fmt(r.calc.netPay)}</td>
                                        </>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="modal-actions" style={{ marginTop: '1rem' }}>
                    <button className="btn-cancel" onClick={() => setBatchRows(null)}>취소</button>
                    <button className="btn-submit" onClick={commitBatch} disabled={batchBusy}>
                        {batchBusy ? '저장 중…' : '이대로 저장'}
                    </button>
                </div>
            </Modal>

            {/* 근태 관리 — 직원관리 맨 아래에 있던 것을 여기로 옮겼다.
                급여를 계산하다 근태를 고쳐야 할 때 화면을 옮겨 다니지 않게. */}
            <AttendanceBoard />
        </div>
    );
};

export default Payroll;
