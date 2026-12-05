// The Production Payroll pages (owner 2026-12-03, backend api/production_period_lists.py, production_period_workflow.py,
// production_payment_batches.py): the Staff Payroll restructure, per cycle and per pay period.
//   This Period   the regular payroll (GET /api/payroll/production?cycle&periodStart&periodEnd, unchanged): not held, not a
//                 new joiner, not a Missed Payroll row
//   Hold          held salaries: a hold lasts until Unhold (every later period too); Hold / Unhold only while OPEN
//   New Joiners   joined during the period, or moved here from another cycle: Add to Payroll (only while OPEN)
//   Skipped       workers of the cycle with no payroll of the period, and why
//   Not Included  inactive workers of the cycle (relevant = a payroll of the period, or worked in it)
// The workflow per period: Generate -> Confirm (every This Period row Cleared, the period FROZEN until Undo confirm with a
// reason) -> Payroll Done (needs Confirm) -> Mark as Paid (ONE numbered payment batch per Mark as Paid, "PPB-W-2026-11-002";
// the bank file is made per batch only, every download logged). Unlock of a finalized, unpaid period goes back to Confirmed.
// Once a period is finalized, its Hold / New Joiners / Skipped / Not Included people can only be moved to the Missed Payroll
// page (POST /api/missed-payroll/move with kind "production"): one entry per worker and calendar month (the month of the
// period's last day), worked out and paid there.
// What the worker's app calls Paid: the payment status only (Mark as Paid, or Missed Payroll's Paid), never Cleared.
//
// 2026-12-04 (weekly source of truth, ./production-consolidation.ts): payroll is generated on the Weekly page only, for every
// production worker; BiWeekly / Monthly consolidate the weeks per window. The Confirm step is RETIRED (period-confirm and
// period-unconfirm answer 410; the status has no confirmed / confirm* keys any more): see the @deprecated notes below. The
// lists (Hold / New Joiners / Skipped / Not Included) of the WEEKLY page cover every production worker; each row says the
// worker's `category` and the row's `payroll.payCategory`. For a BiWeekly / Monthly window use useConsolidatedWindow /
// useConsolidatedRows; these hooks still read their OLD per-cycle periods (history).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { downloadBlob } from "@/lib/exportUtils";
import { filenameFromDisposition } from "@/lib/report-download";
import { customFetch, getApiOrigin } from "../custom-fetch";
import type { ProductionSplitNow, RateSplit } from "./payroll";
import type { SalaryStatement } from "./payroll-insights";
import type {
  AlreadyPaidPart,
  CatchUpPart,
  CycleMove,
  CyclePeriod,
  PayCycle,
  ProductionPeriodCounts,
  ProductionPeriodWorkflow,
} from "./production-cycles";
import { getProductionPeriodWorkflowQueryKey } from "./production-cycles";

// ── The period's status (GET /api/payroll/production/period-workflow), with Confirm ──────────────────────────────────

/** Where a pay period stands. "confirmed" is retired (2026-12-04): no period is in that state any more. */
export type ProductionPagesPeriodState = "not_generated" | "generated" | "confirmed" | "finalized" | "paid";

export type ProductionPagesPeriodCounts = ProductionPeriodCounts & {
  /** Held rows of the period (out of This Period). */
  onHold: number;
  /** Rows of the period replaced by a Done on the Missed Payroll page (paid there). */
  missedPayroll: number;
};

/** @deprecated for the Weekly page since 2026-12-04: use ProductionWeekStatus (./production-consolidation.ts). The Confirm
 * keys below are no longer sent (undefined at run time). */
