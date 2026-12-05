import type { TableColumn } from "@/components/payroll/kit/export-table";
import { dateShort, dateTime, inr, plural } from "@/components/payroll/kit/format";
import { periodParam } from "@/components/payroll/kit/url-state";
import type {
  ConsolidatedCycle,
  ConsolidatedHistoryPeriod,
  ConsolidatedWindowItem,
  CyclePeriod,
  WindowStatus,
  WindowWeek,
  WindowWeekStatus,
  WindowWorker,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { daysAfterFinalizing, elapsedLabel } from "../../staff-payroll/month-workflow/logic";
import { formatPeriod, periodFromUrl } from "../logic";
import { WHOLE_COMPANY_ONLY } from "../period-workflow";
import { WORKFLOW_KEY } from "../this-period/logic";

// The BiWeekly and Monthly pages (owner 2026-12-04: WEEKLY payroll is the single source of truth). Nothing is generated
// here: a WINDOW is 2 (BiWeekly) or 4 (Monthly) consecutive weeks counted from the category's first week (Settings), and
// the page consolidates the weekly rows stamped with the category - one line per worker with each week's figures and
// their sums. Finalize once every week of the window is finalized on the Weekly page, Unlock while nothing is paid, Mark
// as Paid (one payment batch, the bank file pays each worker the sum of their weeks), Hold until Unhold. The old
// per-cycle periods (before 4 Dec 2026) are on History, read only. Pure functions only: the components draw what these say.

// ── the page's sub-tabs (one row) ─────────────────────────────────────────────

export type ConsolidatedView = "window" | "hold" | "tiffin" | "moved" | "history";
export const CONSOLIDATED_VIEWS: readonly ConsolidatedView[] = ["window", "hold", "tiffin", "moved", "history"];

export const CONSOLIDATED_VIEW_LABEL: Record<ConsolidatedView, string> = {
  window: "This Window",
  hold: "Hold",
  tiffin: "Tiffin Allowance",
  moved: "Moved out",
  history: "History",
};

/** Each sub-tab's permission key: the keys the old per-cycle sub-pages used (no new key). */
export const CONSOLIDATED_VIEW_KEY: Record<ConsolidatedView, string> = {
  window: "production_payroll.payroll.records",
  hold: "production_payroll.hold",
  tiffin: "production_payroll.tiffin",
  moved: "production_payroll.payroll.moved_out",
  history: "production_payroll.payroll.records",
};

/** The sub-tab the address asks for; an old link to This Period opens This Window, anything else too. */
export function resolveConsolidatedView(raw: string | undefined): ConsolidatedView {
  return (CONSOLIDATED_VIEWS as readonly string[]).includes(raw ?? "") ? (raw as ConsolidatedView) : "window";
}

/**
 * The page's address (defaults are left out of it): the sub-tab, the window, the filters of This Window and Hold, the
 * payment batch shown and the old period open on History.
 */
export const CONSOLIDATED_URL_DEFAULTS: Record<
  | "view"
  | "window"
  | "cq"
  | "cdept"
  | "cshow"
  | "hq"
  | "batch"
  | "hist"
  | "layout"
  | "tq"
  | "tdept"
  | "tunit"
  | "tstate",
  string
> = {
  // the Tiffin Allowance sub-tab's filters (../tiffin/logic.ts)
  tq: "",
  tdept: "",
  tunit: "",
  tstate: "",
  view: "window",
  window: "",
  cq: "",
  cdept: "all",
  cshow: "all",
  hq: "",
  batch: "",
  hist: "",
  layout: "table",
};

export const WINDOW_WEEKS: Record<ConsolidatedCycle, number> = { biweekly: 2, monthly: 4 };

// ── the window ────────────────────────────────────────────────────────────────

/** The window in the address ("2026-11-26_2026-12-09"; the old period param form is read too). */
export const windowFromUrl = (raw: string | undefined): CyclePeriod | null => periodFromUrl(raw);
export const windowParam = (w: CyclePeriod | null | undefined): string => periodParam(w);

export const sameWindow = (a: CyclePeriod | null | undefined, b: CyclePeriod | null | undefined): boolean =>
  !!a && !!b && a.periodStart === b.periodStart && a.periodEnd === b.periodEnd;

/** The window the page opens on: the one due next, else the newest. */
export function defaultWindow(windows: readonly ConsolidatedWindowItem[]): CyclePeriod | null {
  const w = windows.find((x) => x.isNext) ?? windows[0];
  return w ? { periodStart: w.periodStart, periodEnd: w.periodEnd } : null;
}

/** "26 Nov - 9 Dec 2026 · Ready to finalize · 2 of 2 weeks finalized · next due" (the picker's entries). */
export function windowOptionLabel(w: ConsolidatedWindowItem): string {
  const parts = [formatPeriod(w), w.stateLabel];
  if (w.state === "open" || w.state === "ready") parts.push(`${w.weeksFinalized} of ${w.weeks.length} weeks finalized`);
  if (!w.ended) parts.push("not ended yet");
  if (w.isNext) parts.push("next due");
  return parts.join(" · ");
}

/** The Weekly page on one week (its This Period), where a week is generated and finalized. */
export const weeklyPageHref = (week: CyclePeriod): string =>
  `/hr/production-payroll/weekly?period=${periodParam(week)}`;

export const WEEK_STATE_TONE: Record<WindowWeek["state"], Tone> = {
  not_generated: "danger",
  generated: "warning",
  finalized: "accent",
  paid: "success",
};

/** One week of the window in words: "Finalized on the Weekly page", "Generated, not finalized yet", ... */
export function weekStateText(week: Pick<WindowWeek, "state" | "ended" | "rows">): string {
  if (week.state === "paid") return "Finalized; the Weekly workers are paid";
  if (week.state === "finalized") return "Finalized on the Weekly page";
  if (week.state === "generated") return "Generated, not finalized yet";
  if (week.ended === false) return "Not ended yet";
  return "Not generated yet";
}

/** The weeks still keeping the window from being finalized (missing or not finalized on the Weekly page). */
export const openWeeks = (weeks: readonly WindowWeek[]): WindowWeek[] => weeks.filter((w) => !w.finalized);

// ── the workflow (no Generate: Weeks finalized -> Finalized -> Paid) ─────────

export type WindowStepKey = "weeks" | "finalized" | "paid";
export type WindowStep = {
  key: WindowStepKey;
  title: string;
  state: "done" | "current" | "upcoming";
  when: string | null;
  detail: string;
};

export function windowSteps(s: WindowStatus | undefined, now: Date = new Date()): WindowStep[] {
  const total = s?.weeks.length ?? 0;
  const weeksDone = !!s && total > 0 && s.weeksFinalized === total;
  const finalized = !!s?.finalizedAt;
  const paid = !!s?.paidAt || s?.state === "paid";
  const batches = s?.batches?.length ?? 0;
  const steps: Omit<WindowStep, "state">[] = [
    {
      key: "weeks",
      title: "Weeks finalized",
      when: s ? `${s.weeksFinalized} of ${total}` : null,
      detail: weeksDone
        ? "Every week of the window is finalized on the Weekly page"
        : "Each week is generated and finalized on the Weekly page",
    },
    {
      key: "finalized",
      title: "Finalized",
      when: finalized ? dateTime(s!.finalizedAt) : null,
      detail: finalized
        ? `Payroll Done by ${s!.finalizedBy || "HR"} · the window is locked`
        : "Finalize locks the window's figures for payment",
    },
    {
      key: "paid",
      title: "Paid",
      when: s?.paidOn ? dateShort(s.paidOn) : s?.paidAt ? dateTime(s.paidAt) : null,
      detail: paid
        ? `Recorded by ${s!.paidBy || "HR"}${
            s!.finalizedAt && s!.paidOn ? ` · ${daysAfterFinalizing(daysBetween(s!.finalizedAt, s!.paidOn))}` : ""
          }${batches > 0 ? ` · ${plural(batches, "payment batch", "payment batches")}` : ""}`
        : finalized
          ? `Waiting for payment: ${elapsedLabel(s!.finalizedAt, now)} so far`
          : "Mark as Paid pays the window and makes its payment batch",
    },
  ];
  const done = [weeksDone || finalized, finalized, paid];
  const current = done.indexOf(false);
  return steps.map((step, i) => ({ ...step, state: done[i] ? "done" : i === current ? "current" : "upcoming" }));
}

/** Whole days from a finalize time to a paid day (null when either is missing). */
function daysBetween(fromIso: string | null, toDay: string | null): number | null {
  if (!fromIso || !toDay) return null;
  const from = new Date(fromIso.slice(0, 10)).getTime();
  const to = new Date(toDay.slice(0, 10)).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.max(0, Math.round((to - from) / 86_400_000));
}

export type WindowAction = "finalize" | "markPaid";
export type WindowNext = { action: WindowAction | null; allowed: boolean; blocked: string; undo: "unlock" | null };

export const WINDOW_ACTION_LABEL: Record<WindowAction, string> = {
  finalize: "Finalize",
  markPaid: "Mark as Paid",
};

const NO_RIGHT: Record<WindowAction, string> = {
  finalize: "Your role cannot finalize production payroll (Production Payroll -> Payroll Done needs Edit).",
  markPaid: "Your role cannot mark production payroll as paid (Production Payroll -> Mark as Paid needs Edit).",
};

/** The same keys as the Weekly page's workflow: Payroll Done (Finalize, Unlock) and Mark as Paid. */
export const WINDOW_KEY: Record<WindowAction | "unlock", string> = WORKFLOW_KEY;

/** "2 weeks are not finalized on the Weekly page yet: 26 Nov - 2 Dec 2026, 3 Dec - 9 Dec 2026." */
export function openWeeksReason(weeks: readonly Pick<WindowWeek, "label">[]): string {
  if (weeks.length === 0) return "";
  const n = weeks.length;
  return `${plural(n, "week")} of the window ${n === 1 ? "is" : "are"} not finalized on the Weekly page yet: ${weeks
    .map((w) => w.label)
    .join(", ")}.`;
}

/**
 * The ONE next action of the window for this login, why it is closed, and Unlock beside Mark as Paid while nothing is
 * paid. A window waiting for its weeks shows Finalize closed with the weeks it waits for.
 */
export function windowNext(
  s: WindowStatus | undefined,
  mayEdit: (step: WindowAction | "unlock") => boolean = () => true,
): WindowNext {
  const none: WindowNext = { action: null, allowed: false, blocked: "", undo: null };
  if (!s || s.state === "paid") return none;
  let action: WindowAction;
  let allowed: boolean;
  let undo: WindowNext["undo"] = null;
  let problems: string[] = [];
  if (s.state === "finalized") {
    action = "markPaid";
    allowed = !!s.can.markPaid;
    undo = s.can.unlock && mayEdit("unlock") ? "unlock" : null;
    if (s.unlockBlocked && !s.can.markPaid) problems = [s.unlockBlocked];
  } else {
    action = "finalize";
    allowed = !!s.can.finalize;
    // the server's own reasons (they name the weeks still open on the Weekly page); else the weeks it waits for
    const waiting = s.missingWeeks.length > 0 ? s.missingWeeks : openWeeks(s.weeks);
    problems = s.finalizeBlockers?.length ? s.finalizeBlockers : waiting.length > 0 ? [openWeeksReason(waiting)] : [];
  }
  const viewOnly = allowed && !mayEdit(action);
  const blocked =
    allowed && !viewOnly
      ? ""
      : !s.wholeCompany
        ? WHOLE_COMPANY_ONLY
        : viewOnly
          ? NO_RIGHT[action]
          : problems.length > 0
            ? [...new Set(problems)].join(" ")
            : NO_RIGHT[action];
  return { action, allowed: allowed && !viewOnly, blocked, undo };
}

/** The weeks a refused Finalize named (409 with `missingWeeks`), read from the error customFetch threw. */
export function refusedWeeks(err: unknown): WindowWeek[] {
  const data = (err as { data?: unknown } | null)?.data as { missingWeeks?: unknown } | null | undefined;
  return Array.isArray(data?.missingWeeks) ? (data.missingWeeks as WindowWeek[]) : [];
}

/** "14 workers, 28 weekly rows, total NET ₹2,40,000; 1 on hold." (the Finalize popup) */
export function windowSummary(s: WindowStatus): string {
  const c = s.counts;
  const parts = [
    `${plural(c.inPayroll, "worker")} in the payroll (${plural(c.rows, "weekly row")}), total NET ${inr(s.totals.payableNet + s.totals.paidNet)}`,
  ];
  if (c.held > 0) parts.push(`${c.held} on hold (${inr(s.totals.heldNet)}, not paid by the window)`);
  if (c.newJoiners > 0) parts.push(`${plural(c.newJoiners, "new joiner")} waiting on the Weekly page`);
  return `${parts.join("; ")}.`;
}

/** What Finalize locks and what is left to do. */
export const FINALIZE_WINDOW_TEXT =
  "Finalizing locks the window: its weeks cannot be unlocked on the Weekly page and nobody in it can be held or released until it is unlocked. Mark as Paid then pays everyone in it in one payment batch; the bank file pays each worker the sum of their weeks.";

export const MARK_PAID_WINDOW_TEXT =
  "Confirm that the wages of this window have been paid. Every worker counted below is marked Paid (each of their weeks) with the date you enter, and one numbered payment batch is made for them. No message is sent to the workers.";

// ── the workers ───────────────────────────────────────────────────────────────

/** cshow: which workers the list shows. */
export type WorkerShow = "all" | "to_pay" | "paid" | "held" | "missing";
export const WORKER_SHOWS: readonly { value: WorkerShow; label: string }[] = [
  { value: "all", label: "Every worker" },
  { value: "to_pay", label: "To be paid" },
  { value: "paid", label: "Paid" },
  { value: "held", label: "On hold" },
  { value: "missing", label: "With a week missing" },
];

export function workerShowFromUrl(raw: string | undefined): WorkerShow {
  return WORKER_SHOWS.some((s) => s.value === raw) ? (raw as WorkerShow) : "all";
}

export function matchesShow(w: WindowWorker, show: WorkerShow): boolean {
  if (show === "to_pay") return !w.held && w.payableNet > 0;
  if (show === "paid") return w.paymentStatus === "paid";
  if (show === "held") return w.held;
  if (show === "missing") return w.missingWeeks.length > 0;
  return true;
}

/** The worker's payment in one pill: Paid / Partly paid / On hold / To be paid / Nothing to pay. */
export function workerPayment(w: WindowWorker): { label: string; tone: Tone } {
  if (w.paymentStatus === "paid") return { label: "Paid", tone: "success" };
  if (w.held) return { label: "On hold", tone: "warning" };
  if (w.paymentStatus === "partly_paid") return { label: "Partly paid", tone: "info" };
  if (w.payableNet > 0) return { label: "To be paid", tone: "neutral" };
  return { label: "Nothing to pay", tone: "neutral" };
}

/** "2 of 2 weeks" (the weeks of theirs in the window's payroll) with what is missing. */
export function workerWeeksText(w: WindowWorker): string {
  const inPay = w.weeks.filter((x) => x.status === "in_payroll" || x.status === "paid").length;
  return `${inPay} of ${w.weeks.length} ${w.weeks.length === 1 ? "week" : "weeks"}`;
}

export const WEEK_STATUS_TONE: Record<WindowWeekStatus, Tone> = {
  in_payroll: "info",
  paid: "success",
  held: "warning",
  new_joiner: "warning",
  missed_payroll: "accent",
  released: "accent",
  inactive: "neutral",
  other_category: "neutral",
  missing: "danger",
  not_in_week: "caution",
  covered: "neutral",
  before_join: "neutral",
};

/** A week of a worker in a few words (the breakdown's pill): the server's own words, shorter for the long ones. */
export function weekStatusShort(status: WindowWeekStatus, label: string, otherLabel?: string): string {
  if (status === "new_joiner") return "In New Joiners (Weekly page)";
  if (status === "other_category") return otherLabel ? `Paid as ${otherLabel}` : "Another category";
  if (status === "missing") return "Not generated yet";
  if (status === "not_in_week") return "Left out of the week";
  return label;
}

// ── Hold ──────────────────────────────────────────────────────────────────────

/** Why Hold / Unhold is closed for the window now (null: it is open). */
export function holdProblem(s: WindowStatus | undefined, mayEdit: boolean, unhold = false): string | null {
  if (!s) return "Loading the window";
  if (s.locked) return `${s.label} ${s.periodLabel} is finalized: unlock it first to hold or unhold anyone.`;
  if (!mayEdit) return "Your role may only view holds (Production Payroll -> Hold needs Edit).";
  if (unhold ? !s.can.unhold : !s.can.hold) return "Your login cannot change holds here.";
  return null;
}

/** The answer of Hold / Unhold in plain words. */
export function holdResultText(
  r: {
    hold: boolean;
    employees: number;
    rowsChanged: number;
    keptFrozen: number;
    refused: { name: string; reason: string }[];
  },
  label: string,
): { title: string; lines: string[]; tone: "success" | "warning" | "danger" } {
  const done = r.employees - r.refused.length;
  const title =
    done > 0
      ? `${plural(done, "worker")} ${r.hold ? "held" : "unheld"} from ${label} on`
      : r.hold
        ? "Nobody was held"
        : "Nobody was unheld";
  const lines: string[] = [];
  if (r.rowsChanged > 0) lines.push(`${plural(r.rowsChanged, "weekly row")} changed.`);
  if (r.keptFrozen > 0) lines.push(`${plural(r.keptFrozen, "row")} of finalized weeks stayed as they were.`);
  for (const x of r.refused) lines.push(`${x.name}: ${x.reason}`);
  return { title, lines, tone: r.refused.length === 0 ? "success" : done > 0 ? "warning" : "danger" };
}

// ── exports ───────────────────────────────────────────────────────────────────

/** The window's list as Excel / CSV: one row per worker, the weeks added up. */
export function windowColumns(): TableColumn<WindowWorker>[] {
  return [
    { key: "code", label: "Code", width: 12, value: (w) => w.code },
    { key: "name", label: "Name", width: 26, value: (w) => w.name },
    { key: "department", label: "Department", width: 20, value: (w) => w.department },
    { key: "unit", label: "Unit", width: 14, value: (w) => w.unit },
    { key: "weeks", label: "Weeks", width: 12, value: (w) => workerWeeksText(w) },
    { key: "days", label: "Days", width: 8, type: "number", value: (w) => w.totals.days },
    { key: "shifts", label: "Shifts", width: 8, type: "number", value: (w) => w.totals.shifts },
    { key: "gross", label: "Gross", width: 12, type: "money", value: (w) => w.totals.gross },
    // the salary structure (2026-12-05): what the Per-Day Shift Salary and Others paid, the weeks added up (an older
    // server sends neither: the whole gross is Per-Day Shift Salary)
    {
      key: "shiftSalaryAmount",
      label: "Per-Day Shift Salary",
      width: 14,
      type: "money",
      value: (w) => w.totals.shiftSalaryAmount ?? w.totals.gross,
    },
    { key: "othersAmount", label: "Others", width: 10, type: "money", value: (w) => w.totals.othersAmount ?? 0 },
    { key: "pf", label: "PF", width: 10, type: "money", value: (w) => w.totals.pf },
    { key: "esi", label: "ESI", width: 10, type: "money", value: (w) => w.totals.esi },
    { key: "advance", label: "Advance", width: 10, type: "money", value: (w) => w.totals.advance },
    { key: "others", label: "Other deductions", width: 14, type: "money", value: (w) => w.totals.others },
    { key: "deductions", label: "Total deductions", width: 14, type: "money", value: (w) => w.totals.deductions },
    { key: "net", label: "Net", width: 12, type: "money", value: (w) => w.totals.net },
    { key: "payment", label: "Payment", width: 14, value: (w) => workerPayment(w).label },
    { key: "bank", label: "Bank", width: 22, value: (w) => w.bankIssue ?? "OK" },
  ];
}

// ── History ───────────────────────────────────────────────────────────────────

/** "12 Nov - 25 Nov 2026 · Paid · 40 workers" (History's picker). */
export function historyOptionLabel(p: ConsolidatedHistoryPeriod): string {
  const parts = [p.label || formatPeriod(p), p.stateLabel];
  if (p.rows > 0) parts.push(plural(p.rows, "worker"));
  return parts.join(" · ");
}

/** The old period open on History: the one in the address, else the newest. */
export function pickHistory(
  periods: readonly ConsolidatedHistoryPeriod[],
  raw: string | undefined,
): ConsolidatedHistoryPeriod | null {
  const wanted = periodFromUrl(raw);
  return (wanted && periods.find((p) => sameWindow(p, wanted))) || periods[0] || null;
}
