// Production Payroll, WEEKLY SOURCE OF TRUTH (owner 2026-12-04). Backend: api/production_consolidation.py,
// production_consolidation_views.py, production_period_workflow.py (the Weekly page), backend.md §4.38.
//
//   Weekly page     the ONLY place payroll is generated: every week, for EVERY active production worker whatever their
//                   category (Weekly / BiWeekly / Monthly, or none = "unassigned"). Each weekly row is stamped with the
//                   worker's category (payCategory; a draft generated again is re-stamped, a finalized week keeps it).
//                   Generate -> Payroll Done (Finalize: locks the week for every category) -> Mark as Paid (pays the rows
//                   stamped Weekly only). A week cannot be finalized while This Period holds an unassigned worker (assign
//                   them and generate again, or Hold them). No Confirm step any more (period-confirm answers 410).
//   BiWeekly page   NO generation (Generate answers 409, code "consolidated"). A WINDOW = 2 consecutive weekly periods
//   Monthly page    (Monthly: 4; 13 a year) counted from the category's first week (Settings). It consolidates the weekly
//                   rows stamped with the category: per worker each week's figures and their sums. Finalize only once
//                   EVERY week of the window is finalized on the Weekly page (409 names the weeks); Mark as Paid makes ONE
//                   payment batch of the weekly rows (the bank file pays each worker the sum of their weekly nets); Unlock
//                   of a finalized, unpaid window. Held workers are never paid by a window.
//   history         old per-cycle BiWeekly / Monthly periods (before 4 Dec 2026) stay readable on the old period endpoints
//                   (useProductionPeriodPagesStatus with their own dates; `history: true`); their batches too.
//
// The window's batches use the production batch hooks (useProductionBatches(cycle, {period: window}), useProductionBatch,
// downloadProductionBatchFile ...): a window IS the category's pay period.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { downloadBlob } from "@/lib/exportUtils";
import { filenameFromDisposition } from "@/lib/report-download";
import { customFetch, getApiOrigin } from "../custom-fetch";
import type { ProductionSplitNow } from "./payroll";
import type { SalaryStatement, StatementRow } from "./payroll-insights";
import type { CyclePeriod, PayCycle } from "./production-cycles";
import type { ProductionPaymentBatch, ProductionPeriodPagesStatus } from "./production-payroll-pages";

const ROOT = "/api/payroll/production/consolidated";

/** The two categories paid per window. */
export type ConsolidatedCycle = "biweekly" | "monthly";
export const CONSOLIDATED_CYCLES: readonly ConsolidatedCycle[] = ["biweekly", "monthly"];
export const isConsolidatedCycle = (value: unknown): value is ConsolidatedCycle =>
  value === "biweekly" || value === "monthly";

/** A worker's pay category: their cycle, or "unassigned" (generated weekly, never paid or exported until assigned). */
export type PayCategory = PayCycle | "unassigned";
export const PAY_CATEGORIES: readonly PayCategory[] = ["weekly", "biweekly", "monthly", "unassigned"];

// ── The Weekly page: the week's status (GET /api/payroll/production/period-workflow?cycle=weekly) ──────────────────

/** This Period of a week split by pay category: only "weekly" is paid by the Weekly page's Mark as Paid. */
export type WeekCategoryCounts = {
  label: string;
  /** Rows of the week stamped with the category (any list). */
  generated: number;
  /** Of them in This Period (not held, not waiting in New Joiners, not a Missed Payroll row). */
  inPayroll: number;
  net: number;
  paid: number;
  /** The page that pays them: "weekly" / "biweekly" / "monthly"; null for unassigned (nobody). */
  paidOn: PayCycle | null;
};

/** A worker whose row is stamped with another category than theirs now (moved after it was generated). */
export type WeekStampChange = {
  employeeId: number;
  employeeCode: string;
  name: string;
  payrollId: number;
  stamped: PayCategory;
  stampedLabel: string;
  current: PayCategory;
  currentLabel: string;
};

