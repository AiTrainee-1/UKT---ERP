// Loan & Advance -> Emergency Term Loan (owner 2026-12-05): the rules behind the page, apart from the screens so they can
// be tested on their own. Nothing here decides a real amount: the server (api/emergency_loan/service.py) creates the EMI
// schedule and the staff payroll deducts it. The EMI and schedule previews are twins of service.emi_for /
// schedule_amounts, only to show HR what a save or an approval will create; the form checks mirror service._validated /
// _start_of / record_payment so HR reads the problem before saving (the server checks everything again).

import type {
  EmergencyDeductionStatus,
  EmergencyForwardTarget,
  EmergencyLoan,
  EmergencyLoanEvent,
  EmergencyLoanInput,
  EmergencyLoanRules,
  EmergencyLoanStatus,
  EmergencyPaymentMethod,
} from "@/lib/api-client/custom-hooks/emergency-loans";
import { ApiError } from "@/lib/api-client/custom-fetch";
import { istDay } from "@/lib/date-range";
import { roundUpRupee } from "@/lib/round-up-rupee";
import type { Tone } from "@/lib/statusTones";
import {
  ALL_MONTHS,
  cleanRemark,
  currentPeriod,
  parsePeriod,
  periodKey,
  periodLabel,
  periodToUrl,
  REMARK_MIN,
  type ExportCell,
  type ExportColumn,
  type Period,
  type SettlementExport,
  type SummaryCard,
} from "../logic";
import { EMERGENCY_LOAN_TITLE, LOAN_ADVANCE_TITLE } from "../routes";
import { MONTH_FULL, MONTHS, formatDate, formatMoney, matchesWords, monthLabel } from "../shared";

export { ALL_MONTHS, currentPeriod, parsePeriod, periodKey, periodLabel, periodToUrl, type Period };

// ─── Words and colours ────────────────────────────────────────────────────────────

export const STATUS_LABEL: Record<EmergencyLoanStatus, string> = {
  pending: "Pending approval",
  approved: "Active",
  rejected: "Rejected",
  closed: "Completed",
};

export const STATUS_TONE: Record<EmergencyLoanStatus, Tone> = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  closed: "neutral",
};

export const DEDUCTION_LABEL: Record<EmergencyDeductionStatus, string> = {
  deducted: "Deducted",
  due: "Due",
  paid_directly: "Paid directly",
  none: "None",
};

export const DEDUCTION_TONE: Record<EmergencyDeductionStatus, Tone> = {
  deducted: "success",
  due: "warning",
  paid_directly: "info",
  none: "neutral",
};

export const FORWARD_TARGETS: readonly { key: EmergencyForwardTarget; label: string }[] = [
  { key: "md", label: "MD" },
  { key: "auditor", label: "Auditor" },
  { key: "accounts", label: "Accounts" },
];

export const forwardLabel = (to: EmergencyForwardTarget): string => FORWARD_TARGETS.find((t) => t.key === to)!.label;

/** How HR may record a direct payment (service.PAYMENT_METHODS); payroll deductions are the payroll's own. */
export const PAYMENT_METHODS: readonly { value: Exclude<EmergencyPaymentMethod, "payroll">; label: string }[] = [
  { value: "cash", label: "Hand Cash" },
  { value: "gpay", label: "GPay" },
  { value: "bank", label: "Bank Transfer" },
];

/** "1 month", "6 months". */
export const monthsText = (n: number): string => `${n} ${n === 1 ? "month" : "months"}`;

/** "Dec 2026" from "2026-12"; "" for nothing. */
export function ymLabel(ym: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym ?? "");
  return m ? monthLabel(Number(m[2]), Number(m[1])) : "";
}

const DEFAULT_VALUES = {
  maxTenureMonths: 12,
  minAmount: 0,
  firstDeduction: "next",
  emiRounding: "rupee",
  oneOpenAtATime: true,
  minServiceMonths: 0,
} as const;

/** The rules while the server's are not read yet: the owner's defaults (rules.py DEFAULT). The page shows the server's
 *  own summary line; this one is only the fallback's. */
export const DEFAULT_RULES: EmergencyLoanRules = {
  ...DEFAULT_VALUES,
  absoluteMaxMonths: DEFAULT_VALUES.maxTenureMonths,
  staffOnly: true,
  summary: rulesSummary(DEFAULT_VALUES),
};

/** The rules as one line (rules.summary), from the rules given: the Settings preview, before they are saved. */
export function rulesSummary(r: Omit<EmergencyLoanRules, "summary" | "absoluteMaxMonths" | "staffOnly">): string {
  const amount = r.minAmount ? `from ${formatMoney(r.minAmount)}` : "any amount";
  const months = r.maxTenureMonths === 1 ? "1 monthly EMI" : `1 to ${r.maxTenureMonths} monthly EMIs`;
  const first = r.firstDeduction === "next" ? "the month after the issue date" : "the issue date's month";
  const parts = [amount, months, `first EMI ${first}`, "staff only"];
  if (r.oneOpenAtATime) parts.push("one open loan per employee");
  if (r.minServiceMonths) parts.push(`after ${r.minServiceMonths} months of service`);
  return parts.join(", ");
}

// ─── Months ───────────────────────────────────────────────────────────────────────

export type Ym = { month: number; year: number };

const indexOf = (p: Ym) => p.year * 12 + p.month - 1;
const fromIndex = (i: number): Ym => ({ month: (i % 12) + 1, year: Math.floor(i / 12) });

