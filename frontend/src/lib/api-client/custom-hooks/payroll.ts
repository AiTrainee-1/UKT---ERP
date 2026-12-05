// payroll: hooks/types split out of the former single custom-hooks.ts (see ./index.ts).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UseQueryOptions } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";
import type { DayCompensationMarker } from "./attendance";
import type { ProdCyclesSettings } from "./production-cycles";

// ── Salary Slips ──────────────────────────────────────────────────────────────

export type SlipLeaveBalance = {
  leaveType: string;
  leaveCode: string;
  allocated: number;
  used: number;
  remaining: number;
};

export type SalarySlipItem = {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName?: string | null;
  designationTitle?: string | null;
  fatherName?: string;
  motherName?: string;
  joinDate?: string;
  pfNumber?: string;
  esiNumber?: string;
  bankAccount?: string;
  bankIfsc?: string;
  bankName?: string;
  employmentType?: string;
  /** Production pay cycle the slip was generated on (null for staff and for slips from before the cycles). */
  payCycle?: string | null;
  /** The dates a production slip covers (null for a monthly staff slip). */
  periodStart?: string | null;
  periodEnd?: string | null;
  payrollRunId?: number | null;
  month: number;
  year: number;
  weekNumber?: number | null;
  slipNumber: string;
  basic: number;
  hra: number;
  allowances: number;
  incentives: number;
  bonuses: number;
  otAmount: number;
  grossSalary: number;
  pfDeduction: number;
  esiDeduction: number;
  /** TDS (tax deducted at source): only on the slip of an employee on the TDS list; absent / 0 for everyone else. */
  tdsDeduction?: number;
  /** The percentage the TDS was worked out with (null / absent when the slip has no TDS). */
  tdsPercent?: number | null;
  advanceDeduction: number;
  /** (2026-12-05) The Emergency Term Loan EMI(s): a deduction of its own, never inside the advance or the others (0 when
   *  none; absent from an older server). */
  emergencyLoanDeduction?: number;
  otherDeductions: number;
  totalDeductions: number;
  netSalary: number;
  workingDays: number;
  presentDays: number;
  absentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  lateDays: number;
  completedSessions: number;
  leaveBalances?: SlipLeaveBalance[];
  breakdownDetails?: PayrollBreakdown | null;
  // Company/slip settings (injected by backend)
  slipCompanyName?: string;
  slipCompanyAddress?: string;
  minWageRate?: number;
  signatureImage?: string;
  generatedAt?: string | null;
  emailedAt?: string | null;
};

// ── Payroll Breakdown (full traceability) ─────────────────────────────────────

/** The salary figure a PF / ESI rule's range is tested on (Settings → PF & ESI). */
export type StatutoryBasis = "basic" | "first_portion" | "total";

/** A PF or ESI rule as payroll matched it for one payroll, with the amount it was tested on. */
export type StatutoryRuleMatch = {
  id: string;
  label: string;
  basis: StatutoryBasis | string;
  minAmount: number;
  /** 0 = no upper limit. */
  maxAmount: number;
  ratePercent: number;
  /** The employee's full monthly amount of `basis` (not prorated), which is what the range was tested on. */
  amountTested: number;
};

/**
 * What payroll recorded about how PF, ESI and TDS were decided (`breakdown_details.deductions.statutory`). Only
 * payrolls generated after the PF / ESI / TDS redesign have it. Co Emp employees get PF / ESI from the rules; TDS employees
 * get TDS only; everyone else gets nothing (`category: "none"`, with the `reason`).
 */
export type PayrollStatutory = {
  category: "co_emp" | "tds" | "none";
  /** Basic + DA + Retaining Allowance for the days paid: the amount PF and ESI are worked out on. */
  pfWages?: number | null;
  /** The same three components for a full month. */
  firstPortionMonthly?: number | null;
  pfRule?: StatutoryRuleMatch | null;
  esiRule?: StatutoryRuleMatch | null;
  /** The monthly figures every rule's range could have been tested on. */
  eligibility?: { basic: number; firstPortion: number; total: number } | null;
  /** Whose rules were used: the global set or the branch's own. */
  rulesScope?: "global" | "branch" | null;
  branchId?: number | null;
  tds?: { percent: number; base: number; amount: number } | null;
  reason?: string | null;
};

