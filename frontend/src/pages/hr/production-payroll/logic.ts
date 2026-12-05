/**
 * Pure helpers of the Production Payroll cycle pages (Weekly / BiWeekly / Monthly): how a period is written, which one
 * is picked by default, what a roster row says about an employee, who Payroll skipped, the Payroll register, and the
 * state of the page in its address (?tab=salary&period=2026-02-02_2026-02-08&view=skipped).
 */

import { parsePeriodParam } from "@/components/payroll/kit/url-state";
import { PAYSLIP_URL_DEFAULTS } from "@/components/payroll/period-payslips/logic";
import { FILTER_URL_DEFAULTS } from "@/components/payroll/panels/filters";
import type { SkippedItem } from "@/components/payroll/panels/skipped";
import type {
  CyclePeriod,
  CyclePeriodRow,
  PayCycle,
  PayrollScope,
  PeriodEmployee,
} from "@/lib/api-client/custom-hooks";
import { PAY_CYCLE_INFO } from "@/lib/api-client/custom-hooks";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Day = { year: number; month: number; day: number };

/** "2026-02-09" -> a day; null for anything that is not a real date. */
export function parseDay(text: string | null | undefined): Day | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((text ?? "").trim());
  if (!m) return null;
  const day = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  const probe = new Date(Date.UTC(day.year, day.month - 1, day.day));
  const real =
    probe.getUTCFullYear() === day.year && probe.getUTCMonth() === day.month - 1 && probe.getUTCDate() === day.day;
  return real ? day : null;
}

/** "2 Feb - 8 Feb 2026" (the year once when both ends share it), "29 Dec 2025 - 4 Jan 2026" across a year. */
export function formatPeriod(period: CyclePeriod): string {
  const a = parseDay(period.periodStart);
  const b = parseDay(period.periodEnd);
  if (!a || !b) return `${period.periodStart} - ${period.periodEnd}`;
  const end = `${b.day} ${MONTHS[b.month - 1]} ${b.year}`;
  const start = a.year === b.year ? `${a.day} ${MONTHS[a.month - 1]}` : `${a.day} ${MONTHS[a.month - 1]} ${a.year}`;
  return `${start} - ${end}`;
}

export const periodValue = (period: CyclePeriod): string => `${period.periodStart}|${period.periodEnd}`;

export function periodFromValue(value: string): CyclePeriod | null {
  const [periodStart, periodEnd] = value.split("|");
  return parseDay(periodStart) && parseDay(periodEnd) ? { periodStart, periodEnd } : null;
}

export function samePeriod(a: CyclePeriod | null | undefined, b: CyclePeriod | null | undefined): boolean {
  return !!a && !!b && a.periodStart === b.periodStart && a.periodEnd === b.periodEnd;
}

/** The period the page opens on: the one Generate would pay next, else the newest. */
export function defaultPeriod(periods: CyclePeriodRow[]): CyclePeriod | null {
  const row = periods.find((p) => p.isNext) ?? periods[0];
  return row ? { periodStart: row.periodStart, periodEnd: row.periodEnd } : null;
}

/** The text of one entry of the period picker: the dates, how many are generated, and where the period stands. */
export function periodOptionLabel(row: CyclePeriodRow, roster: number): string {
  const parts = [formatPeriod(row)];
  if (row.state === "finalized") parts.push("Payroll Done");
  else if (row.state === "paid") parts.push("Paid");
  if (row.generated > 0)
    parts.push(roster > 0 ? `${row.generated} of ${roster} generated` : `${row.generated} generated`);
  else parts.push("not generated");
  if (row.parked) parts.push(`${row.parked} in New Joiners`);
  if (!row.periodEnded) parts.push("not ended yet");
  if (row.isNext) parts.push("next due");
  return parts.join(" · ");
}

// ── the roster of a period ──

export type RosterState = "ready" | "pending" | "paid" | "blocked";

/** What a roster row says: nothing generated yet (ready, or blocked with a reason), a pending payslip, or a paid one. */
export function rosterState(employee: PeriodEmployee): RosterState {
  if (employee.payroll) return employee.payroll.status === "paid" ? "paid" : "pending";
  return employee.blockedReason ? "blocked" : "ready";
}