export type ProductionPeriodPagesStatus = Omit<ProductionPeriodWorkflow, "state" | "can" | "counts" | "snapshot"> & {
  state: ProductionPagesPeriodState;
  counts: ProductionPagesPeriodCounts;
  /** @deprecated 2026-12-04: no longer sent. */
  confirmed: boolean;
  /** Confirmed or finalized: no generate, adjust, Mark as Cleared, Excess, Hold, Unhold or Add. */
  frozen: boolean;
  confirmedAt: string | null;
  confirmedBy: string | null;
  /** How the period stood at Confirm ({fromUnlock, reason} when an Unlock brought it back to Confirmed). */
  confirmSnapshot: {
    inPayroll?: number;
    netTotal?: number;
    clearedNow?: number;
    fromUnlock?: boolean;
    reason?: string;
  } | null;
  snapshot: {
    inPayroll: number;
    notCleared: number;
    mainNet: number;
    onHold?: number;
    newJoiners?: number;
    addedToPayroll?: number;
    backfill?: boolean;
  } | null;
  /** @deprecated 2026-12-04: no longer sent (no Confirm step). */
  confirmBlockers: string[];
  /** Why Payroll Done cannot be pressed now (empty: it can). */
  finalizeBlockers: string[];
  /** The period's payment batches (one per Mark as Paid), newest first. */
  batches: ProductionPaymentBatch[];
  can: {
    confirm: boolean;
    unconfirm: boolean;
    finalize: boolean;
    markPaid: boolean;
    addToPayroll: boolean;
    hold: boolean;
    unhold: boolean;
    adjust: boolean;
    markCleared: boolean;
    generate: boolean;
    /** A finalized, unpaid period back to Confirmed (Payroll Done's rights). */
    unlock: boolean;
    /** Move to Missed Payroll from Hold / New Joiners / Skipped / Not Included (only once finalized). */
    moveToMissed: boolean;
    /** The payment batches and their files. */
    batches: boolean;
  };
  /** Mark as Paid only: how many workers it paid and the batch it made (null when nobody was left to pay). */
  workersPaid?: number;
  batch?: ProductionPaymentBatch | null;
};

const periodQs = (cycle: PayCycle, period: CyclePeriod) =>
  `cycle=${cycle}&periodStart=${period.periodStart}&periodEnd=${period.periodEnd}`;

/** The same endpoint and query key as useProductionPeriodWorkflow, typed with Confirm / frozen / the batches. */
export const useProductionPeriodPagesStatus = (cycle: PayCycle, period: CyclePeriod | null) =>
  useQuery<ProductionPeriodPagesStatus>({
    queryKey: getProductionPeriodWorkflowQueryKey(cycle, period),
    queryFn: () =>
      customFetch<ProductionPeriodPagesStatus>(`/api/payroll/production/period-workflow?${periodQs(cycle, period!)}`),
    enabled: !!period,
    retry: false,
  });

// ── The pages ────────────────────────────────────────────────────────────────

export type ProductionPayrollPage = "hold" | "new_joiners" | "skipped" | "not_included";

/** The Missed Payroll entry's status: "moved" = moved there, nothing worked out yet. */
export type ProductionMissedStatus = "moved" | "generated" | "cleared" | "done" | "paid";

export type ProductionPageCounts = CyclePeriod & {
  cycle: PayCycle;
  state: ProductionPagesPeriodState;
  /** The period has at least one payroll row (any worker of the company). */
  generated: boolean;
  finalized: boolean;
  /** @deprecated 2026-12-04: no longer sent (no Confirm step; frozen = finalized). */
  confirmed?: boolean;
  frozen: boolean;
  /** This Period (the caller's scope) and its NET total. */
  thisPeriod: number;
  thisPeriodNet: number;
  hold: number;
  newJoiners: number;
  skipped: number;
  /** Every inactive worker of the cycle (or with a row of the period). */
  notIncluded: number;
  /** Of them: a payroll of the period, or worked in it. */
  notIncludedRelevant: number;
};

