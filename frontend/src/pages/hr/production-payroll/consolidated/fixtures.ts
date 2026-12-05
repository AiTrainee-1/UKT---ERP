import type {
  ConsolidatedHistoryPeriod,
  ConsolidatedWindowItem,
  CyclePeriod,
  WindowState,
  WindowStatus,
  WindowTotals,
  WindowWeek,
  WindowWorker,
  WindowWorkerWeek,
} from "@/lib/api-client/custom-hooks";

// Test data of the BiWeekly page (owner 2026-12-04: windows of the Weekly payroll): the window 26 Jan - 8 Feb 2026 made of
// two weeks, the window after it, two workers (Asha paid with the window, Bala held), as the consolidated endpoints
// answer them.

export const WEEK1: CyclePeriod = { periodStart: "2026-01-26", periodEnd: "2026-02-01" };
export const WEEK2: CyclePeriod = { periodStart: "2026-02-02", periodEnd: "2026-02-08" };
export const WINDOW: CyclePeriod = { periodStart: "2026-01-26", periodEnd: "2026-02-08" };
export const LATER: CyclePeriod = { periodStart: "2026-02-09", periodEnd: "2026-02-22" };

export const WEEK_LABEL = { [WEEK1.periodStart]: "26 Jan - 1 Feb 2026", [WEEK2.periodStart]: "2 Feb - 8 Feb 2026" };

const STATE_LABEL: Record<WindowState, string> = {
  open: "Waiting for weeks",
  ready: "Ready to finalize",
  finalized: "Finalized",
  paid: "Paid",
};

/** A week of the window as the Weekly page has it (finalized unless told otherwise). */
export const weekOf = (period: CyclePeriod, over: Partial<WindowWeek> = {}): WindowWeek => ({
  ...period,
  label: WEEK_LABEL[period.periodStart] ?? period.periodStart,
  state: "finalized",
  stateLabel: "Finalized",
  finalized: true,
  weeklyPaid: false,
  rows: 3,
  ended: true,
  ...over,
});

/** A week still open on the Weekly page (generated, not finalized). */
export const openWeekOf = (period: CyclePeriod): WindowWeek =>
  weekOf(period, { state: "generated", stateLabel: "Generated", finalized: false });

export const totalsOf = (net: number, weeks = 2): WindowTotals => ({
  weeks,
  days: 6 * weeks,
  shifts: 6 * weeks,
  gross: net + 500 * weeks,
  bonus: 0,
  pf: 250 * weeks,
  esi: 0,
  tds: 0,
  advance: 0,
  late: 250 * weeks,
  lateDays: weeks,
  others: 250 * weeks,
  deductions: 500 * weeks,
  net,
});

/** The window's status as GET consolidated/window answers it, for a state. */
export function windowStatusOf(
  state: WindowState,
  weeks: WindowWeek[] = [weekOf(WEEK1), weekOf(WEEK2)],
  over: Partial<WindowStatus> = {},
): WindowStatus {
  const finalized = state === "finalized" || state === "paid";
  const paid = state === "paid";
  const missing = weeks.filter((w) => !w.finalized);
  return {
    cycle: "biweekly",
    ...WINDOW,
    label: "BiWeekly",
    periodLabel: "26 Jan - 8 Feb 2026",
    days: 14,
    windowWeeks: 2,
    weeks,
    weeksFinalized: weeks.length - missing.length,
    missingWeeks: missing,
    state,
    stateLabel: STATE_LABEL[state],
    locked: finalized,
    ended: true,
    isWindow: true,
    finalizedAt: finalized ? "2026-02-10T10:00:00+05:30" : null,
    finalizedBy: finalized ? "Priya" : null,
    paidAt: paid ? "2026-02-11T10:00:00+05:30" : null,
    paidBy: paid ? "Priya" : null,
    paidOn: paid ? "2026-02-11" : null,
    snapshot: null,
    counts: {
      workers: 2,
      inPayroll: 2,
      held: 1,
      newJoiners: 0,
      missedPayroll: 0,
      paid: paid ? 1 : 0,
      notPaid: paid ? 0 : 1,
      withMissingWeeks: 0,
      rows: 4,
    },
    totals: { ...totalsOf(8800, 4), payableNet: paid ? 0 : 6000, paidNet: paid ? 6000 : 0, heldNet: 2800 },
    finalizeBlockers: [],
    unlockBlocked: paid ? "The window is paid: it can no longer be unlocked." : null,
    wholeCompany: true,
    batches: [],
    can: {
      finalize: state === "ready",
      unlock: state === "finalized",
      markPaid: state === "finalized",
      hold: !finalized,
      unhold: !finalized,
      batches: true,
      exports: true,
      generate: false,
    },
    ...over,
  };
}