/**
 * The Weekly page's week status: ProductionPeriodPagesStatus without the retired Confirm keys (confirmed, confirmedAt,
 * confirmedBy, confirmSnapshot, confirmBlockers, can.confirm, can.unconfirm are gone since 2026-12-04), plus the split
 * by category. state is "not_generated" | "generated" | "finalized" | "paid" ("paid" = the Weekly workers were paid).
 */
export type ProductionWeekStatus = Omit<
  ProductionPeriodPagesStatus,
  "confirmed" | "confirmedAt" | "confirmedBy" | "confirmSnapshot" | "confirmBlockers" | "can" | "snapshot"
> & {
  snapshot: {
    inPayroll: number;
    notCleared: number;
    mainNet: number;
    onHold?: number;
    newJoiners?: number;
    addedToPayroll?: number;
    categories?: Partial<Record<PayCategory, { inPayroll: number; net: number }>>;
    /** A period counted as finalized because every payroll was Cleared before the period workflow existed. */
    backfill?: boolean;
  } | null;
  /** BiWeekly / Monthly old per-cycle periods only (served as history); false on the Weekly page. */
  history: boolean;
  /** The period is a BiWeekly / Monthly window finalized on its consolidated page (use the consolidated hooks). */
  consolidatedClose: boolean;
  /** Weekly page only: This Period per category. */
  categories?: Record<PayCategory, WeekCategoryCounts>;
  /** Weekly page only: rows stamped with another category than the worker's now (generate again to re-stamp a draft). */
  stampChanges?: WeekStampChange[];
  /** Weekly page only: Payroll Done is blocked by a worker with no category in This Period. */
  unassignedBlocked?: boolean;
  can: {
    finalize: boolean;
    markPaid: boolean;
    addToPayroll: boolean;
    hold: boolean;
    unhold: boolean;
    adjust: boolean;
    markCleared: boolean;
    generate: boolean;
    unlock: boolean;
    moveToMissed: boolean;
    batches: boolean;
  };
};

const periodQs = (cycle: PayCycle, period: CyclePeriod) =>
  `cycle=${cycle}&periodStart=${period.periodStart}&periodEnd=${period.periodEnd}`;

export const getProductionWeekStatusQueryKey = (period: CyclePeriod | null) =>
  ["/api/payroll/production/period-workflow", "weekly", period] as const;

/** The Weekly page's week (the same endpoint the old period hooks call, typed for the weekly source of truth). */
export const useProductionWeekStatus = (period: CyclePeriod | null) =>
  useQuery<ProductionWeekStatus>({
    queryKey: getProductionWeekStatusQueryKey(period),
    queryFn: () =>
      customFetch<ProductionWeekStatus>(`/api/payroll/production/period-workflow?${periodQs("weekly", period!)}`),
    enabled: !!period,
    retry: false,
  });

/**
 * An OLD per-cycle BiWeekly / Monthly period (history, before 2026-12-04): the same period-workflow endpoint, answered with
 * `history: true` (can.finalize / generate / hold are false; an old finalized, unpaid period can still be marked paid).
 * The same query key as useProductionPeriodPagesStatus / useProductionWeekStatus for that cycle and period.
 */
export const useProductionHistoryStatus = (cycle: ConsolidatedCycle, period: CyclePeriod | null) =>
  useQuery<ProductionWeekStatus>({
    queryKey: ["/api/payroll/production/period-workflow", cycle, period] as const,
    queryFn: () =>
      customFetch<ProductionWeekStatus>(`/api/payroll/production/period-workflow?${periodQs(cycle, period!)}`),
    enabled: !!period,
    retry: false,
  });

/** One old per-cycle period of the category (GET consolidated/history). */
export type ConsolidatedHistoryPeriod = CyclePeriod & {
  label: string;
  days: number;
  /** "generated" = an old draft (replaced when its weeks are generated), "finalized", "paid". */
  state: "not_generated" | "generated" | "finalized" | "paid";
  stateLabel: string;
  /** In the caller's scope, active workers. */
  rows: number;
  net: number;
  paidRows: number;
  finalizedAt: string | null;
  paidOn: string | null;
  batches: number;
};