/** The worker's payroll row of the period (held / parked / an inactive worker's), when the engine worked it out. */
export type ProductionPagePayroll = CyclePeriod & {
  id: number;
  cycle: PayCycle | null;
  /** (2026-12-04) The pay category the row is stamped with: the page that pays it. */
  payCategory?: PayCycle | "unassigned";
  gross: number | null;
  bonus: number | null;
  deductions: number | null;
  net: number | null;
  shifts: number | null;
  /** The days the row pays. */
  days: number;
  cleared: boolean;
  onHold: boolean;
  newJoinerParked: boolean;
  parkedReason: "new_joiner" | "transfer" | null;
  paymentStatus: string;
  /** "missed_payroll": replaced by a Done on the Missed Payroll page (paid there). */
  source: string | null;
  computedAt: string | null;
  /** (2026-12-05) What the Per-Day Shift Salary and Others paid (null: no slip breakdown; absent: an older server). */
  rateSplit?: RateSplit | null;
};

/** The worker's production Missed Payroll entry of the period's month. */
export type ProductionPageMissed = {
  id: number;
  status: ProductionMissedStatus;
  statusLabel: string;
  month: number;
  year: number;
  /** null while only moved. */
  net: number | null;
  movedAt: string | null;
  movedBy: string | null;
  /** Moved there from THIS period (else the month's entry came from another period, or was made on that page). */
  fromThisPeriod: boolean;
};

/** One worker on a page (every page shares these keys; each adds its own below). */
export type ProductionPageRow = {
  employeeId: number;
  code: string;
  name: string;
  status: string;
  payCycle: PayCycle | null;
  /** (2026-12-04) The worker's pay category now ("unassigned" when none) and its label. */
  category?: PayCycle | "unassigned";
  categoryLabel?: string;
  departmentId: number | null;
  department: string;
  designation: string;
  branchId: number | null;
  unit: string;
  joinDate: string | null;
  salaryPerShift: number | null;
  /** (2026-12-05) The profile's Per-Day Shift Salary + Others now (null without a rate; absent from an older server). */
  productionSplit?: ProductionSplitNow | null;
  /** "No bank account number" / "No IFSC code" / null. */
  bankIssue: string | null;
  payroll: ProductionPagePayroll | null;
  missed: ProductionPageMissed | null;
  /** Move to Missed Payroll is possible now (finalized, not moved from this period, something to pay). */
  canMove: boolean;
  moveProblem: string | null;
};

export type ProductionHoldRow = ProductionPageRow & {
  holdSince: string | null;
  holdBy: string | null;
  holdReason: string | null;
  /** The first held day (a held period ends on or after it). */
  holdFrom: string | null;
  /** true: held until Unhold (every later period too); false: only this period's row is held. */
  untilUnhold: boolean;
  /** No payroll worked out for the period yet (it is held when it is generated). */
  notWorkedOut: boolean;
};

export type ProductionNewJoinerPageRow = ProductionPageRow & {
  parkedReason: "new_joiner" | "transfer";
  joinedOn: string | null;
  /** Moved here from another cycle: the previous and the new cycle. */
  move: CycleMove | null;
  days: {
    periodDays: number;
    eligibleDays: number;
    excludedDays: number;
    catchUpDays: number;
    alreadyPaid: AlreadyPaidPart[];
    catchUp: CatchUpPart[];
    shifts: number;
  };
  canAdd: boolean;
  addProblem: string | null;
};

export type ProductionSkippedRow = ProductionPageRow & {
  reasonCode: "no_salary" | "already_paid" | "drafts" | "engine" | "not_generated";
  reason: string;
  /** What HR can do about it. */
  fix: string | null;
  coverage: { payDays: number; partial: boolean; note: string | null };
};

export type ProductionNotIncludedRow = ProductionPageRow & {
  daysWorked: number;
  /** A payroll of the period, or worked in it: only then may they be moved to Missed Payroll. */
  relevant: boolean;
  reason: string;
};

type ProductionPageEnvelope<R> = CyclePeriod & {
  page: ProductionPayrollPage;
  cycle: PayCycle;
  /** "9 Nov – 15 Nov 2026". */
  periodLabel: string;
  /** "Weekly 9 Nov – 15 Nov 2026". */
  label: string;
  /** The Missed Payroll month a move from this period goes to (the month of the period's last day). */
  missedMonth: number;
  missedYear: number;
  state: ProductionPagesPeriodState;
  finalized: boolean;
  /** @deprecated 2026-12-04: no longer sent (no Confirm step; frozen = finalized). */
  confirmed?: boolean;
  frozen: boolean;
  count: number;
  rows: R[];
};