/** The month `n` months after (service._add_months). */
export const addMonths = (p: Ym, n: number): Ym => fromIndex(indexOf(p) + n);

/** The month of a day ("2026-12-05" -> Dec 2026); null when it is not a day. */
export function monthOfDay(day: string | null | undefined): Ym | null {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(day ?? "");
  return m ? { month: Number(m[2]), year: Number(m[1]) } : null;
}

/** The first EMI's month by the rules (service.default_start): the month after the issue date, or the issue month. */
export function defaultStart(issuedOn: string, rules: Pick<EmergencyLoanRules, "firstDeduction">): Ym | null {
  const issued = monthOfDay(issuedOn);
  if (!issued) return null;
  return rules.firstDeduction === "same" ? issued : addMonths(issued, 1);
}

/** Why the first EMI cannot be in this month (service._start_of), or null. The payroll month being finalized or
 *  confirmed is the server's to say. */
export function startProblem(start: Ym, issuedOn: string): string | null {
  const issued = monthOfDay(issuedOn);
  if (!issued) return null;
  if (indexOf(start) < indexOf(issued))
    return `The first EMI cannot be before the loan is issued (${monthLabel(issued.month, issued.year)}).`;
  if (indexOf(start) > indexOf(issued) + 12) return "The first EMI must be within 12 months of the issue date.";
  return null;
}

// ─── The EMI and its schedule (service.emi_for / schedule_amounts) ────────────────

/** Rupees as whole paise (2 decimals at most are ever sent). */
const toPaise = (rupees: number): number => Math.round(rupees * 100);

/** amount / months: rounded UP to whole rupees ("rupee"; the last EMI is then smaller), or to the paisa, half up
 *  ("paise"; the last EMI takes the rounding difference). 10,000 over 3 months = 3,334 (3,334 + 3,334 + 3,332). */
export function emiFor(amount: number, months: number, rounding: EmergencyLoanRules["emiRounding"] = "rupee"): number {
  if (!months || months <= 0 || !Number.isFinite(amount) || amount <= 0) return 0;
  const paise = toPaise(amount);
  if (rounding === "paise") return Math.floor((2 * paise + months) / (2 * months)) / 100;
  const per = months * 100;
  return Math.floor((paise + per - 1) / per);
}

/** The EMIs of a loan: `months` instalments of `emi`, the last one whatever is left (so the whole amount is always
 *  scheduled); fewer instalments when whole-rupee EMIs repay it sooner. */
export function scheduleAmounts(amount: number, months: number, emi: number): number[] {
  let remaining = toPaise(amount);
  const each = toPaise(emi);
  const out: number[] = [];
  for (let i = 0; i < months; i += 1) {
    if (remaining <= 0) break;
    const pay = i === months - 1 ? remaining : Math.min(each, remaining);
    out.push(pay / 100);
    remaining -= pay;
  }
  return out;
}

export type ScheduleLine = { instalment: number; month: number; year: number; amount: number };

export type SchedulePreview = { emi: number; lines: ScheduleLine[]; total: number; first: Ym; last: Ym };

/** What a save / an approval schedules: one EMI a month from the first EMI month. */
export function schedulePreview(input: {
  amount: number;
  months: number;
  start: Ym;
  rounding?: EmergencyLoanRules["emiRounding"];
  /** The loan's own EMI (an approval uses the one it was saved with). */
  emi?: number;
}): SchedulePreview | null {
  const { amount, months, start } = input;
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(months) || months < 1) return null;
  const emi = input.emi && input.emi > 0 ? input.emi : emiFor(amount, months, input.rounding);
  const amounts = scheduleAmounts(amount, months, emi);
  if (amounts.length === 0) return null;
  const lines = amounts.map((a, i) => ({ instalment: i + 1, ...addMonths(start, i), amount: a }));
  const last = lines[lines.length - 1];
  return {
    emi,
    lines,
    total: Math.round(amounts.reduce((s, a) => s + toPaise(a), 0)) / 100,
    first: start,
    last: { month: last.month, year: last.year },
  };
}

/** "6 EMIs of ₹1,667 from Jan 2027 to Jun 2027 (the last ₹1,665)". */
export function describeSchedule(p: SchedulePreview): string {
  const n = p.lines.length;
  const lastAmount = p.lines[n - 1].amount;
  const span =
    n === 1
      ? `in ${monthLabel(p.first.month, p.first.year)}`
      : `from ${monthLabel(p.first.month, p.first.year)} to ${monthLabel(p.last.month, p.last.year)}`;
  const tail = n > 1 && lastAmount !== p.emi ? ` (the last ${formatMoney(lastAmount)})` : "";
  return `${n} ${n === 1 ? "EMI" : "EMIs"} of ${formatMoney(p.emi)} ${span}${tail}`;
}

// ─── The New / Edit loan form ─────────────────────────────────────────────────────

export const PURPOSE_MAX = 1000;
export const NOTES_MAX = 1000;
/** EmergencyLoan.amount: 12 digits, 2 decimals (service.MAX_AMOUNT). */
export const MAX_AMOUNT = 9_999_999_999.99;

export type LoanForm = {
  employeeId: string;
  amount: string;
  tenure: string;
  issuedOn: string;
  /** HR chose the first EMI month (else the rules' default from the issue date is used and not sent). */
  startTouched: boolean;
  startMonth: number;
  startYear: number;
  purpose: string;
  notes: string;
};