export type ConsolidatedHistory = { cycle: ConsolidatedCycle; label: string; periods: ConsolidatedHistoryPeriod[] };

export const getConsolidatedHistoryQueryKey = (cycle: ConsolidatedCycle) => [`${ROOT}/history`, cycle] as const;

/** The category's old per-cycle periods, newest first (read-only history on the BiWeekly / Monthly page). */
export const useConsolidatedHistory = (cycle: ConsolidatedCycle, enabled = true) =>
  useQuery<ConsolidatedHistory>({
    queryKey: getConsolidatedHistoryQueryKey(cycle),
    queryFn: () => customFetch<ConsolidatedHistory>(`${ROOT}/history?cycle=${cycle}`),
    enabled,
  });

// ── Windows ──────────────────────────────────────────────────────────────────

/** A weekly period as the Weekly page has it. */
export type WindowWeek = CyclePeriod & {
  label: string;
  state: "not_generated" | "generated" | "finalized" | "paid";
  stateLabel: string;
  /** Finalized on the Weekly page (a window can be finalized only when every week is). */
  finalized: boolean;
  /** The Weekly page's own Mark as Paid (of its Weekly workers) is done. */
  weeklyPaid: boolean;
  /** Weekly rows of the week (every category). */
  rows: number;
  ended: boolean | null;
};

/** open = a week is not finalized yet; ready = every week finalized; finalized; paid. */
export type WindowState = "open" | "ready" | "finalized" | "paid";

export type ConsolidatedWindowItem = CyclePeriod & {
  label: string;
  days: number;
  weeks: WindowWeek[];
  weeksFinalized: number;
  state: WindowState;
  stateLabel: string;
  ended: boolean;
  /** The window due next (after the last finalized one). */
  isNext: boolean;
  /** Weekly rows stamped with the category inside it (the caller's scope). */
  rows: number;
  paid: boolean;
};

export type ConsolidatedWindows = {
  cycle: ConsolidatedCycle;
  label: string;
  windowWeeks: number;
  next: CyclePeriod;
  /** Newest first. */
  windows: ConsolidatedWindowItem[];
};

export type ConsolidatedWindowsParams = { back?: number; around?: string; from?: string; to?: string };

export const getConsolidatedWindowsQueryKey = (cycle: ConsolidatedCycle, params?: ConsolidatedWindowsParams) =>
  [`${ROOT}/windows`, cycle, params ?? null] as const;

export const useConsolidatedWindows = (cycle: ConsolidatedCycle, params?: ConsolidatedWindowsParams) =>
  useQuery<ConsolidatedWindows>({
    queryKey: getConsolidatedWindowsQueryKey(cycle, params),
    queryFn: () => {
      const q = new URLSearchParams({ cycle });
      for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined && v !== null) q.set(k, String(v));
      return customFetch<ConsolidatedWindows>(`${ROOT}/windows?${q.toString()}`);
    },
  });

/** The sums of a worker's (or the window's) weeks in the payroll. */
export type WindowTotals = {
  weeks: number;
  days: number;
  shifts: number;
  gross: number;
  /** (2026-12-05) What the Per-Day Shift Salary and Others paid, the weeks added up (absent from an older server). */
  shiftSalaryAmount?: number;
  othersAmount?: number;
  bonus: number;
  pf: number;
  esi: number;
  tds: number;
  advance: number;
  /** The late deduction (rupees). */
  late: number;
  lateDays: number;
  /** Late deduction + any deduction HR added (Total deduction - PF - ESI - TDS - Advance). */
  others: number;
  deductions: number;
  net: number;
};

