// Payroll insights: the read-only data behind the redesigned Staff Payroll and Production Payroll pages -a payroll's
// full details page, the issues payroll detected, the rules in force, and the Salary Statement. Backend:
// api/payroll_insights.py (+ _views), api/payroll_statement_views.py. Everything here is READ-ONLY: it explains what the
// payroll engine already decided from the stored breakdowns and never recomputes or writes a payroll.
import { useMutation, useQuery } from "@tanstack/react-query";
import type { UseQueryOptions } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";
import type { DayCompensationMarker } from "./attendance";
import type { PayrollBreakdownResponse, PayrollRunItem } from "./payroll";
import type { AlreadyPaidPart, CatchUpPart, DayRange, PayCycle } from "./production-cycles";

// ── Which payroll ─────────────────────────────────────────────────────────────

export type PayrollKind = "staff" | "production";

/** The slice of payroll a screen is about: one month of staff payroll, or one period of one production pay cycle. */
export type PayrollScope =
  | { kind: "staff"; month: number; year: number }
  | { kind: "production"; cycle: PayCycle; periodStart: string; periodEnd: string };

/** Optional narrowing every list endpoint accepts. */
export type PayrollListFilters = { departmentId?: number; employeeId?: number; branchId?: number };

/** The API base of a kind: staff is under /api/payroll (module "payroll"), production under /api/payroll/production
 *  (module "production_payroll"), so each role only reaches its own data. */
export const payrollApiBase = (kind: PayrollKind): string =>
  kind === "production" ? "/api/payroll/production" : "/api/payroll";

export function scopeQuery(scope: PayrollScope, filters?: PayrollListFilters): string {
  const qs = new URLSearchParams();
  if (scope.kind === "staff") {
    qs.set("month", String(scope.month));
    qs.set("year", String(scope.year));
  } else {
    qs.set("cycle", scope.cycle);
    qs.set("periodStart", scope.periodStart);
    qs.set("periodEnd", scope.periodEnd);
  }
  if (filters?.departmentId) qs.set("departmentId", String(filters.departmentId));
  if (filters?.employeeId) qs.set("employeeId", String(filters.employeeId));
  if (filters?.branchId) qs.set("branchId", String(filters.branchId));
  return qs.toString();
}

/** What the period is called on screen: "October 2026" for staff, "2 Feb - 8 Feb 2026" for a production period. */
export type PayrollPeriodInfo = {
  label: string;
  start: string; // ISO date
  end: string; // ISO date
  month: number;
  year: number;
  days: number;
  cycle: PayCycle | null;
  cycleLabel: string | null;
};

// ── Issues ────────────────────────────────────────────────────────────────────

export type IssueSeverity = "critical" | "warning" | "info";
export type IssueCategory = "attendance" | "pay" | "profile" | "rule" | "generation";

/**
 * Every kind of issue payroll can detect. The first block comes from a day's attendance, the second from the month /
 * period as a whole, the third from the employee's profile; "skipped" is added by the screens themselves for an
 * employee payroll could not generate for (it has no payroll row, so the issues endpoint never returns it).
 */
export type IssueCode =
  | "absent"
  | "unpaid_leave"
  | "late_in"
  | "early_out"
  | "half_day"
  | "quarter_day"
  | "missing_punch"
  | "no_attendance"
  | "no_shift"
  | "late_penalty"
  | "excess_permission"
  | "advance_recovery"
  | "ot_pay"
  | "adjustment"
  | "bank_missing"
  | "pf_number_missing"
  | "esi_number_missing"
  | "skipped";

export type PayrollIssue = {
  /** Stable within a response: `${payrollId}:${code}:${date ?? "period"}`. */
  id: string;
  payrollId: number | null;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  department: string | null;
  designation: string | null;
  code: IssueCode;
  category: IssueCategory;
  severity: IssueSeverity;
  /** Short name: "Late arrival", "Absent", "No shift assigned". */
  title: string;
  /** The specifics: "First punch 09:42, after General 09:00 + 10 min grace (09:10)". */
  detail: string;
  /** The day it was detected on (an attendance date, ISO); null for an issue about the whole period. */
  date: string | null;
  /** When payroll flagged it: the time the payroll was last computed (ISO datetime). */
  detectedAt: string | null;
  /** What it cost, when it costs anything: days of pay, shifts, rupees. */
  impact: { days?: number; shifts?: number; amount?: number; label?: string } | null;
  /** The rule that fired it and where HR changes that rule. */
  rule: { label: string; settingsPath: string | null } | null;
  /** Raw facts behind it (punch times, counts), for the details screens. */
  facts?: Record<string, string | number | boolean | null>;
};