export const ROSTER_STATE_LABEL: Record<RosterState, string> = {
  ready: "Not generated",
  pending: "Generated - pending",
  paid: "Cleared",
  blocked: "Cannot be generated",
};

export const ROSTER_STATES: readonly RosterState[] = ["ready", "pending", "paid", "blocked"];

export function filterRoster(
  employees: PeriodEmployee[],
  search: string,
  state: RosterState | "all",
): PeriodEmployee[] {
  const q = search.trim().toLowerCase();
  return employees.filter((e) => {
    if (state !== "all" && rosterState(e) !== state) return false;
    if (!q) return true;
    return e.name.toLowerCase().includes(q) || e.employeeCode.toLowerCase().includes(q);
  });
}

/** How many of the roster are in each state (the filter chips of the Employees tab), and how many there are in all. */
export function rosterStateCounts(
  employees: readonly PeriodEmployee[] | null | undefined,
): Record<RosterState | "all", number> {
  const counts: Record<RosterState | "all", number> = { all: 0, ready: 0, pending: 0, paid: 0, blocked: 0 };
  for (const e of employees ?? []) {
    counts.all += 1;
    counts[rosterState(e)] += 1;
  }
  return counts;
}

/**
 * The people Payroll cannot generate for in this period, as the Skipped Employees view lists them: the roster's blocked
 * rows (no salary per shift, or days that overlap another payslip), each with the reason the roster gives. Somebody who
 * already has a payslip is never blocked, whatever their row says.
 */
export function skippedFromRoster(employees: readonly PeriodEmployee[] | null | undefined): SkippedItem[] {
  return (employees ?? [])
    .filter((e) => rosterState(e) === "blocked")
    .map((e) => ({
      employeeId: e.employeeId,
      employeeCode: e.employeeCode,
      name: e.name,
      reason: e.blockedReason ?? "",
      department: e.departmentName,
    }));
}

// ── page wording ──

/**
 * The line under the page's title (owner 2026-12-04: Weekly payroll is the single source of truth). Weekly: generated
 * here for every production worker, Weekly workers paid here. BiWeekly / Monthly: paid every 2 / 4 weeks from the
 * finalized weeks, nothing generated on their page.
 */
export function cycleBlurb(cycle: PayCycle): string {
  if (cycle === "weekly")
    return "Every production worker's week is generated and finalized here, whatever their pay category. Mark as Paid here pays the Weekly workers; BiWeekly and Monthly workers are paid on their own page.";
  const weeks = cycle === "biweekly" ? 2 : 4;
  return `${PAY_CYCLE_INFO[cycle].label} workers are paid every ${weeks} weeks from their finalized weeks of Weekly payroll. Nothing is generated on this page.`;
}

/** "5 production employees have no pay category..." (null when everyone has one). */
export function unassignedNotice(unassigned: number): string | null {
  if (unassigned <= 0) return null;
  const who = unassigned === 1 ? "1 production employee has" : `${unassigned} production employees have`;
  return `${who} no pay category yet. Their week is still generated on Weekly payroll, but no page pays them and a week with them in it cannot be finalized.`;
}

// ── the state of the page, in its address ──────────────────────────────────────

// "salary" is the Excess tab since 2026-11-20 (same value and permission key, so old links and roles keep working);
// "tiffin" is the Tiffin Allowance tab (owner 2026-12-05)
export type ProductionTab = "payroll" | "employees" | "salary" | "tiffin" | "payslip";
/**
 * The Payroll tab's sub-pages (owner 2026-12-03, as Staff Payroll's): This Period (the period's regular payroll, the old
 * Records), Hold, New Joiners, Skipped, Not Included, Moved out (the workers who moved from this cycle to another, owner
 * 2026-11-16) and Rules, each its own page with its own count and exports.
 */
export type ProductionView = "this_period" | "hold" | "new_joiners" | "skipped" | "not_included" | "moved" | "rules";