export type WindowCounts = {
  workers: number;
  /** Workers with weeks in the window's payroll. */
  inPayroll: number;
  held: number;
  /** Waiting in New Joiners on the Weekly page for a week of the window. */
  newJoiners: number;
  missedPayroll: number;
  /** Every week of theirs paid. */
  paid: number;
  /** Something of theirs still to pay. */
  notPaid: number;
  /** A week of the window not generated / not in a finalized week for them. */
  withMissingWeeks: number;
  /** Weekly rows of the window (every list). */
  rows: number;
};

export type WindowStatus = CyclePeriod & {
  cycle: ConsolidatedCycle;
  label: string;
  periodLabel: string;
  days: number;
  windowWeeks: number;
  weeks: WindowWeek[];
  weeksFinalized: number;
  /** The weeks not finalized on the Weekly page yet (Finalize is refused until there are none). */
  missingWeeks: WindowWeek[];
  state: WindowState;
  stateLabel: string;
  locked: boolean;
  ended: boolean;
  /** One of the category's windows under the current first week (false only for a finalized window after a change). */
  isWindow: boolean;
  finalizedAt: string | null;
  finalizedBy: string | null;
  paidAt: string | null;
  paidBy: string | null;
  paidOn: string | null;
  snapshot: {
    consolidated: true;
    weeks: CyclePeriod[];
    inPayroll: number;
    rows: number;
    mainNet: number;
    onHold: number;
    newJoiners: number;
  } | null;
  /** In the caller's scope. */
  counts: WindowCounts;
  totals: WindowTotals & { payableNet: number; paidNet: number; heldNet: number };
  finalizeBlockers: string[];
  unlockBlocked: string | null;
  wholeCompany: boolean;
  /** The window's payment batches (normally one), newest first. */
  batches: ProductionPaymentBatch[];
  can: {
    finalize: boolean;
    unlock: boolean;
    markPaid: boolean;
    hold: boolean;
    unhold: boolean;
    batches: boolean;
    exports: boolean;
    /** Always false: payroll is generated on the Weekly page. */
    generate: false;
  };
  /** Mark as Paid only. */
  rowsPaid?: number;
  batch?: ProductionPaymentBatch | null;
};

export const getConsolidatedWindowQueryKey = (cycle: ConsolidatedCycle, window: CyclePeriod | null) =>
  [`${ROOT}/window`, cycle, window] as const;

export const useConsolidatedWindow = (cycle: ConsolidatedCycle, window: CyclePeriod | null) =>
  useQuery<WindowStatus>({
    queryKey: getConsolidatedWindowQueryKey(cycle, window),
    queryFn: () => customFetch<WindowStatus>(`${ROOT}/window?${periodQs(cycle, window!)}`),
    enabled: !!window,
    retry: false,
  });

/** Where one week of the window stands for one worker. */
export type WindowWeekStatus =
  | "in_payroll"
  | "paid"
  | "held"
  | "new_joiner"
  | "missed_payroll"
  | "released"
  | "inactive"
  /** The worker's row of that week is stamped with another category (moved mid-window): that page pays it. */
  | "other_category"
  /** Not generated for the worker yet (the week is open on the Weekly page). */
  | "missing"
  /** The week is finalized without them (its Skipped list on the Weekly page; Missed Payroll pays it). */
  | "not_in_week"
  /** Every day of the week was already paid for them (an old per-cycle payroll, before the switch-over). */
  | "covered"
  | "before_join";

export type WindowWorkerWeek = CyclePeriod & {
  label: string;
  weekState: WindowWeek["state"];
  weekFinalized: boolean;
  status: WindowWeekStatus;
  statusLabel: string;
  /** The week's row (absent when there is none). */
  payrollId?: number;
  days?: number;
  shifts?: number;
  gross?: number;
  bonus?: number;
  eSalary?: number;
  pf?: number;
  esi?: number;
  tds?: number;
  advance?: number;
  late?: number;
  lateDays?: number;
  others?: number;
  deductions?: number;
  net?: number;
  rate?: number;
  /** (2026-12-05) The week's Per-Day Shift Salary and Others (rates) and what each paid; absent from an older server. */
  shiftSalaryRate?: number | null;
  othersRate?: number | null;
  shiftSalaryAmount?: number;
  othersAmount?: number;
  paymentStatus?: string;
  paidAt?: string | null;
  onHold?: boolean;
  newJoinerParked?: boolean;
  cleared?: boolean;
  /** The row pays part of the week, or catch-up days before it. */
  partial?: boolean;
  /** "other_category" only. */
  otherCategory?: PayCategory;
  otherCategoryLabel?: string;
};

