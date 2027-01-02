/**
 * 급여 계산 — 화면과 떨어뜨려 둔 순수 계산식.
 *
 * 왜 따로 두나:
 *   Payroll.jsx 안에 있으면 계산 하나 확인하려 해도 react·jspdf·recharts 를
 *   다 끌고 와야 해서 따로 돌려 볼 수가 없었다. 돈을 다루는 식이니
 *   화면 없이 숫자만 넣어 검증할 수 있어야 한다.
 *
 * 🔴 계산식은 여기 한 곳만 고친다. 급여 화면과 '전 직원 한번에 만들기'가
 *    같은 함수를 쓰므로, 여기만 맞으면 두 경로의 숫자가 어긋나지 않는다.
 */

// ===== 주휴수당 (Weekly Holiday Pay) =====
//
// [법적 근거]
// - 근로기준법 제55조 (휴일): 사용자는 1주간 소정근로일을 개근한 근로자에게
//   1주일에 평균 1회 이상의 유급휴일을 주어야 한다.
// - 근로기준법 시행령 제30조: 1주간 소정근로시간이 15시간 미만인 근로자에
//   대해서는 제55조를 적용하지 아니한다.
//
// [계산 공식]
// 1일 소정근로시간 = 주간 소정근로시간 ÷ 5일
// 주휴수당(주) = 1일 소정근로시간 × 시급
// 주휴수당(월) = 주휴수당(주) × 4.345 (= 52주 ÷ 12개월)
//
// [적용 조건]
// - 주 15시간 이상 근무하는 근로자에게만 지급
// - 해당 주의 소정근로일을 개근해야 지급 (본 시스템에서는 개근 가정)
// - 월급제의 경우 기본급에 주휴수당이 이미 포함되어 있으므로 별도 계산하지 않음
//
// [위반 시 제재]
// - 주휴수당 미지급 시 근로기준법 제109조에 따라 3년 이하의 징역 또는
//   3천만원 이하의 벌금에 처할 수 있음
//
const calcWeeklyHolidayPay = (hourlyWage, weeklyHours) => {
    if (weeklyHours < 15) return 0; // 주 15시간 미만: 주휴수당 미적용 (시행령 제30조)
    const dailyHours = Math.min(weeklyHours, 40) / 5; // 1일 소정근로시간
    return Math.round(dailyHours * hourlyWage * 4.345); // 월 환산 (52주/12개월 ≒ 4.345)
};

// ===== 간이세액표 (월급여 기준, 부양가족 1인 기준) =====
// 근사 계산: 실제 국세청 간이세액표 기준 구간별 세율 적용
// 2024년 3월 개정 간이세액표 기준 (부양가족 1인)
const getIncomeTax = (monthlySalary, dependents = 1) => {
    const taxableIncome = monthlySalary;
    // 부양가족 수에 따른 비과세 기준 조정 (간이세액표 근사)
    const exemptionPerDependent = 150000; // 부양가족 1인당 약 15만원 공제 근사
    const adjustedIncome = Math.max(0, taxableIncome - (dependents - 1) * exemptionPerDependent);

    if (adjustedIncome <= 1060000) return 0;
    if (adjustedIncome <= 1500000) return Math.round((adjustedIncome - 1060000) * 0.06);
    if (adjustedIncome <= 2000000) return Math.round(26400 + (adjustedIncome - 1500000) * 0.06);
    if (adjustedIncome <= 2500000) return Math.round(56400 + (adjustedIncome - 2000000) * 0.06);
    if (adjustedIncome <= 3000000) return Math.round(86400 + (adjustedIncome - 2500000) * 0.15);
    if (adjustedIncome <= 3500000) return Math.round(161400 + (adjustedIncome - 3000000) * 0.15);
    if (adjustedIncome <= 4000000) return Math.round(236400 + (adjustedIncome - 3500000) * 0.15);
    if (adjustedIncome <= 5000000) return Math.round(311400 + (adjustedIncome - 4000000) * 0.15);
    if (adjustedIncome <= 6000000) return Math.round(461400 + (adjustedIncome - 5000000) * 0.24);
    if (adjustedIncome <= 7000000) return Math.round(701400 + (adjustedIncome - 6000000) * 0.24);
    if (adjustedIncome <= 8000000) return Math.round(941400 + (adjustedIncome - 7000000) * 0.24);
    if (adjustedIncome <= 10000000) return Math.round(1181400 + (adjustedIncome - 8000000) * 0.35);
    return Math.round(1881400 + (adjustedIncome - 10000000) * 0.38);
};

// ===== 월 소정근로시간 (주휴 포함) =====
// 월급제의 통상시급 = 기본급 ÷ 월 소정근로시간.
// 1주 = 소정근로시간 + 주휴 1일분(min(주,40)/5), 월 환산 × 4.345(=52주/12개월).
// 주 40시간 → (40 + 8) × 4.345 ≒ 209시간 (법정 기준).
export const getMonthlyContractHours = (weeklyHours = 40) => {
    const w = parseFloat(weeklyHours) || 40;
    const weeklyPaid = w + Math.min(w, 40) / 5;
    return Math.round(weeklyPaid * 4.345);
};

