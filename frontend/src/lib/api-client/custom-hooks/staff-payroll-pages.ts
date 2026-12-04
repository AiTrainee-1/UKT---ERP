import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";
import type { PayrollMonthState } from "./payroll-month";

// The Staff Payroll pages (owner 2026-12-03, backend api/payroll_month_lists.py + payroll_month_workflow.py):
//   This Month    the regular payroll (GET /api/payroll, unchanged)
//   Hold          held salaries: a hold lasts until Unhold (every later month too)
//   New Joiners   staff not added to the regular payroll yet (any join month) - Add to Payroll
//   Skipped       added, not held, but no payroll of the month - and why
//   Not Included  every inactive staff employee (relevant = a payroll of the month, or worked in it)
// Once the month is finalized, people on Hold / New Joiners / Skipped / Not Included can be moved to the Missed Payroll
// page (POST /api/missed-payroll/move), where their salary is generated and paid on its own.

export type StaffPayrollPage = "hold" | "new_joiners" | "skipped" | "not_included";
/** The Missed Payroll entry's status: "moved" = moved there, nothing worked out yet. */
export type MissedEntryStatus = "moved" | "generated" | "cleared" | "done" | "paid";

export type StaffPageCounts = {
  month: number;
  year: number;
  state: PayrollMonthState;
  /** The month has at least one staff payroll row. */
  generated: boolean;
  thisMonth: number;
  hold: number;
  newJoiners: number;
  skipped: number;
  /** Every inactive staff employee. */
  notIncluded: number;
};

/** The employee's payroll row of the month (held / parked / an inactive employee's), when the engine worked it out. */
export type StaffPagePayroll = {
  id: number;
  gross: number | null;
  deductions: number | null;
  net: number | null;
  presentDays: number | null;
  workingDays: number | null;
  cleared: boolean;
  onHold: boolean;
  newJoinerParked: boolean;
  paymentStatus: string;
  computedAt: string | null;
};

export type StaffPageMissed = {
  id: number;
  status: MissedEntryStatus;
  /** null while only moved. */
  net: number | null;
  movedAt: string | null;
  movedBy: string | null;
  movedFrom: StaffPayrollPage | null;
};

/** One person on a page (every page shares these keys; each adds its own below). */
export type StaffPageRow = {
  employeeId: number;
  code: string;
  name: string;
  status: string;
  departmentId: number | null;
  department: string;
  designation: string;
  branchId: number | null;
  unit: string;
  joinDate: string | null;
  /** Monthly salary on the profile. */
  salary: number | null;
  /** "No bank account number" / "No IFSC code" / null. */
  bankIssue: string | null;
  payroll: StaffPagePayroll | null;
  /** Their Missed Payroll entry of the month, once moved there. */
  missed: StaffPageMissed | null;
  /** Move to Missed Payroll is possible now (the month is finalized, not moved yet, something to pay). */
  canMove: boolean;
  moveProblem: string | null;
};

export type StaffHoldRow = StaffPageRow & {
  holdSince: string | null;
  holdBy: string | null;
  holdReason: string | null;
  /** The first held month (yyyy-mm-01). */
  holdFrom: string | null;
  /** true: held until Unhold (every later month too); false: only this month's row is held. */
  untilUnhold: boolean;
  /** No payroll worked out for the month yet (it will be held when it is generated). */
  notWorkedOut: boolean;
};

export type StaffNewJoinerRow = StaffPageRow & {
  joinedThisMonth: boolean;
  /** The salary's two 50% portions; recorded = from the profile's split (else plain halves). */
  portions: { first: number; second: number; recorded: boolean } | null;
  canAdd: boolean;
  addProblem: string | null;
};

export type StaffSkippedRow = StaffPageRow & {
  reasonCode: "no_salary" | "engine" | "not_generated";
  reason: string;
  /** What HR can do about it. */
  fix: string | null;
};

export type StaffNotIncludedRow = StaffPageRow & {
  daysWorked: number;
  /** A payroll of the month, or worked in it: only then may they be moved to Missed Payroll. */
  relevant: boolean;
  reason: string;
};

type StaffPageEnvelope<R> = {
  page: StaffPayrollPage;
  month: number;
  year: number;
  periodLabel: string;
  state: PayrollMonthState;
  finalized: boolean;
  /** Confirmed or finalized. */
  frozen: boolean;
  count: number;
  rows: R[];
};

export type StaffHoldPage = StaffPageEnvelope<StaffHoldRow> & { netTotal: number };
export type StaffNewJoinersPage = StaffPageEnvelope<StaffNewJoinerRow>;
/** generated false: the month was never generated, so nobody is skipped yet (rows empty). */
export type StaffSkippedPage = StaffPageEnvelope<StaffSkippedRow> & { generated: boolean };
export type StaffNotIncludedPage = StaffPageEnvelope<StaffNotIncludedRow> & { relevantCount: number };