// A day may also carry the compensation marker (compensationKind / Minutes / Note) once payroll stores it: the payroll
// engine does not today, so the screens draw it only when it is there.
export type PayrollBreakdownDay = DayCompensationMarker & {
  date: string;
  day: string;
  // staff-only fields
  status?: "present" | "absent" | "paid_leave" | "unpaid_leave";
  isLate?: boolean;
  // Set only when isLate/isEarlyOut is true — the specific rule and times
  // that fired it, e.g. "Morning Late-In: arrived 09:40, deadline 09:15".
  // See AttendanceDayRecord.late_reason.
  lateReason?: string | null;
  // Evening Early-Out (Settings → Attendance) — only ever true when that
  // switch is on.
  isEarlyOut?: boolean;
  // Penalty Early Out (2026-11-13): penaltyDeduction is already out of shiftsCompleted
  isPenaltyEarlyOut?: boolean;
  penaltyDeduction?: number;
  earlyOutMinutes?: number;
  // Legacy: payrolls generated before the Late/Permission rewrite flagged a
  // day "Without Permission" instead of ordinary Late. Never sent any more.
  withoutPermission?: boolean;
  isHalfShift?: boolean;
  // Where the first punch fell on the morning arrival timeline: on_time | late | excused | quarter | second_half.
  // "quarter" is a 0.75-shift day (shiftsCompleted says so); "second_half" is a Half Day worked in the evening.
  arrivalZone?: string | null;
  shiftsCompleted?: number;
  firstIn?: string | null;
  lastOut?: string | null;
  leaveType?: string | null;
  // production-only fields (legacy session-based payroll)
  sessions?: { sessionId: number; sessionName: string; completed: boolean; rate: number }[];
  totalSessions?: number;
  sessionAmount?: number;
  present?: boolean;
  // production-only fields (current shift-based payroll)
  shiftsEarned?: number;
  firstPunch?: string | null;
  lastPunch?: string | null;
};

/**
 * The production salary structure (owner 2026-12-05): the Overall Shift Salary = Per-Day Shift Salary + Others (e.g. 350 +
 * 100 = 450). Pay is unchanged (shifts x the overall rate); the block says what each part paid. `shiftSalaryAmount +
 * othersAmount` = the row's gross wages. A rate is null only on a merged row (a Missed Payroll entry of several parts, a
 * consolidated line) whose parts had different rates. Read it through `components/payroll/kit/rate-split.ts`, which
 * falls back for a row worked out before the structure existed.
 */
export type RateSplit = {
  shiftSalary: number | null;
  others: number | null;
  overall: number | null;
  shiftSalaryAmount: number;
  othersAmount: number;
};

/** A production worker's split on the profile now (the employee API's `productionSplit`); null without a rate. */
export type ProductionSplitNow = {
  shiftSalary: number;
  others: number;
  overall: number;
  /** False: nothing was recorded, so the whole rate is the Per-Day Shift Salary and Others is 0. */
  recorded: boolean;
};

/** One Emergency Term Loan EMI a staff payroll deducted (breakdown `deductions.emergencyLoanDetails`, 2026-12-05). */
export type EmergencyLoanSlipDetail = {
  loanId: number;
  loanNumber: string;
  repaymentId: number;
  instalment: number;
  of: number;
  amount: number;
};