export type WindowWorker = {
  employeeId: number;
  code: string;
  name: string;
  department: string;
  designation: string;
  unit: string;
  status: string;
  /** Their category now (may differ from the window's after a move). */
  category: PayCycle | null;
  salaryPerShift: number | null;
  /** (2026-12-05) The profile's Per-Day Shift Salary + Others now (null without a rate; absent from an older server). */
  productionSplit?: ProductionSplitNow | null;
  bankIssue: string | null;
  weeks: WindowWorkerWeek[];
  /** The sums of their weeks in the window's payroll (in payroll + paid). */
  totals: WindowTotals;
  /** What the window's Mark as Paid would pay them now / already paid them. */
  payableNet: number;
  paidNet: number;
  heldNet: number;
  waitingNet: number;
  /** Held: a held row, or their hold (until Unhold) covers the window. Never paid by the window. */
  held: boolean;
  heldByStanding: boolean;
  missingWeeks: (CyclePeriod & { label: string; status: "missing" | "not_in_week" })[];
  paymentStatus: "paid" | "partly_paid" | "not_paid";
  inPayroll: boolean;
  statuses: WindowWeekStatus[];
};

export type WindowRows = CyclePeriod & {
  cycle: ConsolidatedCycle;
  label: string;
  periodLabel: string;
  weeks: (CyclePeriod & { label: string })[];
  counts: WindowCounts;
  totals: WindowTotals & { payableNet: number; paidNet: number; heldNet: number };
  /** Department, then code order. */
  workers: WindowWorker[];
};

export const getConsolidatedRowsQueryKey = (cycle: ConsolidatedCycle, window: CyclePeriod | null) =>
  [`${ROOT}/rows`, cycle, window] as const;

export const useConsolidatedRows = (cycle: ConsolidatedCycle, window: CyclePeriod | null) =>
  useQuery<WindowRows>({
    queryKey: getConsolidatedRowsQueryKey(cycle, window),
    queryFn: () => customFetch<WindowRows>(`${ROOT}/rows?${periodQs(cycle, window!)}`),
    enabled: !!window,
  });

// ── Settings: the first week and the schedule ───────────────────────────────

/** What GET /api/payroll-settings adds to prodCycles.biweekly / prodCycles.monthly (2026-12-04). */
export type ConsolidatedFirstWeek = {
  /** The weekly period the windows are counted from: saved, or derived from the old first period start. */
  firstWeek: string | null;
  firstWeekSaved: boolean;
  /** Why there is none ("Set the first week of ..."), else null. */
  firstWeekProblem: string | null;
  windowWeeks: number | null;
};

export type ConsolidatedSchedule = {
  cycle: ConsolidatedCycle;
  label: string;
  windowWeeks: number;
  firstWeek: string | null;
  firstWeekSaved: boolean;
  /** The last day of the last finalized window (a first week must start after it). */
  frontier: string | null;
  /** The Weekly cycle's week start (windows are made of its weeks). */
  weekStart: string;
  problem: string | null;
  /** The windows around today (two before, the one holding today, two after), newest first. */
  windows: ConsolidatedWindowItem[];
  /** Only with ?firstWeek=: the same worked out for a first week not saved yet, or why it cannot be saved. */
  proposed: { firstWeek: string; problem: string | null; windows: ConsolidatedWindowItem[] } | null;
};