export type LoanErrors = Partial<Record<"employee" | "amount" | "tenure" | "issuedOn" | "start", string>>;

/** Today at the factory (India time). */
export const todayIst = (now = new Date()): string => istDay(now);

export function emptyLoanForm(rules: Pick<EmergencyLoanRules, "firstDeduction">, now = new Date()): LoanForm {
  const today = todayIst(now);
  const start = defaultStart(today, rules) ?? currentPeriod(now);
  return {
    employeeId: "",
    amount: "",
    tenure: "",
    issuedOn: today,
    startTouched: false,
    startMonth: start.month,
    startYear: start.year,
    purpose: "",
    notes: "",
  };
}

/** The form of a loan being edited (its first EMI month is kept as it is). */
export const loanFormOf = (loan: EmergencyLoan): LoanForm => ({
  employeeId: String(loan.employeeId),
  amount: String(loan.amount),
  tenure: String(loan.tenureMonths),
  issuedOn: loan.issuedOn ?? "",
  startTouched: true,
  startMonth: loan.repaymentStartMonth,
  startYear: loan.repaymentStartYear,
  purpose: loan.purpose ?? "",
  notes: loan.notes ?? "",
});

/** The first EMI month the form stands for: HR's choice, else the rules' default from the issue date. */
export function startOfForm(form: LoanForm, rules: Pick<EmergencyLoanRules, "firstDeduction">): Ym {
  if (form.startTouched) return { month: form.startMonth, year: form.startYear };
  return defaultStart(form.issuedOn, rules) ?? { month: form.startMonth, year: form.startYear };
}

const parseNumber = (text: string): number => (text.trim() === "" ? NaN : Number(text.replace(/,/g, "").trim()));
const tooManyDecimals = (text: string) => /\.\d{3,}$/.test(text.trim());

/** Why a rupee amount cannot be saved (service.parse_amount), or null. */
export function amountProblem(text: string, label = "loan amount"): string | null {
  const n = parseNumber(text);
  if (!Number.isFinite(n)) return `Enter the ${label} in rupees.`;
  if (n <= 0) return `The ${label} must be more than 0.`;
  if (tooManyDecimals(text)) return `Use at most 2 decimal places for the ${label}.`;
  if (n > MAX_AMOUNT) return `That ${label} is too large.`;
  return null;
}

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const dayDiff = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);

/** What stops the loan from being saved, field by field (service._validated / _start_of); {} when nothing. */
export function loanProblems(
  form: LoanForm,
  rules: Pick<EmergencyLoanRules, "maxTenureMonths" | "minAmount" | "firstDeduction">,
  opts: { editing?: boolean; now?: Date } = {},
): LoanErrors {
  const out: LoanErrors = {};
  if (!opts.editing && !form.employeeId) out.employee = "Choose the employee.";
  const amount = amountProblem(form.amount);
  if (amount) out.amount = amount;
  else if (rules.minAmount && parseNumber(form.amount) < rules.minAmount)
    out.amount = `The smallest Emergency Term Loan is ${formatMoney(rules.minAmount)} (Settings -> Loan & Advance).`;
  const tenure = Number(form.tenure);
  if (!form.tenure.trim() || !Number.isInteger(tenure) || tenure < 1 || tenure > rules.maxTenureMonths)
    out.tenure = `Choose an EMI tenure of 1 to ${rules.maxTenureMonths} months.`;
  const today = todayIst(opts.now);
  if (!isDay(form.issuedOn)) out.issuedOn = "Enter the issue date.";
  else if (Number(form.issuedOn.slice(0, 4)) < 2000) out.issuedOn = "Enter a real issue date.";
  else if (dayDiff(form.issuedOn, today) > 31) out.issuedOn = "The issue date can be at most a month from today.";
  if (!out.issuedOn) {
    const start = startProblem(startOfForm(form, rules), form.issuedOn);
    if (start) out.start = start;
  }
  return out;
}

/** The body New loan / Edit sends. The first EMI month only when HR chose it (else the server takes the rules'). */
export function loanPayload(form: LoanForm, editing = false): EmergencyLoanInput {
  return {
    ...(editing ? {} : { employeeId: Number(form.employeeId) }),
    amount: parseNumber(form.amount),
    tenureMonths: Number(form.tenure),
    issuedOn: form.issuedOn,
    ...(form.startTouched ? { repaymentStartMonth: form.startMonth, repaymentStartYear: form.startYear } : {}),
    purpose: form.purpose.trim(),
    notes: form.notes.trim(),
  };
}

/** The live preview of the form: the EMI and the schedule (null until the amount and the tenure are right). */
export function formPreview(form: LoanForm, rules: Pick<EmergencyLoanRules, "emiRounding" | "firstDeduction">) {
  if (amountProblem(form.amount)) return null;
  return schedulePreview({
    amount: parseNumber(form.amount),
    months: Number(form.tenure),
    start: startOfForm(form, rules),
    rounding: rules.emiRounding,
  });
}

/** The months the first EMI month select offers: the issue month to 12 months after it (service._start_of). */
export function startChoices(issuedOn: string, chosen?: Ym): Ym[] {
  const issued = monthOfDay(issuedOn);
  if (!issued) return chosen ? [chosen] : [];
  const out = Array.from({ length: 13 }, (_, i) => addMonths(issued, i));
  if (chosen && !out.some((p) => p.month === chosen.month && p.year === chosen.year)) out.unshift(chosen);
  return out;
}