export type PayrollBreakdown = {
  type: "staff" | "production";
  // Which attendance calculation produced this payroll (strict | simple)
  attendanceMode?: "strict" | "simple" | null;
  simpleHalfShiftCutoff?: string | null;
  halfDayFirstHalfEndTime?: string | null;
  halfDaySecondHalfStartTime?: string | null;
  // The arrival timeline the days were judged by (absent on payrolls generated before it existed).
  arrivalTimeline?: {
    lateWindowMinutes: number;
    permissionWindowMinutes: number;
    extraMinutes: number;
    quarterDeduction: number;
  } | null;
  // staff
  shift?: {
    id?: number | null;
    name: string;
    startTime: string;
    gracePeriodMinutes: number;
    saturdayOff: boolean;
  };
  // production
  weekNumber?: number;
  dateFrom?: string;
  dateTo?: string;
  // legacy session-based payroll only
  sessionConfigs?: {
    id: number;
    name: string;
    startTime: string;
    endTime: string;
    minCheckout: string;
    rate: number;
  }[];
  // current shift-based payroll only
  salaryPerShift?: number;
  // production (2026-12-05): Per-Day Shift Salary + Others and what each paid; absent on rows generated before
  rateSplit?: RateSplit | null;
  days: PayrollBreakdownDay[];
  summary: {
    // staff
    totalWorkingDays?: number;
    presentDays?: number;
    paidLeaveDays?: number;
    unpaidLeaveDays?: number;
    absentDays?: number;
    lateDays?: number;
    earlyOutDays?: number;
    // Penalty Early Out days and the shifts they took off (already out of the paid days); absent on older payrolls.
    penaltyEarlyOutDays?: number;
    penaltyEarlyOutShifts?: number;
    // Legacy (payrolls generated before the rewrite only).
    withoutPermissionDays?: number;
    halfShiftDays?: number;
    fullShiftDays?: number;
    effectivePaidDays?: number;
    // production
    totalDays?: number;
    daysWorked?: number;
    daysAbsent?: number;
    totalSessions?: number;
    totalShifts?: number;
  };
  earnings: {
    monthlySalary?: number;
    dailyRate?: number;
    effectiveDays?: number;
    basic?: number;
    hra?: number;
    allowances?: number;
    grossSalary: number;
    totalSessions?: number;
    totalShifts?: number;
    salaryPerShift?: number;
    // production (2026-12-05): the two parts of the rate and what each paid (absent on older rows)
    shiftSalaryRate?: number | null;
    othersRate?: number | null;
    shiftSalaryAmount?: number;
    othersAmount?: number;
  };
  deductions: {
    pf?: number;
    pfRate?: number;
    esi?: number;
    esiRate?: number;
    // Legacy: the salary-range PF/EF rule of a production payroll generated before the PF / ESI redesign (null/absent =
    // flat rates). New payrolls never carry it: they carry `statutory` below instead.
    pfEfRule?: { label: string; pfRate: number; efRate: number } | null;
    // TDS: the amount deducted and the percentage it was worked out with; only on payrolls of TDS employees.
    tds?: number;
    tdsPercent?: number | null;
    // How PF / ESI / TDS were decided for this payroll (absent on payrolls generated before the redesign).
    statutory?: PayrollStatutory | null;
    advances: number;
    advanceDetails: { advanceId: number; repaymentId: number; amount: number; notes?: string | null }[];
    /** (2026-12-05, staff) The month's Emergency Term Loan EMI(s): their own line (0 when none; absent on a payroll
     *  generated before them and on production). */
    emergencyTermLoan?: number;
    emergencyLoanDetails?: EmergencyLoanSlipDetail[];
    lateShiftPenalty?: number;
    // Staff: combined Morning Late-In / Evening Early-Out / excess-Permission
    // pool — see PayrollSettings.late_free_allowance / late_deduction_slabs.
    // Only the first three fields below exist on a Production payroll (its own
    // separate policy) and on a staff payroll generated before the rewrite
    // (which also had permissionsUsed) — every other field may be absent, so
    // read it through latePoolView() rather than directly.
    lateSummary?: {
      totalLateCount: number;
      billableLateCount: number;
      shiftDeductions: number;
      lateInCount?: number;
      earlyOutCount?: number;
      excessPermissionCount?: number;
      freeAllowanceUsed?: number;
      // Flagged days before the "a late day with an Excess permission counts once" de-duplication.
      lateInDays?: number;
      earlyOutDays?: number;
      freeAllowance?: number;
      permissionMonthlyCap?: number;
      // Legacy (pre-rewrite staff payrolls only).
      permissionsUsed?: number;
    } | null;
    // Legacy: the separate "Without Permission" pool retired by the rewrite.
    // A payroll generated before it still carries this deduction, so the
    // drawer keeps showing it or the line items would not add up.
    withoutPermissionPenalty?: number;
    withoutPermissionSummary?: {
      totalCount: number;
      freeAllowanceUsed: number;
      billableCount: number;
      shiftDeductions: number;
    } | null;
    total: number;
  };
  // Penalty Early Out (information only, NOT part of `total`: the shifts are already out of the paid days; `amount` is
  // what those part-days are worth at the day rate). Absent on payrolls generated before it existed.
  penaltyEarlyOut?: {
    enabled: boolean;
    days: number;
    shifts: number;
    amount: number;
    thresholdMinutes: number;
    deductionPerDay: number;
    measuredFrom: "shift_end" | "deadline";
    inLatePool: boolean;
    inPaidDays: boolean;
  } | null;
  netSalary: number;
};