export type IssueCodeCount = {
  code: IssueCode;
  label: string;
  severity: IssueSeverity;
  category: IssueCategory;
  count: number;
};

export type PayrollIssuesSummary = {
  employees: number; // payrolls in the scope
  employeesWithIssues: number;
  total: number;
  bySeverity: Record<IssueSeverity, number>;
  byCode: IssueCodeCount[];
  byDepartment: { department: string; count: number }[];
};

export type PayrollIssuesResponse = {
  scope: PayrollPeriodInfo;
  /** The time the newest payroll in the scope was computed (ISO), the moment its issues were flagged. */
  detectedAt: string | null;
  summary: PayrollIssuesSummary;
  issues: PayrollIssue[];
};

export const getPayrollIssuesQueryKey = (scope: PayrollScope, filters?: PayrollListFilters) =>
  ["/api/payroll/insights/issues", scope, filters ?? null] as const;

export const usePayrollIssues = (
  scope: PayrollScope | null,
  filters?: PayrollListFilters,
  options?: Partial<UseQueryOptions<PayrollIssuesResponse>>,
) =>
  useQuery<PayrollIssuesResponse>({
    queryKey: getPayrollIssuesQueryKey(scope ?? { kind: "staff", month: 0, year: 0 }, filters),
    queryFn: () =>
      customFetch<PayrollIssuesResponse>(`${payrollApiBase(scope!.kind)}/issues?${scopeQuery(scope!, filters)}`),
    enabled: !!scope,
    ...options,
  });

// ── Rules ─────────────────────────────────────────────────────────────────────

/** Where a rule comes from: the Settings page, the employee's own profile, their assigned shift, or their pay cycle. */
export type RuleSource = "settings" | "employee" | "shift" | "cycle";

export type RuleItem = {
  /** "attendance_mode", "late_free_allowance", "pf_rules", ... */
  key: string;
  label: string;
  /** In words: "Strict (4-punch)", "3 free, then slabs", "12% when Basic is up to ₹25,000". */
  value: string;
  detail?: string | null;
  source: RuleSource;
  /** The Settings address that changes it (deep link: /hr/settings?tab=...#setting-id), or null when it is not a setting. */
  settingsPath: string | null;
  /** On a payroll's details: what that payroll was generated with ... */
  applied?: string | null;
  /** ... and whether the rule has been changed since (so regenerating would price it differently). */
  changed?: boolean;
};

export type RuleGroup = { group: string; items: RuleItem[] };

/** One employee's rules in the "Rules assigned to each employee" table. */
export type EmployeeRules = {
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  department: string | null;
  designation: string | null;
  payrollId: number | null;
  /** Short chips for the table: [{ key: "shift", label: "General 09:00-18:00", tone: "info" }, ...]. */
  chips: {
    key: string;
    label: string;
    tone: "success" | "warning" | "caution" | "danger" | "info" | "accent" | "neutral";
  }[];
  /** The employee's rules in full (the same shape as the details page's groups). */
  groups: RuleGroup[];
  /** Problems with the assignment itself: "no_shift", "no_rate", "no_cycle" ... */
  flags: string[];
};

/**
 * One group of the Staff Payroll Rules page's own rules (backend/api/payroll_rules_overview.py): who is paid, the month's
 * workflow, pay days, leaving early, paid leave, advances and loans, Excess / Detection, rounding. `key` is stable
 * ("eligibility", "workflow", "pay_days", "early_exit", "leave", "advances", "excess", "rounding"). An item's
 * `settingsPath` is a Settings deep link (or null); `pagePath` the page that manages a rule that is not a setting.
 */