export type ProductionHoldPage = ProductionPageEnvelope<ProductionHoldRow> & { netTotal: number };
export type ProductionNewJoinersPage = ProductionPageEnvelope<ProductionNewJoinerPageRow> & {
  /** Rows of the period already added from New Joiners. */
  addedCount: number;
  netTotal: number;
};
/** generated false: the period was never generated, so nobody is skipped yet (rows empty). */
export type ProductionSkippedPage = ProductionPageEnvelope<ProductionSkippedRow> & { generated: boolean };
export type ProductionNotIncludedPage = ProductionPageEnvelope<ProductionNotIncludedRow> & { relevantCount: number };

export type ProductionPersonRef = { employeeId: number; employeeCode: string; name: string };
export type ProductionPersonRefused = ProductionPersonRef & { reason: string };

export type ProductionHoldResult = CyclePeriod & {
  cycle: PayCycle;
  hold: boolean;
  employees: number;
  /** Payroll rows that moved between This Period and Hold now (this and later periods that are open). */
  rowsChanged: number;
  /** Rows of confirmed / finalized periods left as they were. */
  keptFrozen: number;
  /** Not held: their month is already cleared / done / paid on Missed Payroll. */
  refused: ProductionPersonRefused[];
};

export type ProductionAddResult = CyclePeriod & {
  cycle: PayCycle;
  added: ProductionPersonRef[];
  payrollIds: number[];
  /** Not waiting in New Joiners for this period. */
  refused: ProductionPersonRefused[];
};

export type ProductionMoveResult = CyclePeriod & {
  cycle: PayCycle;
  /** The Missed Payroll month they were moved to. */
  month: number;
  year: number;
  moved: (ProductionPersonRef & { entryId: number; month: number; year: number })[];
  skipped: ProductionPersonRefused[];
};

const PAGE_PATH: Record<ProductionPayrollPage, string> = {
  hold: "hold",
  new_joiners: "new-joiners",
  skipped: "skipped",
  not_included: "not-included",
};

export const getProductionPageCountsQueryKey = (cycle: PayCycle, period: CyclePeriod | null) =>
  ["/api/payroll/production/period-pages/counts", cycle, period] as const;
export const getProductionPageQueryKey = (page: ProductionPayrollPage, cycle: PayCycle, period: CyclePeriod | null) =>
  [`/api/payroll/production/period-pages/${PAGE_PATH[page]}`, cycle, period] as const;

/** The sub-pages' counts (cheap; refreshed by every production payroll action). */
export const useProductionPageCounts = (cycle: PayCycle, period: CyclePeriod | null, enabled = true) =>
  useQuery<ProductionPageCounts>({
    queryKey: getProductionPageCountsQueryKey(cycle, period),
    queryFn: () =>
      customFetch<ProductionPageCounts>(`/api/payroll/production/period-pages/counts?${periodQs(cycle, period!)}`),
    enabled: enabled && !!period,
  });

function usePage<T>(page: ProductionPayrollPage, cycle: PayCycle, period: CyclePeriod | null, enabled: boolean) {
  return useQuery<T>({
    queryKey: getProductionPageQueryKey(page, cycle, period),
    queryFn: () =>
      customFetch<T>(`/api/payroll/production/period-pages/${PAGE_PATH[page]}?${periodQs(cycle, period!)}`),
    enabled: enabled && !!period,
  });
}

export const useProductionHoldPage = (cycle: PayCycle, period: CyclePeriod | null, enabled = true) =>
  usePage<ProductionHoldPage>("hold", cycle, period, enabled);