export type StaffPersonRef = { employeeId: number; employeeCode: string; name: string };
export type StaffPersonRefused = StaffPersonRef & { reason: string };

export type StaffHoldResult = {
  hold: boolean;
  month: number;
  year: number;
  employees: number;
  /** Payroll rows that moved between This Month and Hold now. */
  rowsChanged: number;
  /** Rows of confirmed / finalized months left as they were. */
  keptFrozen: number;
};

export type StaffAddResult = {
  month: number;
  year: number;
  added: StaffPersonRef[];
  refused: StaffPersonRefused[];
  /** Worked out now (the month was open and generated but had no row for them). */
  generated: StaffPersonRef[];
  notGenerated: StaffPersonRefused[];
  keptFrozen: number;
};

export type StaffMoveResult = { month: number; year: number; moved: StaffPersonRef[]; skipped: StaffPersonRefused[] };

const PAGE_PATH: Record<StaffPayrollPage, string> = {
  hold: "hold",
  new_joiners: "new-joiners",
  skipped: "skipped",
  not_included: "not-included",
};

const qs = (month: number, year: number) => `month=${month}&year=${year}`;

export const getStaffPageCountsQueryKey = (month: number, year: number) =>
  ["/api/payroll/pages/counts", { month, year }] as const;
export const getStaffPageQueryKey = (page: StaffPayrollPage, month: number, year: number) =>
  [`/api/payroll/pages/${PAGE_PATH[page]}`, { month, year }] as const;

/** The sub-tabs' counts (cheap; refreshed by every payroll action). */
export const useStaffPageCounts = (month: number, year: number, enabled = true) =>
  useQuery<StaffPageCounts>({
    queryKey: getStaffPageCountsQueryKey(month, year),
    queryFn: () => customFetch<StaffPageCounts>(`/api/payroll/pages/counts?${qs(month, year)}`),
    enabled: enabled && month > 0 && year > 0,
  });

function usePage<T>(page: StaffPayrollPage, month: number, year: number, enabled: boolean) {
  return useQuery<T>({
    queryKey: getStaffPageQueryKey(page, month, year),
    queryFn: () => customFetch<T>(`/api/payroll/pages/${PAGE_PATH[page]}?${qs(month, year)}`),
    enabled: enabled && month > 0 && year > 0,
  });
}

export const useStaffHoldPage = (month: number, year: number, enabled = true) =>
  usePage<StaffHoldPage>("hold", month, year, enabled);
export const useStaffNewJoinersPage = (month: number, year: number, enabled = true) =>
  usePage<StaffNewJoinersPage>("new_joiners", month, year, enabled);
/** Skipped runs a dry run per person (up to 40): a few seconds on a big month. */
export const useStaffSkippedPage = (month: number, year: number, enabled = true) =>
  usePage<StaffSkippedPage>("skipped", month, year, enabled);
export const useStaffNotIncludedPage = (month: number, year: number, enabled = true) =>
  usePage<StaffNotIncludedPage>("not_included", month, year, enabled);

const post = <T>(url: string, body: unknown) => customFetch<T>(url, { method: "POST", body: JSON.stringify(body) });

/** Every payroll list / status and the Missed Payroll page (not the slow skip check). */
const refreshedKey = (key: readonly unknown[]): boolean =>
  typeof key[0] === "string" &&
  ((key[0].startsWith("/api/payroll") && !key[0].includes("skip-check")) || key[0].startsWith("/api/missed-payroll"));

/** Hold / Unhold, Add to Payroll and Move to Missed Payroll for several employees at once. */
export function useStaffPageActions() {
  const queryClient = useQueryClient();
  const onSuccess = () => void queryClient.invalidateQueries({ predicate: (q) => refreshedKey(q.queryKey) });

  /** Hold (until Unhold) needs the month open; Unhold works in a frozen month too (later months follow). */
  const hold = useMutation({
    mutationFn: (body: { month: number; year: number; employeeIds: number[]; hold: boolean; reason?: string }) =>
      post<StaffHoldResult>("/api/payroll/hold-employees", body),
    onSuccess,
  });
  const add = useMutation({
    mutationFn: (body: { month: number; year: number; employeeIds: number[] }) =>
      post<StaffAddResult>("/api/payroll/add-employees", body),
    onSuccess,
  });
  /** Only once the month is finalized (409 before). */
  const moveToMissed = useMutation({
    mutationFn: (body: { month: number; year: number; employeeIds: number[]; from: StaffPayrollPage }) =>
      post<StaffMoveResult>("/api/missed-payroll/move", { kind: "staff", ...body }),
    onSuccess,
  });
  return { hold, add, moveToMissed };
}