export const getConsolidatedScheduleQueryKey = (cycle: ConsolidatedCycle, proposed?: string | null) =>
  [`${ROOT}/schedule`, cycle, proposed ?? null] as const;

/** Settings -> Production Payroll -> BiWeekly / Monthly: the first week and the windows (with a preview of a new one). */
export const useConsolidatedSchedule = (cycle: ConsolidatedCycle, proposed?: string | null) =>
  useQuery<ConsolidatedSchedule>({
    queryKey: getConsolidatedScheduleQueryKey(cycle, proposed),
    queryFn: () =>
      customFetch<ConsolidatedSchedule>(
        `${ROOT}/schedule?cycle=${cycle}${proposed ? `&firstWeek=${encodeURIComponent(proposed)}` : ""}`,
      ),
  });

/**
 * Save (or clear: null = back to the derived one) a category's first week: PUT /api/payroll-settings
 * {prodCycles: {[cycle]: {firstWeek}}}. Refused (400) when it is not the first day of a weekly period or is on / before
 * the last finalized window's end; a branch login gets 403 company_wide_rule. Audited.
 */
export function useSaveConsolidatedFirstWeek() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ cycle, firstWeek }: { cycle: ConsolidatedCycle; firstWeek: string | null }) =>
      customFetch<unknown>("/api/payroll-settings", {
        method: "PUT",
        body: JSON.stringify({ prodCycles: { [cycle]: { firstWeek } } }),
      }),
    onSuccess: () =>
      void queryClient.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey[0] === "string" &&
          (q.queryKey[0].startsWith("/api/payroll") || q.queryKey[0].startsWith("/api/payroll-settings")),
      }),
  });
}

// ── Actions ──────────────────────────────────────────────────────────────────

const post = <T>(url: string, body: unknown) => customFetch<T>(url, { method: "POST", body: JSON.stringify(body) });

const refreshedKey = (key: readonly unknown[]): boolean =>
  typeof key[0] === "string" &&
  ((key[0].startsWith("/api/payroll") && !key[0].includes("skip-check")) || key[0].startsWith("/api/missed-payroll"));

type WindowArgs = { cycle: ConsolidatedCycle; window: CyclePeriod };

export type ConsolidatedHoldResult = CyclePeriod & {
  cycle: ConsolidatedCycle;
  hold: boolean;
  employees: number;
  rowsChanged: number;
  /** Rows of finalized weeks / windows left as they were. */
  keptFrozen: number;
  refused: { employeeId: number; employeeCode: string; name: string; reason: string }[];
};

/**
 * A window's actions. Finalize (409 with `missingWeeks` until every week is finalized on the Weekly page), Unlock (a
 * reason; not once paid), Mark as Paid (paidOn: not in the future, not before the window's last day; ONE batch) all need
 * a whole-company login (403) and answer the window's status. Hold / Unhold (until Unhold) only while the window is not
 * finalized.
 */
export function useConsolidatedActions() {
  const queryClient = useQueryClient();
  const onSuccess = () => void queryClient.invalidateQueries({ predicate: (q) => refreshedKey(q.queryKey) });
  const finalize = useMutation({
    mutationFn: ({ cycle, window }: WindowArgs) => post<WindowStatus>(`${ROOT}/finalize`, { cycle, ...window }),
    onSuccess,
  });
  const unlock = useMutation({
    mutationFn: ({ cycle, window, reason }: WindowArgs & { reason: string }) =>
      post<WindowStatus>(`${ROOT}/unlock`, { cycle, ...window, reason }),
    onSuccess,
  });
  const markPaid = useMutation({
    mutationFn: ({ cycle, window, paidOn }: WindowArgs & { paidOn: string }) =>
      post<WindowStatus>(`${ROOT}/paid`, { cycle, ...window, paidOn }),
    onSuccess,
  });
  const hold = useMutation({
    mutationFn: ({ cycle, window, ...body }: WindowArgs & { employeeIds: number[]; hold: boolean; reason?: string }) =>
      post<ConsolidatedHoldResult>(`${ROOT}/hold`, { cycle, ...window, ...body }),
    onSuccess,
  });
  return { finalize, unlock, markPaid, hold };
}