export type PayrollBreakdownResponse = {
  payrollId: number;
  employee: {
    id: number;
    code: string;
    name: string;
    department?: string | null;
    designation?: string | null;
    employmentType: string;
    salary: number;
  };
  month: number;
  year: number;
  weekNumber?: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  salaryMode: string;
  status: string;
  summary: {
    grossSalary: number;
    deductions: number;
    bonus: number;
    netSalary: number;
  };
  breakdown: PayrollBreakdown | null;
};

export const getListSalarySlipsQueryKey = (params?: {
  employeeId?: number;
  month?: number;
  year?: number;
  weekNumber?: number;
  employmentType?: string;
  payCycle?: string;
}) => ["/api/salary-slips", params] as const;

export const useListSalarySlips = <TData = SalarySlipItem[]>(
  params?: {
    employeeId?: number;
    month?: number;
    year?: number;
    weekNumber?: number;
    employmentType?: string;
    /** One production pay cycle: weekly | biweekly | monthly. */
    payCycle?: string;
  },
  options?: UseQueryOptions<SalarySlipItem[], unknown, TData>,
) => {
  const qs = new URLSearchParams();
  if (params?.employeeId) qs.set("employeeId", String(params.employeeId));
  if (params?.month) qs.set("month", String(params.month));
  if (params?.year) qs.set("year", String(params.year));
  if (params?.weekNumber) qs.set("weekNumber", String(params.weekNumber));
  if (params?.employmentType) qs.set("employmentType", params.employmentType);
  if (params?.payCycle) qs.set("payCycle", params.payCycle);
  const q = qs.toString();
  return useQuery<SalarySlipItem[], unknown, TData>({
    queryKey: getListSalarySlipsQueryKey(params),
    queryFn: () => customFetch<SalarySlipItem[]>(`/api/salary-slips${q ? `?${q}` : ""}`),
    ...options,
  });
};

// ── Payroll Runs ──────────────────────────────────────────────────────────────

export type PayrollRunItem = {
  id: number;
  employeeId: number;
  employeeName?: string | null;
  employeeCode?: string | null;
  email?: string | null;
  bankAccount?: string | null;
  bankIfsc?: string | null;
  bankName?: string | null;
  departmentId?: number | null;
  departmentName?: string | null;
  salaryMode: string;
  month: number;
  year: number;
  weekNumber?: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  /** The production pay cycle the row was generated on; null for staff rows and rows from before the cycles. */
  payCycle?: string | null;
  /** Production (2026-11-06): the days the row really pays after a pay-cycle change, [{from, to}]; null = the whole
   *  period (always null for staff). */
  paidRanges?: { from: string; to: string }[] | null;
  totalWorkingDays: number;
  /** Display only (2026-11-04): the company's count of the month, every day but Sundays with the holidays INCLUDED
   *  (October 2026 = 27 beside 25 working days). Null for production rows; absent from an older server. */
  companyDays?: number | null;
  /** The month's declared holidays among those days (October 2026: 2). From 2026-11-04 a staff payroll divides by
   *  `companyDays` and pays the holidays, so its `totalWorkingDays` is the company month too. */
  holidayDays?: number | null;
  presentDays: number;
  absentDays: number;
  completedSessions?: number | null;
  otHours: number;
  otAmount: number;
  baseSalary: number;
  grossSalary: number;
  /** Everything deducted: PF, ESI, TDS, advance recovery and the late deduction (so it already includes `tdsDeduction`). */
  deductions: number;
  /** TDS taken from an employee on the TDS list (part of `deductions`); absent or 0 for every other row. */
  tdsDeduction?: number;
  /** The percentage that TDS was worked out with; null / absent when the row has no TDS. */
  tdsPercent?: number | null;
  bonus: number;
  finalSalary: number;
  status: string;
  notes?: string | null;
  createdAt?: string | null;
  // ── Staff month workflow (2026-11-10, backend payroll_month_workflow.py). Absent from an older server. ──
  /** The salary is On Hold: on the Salary Statement (HOLD), never in the records' bank file. */
  onHold?: boolean;
  holdChangedAt?: string | null;
  holdChangedBy?: string | null;
  /** A new joiner of the month kept out of the payroll until HR presses "Add to payroll". */
  newJoinerParked?: boolean;
  addedToPayrollAt?: string | null;
  addedToPayrollBy?: string | null;
  /** Paid as the employee sees it: "paid" only after the month's Mark as Paid (or a release and pay). */
  paymentStatus?: "not_paid" | "paid";
  paymentPaidAt?: string | null;
  paymentPaidBy?: string | null;
  /** Released from hold / new joiner and paid on its own after the month was finalized. */
  releasedFrom?: "hold" | "new_joiner" | null;
  /** "missed_payroll": added from the Missed Payroll page (2026-11-23) - in the records and the statement, but that page
   *  pays it, so no bank file here ever includes it; null / absent for every other payroll. */
  source?: "missed_payroll" | null;
  /** The employee's joining date as the profile holds it (Skipped Employees rows only). */
  joinDate?: string | null;
};