export const ymValue = (p: Ym): string => `${p.year}-${String(p.month).padStart(2, "0")}`;
export function ymOf(value: string): Ym | null {
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  return m ? { year: Number(m[1]), month: Number(m[2]) } : null;
}

// ─── Decisions, payments, forwarding ──────────────────────────────────────────────

/** Approve / reject / reopen take a decision right (advance_emergency); edit / delete only while it waits. */
export const isPending = (l: Pick<EmergencyLoan, "status">): boolean => l.status === "pending";

/** A decision can be taken back until anything is repaid (service.reopen): a rejected loan, or an approved one with
 *  nothing repaid (deducted or paid directly). */
export const canReopen = (l: Pick<EmergencyLoan, "status" | "totalRepaid" | "repaidEmis">): boolean =>
  l.status === "rejected" || (l.status === "approved" && !(l.totalRepaid > 0) && !(l.repaidEmis > 0));

/** A rejected loan is not forwarded (its marks can still be undone). */
export const canForward = (l: Pick<EmergencyLoan, "status">): boolean => l.status !== "rejected";

/** A payment is recorded only on an active loan with something outstanding. */
export const canRecordPayment = (l: Pick<EmergencyLoan, "status" | "outstanding">): boolean =>
  l.status === "approved" && l.outstanding > 0;

/** Why a rejection cannot be saved, or null. */
export const rejectionProblem = (remark: string): string | null =>
  cleanRemark(remark).length < REMARK_MIN
    ? `Write the reason for rejecting (at least ${REMARK_MIN} characters).`
    : null;

export type PaymentForm = {
  amount: string;
  method: Exclude<EmergencyPaymentMethod, "payroll">;
  paidOn: string;
  notes: string;
};

export const emptyPaymentForm = (now = new Date()): PaymentForm => ({
  amount: "",
  method: "cash",
  paidOn: todayIst(now),
  notes: "",
});

/** What stops a payment from being saved (service.record_payment), field by field. */
export function paymentProblems(
  form: PaymentForm,
  loan: Pick<EmergencyLoan, "outstanding" | "issuedOn">,
  now = new Date(),
): Partial<Record<"amount" | "paidOn", string>> {
  const out: Partial<Record<"amount" | "paidOn", string>> = {};
  const amount = amountProblem(form.amount, "payment");
  if (amount) out.amount = amount;
  else if (parseNumber(form.amount) > loan.outstanding + 1e-9)
    out.amount = `The payment cannot be more than the ${formatMoney(loan.outstanding)} outstanding.`;
  const today = todayIst(now);
  if (!isDay(form.paidOn)) out.paidOn = "Enter the payment date.";
  else if (form.paidOn > today) out.paidOn = "The payment date cannot be in the future.";
  else if (loan.issuedOn && form.paidOn < loan.issuedOn)
    out.paidOn = "The payment date cannot be before the loan was issued.";
  return out;
}

export const paymentPayload = (form: PaymentForm) => ({
  amount: parseNumber(form.amount),
  paymentMethod: form.method,
  paidOn: form.paidOn,
  notes: form.notes.trim(),
});

/** The server's own words for a refused call ({error, code, field?}), without "HTTP 400 Bad Request:" in front. */
export function refusalOf(err: unknown, fallback: string): { text: string; code: string | null; field: string | null } {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; code?: unknown; field?: unknown } | null;
    const said = data && typeof data.error === "string" && data.error.trim() ? data.error.trim() : null;
    return {
      text: said ?? err.message ?? fallback,
      code: data && typeof data.code === "string" ? data.code : null,
      field: data && typeof data.field === "string" ? data.field : null,
    };
  }
  return { text: err instanceof Error && err.message ? err.message : fallback, code: null, field: null };
}

/** The form field a refusal's `field` is about. */
export function errorFieldOf(field: string | null): keyof LoanErrors | null {
  switch (field) {
    case "employeeId":
      return "employee";
    case "amount":
      return "amount";
    case "tenureMonths":
      return "tenure";
    case "issuedOn":
      return "issuedOn";
    case "repaymentStartMonth":
    case "repaymentStartYear":
      return "start";
    default:
      return null;
  }
}

/** "MD, Auditor": who the loan has been forwarded to. */
export const forwardedTo = (l: Pick<EmergencyLoan, "forwarding">): EmergencyForwardTarget[] =>
  FORWARD_TARGETS.filter((t) => !!l.forwarding?.[t.key]).map((t) => t.key);

export type BulkForwardResult = {
  to: EmergencyForwardTarget;
  done: number;
  refused: { id: number; loanNumber: string | null; error: string }[];
};

/** "3 forwarded to the MD; 1 could not be: ETL/2026/0002 (A rejected loan is not forwarded.)". */
export function bulkForwardText(r: BulkForwardResult): string {
  const did = `${r.done} forwarded to ${r.to === "md" ? "the MD" : r.to === "auditor" ? "the Auditor" : "Accounts"}`;
  if (r.refused.length === 0) return `${did}.`;
  return `${did}; ${r.refused.length} could not be: ${r.refused
    .map((x) => `${x.loanNumber ?? `#${x.id}`} (${x.error})`)
    .join("; ")}`;
}

// ─── The history ──────────────────────────────────────────────────────────────────

const money = (v: unknown): string => (v == null || v === "" ? "" : formatMoney(Number(v)));

