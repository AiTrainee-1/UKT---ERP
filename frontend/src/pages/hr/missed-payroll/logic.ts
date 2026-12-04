// The Missed Payroll page's rules, as pure functions (tested in logic.test.ts): the state in the address, the stage tabs
// (owner 2026-12-03: Pending -> Generated -> Confirmed -> Finalized -> Paid, on Staff and Production alike; each tab lists
// every record that reached its stage, the ones waiting there first, the ones that moved on after them) and what each
// lists, the staff "moved from" filter and production's Pending views and reasons, which rows can be ticked and which
// actions each stage offers (and why not), the wording after an action, file names, the paid-on date and the attendance
// calendar. Nothing here touches React or the network. The month, paging and selection helpers are the Salary Slip
// page's own (the same page shape). The API keeps its own words: Confirm = clear, Finalize = done.
import { dateTime, inr } from "@/components/payroll/kit/format";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  MissedPayrollDownloadError,
  type MissedBankCheck,
  type MissedBatch,
  type MissedCategory,
  type MissedFileRequest,
  type MissedGenerateResult,
  type MissedKind,
  type MissedMovedFrom,
  type MissedRefusal,
  type MissedRow,
  type MissedStatus,
  type MissedStatusAction,
} from "@/lib/api-client/custom-hooks/missed-payroll";
import { MONTHS_LONG, type Option } from "../salary-slip-center/logic";

export const MISSED_PAYROLL_PATH = "/hr/missed-payroll";
/** The page's permission key (view = list, figures, files; edit = Generate and every status change). */
export const MISSED_PAYROLL_MODULE = "missed_payroll";

// ── Tabs ────────────────────────────────────────────────────────────────────

export const KINDS = ["staff", "production"] as const;
export const isKind = (v: string): v is MissedKind => (KINDS as readonly string[]).includes(v);
export const KIND_LABEL: Record<MissedKind, string> = { staff: "Staff", production: "Production" };
/** "Staff Payroll" / "Production Payroll": the regular payroll of the tab. */
export const MAIN_PAYROLL: Record<MissedKind, string> = { staff: "Staff Payroll", production: "Production Payroll" };

// ── Stages ──────────────────────────────────────────────────────────────────