export const getListPayrollRunsQueryKey = (params?: {
  employeeId?: number;
  month?: number;
  year?: number;
  status?: string;
}) => ["/api/payroll", params] as const;

export const useListPayrollRuns = <TData = PayrollRunItem[]>(
  params?: { employeeId?: number; month?: number; year?: number; status?: string },
  options?: UseQueryOptions<PayrollRunItem[], unknown, TData>,
) => {
  const qs = new URLSearchParams();
  if (params?.employeeId) qs.set("employeeId", String(params.employeeId));
  if (params?.month) qs.set("month", String(params.month));
  if (params?.year) qs.set("year", String(params.year));
  if (params?.status) qs.set("status", params.status);
  const q = qs.toString();
  return useQuery<PayrollRunItem[], unknown, TData>({
    queryKey: getListPayrollRunsQueryKey(params),
    queryFn: () => customFetch<PayrollRunItem[]>(`/api/payroll${q ? `?${q}` : ""}`),
    ...options,
  });
};

export const useGeneratePayroll = () =>
  useMutation({
    mutationFn: (data: {
      month: number;
      year: number;
      runType?: "monthly" | "biweekly" | "all";
      weekNumber?: number;
    }) =>
      customFetch<{
        message: string;
        generated: number;
        skipped: number;
        skippedDetails: { employeeId: number; name: string; reason: string }[];
      }>("/api/payroll/generate", {
        method: "POST",
        body: JSON.stringify(data),
      }),
  });

// ── Payroll Skip Check (read-only, on-demand -no generation required) ─────

export type PayrollSkipReason = {
  employeeId: number;
  employeeCode: string;
  name: string;
  reason: string;
};

export type PayrollSkipCheckResult = {
  totalChecked: number;
  skippedCount: number;
  skipped: PayrollSkipReason[];
  /** Staff (2026-11-10): the month is finalized, so "skipped" = active staff with no payroll for it. */
  locked?: boolean;
};

export const getPayrollSkipCheckQueryKey = (params: {
  month: number;
  year: number;
  runType: "monthly" | "biweekly";
  weekNumber?: number;
}) => ["/api/payroll/skip-check", params] as const;

export const usePayrollSkipCheck = (
  params: { month: number; year: number; runType: "monthly" | "biweekly"; weekNumber?: number } | null,
) => {
  const qs = new URLSearchParams();
  if (params) {
    qs.set("month", String(params.month));
    qs.set("year", String(params.year));
    qs.set("runType", params.runType);
    if (params.weekNumber) qs.set("weekNumber", String(params.weekNumber));
  }
  return useQuery<PayrollSkipCheckResult>({
    queryKey: getPayrollSkipCheckQueryKey(params ?? { month: 0, year: 0, runType: "monthly" }),
    queryFn: () => customFetch<PayrollSkipCheckResult>(`/api/payroll/skip-check?${qs.toString()}`),
    enabled: !!params,
  });
};

// ── Payroll Generation Progress ─────────────────────────────────────────────