export type PolicyItem = RuleItem & {
  /** Holidays, Manage Shifts, Missed Payroll, Employees; null for a setting or a rule of how payroll works. */
  pagePath?: string | null;
  /** "Open Holidays" */
  pageLabel?: string | null;
};

export type PolicyGroup = { key: string; group: string; items: PolicyItem[] };

export type PayrollRulesResponse = {
  scope: PayrollPeriodInfo;
  /** Rules configured on the Settings page that this payroll uses, grouped, each with its Settings link. */
  settings: RuleGroup[];
  employees: EmployeeRules[];
  /** Staff only (2026-12-03): the Rules page's own rules. */
  policies?: PolicyGroup[];
};

export const getPayrollRulesQueryKey = (scope: PayrollScope, filters?: PayrollListFilters) =>
  ["/api/payroll/insights/rules", scope, filters ?? null] as const;

export const usePayrollRules = (
  scope: PayrollScope | null,
  filters?: PayrollListFilters,
  options?: Partial<UseQueryOptions<PayrollRulesResponse>>,
) =>
  useQuery<PayrollRulesResponse>({
    queryKey: getPayrollRulesQueryKey(scope ?? { kind: "staff", month: 0, year: 0 }, filters),
    queryFn: () =>
      customFetch<PayrollRulesResponse>(`${payrollApiBase(scope!.kind)}/rules?${scopeQuery(scope!, filters)}`),
    enabled: !!scope,
    ...options,
  });

// ── One payroll's details ─────────────────────────────────────────────────────

/** A line of the earnings or deductions list, ready to draw. */
export type MoneyLine = {
  key: string;
  label: string;
  /** How it was worked out: "₹30,000 / 26 working days x 24 days". */
  note?: string | null;
  amount: number;
  /** "info" lines are shown but not added (e.g. the daily rate). */
  kind: "earning" | "deduction" | "info" | "subtotal";
  /** The rule behind it, when there is one. */
  ruleKey?: string | null;
};

/** One day of the period in the same shape for staff and production. */
// A day may carry the compensation marker (compensationKind / Minutes / Note) once the details endpoint sends it; it
// does not today (payroll_insights.py builds the day from the stored breakdown), so the screens draw it only when present.
/** Why a day was what it was, for the calendar: the six attendance categories HR looks for (read live from the attendance records). */
export type DayMark = "late" | "permission" | "excess_permission" | "on_duty" | "on_duty_punch" | "missed_punch";

export type PayrollDay = DayCompensationMarker & {
  date: string;
  day: string;
  /** staff: present | absent | paid_leave | unpaid_leave; production: present | half_shift | absent | holiday | ... */
  status: string;
  firstIn: string | null;
  lastOut: string | null;
  /** Shifts the day earned (staff: 1 / 0.5 / 0.75 per present day, production: 0.25 steps). */
  shifts: number | null;
  flags: IssueCode[];
  /** The attendance categories of the day (permission, On-Duty, missed punch ...). Older servers do not send it. */
  marks?: DayMark[];
  note: string | null;
  /** Production (2026-12-05): how the shift engine counted the day's punches ("worked 08:30-12:45 and 13:25-22:33 ...; the
   *  punch 17:56 has no pair and is ignored"). Only on the details page; absent from an older server. */
  shiftWorking?: string | null;
  /** Late In and Early Out, apart (Late In = arrived after the shift start and grace; Early Out = left before the shift end). */
  isLate?: boolean;
  isEarlyOut?: boolean;
  /** Penalty Early Out (2026-11-13): penaltyDeduction is already out of `shifts`. Absent on an older backend. */
  isPenaltyEarlyOut?: boolean;
  penaltyDeduction?: number;
  /** A Sunday (the default weekly holiday; production works Sundays, so false for them). */
  isSunday?: boolean;
  /** The declared holiday's own name, when the day is one. */
  holidayName?: string | null;
  /** An approved Casual Leave day (payroll stores it as an ordinary present day). */
  casualLeave?: boolean;
  /** The compensation behind the day: a paid day given for extra work. */
  compensationType?: "compensation" | "sunday_compensation" | "ot_compensation" | null;
  /** Where an On-Duty request stands for the day: it only counts once HR approved the request AND the punches are in. */
  onDuty?: OnDutyInfo | null;
  /** A Sunday / holiday / day off somebody worked: it shows what was worked, not "holiday". */
  workedOffDay?: boolean;
  /** The day's latest HR attendance edit and where its approval stands (the "!" on the calendar). Omitted when HR never
   *  edited the day. */
  hrEdit?: HrEdit | null;
  /** TODAY while its shift is still running (2026-11-26): shown "In progress", no shift count, left out of totals. */
  inProgress?: boolean;
  /** When the day is counted (shift end + grace + 1 min, ISO with offset); null when the day is settled. */
  provisionalUntil?: string | null;
};