/** The stage tabs under Staff | Production: a record moves to the next one as each step is done. */
export const STAGES = ["pending", "generated", "confirmed", "finalized", "paid"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (v: string): v is Stage => (STAGES as readonly string[]).includes(v);
export const STAGE_LABEL: Record<Stage, string> = {
  pending: "Pending",
  generated: "Generated",
  confirmed: "Confirmed",
  finalized: "Finalized",
  paid: "Paid",
};

/** An entry's status -> its stage (staff "moved" waits in Pending; production rows with no entry are Pending). */
export function stageOfStatus(status: MissedStatus): Stage {
  switch (status) {
    case "moved":
      return "pending";
    case "cleared":
      return "confirmed";
    case "done":
      return "finalized";
    default:
      return status;
  }
}

export const stageOf = (r: Pick<MissedRow, "entry">): Stage => (r.entry ? stageOfStatus(r.entry.status) : "pending");

/** The words of an entry's status (the stage words; someone only moved here is "Waiting to generate"). */
export const STATUS_LABEL: Record<MissedStatus, string> = {
  moved: "Waiting to generate",
  generated: "Generated",
  cleared: "Confirmed",
  done: "Finalized",
  paid: "Paid",
};
export const statusLabel = (status: MissedStatus): string => STATUS_LABEL[status] ?? status;
/** The statuses an old address may name (`st=`): read as their stage. */
const isStatus = (v: string): v is MissedStatus => v in STATUS_LABEL;

// ── Staff: the page they were moved from ────────────────────────────────────

export const MOVED_FROM = ["hold", "new_joiners", "skipped", "not_included"] as const;
export type FromPill = "all" | MissedMovedFrom;
export const isFromPill = (v: string): v is FromPill => v === "all" || (MOVED_FROM as readonly string[]).includes(v);
export const MOVED_FROM_LABEL: Record<MissedMovedFrom, string> = {
  hold: "Hold",
  new_joiners: "New Joiners",
  skipped: "Skipped",
  not_included: "Not Included",
};

/** The Staff Payroll page someone was moved from, in words ("" for an entry made before moving existed). */
export const movedFromLabel = (r: Pick<MissedRow, "movedFrom" | "movedFromLabel">): string =>
  r.movedFromLabel || (r.movedFrom ? MOVED_FROM_LABEL[r.movedFrom] : "");

/** Where people are moved from: the Staff Payroll's Hold page of the month (Move to Missed Payroll is offered there and on
 *  New Joiners, Skipped and Not Included). */
export const staffPayrollPagePath = (month: number, year: number, view = "hold"): string =>
  `/hr/payroll?view=${view}&month=${month}&year=${year}`;

// ── Production: Pending's views and reasons ─────────────────────────────────

/**
 * What production's Pending tab lists (a dropdown in that tab): Missed = active workers the payroll missed (the four
 * reasons); Inactive = inactive workers, never mixed into Missed; Not cleared = in the month's payroll but not marked
 * Cleared (to check, never generated here).
 */
export const VIEWS = ["missed", "inactive", "not_cleared"] as const;
export type MissedView = (typeof VIEWS)[number];
export const isView = (v: string): v is MissedView => (VIEWS as readonly string[]).includes(v);
export const VIEW_LABEL: Record<MissedView, string> = {
  missed: "Missed",
  inactive: "Inactive",
  not_cleared: "Not cleared",
};

/** The reasons the Missed view lists (its chooser, in this order). */
export const MISSED_CATEGORIES = ["not_generated", "no_salary", "on_hold", "new_joiner"] as const;
export type MissedReason = (typeof MISSED_CATEGORIES)[number];
export type CategoryPill = "all" | MissedReason;
export const isCategoryPill = (v: string): v is CategoryPill =>
  v === "all" || (MISSED_CATEGORIES as readonly string[]).includes(v);

/** The server's own labels (lists.py CATEGORY_LABELS); used when the list has not come yet. */
export const CATEGORY_LABEL: Record<MissedCategory, string> = {
  not_generated: "Not generated",
  no_salary: "Salary not fixed",
  on_hold: "On hold",
  new_joiner: "New joiners",
  not_cleared: "Not cleared",
  inactive: "Inactive",
};

/** The labels the server sent, over the built-in ones. */
export function categoryLabels(list: readonly { value: string; label: string }[] | undefined) {
  const out: Record<MissedCategory, string> = { ...CATEGORY_LABEL };
  for (const c of list ?? []) if (c.value in out && c.label) out[c.value as MissedCategory] = c.label;
  return out;
}

// ── The address ─────────────────────────────────────────────────────────────

export const ALL = "all";

/** The page's state in the address. A value equal to its default is left out, so a fresh page keeps a clean URL.
 *  `st` (a status) is the address before the stage tabs: still read, as its stage. */
export const URL_DEFAULTS: Record<string, string> = {
  month: "",
  year: "",
  tab: "staff",
  stage: "pending",
  view: "missed",
  cat: ALL,
  st: ALL,
  from: ALL,
  q: "",
  dept: ALL,
  unit: ALL,
  page: "1",
  /** "View in <stage>": the employee the list scrolls to and highlights. */
  focus: "",
  /** The Paid tab's payment batch (its id), or "all". */
  batch: ALL,
};

export type MissedFilters = {
  search: string;
  /** A department name, or "all" (by name: each unit has its own department of the same name). */
  department: string;
  /** A unit (branch) id, or "all". */
  unit: string;
};

export const NO_FILTERS: MissedFilters = { search: "", department: ALL, unit: ALL };

export function filtersFromUrl(url: Record<string, string>): MissedFilters {
  return { search: url.q ?? "", department: url.dept || ALL, unit: url.unit || ALL };
}

/** The address keys for a change of filters (page 1 again: a narrower list must not strand the reader). */
export function filtersToUrl(f: Partial<MissedFilters>): Record<string, string> {
  const out: Record<string, string> = { page: "1" };
  if (f.search !== undefined) out.q = f.search;
  if (f.department !== undefined) out.dept = f.department;
  if (f.unit !== undefined) out.unit = f.unit;
  return out;
}

export const filtersActive = (f: MissedFilters): boolean =>
  f.search.trim() !== "" || f.department !== ALL || f.unit !== ALL;

/**
 * The tab, the stage, production's Pending view and reason and (staff) the page moved from, in the address; anything
 * unknown falls back to its default. A stage in the address wins; else an old `st=` status is read as its stage, and an
 * old production `view=processed` as Generated.
 */
export function stateFromUrl(url: Record<string, string>): {
  kind: MissedKind;
  stage: Stage;
  view: MissedView;
  category: CategoryPill;
  from: FromPill;
} {
  const kind: MissedKind = isKind(url.tab ?? "") ? (url.tab as MissedKind) : "staff";
  const st = url.st ?? "";
  let stage: Stage = "pending";
  if (url.stage && url.stage !== "pending" && isStage(url.stage)) stage = url.stage;
  else if (!url.stage || url.stage === "pending") {
    if (isStatus(st)) stage = stageOfStatus(st);
    else if (url.view === "processed") stage = "generated";
  }
  return {
    kind,
    stage,
    view: isView(url.view ?? "") ? (url.view as MissedView) : "missed",
    category: isCategoryPill(url.cat ?? "") ? (url.cat as CategoryPill) : ALL,
    from: isFromPill(url.from ?? "") ? (url.from as FromPill) : ALL,
  };
}

/** The address for a stage tab: the old `st=` is dropped, and the list goes back to page 1. */
export const stageToUrl = (stage: Stage): Record<string, string> => ({
  stage,
  st: ALL,
  page: "1",
  focus: "",
  batch: ALL,
});

/** The Paid tab's batch in the address: its id, or null for every paid one. */
export function batchFromUrl(url: Record<string, string>): number | null {
  const id = Number(url.batch);
  return url.batch && url.batch !== ALL && Number.isInteger(id) && id > 0 ? id : null;
}

/** "View batch" after Mark as Paid: the Paid tab with that batch picked. */
export const batchToUrl = (batchId: number): Record<string, string> => ({
  stage: "paid",
  st: ALL,
  page: "1",
  focus: "",
  batch: String(batchId),
});

// ── Which rows are listed ───────────────────────────────────────────────────

export const isActive = (r: Pick<MissedRow, "status">): boolean => (r.status ?? "").toLowerCase() === "active";

const MISSED_SET: ReadonlySet<string> = new Set(MISSED_CATEGORIES);

/** Production's Pending views (rows with no entry yet). */
export function inView(r: MissedRow, view: MissedView): boolean {
  switch (view) {
    case "missed":
      return isActive(r) && MISSED_SET.has(r.category);
    case "inactive":
      return r.category === "inactive";
    case "not_cleared":
      return r.category === "not_cleared";
  }
}

const sameName = (a: string | null | undefined, b: string): boolean =>
  (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

export function matchesFilters(r: MissedRow, f: MissedFilters): boolean {
  const q = f.search.trim().toLowerCase();
  if (
    q &&
    !r.name.toLowerCase().includes(q) &&
    !(r.code ?? "").toLowerCase().includes(q) &&
    !(r.designation ?? "").toLowerCase().includes(q)
  ) {
    return false;
  }
  if (f.department !== ALL && !sameName(r.department, f.department)) return false;
  if (f.unit !== ALL && String(r.branchId ?? "") !== f.unit) return false;
  return true;
}

/** What narrows a stage's list besides the stage: the filters, staff's moved-from page, production Pending's view and
 *  reason. */
export type StageNarrowing = {
  filters: MissedFilters;
  from?: FromPill;
  view?: MissedView;
  category?: CategoryPill;
};

/** Under the filters and (staff) the moved-from page: what every stage's count is made of. */
const inScope = (r: MissedRow, kind: MissedKind, n: StageNarrowing): boolean =>
  matchesFilters(r, n.filters) && (kind !== "staff" || !n.from || n.from === ALL || r.movedFrom === n.from);

/** Staff rows always have an entry; a production row is in Pending while it has none. */
const listedOnStaff = (r: MissedRow): boolean => r.entry !== null;

/** A stage's place in the workflow (Pending 0 ... Paid 4). */
export const stageRank = (stage: Stage): number => STAGES.indexOf(stage);

/** Still waiting at this stage (its next step is this tab's). */
export const isWaiting = (r: Pick<MissedRow, "entry">, stage: Stage): boolean => stageOf(r) === stage;

/** Already past this stage (listed in its tab, but processed further on). */
export const movedOn = (r: Pick<MissedRow, "entry">, stage: Stage): boolean => stageRank(stageOf(r)) > stageRank(stage);

/**
 * The rows of one stage tab (owner 2026-12-03): every record that REACHED the stage or went beyond it (Pending: everyone,
 * Paid: the paid ones), never one still before it. The rows waiting at the stage first, then the ones that moved on (by
 * how far they went), each group in the server's order. Production's Pending view and reason narrow its Pending tab.
 */
export function stageRows(rows: readonly MissedRow[], kind: MissedKind, stage: Stage, n: StageNarrowing): MissedRow[] {
  const rank = stageRank(stage);
  const listed = rows.filter((r) => {
    if (kind === "staff" && !listedOnStaff(r)) return false;
    if (stageRank(stageOf(r)) < rank || !inScope(r, kind, n)) return false;
    if (kind === "production" && stage === "pending") {
      const view = n.view ?? "missed";
      if (!inView(r, view)) return false;
      if (view === "missed" && n.category && n.category !== ALL && r.category !== n.category) return false;
    }
    return true;
  });
  // a stable sort: waiting first, then the moved-on ones by how far they went
  return listed
    .map((r, i) => ({ r, i, k: stageRank(stageOf(r)) }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.r);
}

/** The page (of PAGE_SIZE rows) a record is on in a list, 1 when it is not in it. */
export function pageOfRow(rows: readonly { id: number }[], id: number, pageSize: number): number {
  const at = rows.findIndex((r) => r.id === id);
  return at < 0 ? 1 : Math.floor(at / pageSize) + 1;
}

/** "Generated · 2 waiting to confirm · 1 moved on · net ₹15,890": the tab's header line. */
export const WAITING_TO: Record<Stage, string> = {
  pending: "waiting to generate",
  generated: "waiting to confirm",
  confirmed: "waiting to finalize",
  finalized: "waiting to be paid",
  paid: "paid",
};

export type StageHeadFacts = { waiting: number; movedOn: number; net: number };

/** The header line's numbers: how many wait at the stage, how many moved on, and the net of the waiting ones (Paid:
 *  every paid one). */
export function stageHeadFacts(rows: readonly MissedRow[], stage: Stage): StageHeadFacts {
  const waiting = rows.filter((r) => isWaiting(r, stage));
  return { waiting: waiting.length, movedOn: rows.length - waiting.length, net: netOf(waiting) };
}

export type StageTotal = { count: number; net: number };

/** Every stage's count and net under the filters and the moved-from page (production Pending: all its views). */
export function stageTotals(
  rows: readonly MissedRow[],
  kind: MissedKind,
  n: StageNarrowing,
): Record<Stage, StageTotal> {
  const out = Object.fromEntries(STAGES.map((s) => [s, { count: 0, net: 0 }])) as Record<Stage, StageTotal>;
  for (const r of rows) {
    if ((kind === "staff" && !listedOnStaff(r)) || !inScope(r, kind, n)) continue;
    const t = out[stageOf(r)];
    t.count += 1;
    t.net += r.entry?.net ?? 0;
  }
  return out;
}

/** The tab's header line: what to do next with the people it lists. */
export function stageNextStep(kind: MissedKind, stage: Stage): string {
  switch (stage) {
    case "pending":
      return kind === "staff"
        ? "Next: Generate their pay with the regular payroll's rules."
        : "Next: Generate the pay of the days no payroll pays yet.";
    case "generated":
      return "Next: check the figures, then Confirm.";
    case "confirmed":
      return "Next: Finalize (writes the payslip).";
    case "finalized":
      return "Next: download the bank file, then Mark as paid.";
    case "paid":
      return kind === "staff" ? "Paid separately from the month's payroll." : "Paid from this page.";
  }
}

/** The net of a list (its header line). */
export const netOf = (rows: readonly MissedRow[]): number => rows.reduce((sum, r) => sum + (r.entry?.net ?? 0), 0);

/** Production's Pending: how many rows each view lists under the filters (Pending lists everyone: entries too). */
export function viewCounts(rows: readonly MissedRow[], f: MissedFilters): Record<MissedView, number> {
  const out: Record<MissedView, number> = { missed: 0, inactive: 0, not_cleared: 0 };
  for (const r of rows) {
    if (!matchesFilters(r, f)) continue;
    for (const v of VIEWS) if (inView(r, v)) out[v] += 1;
  }
  return out;
}

/** Production's Pending, Missed view: how many rows of each reason it lists (under the filters). */
export function categoryCounts(rows: readonly MissedRow[], f: MissedFilters): Record<CategoryPill, number> {
  const out: Record<CategoryPill, number> = { all: 0, not_generated: 0, no_salary: 0, on_hold: 0, new_joiner: 0 };
  for (const r of rows) {
    if (!inView(r, "missed") || !matchesFilters(r, f)) continue;
    out.all += 1;
    out[r.category as MissedReason] += 1;
  }
  return out;
}

/** Staff: how many of a stage tab's rows were moved from each Staff Payroll page, under the filters. */
export function fromCounts(rows: readonly MissedRow[], f: MissedFilters, stage: Stage) {
  const out: Record<FromPill, number> = { all: 0, hold: 0, new_joiners: 0, skipped: 0, not_included: 0 };
  for (const r of rows) {
    // the same rows the tab lists (it reached this stage or went beyond), so the select matches the list below it
    if (!r.entry || stageRank(stageOf(r)) < stageRank(stage) || !matchesFilters(r, f)) continue;
    out.all += 1;
    if (r.movedFrom && r.movedFrom in out) out[r.movedFrom] += 1;
  }
  return out;
}

export function departmentOptions(list: readonly { name: string }[]): Option[] {
  const byName = new Map<string, Option>();
  for (const d of list) {
    const name = (d.name ?? "").trim();
    if (name && !byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), { value: name, label: name });
  }
  return [...byName.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export const unitOptions = (list: readonly { id: number; name: string }[]): Option[] =>
  list.map((u) => ({ value: String(u.id), label: u.name })).sort((a, b) => a.label.localeCompare(b.label));

// ── Actions ─────────────────────────────────────────────────────────────────

export type MissedAction = "generate" | MissedStatusAction;

/** The status an entry must be in for each status change (service.py). */
export const ACTION_FROM: Record<MissedStatusAction, MissedStatus> = {
  clear: "generated",
  unclear: "cleared",
  discard: "generated",
  done: "cleared",
  paid: "done",
};

/** The statuses an entry may be in for a status change: staff Remove also takes someone only moved here. */
export function actionFrom(kind: MissedKind, action: MissedStatusAction): readonly MissedStatus[] {
  if (kind === "staff" && action === "discard") return ["moved", "generated"];
  return [ACTION_FROM[action]];
}

/** Each stage's next steps (the bulk bar of that tab). Paid has none: a paid salary is never processed again. */
export const STAGE_ACTIONS: Record<MissedKind, Record<Stage, MissedAction[]>> = {
  staff: {
    pending: ["generate", "discard"],
    generated: ["generate", "clear", "discard"],
    confirmed: ["done", "unclear"],
    finalized: ["paid"],
    paid: [],
  },
  production: {
    pending: ["generate"],
    generated: ["generate", "clear", "discard"],
    confirmed: ["done", "unclear"],
    finalized: ["paid"],
    paid: [],
  },
};

/** The actions' words (the stage words; the API keeps clear / done). */
export const ACTION_LABEL: Record<MissedAction, string> = {
  generate: "Generate",
  clear: "Confirm",
  unclear: "Undo confirm",
  discard: "Remove",
  done: "Finalize",
  paid: "Mark as paid",
};

/** "Generate again" on Generated; production's Remove drops only the figures. */
export function actionLabel(action: MissedAction, stage?: Stage, kind?: MissedKind): string {
  if (action === "generate" && stage === "generated") return "Generate again";
  if (action === "discard" && kind === "production") return "Remove figures";
  return ACTION_LABEL[action];
}

/** The rows an action can take: Generate the rows the server allows; a status change the entries in its starting status. */
export function eligible(rows: readonly MissedRow[], action: MissedAction, kind: MissedKind): MissedRow[] {
  if (action === "generate") return rows.filter((r) => r.canGenerate && r.entry?.status !== "paid");
  const from = actionFrom(kind, action);
  return rows.filter((r) => r.entry !== null && from.includes(r.entry.status));
}

/** May the row be ticked in its own stage: some next step of that stage can take it. Never a paid one. */
export function canTick(r: MissedRow, kind: MissedKind): boolean {
  if (r.entry?.status === "paid") return false;
  return STAGE_ACTIONS[kind][stageOf(r)].some((a) => eligible([r], a, kind).length > 0);
}

/**
 * Why the row cannot be ticked in this tab (null = it can): paid (never processed again), moved on past the tab's
 * stage (owner 2026-12-03: no duplicate processing from an earlier tab), not at the stage yet, or no next step of the
 * stage can take it.
 */
export function tickBlock(r: MissedRow, kind: MissedKind, stage: Stage): string | null {
  if (r.entry?.status === "paid") return "Paid: a paid salary is never processed again.";
  if (movedOn(r, stage)) return `Already moved on to ${STAGE_LABEL[stageOf(r)]}.`;
  if (stageRank(stageOf(r)) < stageRank(stage)) return `Not at this stage yet: still in ${STAGE_LABEL[stageOf(r)]}.`;
  if (!canTick(r, kind)) return r.cannotGenerate || "Nothing can be done with this record at this stage.";
  return null;
}

/** Selectable in this tab: waiting at its stage, and some next step can take it. */
export const tickable = (r: MissedRow, kind: MissedKind, stage: Stage): boolean => tickBlock(r, kind, stage) === null;

/** The stage's actions with the rows each can take (the bulk bar's counts). */
export function actionSplit(
  rows: readonly MissedRow[],
  kind: MissedKind,
  actions: readonly MissedAction[] = ["generate", "clear", "unclear", "discard", "done", "paid"],
): Partial<Record<MissedAction, MissedRow[]>> {
  return Object.fromEntries(actions.map((a) => [a, eligible(rows, a, kind)]));
}

// ── Exports (owner 2026-12-03) ──────────────────────────────────────────────

/** What a stage tab's export is made of: ONLY the rows at its stage (not the ones that moved on), the ticked ones among
 *  them when some are ticked. */
export function stageExportRows(rows: readonly MissedRow[], ticked: readonly MissedRow[], stage: Stage): MissedRow[] {
  return (ticked.length > 0 ? ticked : rows).filter((r) => isWaiting(r, stage));
}

/** Why a stage tab's export menu is off (null = on): Pending has no figures; nobody at the stage has any. */
export function exportBlock(stage: Stage, rows: readonly MissedRow[]): string | null {
  if (stage === "pending") return "Nothing worked out yet: generate first.";
  if (withFigures(rows).length === 0) return `Nobody is ${STAGE_LABEL[stage].toLowerCase()} yet.`;
  return null;
}

/** The Paid tab's rows of one batch (null = every paid one). */
export const inBatch = (rows: readonly MissedRow[], batchId: number | null): MissedRow[] =>
  batchId === null ? [...rows] : rows.filter((r) => r.entry?.batchId === batchId);

/** "MPB-S-2026-08-001 · 3 Dec 2026, 15:40 · 2 people · ₹15,890": a batch in the picker. */
export const batchLabel = (b: MissedBatch): string =>
  `${b.code} · ${dateTime(b.createdAt)} · ${b.employeeCount} ${b.employeeCount === 1 ? "person" : "people"} · ${inr(b.totalNet)}`;

/** The rows with figures (what the files are made of): someone only moved here has none yet. */
export const withFigures = (rows: readonly MissedRow[]): MissedRow[] =>
  rows.filter((r) => r.entry !== null && r.entry.status !== "moved");

export type Rights = {
  /** The page's edit right (the server's canEdit and the role's). */
  canEdit: boolean;
  /** A login for all units. */
  wholeCompany: boolean;
  /** May mark payroll Cleared (approval payroll_mark_cleared). */
  mayClear: boolean;
  /** May finalize payroll (approval payroll_finalize). */
  mayDone: boolean;
  /** May mark payroll paid (approval payroll_mark_paid). */
  mayPay: boolean;
};

export const WHOLE_COMPANY_ONLY =
  "Finalize and Mark as paid are for the whole company: only a login for all units can do them.";

/** Why this login may not run an action at all (null = it may). */
export function rightsBlock(action: MissedAction, rights: Rights): string | null {
  if (!rights.canEdit) return "Needs edit rights on Missed Payroll.";
  if ((action === "done" || action === "paid") && !rights.wholeCompany) return WHOLE_COMPANY_ONLY;
  if (action === "clear" && !rights.mayClear) return "Your account may not confirm payroll (Mark as Cleared).";
  if (action === "done" && !rights.mayDone) return "Your account may not finalize payroll.";
  if (action === "paid" && !rights.mayPay) return "Your account may not mark payroll paid.";
  return null;
}

const NONE_OF: Record<MissedStatusAction, string> = {
  clear: "Only generated entries can be confirmed: none of the selected is generated.",
  unclear: "Only confirmed entries can go back to generated: none of the selected is confirmed.",
  discard: "Only people waiting to generate or generated can be removed: none of the selected is.",
  done: "Only confirmed entries can be finalized: none of the selected is confirmed.",
  paid: "Only finalized entries can be marked paid: none of the selected is finalized.",
};

/** Why none of the ticked rows can take the action (null = some can). */
export function selectionBlock(action: MissedAction, rows: readonly MissedRow[], kind: MissedKind): string | null {
  if (eligible(rows, action, kind).length > 0) return null;
  if (action === "generate") {
    const why = rows.find((r) => r.cannotGenerate)?.cannotGenerate;
    return why ? `None of the selected can be generated. ${why}` : "None of the selected can be generated.";
  }
  if (action === "discard" && kind === "production") {
    return "Only generated (not confirmed) figures can be removed: none of the selected is generated.";
  }
  return NONE_OF[action];
}

/** Why an action's button is off (rights first, then the selection), or null. */
export const actionBlock = (
  action: MissedAction,
  rows: readonly MissedRow[],
  rights: Rights,
  kind: MissedKind,
): string | null => rightsBlock(action, rights) ?? selectionBlock(action, rows, kind);

// ── Wording ─────────────────────────────────────────────────────────────────

export const employeeCount = (n: number): string => `${n} employee${n === 1 ? "" : "s"}`;

export type Wording = { title: string; description?: string; variant?: "default" | "destructive" };

export const EMPTY_GENERATE: MissedGenerateResult = { generated: [], skipped: [] };

export function mergeGenerate(a: MissedGenerateResult, b: MissedGenerateResult): MissedGenerateResult {
  return { generated: [...a.generated, ...b.generated], skipped: [...a.skipped, ...b.skipped] };
}

/** The toast after a Generate run (all batches): "27 moved to Generated". */
export function generateWording(
  result: MissedGenerateResult,
  requested: number,
  period: string,
  failed: string | null,
): Wording {
  const made = result.generated.length;
  const skipped = result.skipped.length;
  const notRun = Math.max(0, requested - made - skipped);
  const parts: string[] = [];
  if (skipped > 0) parts.push(`${skipped} could not be worked out (see the list on the page)`);
  if (failed) parts.push(`${notRun} not done: ${failed}`);
  if (made === 0) {
    return {
      title: failed ? "Nothing was generated" : `Nothing generated for ${period}`,
      description: parts.join(". ") || undefined,
      variant: "destructive",
    };
  }
  return {
    title: `${made} moved to Generated`,
    description: parts.length > 0 ? parts.join(". ") : `${period}: check the figures, then Confirm them.`,
    variant: failed ? "destructive" : "default",
  };
}

/** Where each step sends a record (the toast's title after it). */
const MOVED_TO: Record<MissedKind, Record<MissedStatusAction, string>> = {
  staff: {
    clear: "moved to Confirmed",
    unclear: "moved back to Generated",
    discard: "removed from Missed Payroll (back on their Staff Payroll page)",
    done: "moved to Finalized",
    paid: "moved to Paid",
  },
  production: {
    clear: "moved to Confirmed",
    unclear: "moved back to Generated",
    discard: "moved back to Pending (figures removed)",
    done: "moved to Finalized",
    paid: "moved to Paid",
  },
};

const NOTHING: Record<MissedStatusAction, string> = {
  clear: "Nothing confirmed",
  unclear: "Nothing put back to Generated",
  discard: "Nothing removed",
  done: "Nothing finalized",
  paid: "Nothing marked paid",
};

/** The toast after a status change (all batches): "2 moved to Confirmed", how many were refused, whether it stopped. */
export function statusWording(
  action: MissedStatusAction,
  changed: number,
  refused: number,
  period: string,
  failed: string | null,
  notified = 0,
  kind: MissedKind = "staff",
): Wording {
  const parts: string[] = [];
  if (refused > 0) parts.push(`${refused} not changed (see the list on the page)`);
  if (failed) parts.push(`Stopped: ${failed}`);
  if (action === "paid" && notified > 0) {
    parts.push(`${notified} salary-paid notification${notified === 1 ? "" : "s"} on the way`);
  }
  if (action === "done" && changed > 0 && kind === "staff") parts.push(`Paid separately from the ${period} payroll`);
  if (changed === 0) {
    return { title: NOTHING[action], description: parts.join(". ") || undefined, variant: "destructive" };
  }
  return {
    title: `${changed} ${MOVED_TO[kind][action]}`,
    description: parts.join(". ") || undefined,
    variant: failed ? "destructive" : "default",
  };
}

/** A report shown on the page after an action, until closed: who was not changed and why. */
export type ResultReport = {
  title: string;
  items: MissedRefusal[];
  /** The batch the server refused outright (a payroll run in progress ...). */
  failed: string | null;
  notRun: number;
};

/** "3 employees could not be worked out" / "2 employees not confirmed". */
export function reportTitle(action: MissedAction, count: number): string {
  const what: Record<MissedAction, string> = {
    generate: "could not be worked out",
    clear: "not confirmed",
    unclear: "not put back to Generated",
    discard: "not removed",
    done: "not finalized",
    paid: "not marked paid",
  };
  return `${employeeCount(count)} ${what[action]}`;
}

// ── Files ───────────────────────────────────────────────────────────────────

/** The file name used when the server's own name (Content-Disposition) cannot be read. */
export function fallbackFileName(request: MissedFileRequest, kind: MissedKind, month: number, year: number): string {
  const stem = `Missed-Payroll-${KIND_LABEL[kind]}-${MONTHS_LONG[month - 1] ?? month}-${year}`;
  if (request.kind === "report") return `${stem}.xlsx`;
  if (request.kind === "statement") return `${stem}-Salary-Statement.${request.fmt}`;
  return `${stem}-Bank-File.xlsx`;
}

/** What the progress panel says while a file is being made. */
export function fileLabel(request: MissedFileRequest, count: number): string {
  if (request.kind === "report") return `Making the payroll report (Excel, ${employeeCount(count)})`;
  if (request.kind === "statement") {
    return `Making the salary statement (${request.fmt === "pdf" ? "PDF" : "Excel"}, ${employeeCount(count)})`;
  }
  return `Making the bank file (${employeeCount(count)})`;
}

/** The bank check grouped by reason: "Not finalized yet ... (2)", "No IFSC code (1)". */
export function leftOutByReason(check: MissedBankCheck): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of check.leftOut) counts.set(row.reason, (counts.get(row.reason) ?? 0) + 1);
  return [...counts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
}

// ── The paid-on day ─────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");

/** Today as YYYY-MM-DD in the viewer's zone (the factory's, IST, for every HR login). */
export const todayIso = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

/** Why the paid-on day cannot be sent (null = it can): a real day, not after today. */
export function paidOnProblem(value: string, today: string): string | null {
  if (!value) return "Pick the day it was paid.";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return "Pick the day it was paid.";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) {
    return "Pick the day it was paid.";
  }
  if (value > today) return "The day it was paid cannot be in the future.";
  return null;
}

// ── Links ───────────────────────────────────────────────────────────────────

/** Where the employee's salary is set: their profile's edit page. */
export const profileEditPath = (id: number): string => `/hr/employees/${id}/edit`;

const CYCLES = new Set(["weekly", "biweekly", "monthly"]);

/**
 * Where a Not cleared row is checked: the payroll's own details page when the list names it (staff), else the worker's
 * Production Payroll cycle page (a production row may have several payslips). Null when there is nowhere to send them.
 */
export function payrollLink(row: Pick<MissedRow, "payroll" | "payCycle">, kind: MissedKind): string | null {
  if (row.payroll?.id) {
    return kind === "production"
      ? `/hr/production-payroll/details/${row.payroll.id}`
      : `/hr/payroll/details/${row.payroll.id}`;
  }
  if (kind === "production") {
    const cycle = (row.payCycle ?? "").toLowerCase();
    return CYCLES.has(cycle) ? `/hr/production-payroll/${cycle}` : null;
  }
  return null;
}

// ── Empty lists ─────────────────────────────────────────────────────────────

export type EmptyInfo = { title: string; hint: string; action: "clear" | "previous" | "staff-payroll" | null };

const NEXT_HINT: Record<Exclude<Stage, "pending">, (period: string) => { title: string; hint: string }> = {
  generated: (period) => ({
    title: `Nothing generated for ${period} yet.`,
    hint: "Generate people in Pending: they move here, ready to be checked and confirmed.",
  }),
  confirmed: (period) => ({
    title: `Nothing confirmed for ${period} yet.`,
    hint: "Confirm the figures in Generated: they move here, ready to be finalized.",
  }),
  finalized: (period) => ({
    title: `Nothing finalized for ${period} yet.`,
    hint: "Finalize confirmed salaries in Confirmed: they move here, ready for the bank file and Mark as paid.",
  }),
  paid: (period) => ({
    title: `Nobody paid yet for ${period}.`,
    hint: "Mark finalized salaries as paid in Finalized: they move here.",
  }),
};

/**
 * Why a stage tab is empty, and the way out: the filters hide them (Clear filters); staff with nobody moved at all (the way
 * to the Staff Payroll pages); production with nobody missed at all (the previous month); else the step that fills it.
 */
export function stageEmptyInfo(
  kind: MissedKind,
  stage: Stage,
  filtered: boolean,
  total: number,
  period: string,
  view: MissedView = "missed",
): EmptyInfo {
  if (filtered) {
    return {
      title: "Nobody matches these filters",
      hint: "Clear the filters, or try another name, code or page.",
      action: "clear",
    };
  }
  if (total === 0) {
    return kind === "staff"
      ? {
          title: `Nobody was moved here for ${period}.`,
          hint: "Move people from Staff Payroll → Hold / New Joiners / Skipped / Not Included once the month is finalized.",
          action: "staff-payroll",
        }
      : {
          title: `Nobody was missed in ${period}`,
          hint: `The ${MAIN_PAYROLL[kind]} paid everyone it should for ${period}, as far as this list can see.`,
          action: "previous",
        };
  }
  if (stage === "pending") {
    if (kind === "staff") {
      return {
        title: `Nobody is waiting to generate for ${period}.`,
        hint: "Everyone moved here has been generated: see Generated. Move more people from the Staff Payroll pages.",
        action: "staff-payroll",
      };
    }
    const byView: Record<MissedView, { title: string; hint: string }> = {
      missed: {
        title: `No active worker is waiting in ${period}`,
        hint: "Look at Inactive and Not cleared, or the next stages.",
      },
      inactive: {
        title: `No inactive worker to pay for ${period}`,
        hint: "Inactive workers appear here when they worked in the month or have a payroll of it.",
      },
      not_cleared: { title: "Nothing to check", hint: `Everyone in the ${period} payroll is marked Cleared.` },
    };
    return { ...byView[view], action: null };
  }
  return { ...NEXT_HINT[stage](period), action: null };
}

// ── Errors ──────────────────────────────────────────────────────────────────

/** The server's own sentence (`{"error": "..."}`) when there is one, else a plain fallback. */
export function errorText(e: unknown): string {
  if (e instanceof MissedPayrollDownloadError) return e.message;
  if (e instanceof ApiError) {
    const data = e.data as { error?: unknown; message?: unknown } | null;
    if (data && typeof data.error === "string" && data.error) return data.error;
    if (data && typeof data.message === "string" && data.message) return data.message;
  }
  if (e instanceof Error && e.message) {
    const m = /^HTTP \d+ [^:]*: (.+)$/s.exec(e.message);
    return m ? m[1] : e.message;
  }
  return "Could not reach the server. Check the connection and try again.";
}

// ── The attendance calendar ─────────────────────────────────────────────────

const isoWeekday = (iso: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return 0;
  // Monday = 0 ... Sunday = 6; UTC so the day never shifts with the viewer's zone
  return (new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay() + 6) % 7;
};

/** The month's days as Monday-first weeks, with empty cells before the first day and after the last. */
export function monthWeeks<T extends { date: string }>(days: readonly T[]): (T | null)[][] {
  if (days.length === 0) return [];
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const cells: (T | null)[] = Array.from({ length: isoWeekday(sorted[0].date) }, () => null);
  cells.push(...sorted);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (T | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

/** "18" from "2026-11-18". */
export const dayOfMonth = (iso: string): string => String(Number(iso.slice(8, 10)) || "");

/** What the attendance sheet says about pressing Generate again after an approved change, by the entry's status. */
export function regenerateNote(status: MissedStatus | null, kind: MissedKind = "staff"): string {
  switch (status) {
    case "generated":
      return "Once the change is approved, press Generate again for this employee: the figures are worked out from the attendance as it then stands.";
    case "cleared":
      return "The figures are Confirmed: to take an approved change in, press Undo confirm first, then Generate again.";
    case "done":
    case "paid":
      return kind === "staff"
        ? `The figures are ${STATUS_LABEL[status]} and paid separately: an attendance change no longer changes them here.`
        : `The figures are ${STATUS_LABEL[status]} and in the month's payroll: an attendance change no longer changes them here.`;
    default:
      return "Generate works the pay out from the attendance as it stands then: send any change first and wait for the approval.";
  }
}