// ===== 급여 계산 (순수 함수) =====
// 화면의 useMemo 에 들어 있던 식을 그대로 꺼냈다. 바깥 상태를 하나도 안 보므로
// 화면 없이도 돌릴 수 있고, 덕분에 "전 직원 한번에 만들기"가 가능해졌다.
// 🔴 계산식을 고칠 때는 여기 한 곳만 고치면 화면·일괄생성 양쪽에 같이 먹는다.
export const computePayroll = (payData, payType, rates, pensionLimits) => {
    const baseSalary = parseFloat(payData.baseSalary) || 0;
    const hourlyWage = parseFloat(payData.hourlyWage) || 0;
    const workedHours = parseFloat(payData.workedHours) || 0;
    const overtimeHours = parseFloat(payData.overtimeHours) || 0;
    const nightHours = parseFloat(payData.nightHours) || 0;
    const holidayHours = parseFloat(payData.holidayHours) || 0;
    const bonus = parseFloat(payData.bonus) || 0;
    const annualLeavePay = parseFloat(payData.annualLeavePay) || 0;
    const annualLeaveDays = parseFloat(payData.annualLeaveDays) || 0;
    const holidayBonus = parseFloat(payData.holidayBonus) || 0;
    const performanceBonus = parseFloat(payData.performanceBonus) || 0;
    const weeklyHours = parseFloat(payData.weeklyHours) || 40;
    const mealAllowance = parseFloat(payData.mealAllowance) || 0;
    const transportAllowance = parseFloat(payData.transportAllowance) || 0;
    const dependents = parseInt(payData.dependents) || 1;

    // 기본급 계산
    let grossBase = 0;
    if (payType === 'monthly') {
        grossBase = baseSalary;
    } else {
        // 주별 입력이 있으면 합산, 아니면 월 총시간 사용
        const weeklySum = payData.weeklyWorkedHours.reduce((s, h) => s + (parseFloat(h) || 0), 0);
        const totalHours = weeklySum > 0 ? weeklySum : workedHours;
        grossBase = hourlyWage * totalHours;
    }

    // 연장/야간/휴일 수당 — 통상시급 = 기본급 ÷ 월 소정근로시간(주휴 포함)
    const monthlyContractHours = getMonthlyContractHours(weeklyHours);
    const effectiveHourly = payType === 'monthly' ? (baseSalary / monthlyContractHours) : hourlyWage;
    const overtimePay = Math.round(effectiveHourly * 1.5 * overtimeHours);
    const nightPay = Math.round(effectiveHourly * 0.5 * nightHours); // 야간수당 가산분
    const holidayPay = Math.round(effectiveHourly * 1.5 * holidayHours);

    // 1일급 계산 (통상시급 × 1일 소정근로시간 8h)
    const dailyWage = Math.round(effectiveHourly * 8);

    // 연차수당: 일수 입력 시 자동계산, 없으면 직접입력 금액 사용
    const calculatedAnnualPay = annualLeaveDays > 0 ? (dailyWage * annualLeaveDays) : annualLeavePay;

    // 주휴수당 (시급제) - 주별 계산
    let weeklyHolidayPay = 0;
    let weeklyBreakdown = [];
    let is209Pattern = false;

    if (payType === 'hourly') {
        // 주별 근무시간이 입력되었는지 확인
        const hasWeeklyInput = payData.weeklyWorkedHours.some(h => parseFloat(h) > 0);
        const scheduledDays = parseInt(payData.scheduledDays) || 5;

        if (hasWeeklyInput) {
            // 주별 계산 모드. 근태 자동(weeklyFullHours 존재) 시: 개근/15h는 '전체주'로 판정,
            // 주휴는 일요일이 속한 달(weeklyHolidayMonth)에만 지급. 수동입력 시 기존 방식.
            const dailyScheduledHours = Math.min(weeklyHours, 40) / 5;
            const fullArr = payData.weeklyFullHours;
            const auto = Array.isArray(fullArr);
            payData.weeklyWorkedHours.forEach((wh, idx) => {
                const monthHours = parseFloat(wh) || 0;
                const judgeHours = auto && fullArr[idx] != null ? (parseFloat(fullArr[idx]) || 0) : monthHours;
                const judgeDays = auto && payData.weeklyFullDays?.[idx] != null
                    ? (parseInt(payData.weeklyFullDays[idx]) || 0)
                    : (parseInt(payData.weeklyWorkedDays[idx]) || 0);
                const holidayHere = auto ? !!payData.weeklyHolidayMonth?.[idx] : true;
                if (monthHours <= 0 && judgeHours <= 0) return;
                const hoursOk = judgeHours >= 15;      // 조건 1: 주 15시간 이상
                const daysOk = judgeDays >= scheduledDays; // 조건 2: 소정근로일 개근
                const qualifies = hoursOk && daysOk && holidayHere;
                const weekPay = qualifies ? Math.round(dailyScheduledHours * hourlyWage) : 0;
                const reason = !holidayHere ? '주휴일 타월귀속' : !hoursOk ? '15h미만' : !daysOk ? `${judgeDays}/${scheduledDays}일 미개근` : '지급';
                weeklyBreakdown.push({ week: idx + 1, label: payData.weeklyLabel?.[idx], hours: judgeHours, days: judgeDays, monthHours, qualifies, pay: weekPay, reason });
                weeklyHolidayPay += weekPay;
            });
        } else if (workedHours > 0) {
            // 월 총시간 직접입력 모드
            const monthlyFullHours = Math.round(weeklyHours * 52 / 12);
            is209Pattern = workedHours >= monthlyFullHours;
            if (!is209Pattern) {
                weeklyHolidayPay = calcWeeklyHolidayPay(hourlyWage, weeklyHours);
            }
        }
    }

    // 직접 만든 지급 항목 — 이름이 비었거나 금액이 0이면 없는 것으로 친다
    const customPay = (payData.customPayItems || [])
        .map(it => ({ ...it, amount: parseFloat(it.amount) || 0 }))
        .filter(it => (it.label || '').trim() !== '' && it.amount !== 0);
    const customTaxable = customPay.filter(it => !it.nonTax).reduce((s, it) => s + it.amount, 0);
    const customNonTax = customPay.filter(it => it.nonTax).reduce((s, it) => s + it.amount, 0);

    // 직접 만든 공제 항목 (노조회비·기숙사비·가불금 등 법정 외 공제)
    const customDeduct = (payData.customDeductItems || [])
        .map(it => ({ ...it, amount: parseFloat(it.amount) || 0 }))
        .filter(it => (it.label || '').trim() !== '' && it.amount !== 0);
    const customDeductTotal = customDeduct.reduce((s, it) => s + it.amount, 0);

    // 과세 총액 — 직접 만든 과세 항목도 4대보험·소득세 대상에 들어간다
    const taxableTotal = grossBase + overtimePay + nightPay + holidayPay + bonus + calculatedAnnualPay + holidayBonus + performanceBonus + weeklyHolidayPay + customTaxable;
    // 비과세 총액 (식대 월 20만원, 교통비 월 20만원 한도)
    const nonTaxMeal = Math.min(mealAllowance, 200000);
    const nonTaxTransport = Math.min(transportAllowance, 200000);
    const nonTaxTotal = nonTaxMeal + nonTaxTransport + customNonTax;

    // 지급 총액
    const totalPay = taxableTotal + nonTaxTotal;

    // === 공제 계산 ===
    // 4대보험 (과세 총액 기준)
    // 국민연금은 기준소득월액 상·하한 안에서만 매긴다 (상·하한은 매년 7월 변경)
    // 🔴 하한(기준소득월액 최저)은 '급여가 있을 때'만 적용한다.
    //    지급액 0원인데 하한을 먹이면 '지급 0원 / 공제 -20,500원' 같은 명세서가 나온다.
    const pensionBase = taxableTotal <= 0 ? 0
        : Math.min(Math.max(taxableTotal, pensionLimits.min), pensionLimits.max);
    const nationalPension = Math.round(pensionBase * rates.nationalPension);
    const healthInsurance = Math.round(taxableTotal * rates.healthInsurance);
    const longTermCare = Math.round(healthInsurance * rates.longTermCare);
    const employmentInsurance = Math.round(taxableTotal * rates.employmentInsurance);

    const totalInsurance = nationalPension + healthInsurance + longTermCare + employmentInsurance;

    // 소득세 (갑종근로소득세)
    const incomeTax = getIncomeTax(taxableTotal, dependents);
    // 지방소득세 (소득세의 10%)
    const localIncomeTax = Math.round(incomeTax * 0.1);

    // 연말정산 정산세액 (보통 2월 급여 반영): 환급(+)이면 공제 감소, 추가납부(−)면 공제 증가
    const yearEndAmount = parseFloat(payData.yearEndTax) || 0;
    const yearEndType = payData.yearEndType || 'refund';
    // 공제에 더하는 보정값: 추가납부면 +금액(공제↑), 환급이면 -금액(공제↓)
    const yearEndAdjust = yearEndType === 'pay' ? yearEndAmount : -yearEndAmount;

    const totalDeduction = totalInsurance + incomeTax + localIncomeTax + yearEndAdjust + customDeductTotal;
    const netPay = totalPay - totalDeduction;

    return {
        grossBase, overtimePay, nightPay, holidayPay, bonus,
        annualLeavePay: calculatedAnnualPay, annualLeaveDays, dailyWage,
        holidayBonus, performanceBonus, weeklyHolidayPay,
        customPay, customTaxable, customNonTax, customDeduct, customDeductTotal,
        taxableTotal, nonTaxMeal, nonTaxTransport, nonTaxTotal, totalPay,
        nationalPension, healthInsurance, longTermCare, employmentInsurance, totalInsurance,
        incomeTax, localIncomeTax, yearEndAmount, yearEndType, yearEndAdjust, totalDeduction, netPay,
        effectiveHourly, monthlyContractHours, is209Pattern, weeklyBreakdown
    };
};