export const useProductionNewJoinersPage = (cycle: PayCycle, period: CyclePeriod | null, enabled = true) =>
  usePage<ProductionNewJoinersPage>("new_joiners", cycle, period, enabled);
/** Skipped runs a dry run per worker (up to 40): a few seconds on a big cycle. */
export const useProductionSkippedPage = (cycle: PayCycle, period: CyclePeriod | null, enabled = true) =>
  usePage<ProductionSkippedPage>("skipped", cycle, period, enabled);
export const useProductionNotIncludedPage = (cycle: PayCycle, period: CyclePeriod | null, enabled = true) =>
  usePage<ProductionNotIncludedPage>("not_included", cycle, period, enabled);

// ── Payment batches (one per Mark as Paid) ───────────────────────────────────

export type ProductionPaymentBatch = CyclePeriod & {
  id: number;
  /** "PPB-W-2026-11-002": Weekly / BiWeekly / Monthly, the month of the period's last day, the number in it. */
  code: string;
  cycle: PayCycle;
  periodLabel: string;
  month: number;
  year: number;
  seq: number;
  createdAt: string | null;
  createdBy: string | null;
  /** The day HR said it was paid (YYYY-MM-DD). */
  paidOn: string | null;
  employeeCount: number;
  totalNet: number;
  /** How often its bank file was downloaded, and when last (absent on Mark as Paid's answer). */
  bankExports?: number;
  lastBankExportAt?: string | null;
};

export type ProductionBatchRow = {
  payrollId: number;
  /** (2026-12-04) The row's week: a BiWeekly / Monthly window's batch holds several weeks per worker. */
  periodStart?: string | null;
  periodEnd?: string | null;
  payCategory?: PayCycle | "unassigned" | null;
  employeeId: number;
  code: string;
  name: string;
  department: string;
  designation: string;
  unit: string;
  shifts: number;
  days: number;
  gross: number;
  bonus: number;
  deductions: number;
  /** The NET paid. */
  net: number;
  paymentStatus: string;
  paidAt: string | null;
  bankAccount: string;
  bankIfsc: string;
  bankName: string;
  bankIssue: string | null;
};

export type ProductionBatchExport = {
  id: number;
  exportedAt: string | null;
  exportedBy: string | null;
  fileName: string;
  rows: number;
  total: number;
};

/** One worker of a batch as its bank file pays them (2026-12-04): the sum of their nets in the batch. */
export type ProductionBatchWorker = {
  employeeId: number;
  payrollId: number;
  payrollIds: number[];
  code: string;
  name: string;
  /** Rows (weeks) of theirs paid in the batch. */
  weeks: number;
  amount: number;
  inBankFile: boolean;
  /** Why the bank file leaves them out (no bank account / IFSC, zero net). */
  reason?: string;
};

export type ProductionBatchDetail = ProductionPaymentBatch & {
  rows: ProductionBatchRow[];
  /** (2026-12-04) One line per worker: a window's weeks added up, as the bank file pays them. */
  workers?: ProductionBatchWorker[];
  /** Every download of its bank file, newest first. */
  exports: ProductionBatchExport[];
};

export type ProductionBatchList = {
  cycle: PayCycle;
  /** Given when the period was asked for. */
  periodStart?: string;
  periodEnd?: string;
  /** Given when a month was asked for. */
  month?: number;
  year?: number;
  batches: ProductionPaymentBatch[];
};

/** One line per WORKER since 2026-12-04: `amount` = the sum of their nets in the batch (`payrollIds`, `weeks`). */
export type ProductionBankCheck = {
  included: {
    employeeId: number;
    payrollId: number;
    payrollIds?: number[];
    weeks?: number;
    code: string;
    name: string;
    amount: number;
  }[];
  total: number;
  leftOut: {
    employeeId: number;
    payrollId: number;
    payrollIds?: number[];
    weeks?: number;
    code: string;
    name: string;
    reason: string;
    amount?: number;
  }[];
  batch: ProductionPaymentBatch;
};

