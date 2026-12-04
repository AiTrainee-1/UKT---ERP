import type { TableColumn } from "@/components/payroll/kit/export-table";
import { dateShort, plural } from "@/components/payroll/kit/format";
import {
  ALL,
  missedText,
  names,
  type ActionResult,
  type Block,
  type ResultTone,
} from "@/components/payroll/kit/people-logic";
import type {
  PayrollMonthStatus,
  StaffAddResult,
  StaffHoldResult,
  StaffHoldRow,
  StaffMoveResult,
  StaffNewJoinerRow,
  StaffNotIncludedRow,
  StaffPageRow,
  StaffPersonRef,
  StaffPersonRefused,
  StaffSkippedRow,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";

// The generic parts (the address, search and department filters, the Missed Payroll words, how an answer is told back)
// live in components/payroll/kit/people-logic.ts since 2026-12-03 (the Production Payroll pages share them): re-exported
// here so this folder's imports stay as they were.
export {
  ALL,
  MISSED_META,
  NO_DEPARTMENT,
  clearPatch,
  departmentOptions,
  filterPatch,
  filterPeople,
  matchesDepartment,
  matchesQuery,
  missedText,
  missedTitle,
  names,
  narrowedBy,
  profilePath,
  readFilters,
} from "@/components/payroll/kit/people-logic";
export type { ActionResult, Block, Option, ResultTone } from "@/components/payroll/kit/people-logic";

// The Hold / New Joiners / Skipped / Not Included pages of Staff Payroll -> Payroll (owner 2026-12-03): what they filter,
// what their exports hold and how each bulk action's answer is told back. Pure, so it is tested without a screen.

// ── The address ───────────────────────────────────────────────────────────────
// Each page keeps its filters in the address under its own prefix (h / nj / sk / ni2), apart from the keys This Month,
// the statement, the old Not included view (ni*) and the Payslip tab (pl*) already use.

export const HOLD_URL_DEFAULTS = { hq: "", hdept: ALL } as const;
export const NEW_JOINERS_URL_DEFAULTS = { njq: "", njdept: ALL, njwhen: ALL } as const;
export const SKIPPED_URL_DEFAULTS = { skq: "", skdept: ALL, skreason: ALL } as const;
/** ni2show: "relevant" (worked or paid in the month, the default) or "all" (every inactive staff employee). */
export const NOT_INCLUDED_URL_DEFAULTS = { ni2q: "", ni2dept: ALL, ni2show: "relevant" } as const;

/** Every key of the four pages, for the page shell's own defaults (so its address reader keeps them). */
export const STAFF_PAGES_URL_DEFAULTS: Record<string, string> = {
  ...HOLD_URL_DEFAULTS,
  ...NEW_JOINERS_URL_DEFAULTS,
  ...SKIPPED_URL_DEFAULTS,
  ...NOT_INCLUDED_URL_DEFAULTS,
};

// ── Filtering ─────────────────────────────────────────────────────────────────

/** New Joiners' "Joined" filter. */
export type JoinedWhen = typeof ALL | "this_month" | "earlier";
export const joinedWhen = (v: string): JoinedWhen => (v === "this_month" || v === "earlier" ? v : ALL);
export const matchesJoined = (row: StaffNewJoinerRow, when: JoinedWhen): boolean =>
  when === ALL || (when === "this_month" ? row.joinedThisMonth : !row.joinedThisMonth);

/** Not Included's "Show" filter. */
export type NotIncludedShow = "relevant" | typeof ALL;
export const notIncludedShow = (v: string): NotIncludedShow => (v === ALL ? ALL : "relevant");

// ── Labels ────────────────────────────────────────────────────────────────────

export const SKIPPED_REASONS: readonly StaffSkippedRow["reasonCode"][] = ["no_salary", "engine", "not_generated"];

export const SKIPPED_REASON_META: Record<StaffSkippedRow["reasonCode"], { label: string; tone: Tone }> = {
  no_salary: { label: "No salary", tone: "danger" },
  engine: { label: "Skipped by the payroll", tone: "warning" },
  not_generated: { label: "Not worked out yet", tone: "info" },
};

export const skippedReason = (v: string): StaffSkippedRow["reasonCode"] | typeof ALL =>
  (SKIPPED_REASONS as readonly string[]).includes(v) ? (v as StaffSkippedRow["reasonCode"]) : ALL;

// ── Addresses ─────────────────────────────────────────────────────────────────

/** The Missed Payroll page on the month (it reads month / year from its address). */
export const missedPayrollPath = (month: number, year: number): string =>
  `/hr/missed-payroll?month=${month}&year=${year}`;

// ── What a bulk action may do with the people ticked ──────────────────────────

/** Move to Missed Payroll: the ticked ones that may be moved, and why none can when none can. */
export function moveBlock(
  picked: readonly StaffPageRow[],
  ctx: { finalized: boolean; mayMove: boolean; periodLabel: string },
): Block {
  if (!ctx.mayMove) return { ids: [], reason: "Your role may not change the Missed Payroll page." };
  const ids = picked.filter((r) => r.canMove).map((r) => r.employeeId);
  if (ids.length > 0) return { ids, reason: null };
  if (!ctx.finalized)
    return {
      ids,
      reason: `Finalize ${ctx.periodLabel} first: Move to Missed Payroll is for after the month is finalized.`,
    };
  if (picked.length === 0) return { ids, reason: "Tick the people to move first." };
  return { ids, reason: picked.find((r) => r.moveProblem)?.moveProblem ?? "None of the ticked people can be moved." };
}

// ── Where the month stands (owner 2026-12-03) ────────────────────────────────
// Open: Unhold / Add to Payroll work. Confirmed: they are shown but closed (Undo confirm first). Finalized (or paid): they
// are gone - nobody can go back into a finalized month's payroll - and Move to Missed Payroll is the only action.

export type MonthPhase = "open" | "confirmed" | "finalized";

/** The month's phase from the page's own answer and the month's status (either may still be loading; null: both are). */
export function monthPhase(
  page: { finalized: boolean; frozen: boolean } | undefined,
  status: Pick<PayrollMonthStatus, "state" | "locked" | "frozen" | "confirmed"> | undefined,
): MonthPhase | null {
  if (page?.finalized || status?.locked || status?.state === "finalized" || status?.state === "paid")
    return "finalized";
  if (page?.frozen || status?.frozen || status?.confirmed || status?.state === "confirmed") return "confirmed";
  return page || status ? "open" : null;
}

export const confirmedReason = (periodLabel: string): string =>
  `${periodLabel} is confirmed: press Undo confirm on This Month to change who is in it.`;

const finalizedReason = (periodLabel: string): string =>
  `${periodLabel} is finalized: its salaries can no longer go back to This Month. Move them to Missed Payroll to pay them.`;

/** The line under a finalized month's Hold / New Joiners header. */
export function finalizedNote(page: "hold" | "new_joiners", periodLabel: string): string {
  return page === "hold"
    ? `${finalizedReason(periodLabel)} To release the hold for later months, unhold from the next month's Hold page.`
    : `${finalizedReason(periodLabel)} To add them to the payroll for later months, add them from the next month's New Joiners page.`;
}

type MonthCtx = { phase: MonthPhase | null; loading: boolean; periodLabel: string };

/** Why Unhold is closed for the whole month now (null: open). */
export function unholdProblem(ctx: MonthCtx & { mayUnhold: boolean }): string | null {
  if (ctx.phase === "finalized") return finalizedReason(ctx.periodLabel);
  if (ctx.phase === "confirmed") return confirmedReason(ctx.periodLabel);
  if (ctx.loading || ctx.phase === null) return "Loading the month's status";
  if (!ctx.mayUnhold) return "Your login may not unhold salaries (Hold approval).";
  return null;
}

/** Why Add to Payroll is closed for the whole month now (null: open). */
export function addMonthProblem(ctx: MonthCtx & { mayAdd: boolean }): string | null {
  if (ctx.phase === "finalized") return finalizedReason(ctx.periodLabel);
  if (ctx.phase === "confirmed") return confirmedReason(ctx.periodLabel);
  if (ctx.loading || ctx.phase === null) return "Loading the month's status";
  if (!ctx.mayAdd) return "Your login may not add employees to the payroll (Add to Payroll approval).";
  return null;
}

/** Add to Payroll: the ticked ones with a salary, while the month is open and the login has the right. */
export function addBlock(picked: readonly StaffNewJoinerRow[], ctx: MonthCtx & { mayAdd: boolean }): Block {
  const problem = addMonthProblem(ctx);
  if (problem) return { ids: [], reason: problem };
  const ids = picked.filter((r) => r.canAdd).map((r) => r.employeeId);
  if (ids.length > 0) return { ids, reason: null };
  if (picked.length === 0) return { ids, reason: "Tick the people to add first." };
  return { ids, reason: picked.find((r) => r.addProblem)?.addProblem ?? "None of the ticked people can be added." };
}

export function unholdBlock(picked: readonly StaffHoldRow[], ctx: MonthCtx & { mayUnhold: boolean }): Block {
  const problem = unholdProblem(ctx);
  if (problem) return { ids: [], reason: problem };
  if (picked.length === 0) return { ids: [], reason: "Tick the people to unhold first." };
  return { ids: picked.map((r) => r.employeeId), reason: null };
}

/** A held row whose payroll is the Missed Payroll's own (paid there): its figures are the Missed Payroll's. */
export const paidViaMissed = (row: StaffHoldRow): boolean => !!row.missed && !!row.payroll && !row.payroll.onHold;

// ── The answers, told back ────────────────────────────────────────────────────

const reasons = (list: readonly StaffPersonRefused[]): string[] => list.map((p) => `${p.name}: ${p.reason}`);

export function addSummary(r: StaffAddResult, periodLabel: string): ActionResult {
  const lines: string[] = [];
  if (r.added.length > 0) lines.push(`Added: ${names(r.added, 6)}. They are in This Month from ${periodLabel} on.`);
  if (r.generated.length > 0) lines.push(`Payroll of ${periodLabel} worked out now: ${names(r.generated, 6)}.`);
  for (const line of reasons(r.notGenerated)) lines.push(`Not worked out: ${line}`);
  for (const line of reasons(r.refused)) lines.push(`Not added: ${line}`);
  if (r.keptFrozen > 0)
    lines.push(
      `${plural(r.keptFrozen, "salary", "salaries")} of a confirmed or finalized month ${r.keptFrozen === 1 ? "is" : "are"} not in that month's payroll: move ${r.keptFrozen === 1 ? "it" : "them"} to Missed Payroll to pay ${r.keptFrozen === 1 ? "it" : "them"}.`,
    );
  const title =
    r.added.length > 0
      ? `${plural(r.added.length, "employee")} added to the payroll`
      : r.refused.length > 0
        ? "Nobody was added to the payroll"
        : "Nothing changed";
  const tone: ResultTone =
    r.added.length === 0 ? "danger" : r.refused.length > 0 || r.notGenerated.length > 0 ? "warning" : "success";
  return { title, lines, tone };
}

export function unholdSummary(
  r: StaffHoldResult,
  people: readonly { name: string }[],
  periodLabel: string,
): ActionResult {
  const lines = [`Back in This Month from ${periodLabel} and every later month: ${names(people, 6)}.`];
  if (r.keptFrozen > 0)
    lines.push(
      `${plural(r.keptFrozen, "held salary", "held salaries")} of a later confirmed or finalized month stayed held: move ${r.keptFrozen === 1 ? "it" : "them"} to Missed Payroll to pay ${r.keptFrozen === 1 ? "it" : "them"}.`,
    );
  return {
    title: `${plural(r.employees, "salary", "salaries")} released`,
    lines,
    tone: r.keptFrozen > 0 ? "warning" : "success",
  };
}

export function moveSummary(r: StaffMoveResult): ActionResult {
  const lines: string[] = [];
  if (r.moved.length > 0) lines.push(`Moved: ${names(r.moved, 6)}. Generate and pay them on the Missed Payroll page.`);
  for (const line of reasons(r.skipped)) lines.push(`Not moved: ${line}`);
  return {
    title: r.moved.length > 0 ? `${plural(r.moved.length, "employee")} moved to Missed Payroll` : "Nobody was moved",
    lines,
    tone: r.moved.length === 0 ? "danger" : r.skipped.length > 0 ? "warning" : "success",
  };
}

/** The people a result names (for tests and the result note's count). */
export const refs = (list: readonly StaffPersonRef[]): string[] => list.map((p) => p.name);

// ── Exports ───────────────────────────────────────────────────────────────────

const yes = (v: boolean) => (v ? "Yes" : "No");

const COMMON_HEAD: TableColumn<StaffPageRow>[] = [
  { key: "code", label: "Code", width: 10 },
  { key: "name", label: "Name", width: 26 },
  { key: "department", label: "Department", width: 20 },
  { key: "designation", label: "Designation", width: 20 },
  { key: "unit", label: "Unit", width: 10 },
  { key: "joinDate", label: "Join date", width: 13, type: "date" },
  { key: "salary", label: "Monthly salary", width: 14, type: "money" },
];

const payrollColumns: TableColumn<StaffPageRow>[] = [
  { key: "gross", label: "Gross", width: 13, type: "money", value: (r) => r.payroll?.gross ?? null },
  { key: "deductions", label: "Deductions", width: 13, type: "money", value: (r) => r.payroll?.deductions ?? null },
  { key: "net", label: "Net", width: 13, type: "money", value: (r) => r.payroll?.net ?? null },
];

const tail: TableColumn<StaffPageRow>[] = [
  { key: "bank", label: "Bank details", width: 22, value: (r) => r.bankIssue ?? "OK" },
  { key: "missed", label: "Missed Payroll", width: 22, value: (r) => missedText(r.missed) },
  { key: "missedNet", label: "Missed Payroll net", width: 15, type: "money", value: (r) => r.missed?.net ?? null },
];

const as = <R extends StaffPageRow>(cols: TableColumn<StaffPageRow>[]) => cols as unknown as TableColumn<R>[];

export const holdColumns = (): TableColumn<StaffHoldRow>[] => [
  ...as<StaffHoldRow>(COMMON_HEAD),
  { key: "hold", label: "Hold", width: 16, value: (r) => (r.untilUnhold ? "Until Unhold" : "This month only") },
  { key: "holdSince", label: "Held since", width: 14, value: (r) => (r.holdSince ? dateShort(r.holdSince) : "") },
  { key: "holdBy", label: "Held by", width: 18, value: (r) => r.holdBy ?? "" },
  { key: "holdReason", label: "Reason", width: 34, value: (r) => r.holdReason ?? "" },
  ...as<StaffHoldRow>(payrollColumns),
  {
    key: "worked",
    label: "Payroll of the month",
    width: 24,
    value: (r) =>
      r.notWorkedOut ? "Not worked out yet" : paidViaMissed(r) ? "Paid through Missed Payroll" : "Worked out, held",
  },
  ...as<StaffHoldRow>(tail),
];

export const newJoinerColumns = (): TableColumn<StaffNewJoinerRow>[] => [
  ...as<StaffNewJoinerRow>(COMMON_HEAD),
  { key: "joinedThisMonth", label: "Joined this month", width: 12, value: (r) => yes(r.joinedThisMonth) },
  { key: "first", label: "First 50%", width: 13, type: "money", value: (r) => r.portions?.first ?? null },
  { key: "second", label: "Second 50%", width: 13, type: "money", value: (r) => r.portions?.second ?? null },
  { key: "presentDays", label: "Present days", width: 10, type: "int", value: (r) => r.payroll?.presentDays ?? null },
  ...as<StaffNewJoinerRow>(payrollColumns),
  { key: "addProblem", label: "Can be added", width: 30, value: (r) => (r.canAdd ? "Yes" : (r.addProblem ?? "No")) },
  ...as<StaffNewJoinerRow>(tail),
];

export const skippedColumns = (): TableColumn<StaffSkippedRow>[] => [
  ...as<StaffSkippedRow>(COMMON_HEAD),
  { key: "reasonType", label: "Reason type", width: 18, value: (r) => SKIPPED_REASON_META[r.reasonCode]?.label ?? "" },
  { key: "reason", label: "Reason", width: 40 },
  { key: "fix", label: "How to fix", width: 40, value: (r) => r.fix ?? "" },
  ...as<StaffSkippedRow>(tail),
];

export const notIncludedColumns = (): TableColumn<StaffNotIncludedRow>[] => [
  ...as<StaffNotIncludedRow>(COMMON_HEAD),
  {
    key: "status",
    label: "Status",
    width: 11,
    value: (r) => (r.status ? r.status[0].toUpperCase() + r.status.slice(1) : ""),
  },
  { key: "daysWorked", label: "Days worked", width: 10, type: "int" },
  { key: "relevant", label: "Worked or paid this month", width: 14, value: (r) => yes(r.relevant) },
  { key: "reason", label: "Reason", width: 44 },
  ...as<StaffNotIncludedRow>(payrollColumns),
  ...as<StaffNotIncludedRow>(tail),
];