/** A 409 of Finalize names the weeks still open on the Weekly page. */
export type ConsolidatedFinalizeRefusal = { error: string; missingWeeks?: WindowWeek[] };

// ── The window's Salary Statement (one line per worker, the weeks added up) ─────────────────────────────────────

export type ConsolidatedStatementRow = StatementRow & {
  /** The worker's weeks, oldest first: each week's own statement values. */
  weeks?: {
    payrollId: number;
    periodStart: string;
    periodEnd: string;
    label: string;
    values: StatementRow["values"];
  }[];
};

export type ConsolidatedStatement = Omit<SalaryStatement, "groups" | "counts"> & {
  groups: { key: string; label: string; rows: ConsolidatedStatementRow[]; subtotal: StatementRow }[];
  counts: SalaryStatement["counts"] & { weeklyRows: number };
  consolidated: { cycle: ConsolidatedCycle; weeks: (CyclePeriod & { label: string })[] };
  /** Present on a batch's statement (GET /api/payroll/production/batch/statement of a window's batch). */
  batch?: ProductionPaymentBatch;
};

export const getConsolidatedStatementQueryKey = (cycle: ConsolidatedCycle, window: CyclePeriod | null) =>
  [`${ROOT}/statement`, cycle, window] as const;

export const useConsolidatedStatement = (cycle: ConsolidatedCycle, window: CyclePeriod | null, enabled = true) =>
  useQuery<ConsolidatedStatement>({
    queryKey: getConsolidatedStatementQueryKey(cycle, window),
    queryFn: () => customFetch<ConsolidatedStatement>(`${ROOT}/statement?${periodQs(cycle, window!)}`),
    enabled: enabled && !!window,
  });

export const consolidatedStatementFileUrl = (cycle: ConsolidatedCycle, window: CyclePeriod, fmt: "pdf" | "xlsx") =>
  `${ROOT}/download/statement?${periodQs(cycle, window)}&fmt=${fmt}`;

function readToken(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem("uk_textile_token") : null;
  } catch {
    return null;
  }
}

/** Downloads the window's Salary Statement (PDF / Excel with a "Weekly details" sheet). Resolves with the file name. */
export async function downloadConsolidatedStatement(
  cycle: ConsolidatedCycle,
  window: CyclePeriod,
  fmt: "pdf" | "xlsx",
  fallbackName: string,
): Promise<string> {
  const token = readToken();
  const response = await fetch(`${getApiOrigin()}${consolidatedStatementFileUrl(cycle, window, fmt)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) {
    let message = `The ${fmt === "pdf" ? "PDF" : "Excel"} file could not be made (error ${response.status}).`;
    try {
      const body = (await response.json()) as { error?: string };
      message = body.error || message;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const filename = filenameFromDisposition(response.headers.get("content-disposition")) ?? fallbackName;
  downloadBlob(blob, filename);
  return filename;
}

// ── Weekly page lists by category ────────────────────────────────────────────

/**
 * GET /api/payroll/production?cycle=weekly&periodStart&periodEnd&category=weekly|biweekly|monthly|unassigned: the week's
 * rows of one pay category (every row carries `payCategory`). The Weekly Salary Statement
 * (GET /api/payroll/production/salary-statement?cycle=weekly&...) lists the Weekly-stamped rows unless category=all
 * (or another category) is given; for a BiWeekly / Monthly window the same endpoint answers the consolidated statement.
 */
export const productionWeekListUrl = (week: CyclePeriod, category?: PayCategory) =>
  `/api/payroll/production?${periodQs("weekly", week)}${category ? `&category=${category}` : ""}`;

/** The 409 of Generate / skip-check / period-status for BiWeekly or Monthly. */
export type ConsolidatedGenerateRefusal = { error: string; code: "consolidated"; cycle: ConsolidatedCycle };
