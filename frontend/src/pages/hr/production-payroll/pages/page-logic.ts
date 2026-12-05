import type { TableColumn } from "@/components/payroll/kit/export-table";
import { dateShort, monthYear, plural } from "@/components/payroll/kit/format";
import { profileSplit, rateSplitOr } from "@/components/payroll/kit/rate-split";
import {
  ALL,
  missedText,
  names,
  type ActionResult,
  type Block,
  type ResultTone,
} from "@/components/payroll/kit/people-logic";
import type {
  ProductionAddResult,
  ProductionHoldResult,
  ProductionHoldRow,
  ProductionMoveResult,
  ProductionNewJoinerPageRow,
  ProductionNotIncludedRow,
  ProductionPageRow,
  ProductionPagesPeriodState,
  ProductionPersonRefused,
  ProductionSkippedRow,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { newJoinerReason } from "../period-workflow";

// The Hold / New Joiners / Skipped / Not Included pages of a Production Payroll cycle page -> Payroll (owner 2026-12-03,
// Staff Payroll's pages per pay period; since 2026-12-04 the Weekly page's, for every production worker): what they
// filter, who may act on whom while the week is open or finalized, what their exports hold and how each bulk action's answer is told back. Pure, so it is tested without a
// screen. The generic parts (filters in the address, search, departments, Missed Payroll words) are the shared
// components/payroll/kit/people-logic.ts.

// ── The address ───────────────────────────────────────────────────────────────
// Each page keeps its filters in the address under its own prefix (h / nj / sk / ni2), apart from the keys This Period
// (the payroll filter bar), the Employees tab (e*), the Excess tab (ex*) and the Payslip tab (pl*) already use.

export const HOLD_URL_DEFAULTS = { hq: "", hdept: ALL } as const;
/** njwhy: why they are here: "new_joiner" (joined during the period) / "transfer" (moved from another cycle) / all. */
export const NEW_JOINERS_URL_DEFAULTS = { njq: "", njdept: ALL, njwhy: ALL } as const;
export const SKIPPED_URL_DEFAULTS = { skq: "", skdept: ALL, skreason: ALL } as const;
/** ni2show: "relevant" (worked or paid in the period, the default) or "all" (every inactive worker of the cycle). */
export const NOT_INCLUDED_URL_DEFAULTS = { ni2q: "", ni2dept: ALL, ni2show: "relevant" } as const;

// ── Filtering ─────────────────────────────────────────────────────────────────

/** New Joiners' "Why here" filter. */
export type JoinerWhy = typeof ALL | "new_joiner" | "transfer";
export const joinerWhy = (v: string): JoinerWhy => (v === "new_joiner" || v === "transfer" ? v : ALL);
export const matchesWhy = (row: Pick<ProductionNewJoinerPageRow, "parkedReason">, why: JoinerWhy): boolean =>
  why === ALL || row.parkedReason === why;

/** Not Included's "Show" filter. */
export type NotIncludedShow = "relevant" | typeof ALL;
export const notIncludedShow = (v: string): NotIncludedShow => (v === ALL ? ALL : "relevant");

// ── Labels ────────────────────────────────────────────────────────────────────

export const SKIPPED_REASONS: readonly ProductionSkippedRow["reasonCode"][] = [
  "no_salary",
  "already_paid",
  "drafts",
  "engine",
  "not_generated",
];

export const SKIPPED_REASON_META: Record<ProductionSkippedRow["reasonCode"], { label: string; tone: Tone }> = {
  no_salary: { label: "No salary per shift", tone: "danger" },
  already_paid: { label: "Already paid elsewhere", tone: "info" },
  drafts: { label: "Draft payslips in the way", tone: "warning" },
  engine: { label: "Skipped by the payroll", tone: "warning" },
  not_generated: { label: "Not worked out yet", tone: "info" },
};

export const skippedReason = (v: string): ProductionSkippedRow["reasonCode"] | typeof ALL =>
  (SKIPPED_REASONS as readonly string[]).includes(v) ? (v as ProductionSkippedRow["reasonCode"]) : ALL;

// ── Addresses ─────────────────────────────────────────────────────────────────

/** The Missed Payroll page's Production tab on the month a move from this period goes to. */
export const missedPayrollPath = (month: number, year: number): string =>
  `/hr/missed-payroll?month=${month}&year=${year}&tab=production`;

// ── Where the week stands (owner 2026-12-03; no Confirm step since 2026-12-04) ──
// Open: Unhold / Add to Payroll work. Finalized (or paid): they are gone - nobody can go back into a finalized week's
// payroll - and Move to Missed Payroll is the only action.

export type PeriodPhase = "open" | "finalized";

type StatusLike = {
  state: ProductionPagesPeriodState;
  locked: boolean;
  frozen: boolean;
};

/** The week's phase from the page's own answer and the week's status (either may still be loading; null: both are). */
export function periodPhase(
  page: { finalized: boolean; frozen: boolean } | undefined,
  status: Partial<StatusLike> | undefined,
): PeriodPhase | null {
  if (
    page?.finalized ||
    page?.frozen ||
    status?.locked ||
    status?.frozen ||
    status?.state === "finalized" ||
    status?.state === "paid"
  )
    return "finalized";
  return page || status ? "open" : null;
}

const finalizedReason = (label: string): string =>
  `${label} is finalized: its salaries can no longer go back to This Period. Move them to Missed Payroll to pay them.`;

/** The line under a finalized period's Hold / New Joiners header. */
export function finalizedNote(page: "hold" | "new_joiners", label: string): string {
  return page === "hold"
    ? `${finalizedReason(label)} To release the hold for later periods, unhold them from the next period's Hold page.`
    : `${finalizedReason(label)} To add them to the payroll for later periods, add them from the next period's New Joiners page.`;
}

type PeriodCtx = { phase: PeriodPhase | null; loading: boolean; label: string };

/** Why Unhold is closed for the whole period now (null: open). */
export function unholdProblem(ctx: PeriodCtx & { mayUnhold: boolean }): string | null {
  if (ctx.phase === "finalized") return finalizedReason(ctx.label);
  if (ctx.loading || ctx.phase === null) return "Loading the period's status";
  if (!ctx.mayUnhold) return "Your role may not unhold salaries (Production Payroll -> Hold needs Edit).";
  return null;
}

/** Why Add to Payroll is closed for the whole period now (null: open). */
export function addPeriodProblem(ctx: PeriodCtx & { mayAdd: boolean }): string | null {
  if (ctx.phase === "finalized") return finalizedReason(ctx.label);
  if (ctx.loading || ctx.phase === null) return "Loading the period's status";
  if (!ctx.mayAdd)
    return "Your role may not add workers to the payroll (Production Payroll -> New Joiners needs Edit).";
  return null;
}

/** Add to Payroll: the ticked ones that may be added, while the period is open and the login has the right. */
export function addBlock(picked: readonly ProductionNewJoinerPageRow[], ctx: PeriodCtx & { mayAdd: boolean }): Block {
  const problem = addPeriodProblem(ctx);
  if (problem) return { ids: [], reason: problem };
  const ids = picked.filter((r) => r.canAdd).map((r) => r.employeeId);
  if (ids.length > 0) return { ids, reason: null };
  if (picked.length === 0) return { ids, reason: "Tick the workers to add first." };
  return { ids, reason: picked.find((r) => r.addProblem)?.addProblem ?? "None of the ticked workers can be added." };
}

export function unholdBlock(picked: readonly ProductionHoldRow[], ctx: PeriodCtx & { mayUnhold: boolean }): Block {
  const problem = unholdProblem(ctx);
  if (problem) return { ids: [], reason: problem };
  if (picked.length === 0) return { ids: [], reason: "Tick the workers to unhold first." };
  return { ids: picked.map((r) => r.employeeId), reason: null };
}

/** Move to Missed Payroll: the ticked ones that may be moved (only once the period is finalized), and why none can. */
export function moveBlock(
  picked: readonly ProductionPageRow[],
  ctx: { finalized: boolean; mayMove: boolean; label: string },
): Block {
  if (!ctx.mayMove) return { ids: [], reason: "Your role may not change the Missed Payroll page." };
  const ids = picked.filter((r) => r.canMove).map((r) => r.employeeId);
  if (ids.length > 0) return { ids, reason: null };
  if (!ctx.finalized)
    return {
      ids,
      reason: `Finalize ${ctx.label} first: Move to Missed Payroll is for after the period is finalized.`,
    };
  if (picked.length === 0) return { ids, reason: "Tick the workers to move first." };
  return { ids, reason: picked.find((r) => r.moveProblem)?.moveProblem ?? "None of the ticked workers can be moved." };
}

/** A held row whose payroll was paid through the Missed Payroll page: its figures are the Missed Payroll's. */
export const paidViaMissed = (row: ProductionHoldRow): boolean =>
  !!row.payroll && (row.payroll.source === "missed_payroll" || (!!row.missed && !row.payroll.onHold));

// ── The answers, told back ────────────────────────────────────────────────────

const reasons = (list: readonly ProductionPersonRefused[]): string[] => list.map((p) => `${p.name}: ${p.reason}`);

export function addSummary(r: ProductionAddResult, label: string): ActionResult {
  const lines: string[] = [];
  if (r.added.length > 0) lines.push(`Added: ${names(r.added, 6)}. They are in This Period of ${label} now.`);
  for (const line of reasons(r.refused)) lines.push(`Not added: ${line}`);
  const title =
    r.added.length > 0
      ? `${plural(r.added.length, "worker")} added to the payroll`
      : r.refused.length > 0
        ? "Nobody was added to the payroll"
        : "Nothing changed";
  const tone: ResultTone = r.added.length === 0 ? "danger" : r.refused.length > 0 ? "warning" : "success";
  return { title, lines, tone };
}

/** Hold (from This Period's row) or Unhold (from the Hold page): who moved, and what stayed as it was. */
export function holdSummary(
  r: ProductionHoldResult,
  people: readonly { employeeId: number; name: string }[],
  label: string,
): ActionResult {
  const refusedIds = new Set(r.refused.map((p) => p.employeeId));
  const done = people.filter((p) => !refusedIds.has(p.employeeId));
  const lines: string[] = [];
  if (done.length > 0)
    lines.push(
      r.hold
        ? `On hold from ${label} on, until you press Unhold on the Hold page: ${names(done, 6)}.`
        : `Back in This Period from ${label} and every later period: ${names(done, 6)}.`,
    );
  if (r.keptFrozen > 0)
    lines.push(
      `${plural(r.keptFrozen, "payroll")} of a finalized week ${r.keptFrozen === 1 ? "stays" : "stay"} as ${r.keptFrozen === 1 ? "it was" : "they were"}${r.hold ? "" : ": move it to Missed Payroll to pay it"}.`,
    );
  for (const line of reasons(r.refused)) lines.push(`Not ${r.hold ? "held" : "released"}: ${line}`);
  const count = r.employees - r.refused.length;
  const title =
    count <= 0
      ? r.hold
        ? "Nobody was put on hold"
        : "Nobody was released"
      : r.hold
        ? `${plural(count, "salary", "salaries")} on hold`
        : `${plural(count, "salary", "salaries")} released`;
  const tone: ResultTone = count <= 0 ? "danger" : r.refused.length > 0 || r.keptFrozen > 0 ? "warning" : "success";
  return { title, lines, tone };
}

export function moveSummary(r: ProductionMoveResult): ActionResult {
  const month = monthYear(r.month, r.year);
  const lines: string[] = [];
  if (r.moved.length > 0)
    lines.push(`Moved: ${names(r.moved, 6)}. Generate and pay them on the Missed Payroll page (${month}).`);
  for (const line of reasons(r.skipped)) lines.push(`Not moved: ${line}`);
  return {
    title: r.moved.length > 0 ? `${plural(r.moved.length, "worker")} moved to Missed Payroll` : "Nobody was moved",
    lines,
    tone: r.moved.length === 0 ? "danger" : r.skipped.length > 0 ? "warning" : "success",
  };
}

// ── Exports ───────────────────────────────────────────────────────────────────

const yes = (v: boolean) => (v ? "Yes" : "No");

const COMMON_HEAD: TableColumn<ProductionPageRow>[] = [
  { key: "code", label: "Code", width: 10 },
  { key: "name", label: "Name", width: 26 },
  { key: "department", label: "Department", width: 20 },
  { key: "designation", label: "Designation", width: 20 },
  { key: "unit", label: "Unit", width: 10 },
  { key: "joinDate", label: "Join date", width: 13, type: "date" },
  { key: "salaryPerShift", label: "Salary per shift", width: 14, type: "money" },
  // the salary structure (2026-12-05): Overall Shift Salary = Per-Day Shift Salary + Others (the profile's now)
  {
    key: "shiftSalaryRate",
    label: "Per-Day Shift Salary",
    width: 14,
    type: "money",
    value: (r) => profileSplit(r.productionSplit, r.salaryPerShift).shiftSalary,
  },
  {
    key: "othersRate",
    label: "Others / shift",
    width: 11,
    type: "money",
    value: (r) => profileSplit(r.productionSplit, r.salaryPerShift).others,
  },
];

/** What the period's payslip paid in each part (its own split, else the whole gross as Per-Day Shift Salary). */
const paidSplit = (r: ProductionPageRow) =>
  r.payroll ? rateSplitOr(r.payroll.rateSplit, r.salaryPerShift, r.payroll.gross) : null;

const payrollColumns: TableColumn<ProductionPageRow>[] = [
  { key: "shifts", label: "Shifts", width: 9, type: "number", value: (r) => r.payroll?.shifts ?? null },
  { key: "gross", label: "Gross", width: 13, type: "money", value: (r) => r.payroll?.gross ?? null },
  {
    key: "shiftSalaryAmount",
    label: "Shift Salary",
    width: 13,
    type: "money",
    value: (r) => paidSplit(r)?.shiftSalaryAmount ?? null,
  },
  { key: "othersAmount", label: "Others", width: 12, type: "money", value: (r) => paidSplit(r)?.othersAmount ?? null },
  { key: "bonus", label: "Excess", width: 12, type: "money", value: (r) => r.payroll?.bonus ?? null },
  { key: "deductions", label: "Deductions", width: 13, type: "money", value: (r) => r.payroll?.deductions ?? null },
  { key: "net", label: "Net", width: 13, type: "money", value: (r) => r.payroll?.net ?? null },
];

const tail: TableColumn<ProductionPageRow>[] = [
  { key: "bank", label: "Bank details", width: 22, value: (r) => r.bankIssue ?? "OK" },
  { key: "missed", label: "Missed Payroll", width: 22, value: (r) => missedText(r.missed) },
  { key: "missedNet", label: "Missed Payroll net", width: 15, type: "money", value: (r) => r.missed?.net ?? null },
];

const as = <R extends ProductionPageRow>(cols: TableColumn<ProductionPageRow>[]) => cols as unknown as TableColumn<R>[];

export const holdColumns = (): TableColumn<ProductionHoldRow>[] => [
  ...as<ProductionHoldRow>(COMMON_HEAD),
  { key: "hold", label: "Hold", width: 18, value: (r) => (r.untilUnhold ? "Until Unhold" : "This period only") },
  { key: "holdSince", label: "Held since", width: 14, value: (r) => (r.holdSince ? dateShort(r.holdSince) : "") },
  { key: "holdBy", label: "Held by", width: 18, value: (r) => r.holdBy ?? "" },
  { key: "holdReason", label: "Reason", width: 34, value: (r) => r.holdReason ?? "" },
  ...as<ProductionHoldRow>(payrollColumns),
  {
    key: "worked",
    label: "Payroll of the period",
    width: 26,
    value: (r) =>
      paidViaMissed(r) ? "Paid through Missed Payroll" : r.notWorkedOut ? "Not worked out yet" : "Worked out, held",
  },
  ...as<ProductionHoldRow>(tail),
];

export const newJoinerColumns = (): TableColumn<ProductionNewJoinerPageRow>[] => [
  ...as<ProductionNewJoinerPageRow>(COMMON_HEAD),
  { key: "why", label: "Why here", width: 36, value: (r) => newJoinerReason(r) },
  { key: "eligibleDays", label: "Days paid", width: 10, type: "int", value: (r) => r.days.eligibleDays },
  { key: "excludedDays", label: "Days paid elsewhere", width: 12, type: "int", value: (r) => r.days.excludedDays },
  { key: "catchUpDays", label: "Catch-up days", width: 11, type: "int", value: (r) => r.days.catchUpDays },
  ...as<ProductionNewJoinerPageRow>(payrollColumns),
  { key: "addProblem", label: "Can be added", width: 30, value: (r) => (r.canAdd ? "Yes" : (r.addProblem ?? "No")) },
  ...as<ProductionNewJoinerPageRow>(tail),
];

export const skippedColumns = (): TableColumn<ProductionSkippedRow>[] => [
  ...as<ProductionSkippedRow>(COMMON_HEAD),
  { key: "reasonType", label: "Reason type", width: 20, value: (r) => SKIPPED_REASON_META[r.reasonCode]?.label ?? "" },
  { key: "reason", label: "Reason", width: 40 },
  { key: "fix", label: "How to fix", width: 40, value: (r) => r.fix ?? "" },
  { key: "payDays", label: "Days to pay", width: 10, type: "int", value: (r) => r.coverage.payDays },
  ...as<ProductionSkippedRow>(tail),
];

export const notIncludedColumns = (): TableColumn<ProductionNotIncludedRow>[] => [
  ...as<ProductionNotIncludedRow>(COMMON_HEAD),
  {
    key: "status",
    label: "Status",
    width: 11,
    value: (r) => (r.status ? r.status[0].toUpperCase() + r.status.slice(1) : ""),
  },
  { key: "daysWorked", label: "Days worked", width: 10, type: "int" },
  { key: "relevant", label: "Worked or paid this period", width: 14, value: (r) => yes(r.relevant) },
  { key: "reason", label: "Reason", width: 44 },
  ...as<ProductionNotIncludedRow>(payrollColumns),
  ...as<ProductionNotIncludedRow>(tail),
];