/** One line of the history timeline: what happened, and its figures. */
export function historyLine(e: EmergencyLoanEvent): { title: string; detail: string | null } {
  const d = e.data ?? {};
  const to =
    typeof d.to === "string" && ["md", "auditor", "accounts"].includes(d.to) ? (d.to as EmergencyForwardTarget) : null;
  switch (e.action) {
    case "created": {
      const months = Number(d.tenureMonths);
      const parts = [
        d.amount != null ? money(d.amount) : "",
        Number.isFinite(months) && months > 0 ? `over ${monthsText(months)}` : "",
        d.emi != null ? `EMI ${money(d.emi)}` : "",
        typeof d.start === "string" && ymLabel(d.start) ? `from ${ymLabel(d.start)}` : "",
      ].filter(Boolean);
      return { title: "Recorded", detail: parts.length ? parts.join(", ") : null };
    }
    case "edited": {
      const changed = d.changed && typeof d.changed === "object" ? Object.keys(d.changed as object) : [];
      const words: Record<string, string> = {
        amount: "amount",
        tenure_months: "tenure",
        emi_amount: "EMI",
        issued_on: "issue date",
        repayment_start_month: "first EMI month",
        repayment_start_year: "first EMI month",
        purpose: "purpose",
        notes: "notes",
      };
      const list = [...new Set(changed.map((k) => words[k] ?? k))];
      return { title: "Edited", detail: list.length ? `Changed: ${list.join(", ")}` : null };
    }
    case "forwarded":
      return { title: `Forwarded to ${to ? forwardLabel(to) : "a reviewer"}`, detail: null };
    case "unforwarded":
      return { title: `Forward to ${to ? forwardLabel(to) : "a reviewer"} undone`, detail: null };
    case "approved": {
      const parts = [
        typeof d.start === "string" && ymLabel(d.start) ? `First EMI ${ymLabel(d.start)}` : "",
        d.emi != null ? `EMI ${money(d.emi)}` : "",
      ].filter(Boolean);
      return { title: "Approved", detail: parts.length ? parts.join(", ") : null };
    }
    case "rejected":
      return { title: "Rejected", detail: null };
    case "reopened":
      return { title: "Sent back to pending", detail: null };
    case "payment": {
      const method =
        PAYMENT_METHODS.find((m) => m.value === d.method)?.label ?? (typeof d.method === "string" ? d.method : "");
      const parts = [method, typeof d.paidOn === "string" ? `paid on ${formatDate(d.paidOn)}` : ""].filter(Boolean);
      return {
        title: `Payment of ${money(d.amount) || "an amount"} recorded`,
        detail: parts.length ? parts.join(", ") : null,
      };
    }
    case "completed":
      return { title: "Fully repaid: completed", detail: null };
    default:
      return { title: String(e.action), detail: null };
  }
}

// ─── The page: month, status, search, sort ────────────────────────────────────────

/** Which date puts a loan in a month: its issue date (the default, like the Term Loan page's "raised in it"), an EMI
 *  or a payment in the month, or either. */
export type MonthBasis = "issued" | "emi" | "any";
export const DEFAULT_BASIS: MonthBasis = "issued";
export const BASIS_OPTIONS: readonly { value: MonthBasis; label: string }[] = [
  { value: "issued", label: "Issued in the month" },
  { value: "emi", label: "EMI or payment in the month" },
  { value: "any", label: "Issued, EMI or payment in the month" },
];
export const parseBasis = (v: string | null | undefined): MonthBasis =>
  v === "emi" || v === "any" ? v : DEFAULT_BASIS;

export type StatusFilter = "all" | EmergencyLoanStatus | "approved_all";
export const STATUS_FILTER_LABEL: Record<StatusFilter, string> = {
  all: "All",
  pending: "Pending approval",
  approved: "Active",
  closed: "Completed",
  rejected: "Rejected",
  approved_all: "Approved",
};
const STATUS_VALUES: readonly StatusFilter[] = ["all", "pending", "approved", "rejected", "closed", "approved_all"];
export const parseStatus = (v: string | null | undefined): StatusFilter =>
  STATUS_VALUES.includes(v as StatusFilter) ? (v as StatusFilter) : "all";

export const statusMatches = (status: EmergencyLoanStatus, choice: StatusFilter): boolean =>
  choice === "all" || (choice === "approved_all" ? status === "approved" || status === "closed" : status === choice);

export type SortKey = "issued" | "employee" | "amount" | "outstanding" | "remaining" | "status";
export type Sort = { key: SortKey; dir: "asc" | "desc" };
export const DEFAULT_SORT: Sort = { key: "issued", dir: "desc" };
const SORT_KEYS: readonly SortKey[] = ["issued", "employee", "amount", "outstanding", "remaining", "status"];
export function parseSort(v: string | null | undefined): Sort {
  const [key, dir] = (v ?? "").split(":");
  return SORT_KEYS.includes(key as SortKey) && (dir === "asc" || dir === "desc")
    ? { key: key as SortKey, dir }
    : DEFAULT_SORT;
}
export const sortValue = (s: Sort): string => `${s.key}:${s.dir}`;

/** A column opens in the direction people expect: A to Z, newest / biggest first. */
export const FIRST_DIRECTION: Record<SortKey, Sort["dir"]> = {
  issued: "desc",
  employee: "asc",
  amount: "desc",
  outstanding: "desc",
  remaining: "desc",
  status: "asc",
};

/** Everything the page keeps in its address; a value equal to its default is left out (no month = this month, issued
 *  in it; month=all = All months). Module-level: useUrlParams needs one identity. */