export const PRODUCTION_TABS: readonly ProductionTab[] = ["payroll", "employees", "salary", "tiffin", "payslip"];
export const PRODUCTION_VIEWS: readonly ProductionView[] = [
  "this_period",
  "hold",
  "new_joiners",
  "skipped",
  "not_included",
  "moved",
  "rules",
];

/**
 * Old addresses that still open a sub-page: ?view=records is This Period's old name (2026-12-03), and the Issues view was
 * taken off the page (owner 2026-11-24): each payroll's own issues are on its details page and as the badge on its row.
 */
const VIEW_ALIASES: Readonly<Record<string, ProductionView>> = { records: "this_period", issues: "this_period" };

/**
 * Each sub-page's own permission key (Account Management -> Roles & Permissions); a key with no setting follows its page.
 * This Period keeps the old Records key; Hold and New Joiners have their own keys (their Edit is Hold / Unhold and Add).
 */
export const PRODUCTION_VIEW_KEY: Record<ProductionView, string> = {
  this_period: "production_payroll.payroll.records",
  hold: "production_payroll.hold",
  new_joiners: "production_payroll.new_joiners",
  skipped: "production_payroll.payroll.skipped",
  not_included: "production_payroll.payroll.not_included",
  moved: "production_payroll.payroll.moved_out",
  rules: "production_payroll.payroll.rules",
};

export const isProductionTab = (v: string): v is ProductionTab => (PRODUCTION_TABS as readonly string[]).includes(v);
export const isProductionView = (v: string): v is ProductionView => (PRODUCTION_VIEWS as readonly string[]).includes(v);

/** The sub-page an address asks for: its own name, an old name (records, issues), else This Period. */
export function resolveProductionView(raw: string | null | undefined): ProductionView {
  if (raw && isProductionView(raw)) return raw;
  return VIEW_ALIASES[raw ?? ""] ?? "this_period";
}

/** What a page hands its tabs to change the address. */
export type UrlSetter = (patch: Record<string, string>) => void;

/** The Employees tab's search (eq) and state filter (estate: "all" or one of the roster states). */
export const ROSTER_URL_DEFAULTS = { eq: "", estate: "all" } as const;

/**
 * Every key the page keeps in its address, with its default (a value equal to its default is left out of the address).
 * `period` empty = the period the cycle is due to pay next (the page follows it); every tab follows that one period (the
 * Payslip tab too, since 2026-11-20). The Payslip tab's filters (pl*) are here too; the Excess tab keeps its own ex* keys
 * and the Payroll tab's sub-pages their own (h*, nj*, sk*, ni2*, read from the address by each page). A module-level
 * constant: `useUrlParams` needs a stable identity.
 */
export const PRODUCTION_URL_DEFAULTS: Record<string, string> = {
  tab: "payroll",
  view: "this_period",
  period: "",
  layout: "cards",
  ...FILTER_URL_DEFAULTS,
  ...ROSTER_URL_DEFAULTS,
  ...PAYSLIP_URL_DEFAULTS,
};

/**
 * `?period=2026-02-02_2026-02-08` -> the two days. Anything that is not a real, ordered pair of calendar days is
 * ignored (the page then follows the next due period), so a hand-edited address never breaks it.
 */
export function periodFromUrl(value: string | null | undefined): CyclePeriod | null {
  const parsed = parsePeriodParam(value);
  if (!parsed || !parseDay(parsed.periodStart) || !parseDay(parsed.periodEnd)) return null;
  return parsed.periodStart <= parsed.periodEnd ? parsed : null;
}

export const rosterStateFromUrl = (value: string | null | undefined): RosterState | "all" =>
  (ROSTER_STATES as readonly string[]).includes(value ?? "") ? (value as RosterState) : "all";

/** The slice of payroll the panels (issues, rules, Excess, payslips, not included) ask the server about. */
export const productionScope = (cycle: PayCycle, period: CyclePeriod): PayrollScope => ({
  kind: "production",
  cycle,
  periodStart: period.periodStart,
  periodEnd: period.periodEnd,
});