// ── HR attendance edits (2026-11-02) ──────────────────────────────────────────
// Every change HR proposes on the Edit Attendance form is a request the Department Head approves first, then HR; the
// calendar marks the day with a "!" and says what was changed and where the approval stands. Backend: api/hr_edit_marks.py.

/** Where an HR edit stands: waiting for the Department Head, waiting for HR (the second approval), applied, or rejected. */
export type HrEditStatus = "waiting_hod" | "waiting_hr" | "applied" | "rejected";

/** The option group of the Edit Attendance form the edit was made from (the last five added on 2026-11-24). */
export type HrEditOption =
  | "worked"
  | "compensation"
  | "not_worked"
  | "permission"
  | "late"
  | "casual_leave"
  | "on_duty"
  | "early_out"
  | "leave"
  | "missing_punch"
  | "penalty_waiver"
  | "ot_pay";

/** One side of an edit: what the day was ("Present", 1 shift) or what it was changed to. */
export type HrEditSide = { label: string; shifts: number | null };

export type HrEdit = {
  requestId: number;
  status: HrEditStatus;
  /** In words: "Waiting for Department Head (Suresh Raj)", "Applied - approved by ... on 02 Nov 2026" ... */
  stageLabel: string;
  from: HrEditSide;
  to: HrEditSide;
  option: HrEditOption;
  type: string;
  /** "Half Day", "Permission · Morning Late-In", "Mark as Late", "Casual Leave · First half", "On-Duty" ... */
  typeLabel: string;
  reason: string | null;
  /** The Department Head's or HR's comment on their decision. */
  comment: string | null;
  raisedBy: string | null;
  raisedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
};

export type OnDutyState = "verified" | "punches_pending" | "no_punches" | "pending" | "rejected";

export type OnDutyInfo = { state: OnDutyState; label: string; destination: string };

/** A day of the period the payroll does not list (a Sunday, a holiday, a Saturday off), with what was worked on it, if anything. */
export type OffDay = {
  date: string;
  kind: "weekly_off" | "holiday" | "off";
  name: string | null;
  attendance: PayrollDay | null;
  onDuty?: OnDutyInfo | null;
  /** The day's latest HR attendance edit (also on `attendance` when the day was worked). Omitted when none. */
  hrEdit?: HrEdit | null;
};

/** The whole monthly salary by component, and what each came to for the days this payroll paid. */
export type PayrollSalaryBreakup = {
  /** False when the employee has no recorded split and this is the automatic 50% + 50% one. */
  recorded: boolean;
  monthly: number;
  earned: number;
  firstPortion: { full: number; earned: number };
  secondPortion: { full: number; earned: number };
  components: { key: string; label: string; full: number; earned: number; portion: "first" | "second" }[];
};

/** One Casual Leave day held in the payroll's month (approved, or waiting for approval). */
export type PayrollCasualLeaveDay = {
  date: string;
  portion: "full" | "first_half" | "second_half";
  portionLabel: string;
  days: number;
  status: "approved" | "pending";
  /** On a new-rule birthday: a paid birthday leave that uses no Casual Leave balance. */
  birthday: boolean;
};

/** Staff (2026-12-02): Casual Leave of the payroll's month: eligibility under the policy and the days taken. */
export type PayrollCasualLeave = {
  eligible: boolean;
  reasonCode: "not_staff" | "no_join_date" | "under_service" | null;
  /** Why not eligible ("Eligible from 15 Feb 2027 (3/6 months of service)"); null when eligible. */
  reason: string | null;
  eligibleFrom: string | null;
  /** "1 day a month, after 6 months of service" */
  policy: string;
  /** What may still be asked for with a date in the month; null when not eligible or no balance is kept. */
  remaining: number | null;
  usedDays: number;
  pendingDays: number;
  days: PayrollCasualLeaveDay[];
};