/** The batch's Salary Statement: the period statement's own shape (same renderer), only the rows the batch paid. */
export type ProductionBatchStatement = SalaryStatement & { batch: ProductionPaymentBatch };

/** The batches of one period, or of a cycle's month (`month` + `year`). */
export type ProductionBatchesScope = { period: CyclePeriod } | { month: number; year: number };

export const getProductionBatchesQueryKey = (cycle: PayCycle, scope: ProductionBatchesScope | null) =>
  ["/api/payroll/production/batches", cycle, scope] as const;
export const getProductionBatchQueryKey = (id: number | null) => ["/api/payroll/production/batch", id] as const;
export const getProductionBatchStatementQueryKey = (id: number | null) =>
  ["/api/payroll/production/batch/statement", id] as const;
export const getProductionBankCheckQueryKey = (id: number | null) =>
  ["/api/payroll/production/batch/bank-check", id] as const;

const batchesQs = (cycle: PayCycle, scope: ProductionBatchesScope) =>
  "period" in scope ? periodQs(cycle, scope.period) : `cycle=${cycle}&month=${scope.month}&year=${scope.year}`;

export const useProductionBatches = (cycle: PayCycle, scope: ProductionBatchesScope | null, enabled = true) =>
  useQuery<ProductionBatchList>({
    queryKey: getProductionBatchesQueryKey(cycle, scope),
    queryFn: () => customFetch<ProductionBatchList>(`/api/payroll/production/batches?${batchesQs(cycle, scope!)}`),
    enabled: enabled && !!scope,
  });

export const useProductionBatch = (id: number | null) =>
  useQuery<ProductionBatchDetail>({
    queryKey: getProductionBatchQueryKey(id),
    queryFn: () => customFetch<ProductionBatchDetail>(`/api/payroll/production/batch?id=${id}`),
    enabled: !!id,
  });

export const useProductionBatchStatement = (id: number | null) =>
  useQuery<ProductionBatchStatement>({
    queryKey: getProductionBatchStatementQueryKey(id),
    queryFn: () => customFetch<ProductionBatchStatement>(`/api/payroll/production/batch/statement?id=${id}`),
    enabled: !!id,
  });

export const useProductionBankCheck = (id: number | null) =>
  useQuery<ProductionBankCheck>({
    queryKey: getProductionBankCheckQueryKey(id),
    queryFn: () => customFetch<ProductionBankCheck>(`/api/payroll/production/batch/bank-check?id=${id}`),
    enabled: !!id,
  });

/** A batch's file: the Salary Statement (PDF / Excel), the payroll statement (Excel) or the bank file (Excel). */
export type ProductionBatchFile =
  { kind: "statement"; fmt: "pdf" | "xlsx" } | { kind: "report" } | { kind: "bank-file" };

export const productionBatchFileUrl = (batchId: number, file: ProductionBatchFile): string =>
  `/api/payroll/production/batch/download/${file.kind}?id=${batchId}${file.kind === "statement" ? `&fmt=${file.fmt}` : ""}`;

export class ProductionBatchDownloadError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "ProductionBatchDownloadError";
    this.status = status;
  }
}

function readToken(): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem("uk_textile_token") : null;
  } catch {
    return null;
  }
}

/**
 * Downloads one of a batch's files (fetched with the bearer token, checked, saved from a blob named from
 * Content-Disposition). A bank-file download is written to the batch's export history on the server: refresh the batch
 * (invalidate getProductionBatchQueryKey / the batches) afterwards. Resolves with the saved name; rejects with a
 * ProductionBatchDownloadError whose message is fit to show.
 */