export const EMERGENCY_URL_DEFAULTS = {
  month: "",
  year: "",
  basis: DEFAULT_BASIS as string,
  status: "all",
  q: "",
  sort: sortValue(DEFAULT_SORT),
};
export type EmergencyUrl = Record<keyof typeof EMERGENCY_URL_DEFAULTS, string>;

export type PageState = { period: Period; basis: MonthBasis; status: StatusFilter; query: string; sort: Sort };

export const pageStateOf = (u: EmergencyUrl, now = new Date()): PageState => ({
  period: parsePeriod(u.month, u.year, now),
  basis: parseBasis(u.basis),
  status: parseStatus(u.status),
  query: u.q ?? "",
  sort: parseSort(u.sort),
});

/** The loan's issue month ("2026-12"). */
export const issuedMonth = (l: Pick<EmergencyLoan, "issuedOn">): string => (l.issuedOn ?? "").slice(0, 7);

/** Does the loan belong to the month on this basis? Everything belongs to "All months". */
export function inPeriod(l: EmergencyLoan, period: Period, basis: MonthBasis): boolean {
  if (!period) return true;
  const key = periodKey(period);
  const issued = issuedMonth(l) === key;
  const emi = (l.scheduleMonths ?? []).includes(key);
  return basis === "issued" ? issued : basis === "emi" ? emi : issued || emi;
}

/** Every word typed must appear in the loan number, the employee's name / code / department / designation / branch,
 *  the purpose, the notes or HR's remark. */
export const matchesQuery = (l: EmergencyLoan, query: string): boolean =>
  matchesWords(
    query,
    [
      l.loanNumber,
      l.employeeName,
      l.employeeCode,
      l.employeeDepartment,
      l.employeeDesignation,
      l.employeeBranch,
      l.purpose,
      l.notes,
      l.decisionRemark,
    ]
      .filter(Boolean)
      .join(" "),
  );

const STATUS_ORDER: Record<EmergencyLoanStatus, number> = { pending: 0, approved: 1, closed: 2, rejected: 3 };

/** A sorted copy; ties fall back to the newest first, so the order never jumps. */
export function sortLoans(rows: EmergencyLoan[], sort: Sort): EmergencyLoan[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const created = (l: EmergencyLoan) => (l.createdAt ? Date.parse(l.createdAt) : 0);
  const compare = (a: EmergencyLoan, b: EmergencyLoan): number => {
    switch (sort.key) {
      case "employee":
        return a.employeeName.localeCompare(b.employeeName);
      case "amount":
        return a.amount - b.amount;
      case "outstanding":
        return a.outstanding - b.outstanding;
      case "remaining":
        return a.remainingEmis - b.remainingEmis;
      case "status":
        return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      default:
        return (a.issuedOn ?? "").localeCompare(b.issuedOn ?? "");
    }
  };
  return [...rows].sort((a, b) => sign * compare(a, b) || created(b) - created(a) || b.id - a.id);
}

export type StatusCounts = Record<StatusFilter, number>;