export type PayrollGenerateProgress = {
  stage: "idle" | "running" | "completed";
  total: number;
  completed: number;
  generated: number;
  skipped: number;
  currentEmployee: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

/** `kind` "production" polls /api/payroll/production/generate-progress (the same run, read under the Production Payroll
 *  rights, so a production-only role can follow its own run). */
export const useGeneratePayrollProgress = (enabled: boolean, kind: "staff" | "production" = "staff") =>
  useQuery<PayrollGenerateProgress>({
    queryKey: [kind === "production" ? "/api/payroll/production/generate-progress" : "/api/payroll/generate-progress"],
    queryFn: () =>
      customFetch<PayrollGenerateProgress>(
        kind === "production" ? "/api/payroll/production/generate-progress" : "/api/payroll/generate-progress",
      ),
    enabled,
    refetchInterval: enabled ? 1500 : false,
    // The pipeline only cares about the freshest snapshot -never serve a stale one.
    staleTime: 0,
  });

// ── Salary Slip Bulk Download/Email Progress ──────────────────────────────────

export type SalarySlipBulkProgress = {
  stage: "idle" | "running" | "completed";
  kind: "pdf" | "email" | null;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  currentEmployee: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

export const useSalarySlipBulkProgress = (enabled: boolean) =>
  useQuery<SalarySlipBulkProgress>({
    queryKey: ["/api/salary-slips/bulk-progress"],
    queryFn: () => customFetch<SalarySlipBulkProgress>("/api/salary-slips/bulk-progress"),
    enabled,
    refetchInterval: enabled ? 1500 : false,
    staleTime: 0,
  });

export type SalarySlipBulkEmailResult = {
  ok: boolean;
  sent: number;
  failed: number;
  failures: { employeeName: string; employeeCode: string; error: string }[];
};

// Production Payroll (one page per pay cycle) lives in ./production-cycles.ts.

// ── Session Configs ───────────────────────────────────────────────────────────

export type SessionConfigItem = {
  id: number;
  name: string;
  startTime: string;
  endTime: string;
  minimumCheckoutTime?: string | null;
  payAmount: number;
  isOvertime: boolean;
  order: number;
};

export const getSessionConfigsQueryKey = () => ["/api/session-configs"] as const;

export const useSessionConfigs = () =>
  useQuery<SessionConfigItem[]>({
    queryKey: getSessionConfigsQueryKey(),
    queryFn: () => customFetch<SessionConfigItem[]>("/api/session-configs"),
  });

export const useCreateSessionConfig = () =>
  useMutation({
    mutationFn: (data: {
      name: string;
      startTime: string;
      endTime: string;
      minimumCheckoutTime?: string | null;
      payAmount: number;
      isOvertime?: boolean;
      order?: number;
    }) =>
      customFetch<SessionConfigItem>("/api/session-configs", {
        method: "POST",
        body: JSON.stringify(data),
      }),
  });

export const useUpdateSessionConfig = () =>
  useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<SessionConfigItem> }) =>
      customFetch<SessionConfigItem>(`/api/session-configs/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
  });

export const useDeleteSessionConfig = () =>
  useMutation({
    mutationFn: (id: number) => customFetch<void>(`/api/session-configs/${id}`, { method: "DELETE" }),
  });

// ── Payroll Settings (singleton: company profile, pay calendar, bonus, late rules, SMTP...) ──────────────────

export type PayrollSettingsItem = {
  // Company profile -drives branding across the whole portal
  companyName: string;
  companyTagline: string;
  companyPhone: string;
  companyEmail: string;
  companyWebsite: string;
  companyGstin: string;
  companyPan: string;
  companyAddress: string;
  companyRegistration: string;
  // PF and ESI are no longer part of this document: their rules (per staff / production, global or per branch) live at
  // /api/pf-esi-settings (see ./pf-esi-settings.ts).
  // Compensation (CTC breakdown -does not affect payroll generation)
  basicPercent: number;
  hraPercent: number;
  // The company financial year start month (payroll reports, MD portal). The statutory bonus (staff and production,
  // each with its own rules and financial year) is no longer part of this document since 2026-12-04: it lives at
  // /api/bonus-settings/<staff|production> (pages/hr/bonus/api.ts).
  bonusFyStartMonth: number;
  // OT / Compensation (Compensation page's OT detection + announce)
  otDetectionEnabled?: boolean;
  otThresholdMinutes?: number;
  otCompensationType?: "pay" | "relaxation";
  // General
  payDay: number;
  productionPayType: string;
  defaultSalaryPerShift?: number;
  // Production pay cycles: one period rule per cycle (Settings → Production Payroll → Weekly / BiWeekly / Monthly) and
  // one set of late rules per cycle (Settings → Late Detection → Production). A save sends only the keys it owns: the
  // server merges prodCycles key by key. The five prodPeriod* values below are the old single schedule: no longer used.
  prodCycles?: ProdCyclesSettings;
  // Old single production period configuration (superseded by prodCycles)
  prodPeriodFrequency: "weekly" | "2weeks" | "3weeks" | "monthly";
  prodPeriodStyle: "calendar_month" | "weekday_anchored" | "custom_recurring";
  prodPeriodWeekdayAnchor?: "mon_sat" | "sun_sat" | null;
  prodPeriodAnchorDate?: string | null;
  prodPeriodCustomDays?: number | null;
  // Production attendance mode + Late Detection (Settings → Late Detection → Production)
  prodAttendanceMode: "simple" | "strict";
  prodLateDetectionEnabled?: boolean;
  prodLateFreeAllowance?: number;
  prodLateDeductionSlabs?: { fromLates: number; deductionShifts: number }[];
  // Salary slip header & signature
  slipCompanyName: string;
  slipCompanyAddress: string;
  minWageRate: number;
  signatureImage: string | null;
  // Resignation letter assets
  companyLogo: string | null;
  authorizedSignature: string | null;
  // Attendance calculation mode
  attendanceMode: "strict" | "simple";
  simpleHalfShiftCutoff: string;
  simpleGraceMinutes: number;
  lastPunchPostShiftGraceHours: number;
  firstPunchPreShiftBufferHours: number;
  // Staff next-morning cut-off (2026-11-19, like production's 06:00): a staff punch on the next morning BEFORE the cut-off
  // ends the day before as overtime when that day's punches leave a session open; from the cut-off on it is the new day's
  // arrival. From `staffNextMorningFrom` (forward-only); days before keep the forgotten last-out window above. An older
  // backend sends none of these.
  staffNextMorningEnabled?: boolean;
  /** "06:00" */
  staffNextMorningCutoff?: string;
  staffNextMorningFrom?: string | null;
  /**
   * Read-only: when the rule was switched on / off and which cut-off was in force (a day follows the entry in force on it,
   * so a change never re-judges an earlier day). `from` null = from the very start. Empty while never changed.
   */
  staffNextMorningHistory?: { from: string | null; enabled: boolean; cutoff: string }[];
  // Production attendance windows (1.5-shift day)
  prodFirstHalfStart: string;
  prodFirstHalfEnd: string;
  prodSecondHalfStart: string;
  prodSecondHalfEnd: string;
  prodExtraStart: string;
  prodExtraEnd: string;
  // Late Detection: Morning Late-In / Evening Early-Out (staff) -judged
  // against the shift's own start/end + grace, or that day's permission-
  // shifted effective boundary. Morning ships on; Evening ships off.
  morningLateInEnabled?: boolean;
  eveningEarlyOutEnabled?: boolean;
  // Penalty Early Out (staff, company-wide, 2026-11-13): leaving MORE than earlyOutPenaltyMinutes before the shift end
  // ("shift_end") or the Early-Out deadline = end - grace ("deadline") takes earlyOutPenaltyDeduction of a shift off the
  // day, separately from the late pool unless earlyOutPenaltyInLatePool. Off by default.
  earlyOutPenaltyEnabled?: boolean;
  earlyOutPenaltyMinutes?: number;
  earlyOutPenaltyDeduction?: number;
  earlyOutPenaltyFrom?: "shift_end" | "deadline";
  earlyOutPenaltyInLatePool?: boolean;
  // Early exit = Half Day (staff, company-wide, 2026-11-30): a last punch before this "HH:MM" (and before the shift
  // end) makes the day a Half Day (0.50) instead of a Penalty Early Out. "" = off. Ships as "16:30".
  earlyOutHalfDayBefore?: string;
  // Half-Day Detection (staff) -a punch at/after Second Half Start counts as the Evening Half. The fixed First Half
  // End time is retired (each shift's own first-half limit, from the arrival timeline below, replaces it); it is
  // still reported for older clients and for employees with no shift.
  halfDayFirstHalfEndTime?: string;
  halfDaySecondHalfStartTime?: string;
  // Arrival timeline (staff): minutes after the grace period that a first punch is Late, then that an approved
  // Morning Late-In permission still excuses, then the extra minutes that still count as the first half; and the
  // shift taken off a quarter-shift arrival. See lib/arrival-rules.ts.
  arrivalLateWindowMinutes?: number;
  arrivalPermissionWindowMinutes?: number;
  arrivalExtraMinutes?: number;
  arrivalQuarterDeduction?: number;
  // Afternoon (Night Late) lunch-return zone -strict mode only, untouched
  // axis, purely informational (can no longer demote the day).
  afternoonLateWindowMinutes?: number;
  afternoonPermissionWindowMinutes?: number;
  // Defaults pre-filled into a NEW shift; Manage Shift still owns the real
  // per-shift times (including start/end), so these never retro-change
  // existing shifts.
  defaultShiftGraceMinutes?: number;
  defaultShiftFirstHalfEnd?: string;
  defaultShiftLunchDurationMinutes?: number;
  defaultShiftLunchGraceMinutes?: number;
  // Late Detection deduction policy -Morning Late-In, Evening Early-Out,
  // and excess Permissions (beyond permissionMonthlyCap) share one pool.
  lateFreeAllowance?: number;
  lateDeductionSlabs?: { fromLates: number; deductionShifts: number }[];
  // Permission policy -approved permissions per employee per calendar month
  // that actually protect that day (shift the Late Detection boundary).
  permissionMonthlyCap?: number;
  // Permission pricing (staff only; Settings -> Late Detection -> Staff): when ON, the approved permissions beyond
  // permissionMonthlyCap leave the late pool and are priced on their own, after `permissionFreeAllowance` free ones,
  // by `permissionDeductionSlabs` (the same lookup as the late slabs). OFF (the default) changes nothing. All three are
  // company-wide rules, like permissionMonthlyCap. Absent on a backend that predates them.
  permissionPricingEnabled?: boolean;
  permissionFreeAllowance?: number;
  permissionDeductionSlabs?: { fromPermissions: number; deductionShifts: number }[];
  // False for a branch-assigned HR login: the Late Detection switches, the
  // Half-Day times and permissionMonthlyCap are company-wide rules a branch
  // login can see but not change (the server answers 403 company_wide_rule
  // if any of them is sent). True for an admin / branch-less login; absent on
  // an older backend, which is treated as editable.
  companyWideRulesEditable?: boolean;
  // Feature toggles (Settings master switches)
  compensationFeatureEnabled?: boolean;
  // Backup
  backupDirectory?: string;
  // SMTP / Email
  smtpHost: string;
  smtpPort: number;
  smtpUsername: string;
  // The App Password is write-only: GET never returns it (every HR login can read this endpoint), only whether one is
  // saved. On PUT, a non-empty smtpPassword replaces the saved one; an empty or absent one keeps it.
  smtpPassword?: string;
  smtpPasswordSet?: boolean;
  smtpFromEmail: string;
  smtpFromName: string;
  // HR / software-support contacts (Settings -> HR Contact); blank = not set. Company-wide: a branch login
  // sees them but the server refuses (403 company_wide_contact) if one is sent.
  hrContactName: string;
  hrContactPhone: string;
  hrContactWhatsapp: string;
  hrContactEmail: string;
  hrContactHours: string;
  supportContactName: string;
  supportContactPhone: string;
  supportContactWhatsapp: string;
  supportContactEmail: string;
  supportContactHours: string;
  contactNote: string;
  updatedAt: string | null;
};

export const getPayrollSettingsQueryKey = () => ["/api/payroll-settings"] as const;

export const usePayrollSettings = () =>
  useQuery<PayrollSettingsItem>({
    queryKey: getPayrollSettingsQueryKey(),
    queryFn: () => customFetch<PayrollSettingsItem>("/api/payroll-settings"),
    // read by many pages, changed rarely: every save (useUpdatePayrollSettings, the Settings tabs' setQueryData) updates
    // this key, so it is not fetched again on every navigation
    staleTime: 5 * 60_000,
  });

export const useUpdatePayrollSettings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<PayrollSettingsItem>) =>
      customFetch<PayrollSettingsItem>("/api/payroll-settings", {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: getPayrollSettingsQueryKey() });
    },
  });
};
