import type {
  ProductionHoldRow,
  ProductionNewJoinerPageRow,
  ProductionNotIncludedRow,
  ProductionPagePayroll,
  ProductionPageRow,
  ProductionSkippedRow,
} from "@/lib/api-client/custom-hooks";

// Rows of the Hold / New Joiners / Skipped / Not Included pages of the Weekly WEEK (2 Feb - 8 Feb 2026), as the server
// sends them (api/production_period_lists.py), for the logic and render tests.

export const pagePayroll = (id: number, over: Partial<ProductionPagePayroll> = {}): ProductionPagePayroll => ({
  id,
  cycle: "weekly",
  periodStart: "2026-02-02",
  periodEnd: "2026-02-08",
  gross: 3500,
  bonus: 0,
  deductions: 500,
  net: 3000,
  shifts: 7,
  days: 7,
  cleared: false,
  onHold: false,
  newJoinerParked: false,
  parkedReason: null,
  paymentStatus: "not_paid",
  source: null,
  computedAt: "2026-02-09T10:00:00+05:30",
  ...over,
});

export const pageRow = (employeeId: number, name: string, code: string, over: Partial<ProductionPageRow> = {}) =>
  ({
    employeeId,
    code,
    name,
    status: "active",
    payCycle: "weekly",
    departmentId: 4,
    department: "Weaving",
    designation: "Weaver",
    branchId: 1,
    unit: "Unit 1",
    joinDate: "2025-04-01",
    salaryPerShift: 500,
    bankIssue: null,
    payroll: null,
    missed: null,
    canMove: false,
    moveProblem:
      "Finalize Weekly 2 Feb – 8 Feb 2026 first: Move to Missed Payroll is for after the period is finalized.",
    ...over,
  }) satisfies ProductionPageRow;

export const holdRow = (
  employeeId: number,
  name: string,
  code: string,
  over: Partial<ProductionHoldRow> = {},
): ProductionHoldRow => ({
  ...pageRow(employeeId, name, code),
  payroll: pagePayroll(10 + employeeId, { onHold: true }),
  holdSince: "2026-02-09T11:00:00+05:30",
  holdBy: "Priya",
  holdReason: "Documents pending",
  holdFrom: "2026-02-02",
  untilUnhold: true,
  notWorkedOut: false,
  ...over,
});

export const joinerRow = (
  employeeId: number,
  name: string,
  code: string,
  over: Partial<ProductionNewJoinerPageRow> = {},
): ProductionNewJoinerPageRow => ({
  ...pageRow(employeeId, name, code, { joinDate: "2026-02-04" }),
  payroll: pagePayroll(20 + employeeId, { newJoinerParked: true, parkedReason: "new_joiner", net: 1500, days: 5 }),
  parkedReason: "new_joiner",
  joinedOn: "2026-02-04",
  move: null,
  days: {
    periodDays: 7,
    eligibleDays: 5,
    excludedDays: 0,
    catchUpDays: 0,
    alreadyPaid: [],
    catchUp: [],
    shifts: 5,
  },
  canAdd: true,
  addProblem: null,
  ...over,
});

export const skippedRow = (
  employeeId: number,
  name: string,
  code: string,
  over: Partial<ProductionSkippedRow> = {},
): ProductionSkippedRow => ({
  ...pageRow(employeeId, name, code, { salaryPerShift: null }),
  reasonCode: "no_salary",
  reason: "No Salary Per Shift set on this employee's profile",
  fix: "Set the salary per shift on the profile, then generate again.",
  coverage: { payDays: 7, partial: false, note: null },
  ...over,
});

export const notIncludedRow = (
  employeeId: number,
  name: string,
  code: string,
  over: Partial<ProductionNotIncludedRow> = {},
): ProductionNotIncludedRow => ({
  ...pageRow(employeeId, name, code, { status: "inactive" }),
  daysWorked: 3,
  relevant: true,
  reason: "Inactive since 5 Feb 2026: inactive workers are left out of the payroll.",
  ...over,
});

/** Rows of a finalized period: they may be moved to Missed Payroll. */
export const movable = <R extends ProductionPageRow>(row: R): R => ({ ...row, canMove: true, moveProblem: null });