const workerWeek = (period: CyclePeriod, over: Partial<WindowWorkerWeek>): WindowWorkerWeek => ({
  ...period,
  label: WEEK_LABEL[period.periodStart] ?? period.periodStart,
  weekState: "finalized",
  weekFinalized: true,
  status: "in_payroll",
  statusLabel: "In the payroll",
  ...over,
});

const figures = (payrollId: number, net: number) => ({
  payrollId,
  days: 6,
  shifts: 6,
  gross: net + 500,
  bonus: 0,
  pf: 250,
  esi: 0,
  tds: 0,
  advance: 0,
  late: 250,
  lateDays: 1,
  others: 250,
  deductions: 500,
  net,
  rate: 500,
});

/** Asha: both weeks in the window's payroll (3,000 each), to be paid by it. */
export const ASHA_W = (over: Partial<WindowWorker> = {}): WindowWorker => ({
  employeeId: 1,
  code: "PC-B1",
  name: "Asha Worker",
  department: "Weaving",
  designation: "Weaver",
  unit: "HO",
  status: "active",
  category: "biweekly",
  salaryPerShift: 500,
  bankIssue: null,
  weeks: [workerWeek(WEEK1, figures(101, 3000)), workerWeek(WEEK2, figures(102, 3000))],
  totals: totalsOf(6000),
  payableNet: 6000,
  paidNet: 0,
  heldNet: 0,
  waitingNet: 0,
  held: false,
  heldByStanding: false,
  missingWeeks: [],
  paymentStatus: "not_paid",
  inPayroll: true,
  statuses: ["in_payroll"],
  ...over,
});

/** Bala: held until Unhold (2,800 not paid by the window). */
export const BALA_W = (over: Partial<WindowWorker> = {}): WindowWorker => ({
  employeeId: 2,
  code: "PC-B2",
  name: "Bala Worker",
  department: "Stitching",
  designation: "Tailor",
  unit: "HO",
  status: "active",
  category: "biweekly",
  salaryPerShift: 450,
  bankIssue: null,
  weeks: [
    workerWeek(WEEK1, { ...figures(103, 1400), status: "held", statusLabel: "On hold", onHold: true }),
    workerWeek(WEEK2, { ...figures(104, 1400), status: "held", statusLabel: "On hold", onHold: true }),
  ],
  totals: totalsOf(2800),
  payableNet: 0,
  paidNet: 0,
  heldNet: 2800,
  waitingNet: 0,
  held: true,
  heldByStanding: true,
  missingWeeks: [],
  paymentStatus: "not_paid",
  inPayroll: true,
  statuses: ["held"],
  ...over,
});

/** A window of the picker. */
export const windowItemOf = (
  period: CyclePeriod,
  state: WindowState,
  over: Partial<ConsolidatedWindowItem> = {},
): ConsolidatedWindowItem => ({
  ...period,
  label: period.periodStart,
  days: 14,
  weeks: [],
  weeksFinalized: state === "open" ? 0 : 2,
  state,
  stateLabel: STATE_LABEL[state],
  ended: true,
  isNext: false,
  rows: 4,
  paid: state === "paid",
  ...over,
});

/** An old per-cycle BiWeekly period (before 4 Dec 2026), paid. */
export const OLD_PERIOD: ConsolidatedHistoryPeriod = {
  periodStart: "2025-11-10",
  periodEnd: "2025-11-23",
  label: "10 Nov - 23 Nov 2025",
  days: 14,
  state: "paid",
  stateLabel: "Paid",
  rows: 1,
  net: 5600,
  paidRows: 1,
  finalizedAt: "2025-11-24T10:00:00+05:30",
  paidOn: "2025-11-25",
  batches: 0,
};