/** How many each status choice would show (the month and the search applied): all = pending + approved_all + rejected. */
export function statusCounts(rows: EmergencyLoan[]): StatusCounts {
  const c: StatusCounts = { all: rows.length, pending: 0, approved: 0, rejected: 0, closed: 0, approved_all: 0 };
  for (const l of rows) {
    c[l.status] += 1;
    if (l.status === "approved" || l.status === "closed") c.approved_all += 1;
  }
  return c;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export type Figures = {
  /** Approved (active + completed) loans' amounts. */
  issued: number;
  issuedCount: number;
  pendingAmount: number;
  outstanding: number;
  activeCount: number;
  repaid: number;
};

/** The money cards of the rows given (every status). */
export function figuresOf(rows: EmergencyLoan[]): Figures {
  const f: Figures = { issued: 0, issuedCount: 0, pendingAmount: 0, outstanding: 0, activeCount: 0, repaid: 0 };
  for (const l of rows) {
    if (l.status === "pending") f.pendingAmount += l.amount;
    if (l.status === "approved" || l.status === "closed") {
      f.issued += l.amount;
      f.issuedCount += 1;
      f.repaid += l.totalRepaid;
    }
    if (l.status === "approved") {
      f.outstanding += l.outstanding;
      f.activeCount += 1;
    }
  }
  return {
    ...f,
    issued: round2(f.issued),
    pendingAmount: round2(f.pendingAmount),
    outstanding: round2(f.outstanding),
    repaid: round2(f.repaid),
  };
}

export type MonthEmis = { due: number; deducted: number; total: number; dueCount: number; deductedCount: number };

/** The EMIs of the deduction month (each loan's monthDeduction): what payroll deducted and what is still due. */
export function monthEmis(rows: EmergencyLoan[]): MonthEmis {
  const m: MonthEmis = { due: 0, deducted: 0, total: 0, dueCount: 0, deductedCount: 0 };
  for (const l of rows) {
    const d = l.monthDeduction;
    if (!d) continue;
    if (d.status === "due") {
      m.due += d.amount;
      m.dueCount += 1;
    } else if (d.status === "deducted") {
      m.deducted += d.amount;
      m.deductedCount += 1;
    }
  }
  return { ...m, due: round2(m.due), deducted: round2(m.deducted), total: round2(m.due + m.deducted) };
}

export type PageView = {
  /** The loans of the month (on the basis), any status. */
  periodRows: EmergencyLoan[];
  /** ... with the search: the counts and the money cards read these. */
  searched: EmergencyLoan[];
  /** The list: the status too, sorted. */
  shown: EmergencyLoan[];
  counts: StatusCounts;
  figures: Figures;
};

export function pageView(all: EmergencyLoan[], s: PageState): PageView {
  const periodRows = s.period ? all.filter((l) => inPeriod(l, s.period, s.basis)) : all;
  const searched = periodRows.filter((l) => matchesQuery(l, s.query));
  return {
    periodRows,
    searched,
    shown: sortLoans(
      searched.filter((l) => statusMatches(l.status, s.status)),
      s.sort,
    ),
    counts: statusCounts(searched),
    figures: figuresOf(searched),
  };
}

/** The month the "This month" column and the EMI card are about: the chosen month, or this month for All months. */
export const deductionMonthOf = (period: Period, now = new Date()): Ym => period ?? currentPeriod(now);

/** The column's heading: "This month", or "Nov 2026" for another month. */
export function deductionHeading(period: Period, now = new Date()): string {
  const m = deductionMonthOf(period, now);
  const c = currentPeriod(now);
  return m.month === c.month && m.year === c.year ? "This month" : monthLabel(m.month, m.year);
}

/** The years the year select offers, newest first: last year to next year, widened to every issue / EMI year. */
export function yearOptions(rows: EmergencyLoan[], chosen: Period, now = new Date()): number[] {
  const thisYear = currentPeriod(now).year;
  let first = thisYear - 1;
  let last = thisYear + 1;
  const widen = (y: number) => {
    if (!(y >= 2000 && y <= 2100)) return;
    first = Math.min(first, y);
    last = Math.max(last, y);
  };
  for (const l of rows) {
    widen(Number(issuedMonth(l).slice(0, 4)));
    for (const m of l.scheduleMonths ?? []) widen(Number(m.slice(0, 4)));
  }
  if (chosen) widen(chosen.year);
  const out: number[] = [];
  for (let y = last; y >= first; y -= 1) out.push(y);
  return out;
}

/** "Status: Active · Search: "asha"": what narrows the list, for the export's subtitle ("" when nothing does). */
export function describeScope(s: Pick<PageState, "period" | "basis" | "query">): string {
  const parts: string[] = [];
  if (s.period && s.basis !== DEFAULT_BASIS) parts.push(BASIS_OPTIONS.find((o) => o.value === s.basis)!.label);
  if (s.query.trim()) parts.push(`Search: "${s.query.trim()}"`);
  return parts.join(" · ");
}

export const countText = (n: number): string => `${n} ${n === 1 ? "loan" : "loans"}`;

// ─── The report (Excel and PDF) ───────────────────────────────────────────────────

/** The report's columns (owner's brief 2026-12-05), written in this order. */
type LoanColumn = Omit<ExportColumn, "value"> & { value: (l: EmergencyLoan, index: number) => ExportCell };

const recovering = (l: EmergencyLoan) => l.status === "approved" || l.status === "closed";

/** Purpose, HR's remark and the notes, as one cell. */
export const remarksOf = (l: EmergencyLoan): string =>
  [
    l.purpose ? `Purpose: ${l.purpose}` : "",
    l.status !== "pending" && l.decisionRemark
      ? `${l.status === "rejected" ? "Rejected" : "Remark"}: ${l.decisionRemark}`
      : "",
    l.notes ? `Notes: ${l.notes}` : "",
  ]
    .filter(Boolean)
    .join("; ");

export const REPORT_COLUMNS: readonly LoanColumn[] = [
  { key: "sno", header: "S.No", width: 6, weight: 4, numeric: true, value: (_l, i) => i + 1 },
  { key: "loanNumber", header: "Loan No.", width: 15, weight: 10, value: (l) => l.loanNumber },
  { key: "code", header: "Employee Code", width: 12, weight: 8, value: (l) => l.employeeCode },
  { key: "employee", header: "Employee", width: 24, weight: 14, value: (l) => l.employeeName },
  { key: "department", header: "Department", width: 18, weight: 11, value: (l) => l.employeeDepartment ?? "" },
  { key: "issued", header: "Issued", width: 12, weight: 8, value: (l) => (l.issuedOn ? formatDate(l.issuedOn) : "") },
  { key: "amount", header: "Amount", width: 13, weight: 9, money: true, value: (l) => l.amount },
  { key: "tenure", header: "Tenure (months)", width: 9, weight: 6, numeric: true, value: (l) => l.tenureMonths },
  { key: "emi", header: "EMI", width: 12, weight: 8, money: true, value: (l) => l.emiAmount },
  {
    key: "repaid",
    header: "Repaid",
    width: 12,
    weight: 8,
    money: true,
    value: (l) => (recovering(l) ? l.totalRepaid : ""),
  },
  {
    key: "outstanding",
    header: "Outstanding",
    width: 13,
    weight: 9,
    money: true,
    value: (l) => (recovering(l) ? l.outstanding : ""),
  },
  {
    key: "remaining",
    header: "Remaining EMIs",
    width: 10,
    weight: 6,
    numeric: true,
    value: (l) => (recovering(l) ? l.remainingEmis : ""),
  },
  { key: "status", header: "Status", width: 14, weight: 8, value: (l) => STATUS_LABEL[l.status] },
  { key: "remarks", header: "Remarks", width: 36, weight: 18, value: (l) => remarksOf(l) },
];

/** The Final Summary of the report: the distinct employees, what was lent, the monthly EMIs of the active loans, what
 *  is repaid and what is still outstanding. */
export function reportSummary(rows: EmergencyLoan[]): SummaryCard[] {
  const sum = (pick: (l: EmergencyLoan) => number) => round2(rows.reduce((t, l) => t + (Number(pick(l)) || 0), 0));
  return [
    { label: "Total Employees", value: new Set(rows.map((l) => l.employeeId)).size, kind: "count" },
    { label: "Total Loan Amount", value: sum((l) => l.amount), kind: "money" },
    { label: "Total Monthly EMI", value: sum((l) => (l.status === "approved" ? l.emiAmount : 0)), kind: "money" },
    { label: "Total Repaid", value: sum((l) => (recovering(l) ? l.totalRepaid : 0)), kind: "money" },
    { label: "Total Outstanding", value: sum((l) => (recovering(l) ? l.outstanding : 0)), kind: "money" },
  ];
}

export type ReportState = Pick<PageState, "period" | "basis" | "status" | "query">;

/** The status as the report's title says it. */
export const reportStatusLabel = (status: StatusFilter): string =>
  status === "all" ? "All statuses" : STATUS_FILTER_LABEL[status];

/** The report in the Loan & Advance export's shape (../export.ts draws it): "Loan & Advance – Emergency Term Loan –
 *  Active – December 2026", with the totals, the Final Summary and the signatures (Prepared By ... MD). `total` is how
 *  many loans the month has, to say "12 of 40". */
export function buildReport(rows: EmergencyLoan[], s: ReportState, total: number): SettlementExport {
  const lines = rows.map((l, i) => REPORT_COLUMNS.map((c) => c.value(l, i)));
  const labelAt = REPORT_COLUMNS.findIndex((c) => c.key === "employee");
  const totals = REPORT_COLUMNS.map((c, i): ExportCell => {
    if (c.money) return round2(lines.reduce((t, line) => t + (typeof line[i] === "number" ? line[i] : 0), 0));
    return i === labelAt ? `Total (${countText(rows.length)})` : "";
  });
  const statusText = reportStatusLabel(s.status);
  const when = periodLabel(s.period);
  const scope = describeScope(s);
  return {
    title: `${LOAN_ADVANCE_TITLE} – ${EMERGENCY_LOAN_TITLE} – ${statusText} – ${when}`,
    subtitle: `${rows.length} of ${countText(total)} · Status: ${statusText}${scope ? ` · ${scope}` : ""}`,
    sheet: `${EMERGENCY_LOAN_TITLE} ${s.period ? `${MONTHS[s.period.month - 1]} ${s.period.year}` : "all months"}`,
    fileStem: `Loan_Advance_${EMERGENCY_LOAN_TITLE}_${statusText}_${when}`,
    // the renderers read only the columns' headings, widths and kinds; the cells are already in `rows`
    columns: REPORT_COLUMNS.map(({ value: _value, ...c }) => ({ ...c, value: () => "" })),
    rows: lines,
    totals,
    summary: reportSummary(rows),
  };
}

/** The rows of a report: the month (on the basis), the status and the page's search, in the page's order. */
export function reportRows(all: EmergencyLoan[], s: ReportState, sort: Sort): EmergencyLoan[] {
  return pageView(all, { ...s, sort }).shown;
}

// ─── The bank file ────────────────────────────────────────────────────────────────

/** What the bank file pays: the APPROVED loans (active or completed) issued in the month (all months: every one), with
 *  the page's search; never a waiting or rejected one. */
export const bankRows = (all: EmergencyLoan[], period: Period, query: string): EmergencyLoan[] =>
  sortLoans(
    all.filter(
      (l) =>
        (l.status === "approved" || l.status === "closed") && inPeriod(l, period, "issued") && matchesQuery(l, query),
    ),
    DEFAULT_SORT,
  );

/** One bank payment per loan: the loan amount rounded UP to the rupee, like the Loan & Advance bank file. */
export const bankLines = (rows: EmergencyLoan[]) =>
  rows.map((l) => ({
    employeeCode: l.employeeCode,
    employeeName: l.employeeName,
    bankAccount: l.bankAccount ?? "",
    bankIfsc: l.bankIfsc ?? "",
    bankName: l.bankName ?? "",
    amount: roundUpRupee(l.amount),
  }));

export const bankTotal = (rows: EmergencyLoan[]): number =>
  round2(rows.reduce((s, l) => s + roundUpRupee(l.amount), 0));

/** The loans the bank cannot pay as they are: no account number or no IFSC on the employee. */
export const missingBank = (rows: EmergencyLoan[]): EmergencyLoan[] =>
  rows.filter((l) => !(l.bankAccount ?? "").trim() || !(l.bankIfsc ?? "").trim());

const fileWord = (text: string) => text.replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "");

/** "Loan_Advance_Bank_File_Emergency_Term_Loan_December_2026.xlsx". */
export const bankFileName = (period: Period): string =>
  `Loan_Advance_Bank_File_${fileWord(EMERGENCY_LOAN_TITLE)}_${fileWord(periodLabel(period))}.xlsx`;

/** "Emergency Term Loan Dec 2026". */
export const bankSheet = (period: Period): string =>
  `${EMERGENCY_LOAN_TITLE} ${period ? `${MONTH_FULL[period.month - 1].slice(0, 3)} ${period.year}` : "All months"}`;