/** Where a loan card's month stands against THIS payroll. */
export type PayrollLoanState = "deducted" | "partly" | "not_deducted" | "nothing_due" | "paid_otherwise";

export type PayrollLoanItem = {
  id: number;
  amount: number;
  takenOn: string | null;
  status: string;
  /** Term Loan: the monthly instalment and how many months. */
  emi: number | null;
  months: number | null;
  /** "Nov 2026": the month repayment starts. */
  startsIn: string | null;
  totalRepaid: number;
  outstanding: number;
  /** Due in the payroll's month (from the salary or paid another way). */
  monthDue: number;
  /** What this payroll deducted for it. */
  deducted: number;
  paidOtherwise: number;
  otherMethod: string | null;
  /** The next instalment after the month ("Jan 2027"). */
  nextDue: string | null;
  state: PayrollLoanState;
  /** Emergency Term Loan items only (2026-12-05): "ETL/2026/0001", its tenure and the EMIs repaid / left. */
  loanNumber?: string;
  tenureMonths?: number;
  repaidEmis?: number;
  remainingEmis?: number;
};

export type PayrollLoanCard = {
  /** "emergency" = the Emergency Term Loan card (2026-12-05), `emergencyLoan` below. */
  type: "general" | "term" | "emergency";
  label: string;
  amount: number;
  monthDue: number;
  deducted: number;
  paidOtherwise: number;
  outstanding: number;
  state: PayrollLoanState;
  advances: PayrollLoanItem[];
};

/** One compensation claim of an overtime day, with its approval steps (the HOD, then HR when the claim needs both). */
export type PayrollOtClaim = {
  id: number;
  kind: string;
  kindLabel: string | null;
  otDate: string | null;
  /** "OT shift compensation claim (0.50 shift on 20 Nov 2026)" */
  what: string | null;
  minutes: number | null;
  shifts: number | null;
  useDate: string | null;
  status: "pending" | "approved" | "rejected";
  statusLabel: string | null;
  stage: string | null;
  raisedByRole: string | null;
  requestedBy: string | null;
  createdAt: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  steps: { label: string; state: string | null; by: string | null; at: string | null; comment: string | null }[];
};

/** Where one overtime day stands: claimed (pending / approved), rejected (may be claimed again), unclaimed, past its
 *  claim deadline, decided by HR (Pay / relaxation) or worth nothing to claim. */
export type PayrollOtState = "pending" | "approved" | "rejected" | "unclaimed" | "expired" | "decided" | "none";

export type PayrollOtRecord = {
  id: number;
  date: string;
  otMinutes: number;
  /** "1 h 15 min" */
  otText: string;
  shiftEnd: string | null;
  lastPunch: string | null;
  lastPunchNextDay: boolean;
  /** type1 = next-day late-in allowance, type2 = shift compensation, legacy = an older record */
  type: "type1" | "type2" | "legacy";
  allowanceMinutes: number | null;
  shifts: number | null;
  /** "30 min late-in allowance" / "0.50 shift" */
  valueText: string;
  /** HR's own decision on the day ("Paid in salary", "Given as relaxation"), if any */
  decision: string | null;
  state: PayrollOtState;
  /** the last day it may be claimed */
  claimBy: string | null;
  claim: PayrollOtClaim | null;
};

/** Staff (2026-12-02): the month's overtime, its claims and what the payroll paid for it. */
export type PayrollOvertime = {
  days: number;
  totalMinutes: number;
  totalText: string;
  type1: { days: number; allowanceMinutes: number };
  type2: { days: number; shifts: number };
  claimed: number;
  pending: number;
  approved: number;
  rejected: number;
  unclaimed: number;
  expired: number;
  decidedByHr: number;
  paidInSalary: number;
  records: PayrollOtRecord[];
  claims: PayrollOtClaim[];
};

