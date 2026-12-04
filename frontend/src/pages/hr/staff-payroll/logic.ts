import type { PayrollRunItem } from "@/lib/api-client";
import type { PayrollScope } from "@/lib/api-client/custom-hooks";
import { monthYear } from "@/components/payroll/kit/format";
import { STATEMENT_URL_DEFAULTS } from "@/components/payroll/kit/statement-url";
import { FILTER_URL_DEFAULTS } from "@/components/payroll/panels/filters";
import { PAYSLIP_URL_DEFAULTS } from "@/components/payroll/period-payslips/logic";

// The state of the Staff Payroll page. It lives in the address (?tab=salary&month=10&year=2026&q=asha) so a reload, a
// shared link and Back from a payroll's details page all land on the same view.

export type StaffTab = "payroll" | "salary" | "payslip";
/** The Payroll tab's sub-tabs (owner 2026-12-03), each its own page with its own exports. */
export type StaffView = "this_month" | "hold" | "new_joiners" | "skipped" | "not_included" | "rules";

export const STAFF_TABS: readonly StaffTab[] = ["payroll", "salary", "payslip"];
export const STAFF_VIEWS: readonly StaffView[] = [
  "this_month",
  "hold",
  "new_joiners",
  "skipped",
  "not_included",
  "rules",
];

/**
 * Old addresses that still open a sub-tab: ?view=records is This Month's old name (2026-12-03), and the Issues view was
 * taken off the page (owner 2026-11-24): each payroll's own issues are on its details page and as the badge on its row.
 */
const VIEW_ALIASES: Readonly<Record<string, StaffView>> = { records: "this_month", issues: "this_month" };

/** Each sub-tab's own permission key (Account Management -> Roles & Permissions); a key with no setting follows "payroll". */
export const STAFF_VIEW_KEY: Record<StaffView, string> = {
  this_month: "payroll.records",
  hold: "payroll.hold",
  new_joiners: "payroll.new_joiners",
  skipped: "payroll.skipped",
  not_included: "payroll.not_included",
  rules: "payroll.rules",
};

/**
 * Every key the page keeps in its address, with its default (a value equal to its default is left out of the address).
 * `month` / `year` empty = the current month and year (resolved when the page renders, never frozen in a constant).
 */
export const STAFF_URL_DEFAULTS: Record<string, string> = {
  tab: "payroll",
  view: "this_month",
  month: "",
  year: "",
  layout: "table",
  /** The department whose records are open on the Payroll tab (empty = the first department). */
  pdept: "",
  ...FILTER_URL_DEFAULTS,
  ...STATEMENT_URL_DEFAULTS,
  /** The Payslip tab's filters (pl*). The Payroll tab's sub-pages read their own (h*, nj*, sk*, ni2*) from the address. */
  ...PAYSLIP_URL_DEFAULTS,
};

export const isStaffTab = (v: string): v is StaffTab => (STAFF_TABS as readonly string[]).includes(v);
export const isStaffView = (v: string): v is StaffView => (STAFF_VIEWS as readonly string[]).includes(v);

/** The sub-tab an address asks for: its own name, an old name (records, issues), else This Month. */
export function resolveStaffView(raw: string | null | undefined): StaffView {
  if (raw && isStaffView(raw)) return raw;
  return VIEW_ALIASES[raw ?? ""] ?? "this_month";
}

export function resolvePeriod(
  values: { month?: string; year?: string },
  today: Date = new Date(),
): { month: number; year: number } {
  const month = Number(values.month);
  const year = Number(values.year);
  return {
    month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : today.getMonth() + 1,
    year: Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : today.getFullYear(),
  };
}

/** The month before / after, rolling the year. */
export function shiftMonth(p: { month: number; year: number }, by: number): { month: number; year: number } {
  const index = p.year * 12 + (p.month - 1) + by;
  return { month: (index % 12) + 1, year: Math.floor(index / 12) };
}

export const staffScope = (p: { month: number; year: number }): PayrollScope => ({
  kind: "staff",
  month: p.month,
  year: p.year,
});

export const staffPeriodLabel = (p: { month: number; year: number }): string => monthYear(p.month, p.year);

/** This page lists Staff payroll only: Production payroll has its own pages. */
export const onlyStaff = (runs: PayrollRunItem[] | undefined): PayrollRunItem[] =>
  (runs ?? []).filter((r) => r.salaryMode === "monthly");

/** Years offered in the period selects: two back, one ahead of the current year. */
export function yearOptions(current: number): number[] {
  return [current - 2, current - 1, current, current + 1];
}

/** How many of a month's payrolls already exist, and how many of those are paid (the Generate dialog warns about both). */
export function existingPayroll(runs: PayrollRunItem[] | undefined): { total: number; paid: number; pending: number } {
  const staff = onlyStaff(runs);
  const paid = staff.filter((r) => r.status === "paid").length;
  return { total: staff.length, paid, pending: staff.length - paid };
}

// ── Salary Payroll Statement (the Export menu on the Payroll tab) ─────────────

/** The Report Center report the Export menu downloads: the printed Salary Statement of HR Reports. */
export const STATEMENT_REPORT_ID = "hr-salary-statement";

/**
 * The report's filters for the month on the page: `period` ("2026-10") and, when the page is showing only Cleared or only
 * Pending payments, the same payment status. The statement itself lists every department, each with its sub total.
 */
export function statementQuery(p: { month: number; year: number }, status: string = "all"): URLSearchParams {
  const query = new URLSearchParams({ period: `${p.year}-${String(p.month).padStart(2, "0")}` });
  if (status === "paid" || status === "pending") query.set("paymentStatus", status);
  return query;
}