export async function downloadProductionBatchFile(
  batchId: number,
  file: ProductionBatchFile,
  fallbackName: string,
): Promise<string> {
  const pdf = file.kind === "statement" && file.fmt === "pdf";
  const what = pdf ? "PDF" : "Excel";
  const token = readToken();
  let response: Response;
  try {
    response = await fetch(`${getApiOrigin()}${productionBatchFileUrl(batchId, file)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch {
    throw new ProductionBatchDownloadError("Could not reach the server. Check your connection and try again.");
  }
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!response.ok) {
    let message = `The ${what} file could not be made (error ${response.status}). Try again in a minute.`;
    if (type.includes("json")) {
      try {
        const body = (await response.json()) as { error?: string; message?: string };
        message = body.error || body.message || message;
      } catch {
        /* keep the generic message */
      }
    }
    throw new ProductionBatchDownloadError(message, response.status);
  }
  if (!type.includes(pdf ? "application/pdf" : "spreadsheetml")) {
    throw new ProductionBatchDownloadError(
      "The server sent something other than a file. Reload the page and try again.",
      response.status,
    );
  }
  const blob = await response.blob();
  const filename = filenameFromDisposition(response.headers.get("content-disposition")) ?? fallbackName;
  downloadBlob(blob, filename);
  return filename;
}

// ── Actions ──────────────────────────────────────────────────────────────────

const post = <T>(url: string, body: unknown) => customFetch<T>(url, { method: "POST", body: JSON.stringify(body) });

/** Every payroll list / status (production and staff) and the Missed Payroll page (not the slow skip check). */
const refreshedKey = (key: readonly unknown[]): boolean =>
  typeof key[0] === "string" &&
  ((key[0].startsWith("/api/payroll") && !key[0].includes("skip-check")) || key[0].startsWith("/api/missed-payroll"));

type PeriodArgs = { cycle: PayCycle; period: CyclePeriod };

/**
 * Confirm / Undo confirm, Hold / Unhold, Add to Payroll and Move to Missed Payroll for one period (several workers at
 * once). Payroll Done, Mark as Paid (which now answers its batch) and Unlock stay on useProductionPeriodActions; they
 * return the same status shape (ProductionPeriodPagesStatus).
 */
export function useProductionPageActions() {
  const queryClient = useQueryClient();
  const onSuccess = () => void queryClient.invalidateQueries({ predicate: (q) => refreshedKey(q.queryKey) });

  /** @deprecated 2026-12-04: production has no Confirm step any more; the server answers 410 Gone. */
  const confirm = useMutation({
    mutationFn: ({ cycle, period }: PeriodArgs) =>
      post<ProductionPeriodPagesStatus>("/api/payroll/production/period-confirm", { cycle, ...period }),
    onSuccess,
  });
  /** @deprecated 2026-12-04: no Confirm step any more; the server answers 410 Gone. */
  const unconfirm = useMutation({
    mutationFn: ({ cycle, period, reason }: PeriodArgs & { reason: string }) =>
      post<ProductionPeriodPagesStatus>("/api/payroll/production/period-unconfirm", { cycle, ...period, reason }),
    onSuccess,
  });
  /** Hold (until Unhold) / Unhold from this period on: only while the period is open (409 when confirmed / finalized). */
  const hold = useMutation({
    mutationFn: ({ cycle, period, ...body }: PeriodArgs & { employeeIds: number[]; hold: boolean; reason?: string }) =>
      post<ProductionHoldResult>("/api/payroll/production/hold-workers", { cycle, ...period, ...body }),
    onSuccess,
  });
  /** Add to Payroll from New Joiners: only while the period is open. */
  const add = useMutation({
    mutationFn: ({ cycle, period, employeeIds }: PeriodArgs & { employeeIds: number[] }) =>
      post<ProductionAddResult>("/api/payroll/production/add-workers", { cycle, ...period, employeeIds }),
    onSuccess,
  });
  /** Only once the period is finalized (409 before); the Missed Payroll page's rights. */
  const moveToMissed = useMutation({
    mutationFn: ({ cycle, period, ...body }: PeriodArgs & { employeeIds: number[]; from: ProductionPayrollPage }) =>
      post<ProductionMoveResult>("/api/missed-payroll/move", { kind: "production", cycle, ...period, ...body }),
    onSuccess,
  });
  return { confirm, unconfirm, hold, add, moveToMissed };
}