export type PayrollDetails = {
  payrollId: number;
  kind: PayrollKind | "legacy_session";
  /** The payroll's salary slip (for the PDF / email / WhatsApp actions) and its number; null when none was stored. */
  slipId: number | null;
  slipNumber: string | null;
  status: string;
  /** The last time payroll computed this record, and the first time it did (ISO datetimes). */
  generatedAt: string | null;
  firstGeneratedAt: string | null;
  period: PayrollPeriodInfo;
  employee: {
    id: number;
    code: string;
    name: string;
    department: string | null;
    designation: string | null;
    branch: string | null;
    employmentType: string;
    /** "active" | "inactive" ... (the employee's status now). */
    status: string;
    /** The employee's phone number as it is on the profile; null when there is none. */
    phone: string | null;
    joinDate: string | null;
    salaryAmount: number | null;
    salaryPerShift: number | null;
    payCycle: PayCycle | null;
    /** Payment readiness without exposing the full account number. */
    bank: { hasAccount: boolean; bankName: string | null; hasIfsc: boolean; accountLast4: string | null };
    pfNumber: string | null;
    esiNumber: string | null;
    /** The two salary-split portions (Basic+DA+Retaining | Other+Petrol+HRA+Special+CA), when recorded. */
    split: { first: number; second: number; components: { key: string; label: string; amount: number }[] } | null;
  };
  money: {
    gross: number;
    deductions: number;
    bonus: number;
    otAmount: number;
    net: number;
    /** Staff: the monthly salary and the daily rate it is prorated by. */
    monthlySalary: number | null;
    dailyRate: number | null;
  };
  /** Counts of days / shifts (the breakdown's own summary, same keys). */
  summary: Record<string, number | null>;
  /** The employee's whole monthly salary split into components (staff only). */
  salary?: PayrollSalaryBreakup | null;
  /** Production (2026-11-06): which days this payroll pays. `partial` false = the whole period, as usual; after a
   *  pay-cycle change it pays `payRanges` of the period (`alreadyPaid` names the payroll that paid the rest) plus any
   *  catch-up days before it. Null for staff; absent from an older server. */
  coverage?: {
    periodDays: number;
    paidDays: number | null;
    paidRanges: DayRange[];
    payRanges: DayRange[];
    alreadyPaid: AlreadyPaidPart[];
    catchUp: CatchUpPart[];
    partial: boolean;
  } | null;
  /** The other days of the period (Sundays, holidays) with the real attendance when somebody worked one. */
  offDays?: OffDay[];
  /** Whether the days were just re-read from the attendance records (the Sync button), and how many changed. */
  calendarSync?: { live: boolean; syncedAt: string | null; changedDays: number };
  earnings: MoneyLine[];
  deductions: MoneyLine[];
  /** The rules that govern this employee, as applied to this payroll, with the current Settings value when it changed. */
  rules: RuleGroup[];
  issues: PayrollIssue[];
  issueCounts: { total: number; bySeverity: Record<IssueSeverity, number>; byCode: Record<string, number> };
  days: PayrollDay[];
  advances: { advanceId: number; repaymentId: number; amount: number; notes: string | null }[];
  /** Staff (2026-12-02): Casual Leave of the month; null for production. Absent from an older server. */
  casualLeave?: PayrollCasualLeave | null;
  /** Staff (2026-12-02): the Salary Advance / Term Loan cards (a type with nothing for the month is null). */
  loans?: { salaryAdvance: PayrollLoanCard | null; termLoan: PayrollLoanCard | null } | null;
  /** Staff (2026-12-05): the Emergency Term Loan card (its own deduction line); null when none matters to the month or
   *  for production. Absent from an older server. */
  emergencyLoan?: PayrollLoanCard | null;
  /** Staff (2026-12-02): the month's overtime days, claims and approvals; null for production. */
  overtime?: PayrollOvertime | null;
  /** Notes HR typed when adjusting (Payroll.notes). */
  notes: string | null;
  /** The same employee's earlier payrolls of the same kind, newest first (up to 6). */
  history: { payrollId: number; label: string; net: number; status: string; issues: number }[];
  /** The neighbours of this payroll in the same period (ordered by employee name), for Previous / Next. */
  neighbours: { previousId: number | null; nextId: number | null; position: number; total: number };
  /** What the list page needs to link back to the right place. */
  context: {
    kind: PayrollKind;
    month: number;
    year: number;
    cycle: PayCycle | null;
    periodStart: string | null;
    periodEnd: string | null;
  };
};

export const getPayrollDetailsQueryKey = (kind: PayrollKind, id: number) =>
  ["/api/payroll/insights/details", kind, id] as const;

export const usePayrollDetails = (kind: PayrollKind, id: number | null) =>
  useQuery<PayrollDetails>({
    queryKey: getPayrollDetailsQueryKey(kind, id ?? 0),
    queryFn: () => customFetch<PayrollDetails>(`${payrollApiBase(kind)}/${id}/details`),
    enabled: !!id,
  });

// ── Salary Statement ──────────────────────────────────────────────────────────

export type StatementColumn = {
  key: string;
  label: string;
  /** A second header line, like the printed statement's "Total / Days". */
  sub?: string | null;
  align: "left" | "center" | "right";
  format: "text" | "int" | "days" | "money";
  /** Relative width (1 = a narrow number column). */
  weight: number;
  /** The column adds up in the department subtotal and the grand total. */
  total: boolean;
  group: "identity" | "attendance" | "earnings" | "deductions" | "result";
};

export type StatementRow = {
  /** null on a subtotal / total line. */
  payrollId: number | null;
  employeeId: number | null;
  sno: number | null;
  status: string | null;
  values: Record<string, number | string | null>;
};

export type StatementGroup = {
  key: string;
  /** The department (the printed statement's ACCOUNTS / ADMIN band). */
  label: string;
  rows: StatementRow[];
  subtotal: StatementRow;
};

export type SalaryStatement = {
  kind: PayrollKind;
  company: { name: string; branchLabel: string | null };
  title: string;
  period: PayrollPeriodInfo & { fromLabel: string; toLabel: string };
  generatedAt: string;
  columns: StatementColumn[];
  groups: StatementGroup[];
  total: StatementRow;
  counts: { employees: number; departments: number; paid: number; pending: number };
  /** How the columns were worked out and what the HRMS does not track (printed under the table). */
  notes: string[];
};

export const getSalaryStatementQueryKey = (scope: PayrollScope, filters?: PayrollListFilters) =>
  ["/api/payroll/insights/statement", scope, filters ?? null] as const;

export const useSalaryStatement = (
  scope: PayrollScope | null,
  filters?: PayrollListFilters,
  options?: Partial<UseQueryOptions<SalaryStatement>>,
) =>
  useQuery<SalaryStatement>({
    queryKey: getSalaryStatementQueryKey(scope ?? { kind: "staff", month: 0, year: 0 }, filters),
    queryFn: () =>
      customFetch<SalaryStatement>(`${payrollApiBase(scope!.kind)}/salary-statement?${scopeQuery(scope!, filters)}`),
    enabled: !!scope,
    ...options,
  });

// ── One payroll's stored breakdown and its changes, by kind (2026-11-16) ─────────

/** The breakdown of one payroll from its own kind's route: a production row is read and changed under
 *  /api/payroll/production (Production Payroll rights), a staff row under /api/payroll. */
export const getPayrollBreakdownOfQueryKey = (kind: PayrollKind, id: number) =>
  [payrollApiBase(kind), id, "breakdown"] as const;

export const usePayrollBreakdownOf = (kind: PayrollKind, id: number | null) =>
  useQuery<PayrollBreakdownResponse>({
    queryKey: getPayrollBreakdownOfQueryKey(kind, id ?? 0),
    queryFn: () => customFetch<PayrollBreakdownResponse>(`${payrollApiBase(kind)}/${id}/breakdown`),
    enabled: !!id,
  });

/** PATCH a payroll on its own kind's route (Mark as Cleared, bonus, deductions, notes). */
export const useUpdatePayrollOf = () =>
  useMutation({
    mutationFn: ({
      kind,
      id,
      data,
    }: {
      kind: PayrollKind;
      id: number;
      data: Partial<{ status: string; bonus: number; deductions: number; notes: string }>;
    }) =>
      customFetch<PayrollRunItem>(`${payrollApiBase(kind)}/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
  });
