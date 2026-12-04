import { describe, expect, it } from "vitest";
import type {
  PayrollMonthState,
  PayrollMonthStatus,
  StaffAddResult,
  StaffHoldRow,
  StaffNewJoinerRow,
  StaffNotIncludedRow,
  StaffPageRow,
} from "@/lib/api-client/custom-hooks";
import { STAFF_URL_DEFAULTS } from "../logic";
import {
  ALL,
  HOLD_URL_DEFAULTS,
  NOT_INCLUDED_URL_DEFAULTS,
  NO_DEPARTMENT,
  STAFF_PAGES_URL_DEFAULTS,
  addBlock,
  addMonthProblem,
  addSummary,
  clearPatch,
  departmentOptions,
  filterPatch,
  filterPeople,
  finalizedNote,
  holdColumns,
  joinedWhen,
  matchesJoined,
  missedPayrollPath,
  missedText,
  monthPhase,
  moveBlock,
  moveSummary,
  names,
  narrowedBy,
  newJoinerColumns,
  notIncludedColumns,
  notIncludedShow,
  paidViaMissed,
  profilePath,
  readFilters,
  skippedReason,
  unholdBlock,
  unholdProblem,
  unholdSummary,
} from "./page-logic";

const row = (id: number, over: Partial<StaffPageRow> = {}): StaffPageRow => ({
  employeeId: id,
  code: `S${id}`,
  name: `Name ${id}`,
  status: "active",
  departmentId: 1,
  department: "ACCOUNTS",
  designation: "ACCOUNTANT",
  branchId: 1,
  unit: "HO",
  joinDate: "2025-04-21",
  salary: 24000,
  bankIssue: null,
  payroll: null,
  missed: null,
  canMove: false,
  moveProblem: "Finalize November 2026 first: Move to Missed Payroll is for after the month is finalized.",
  ...over,
});

describe("the address", () => {
  it("never reuses a key of the page shell with another meaning", () => {
    for (const [key, value] of Object.entries(STAFF_PAGES_URL_DEFAULTS)) {
      if (key in STAFF_URL_DEFAULTS) expect(STAFF_URL_DEFAULTS[key]).toBe(value);
    }
    // every key carries its page's prefix
    expect(Object.keys(STAFF_PAGES_URL_DEFAULTS).every((k) => /^(h|nj|sk|ni2)[a-z]+$/.test(k))).toBe(true);
  });

  it("reads the shell's values first, then the address, then the default", () => {
    expect(readFilters(HOLD_URL_DEFAULTS, { hq: "asha" }, "?hq=ravi&hdept=CUTTING")).toEqual({
      hq: "asha",
      hdept: "CUTTING",
    });
    expect(readFilters(HOLD_URL_DEFAULTS, {}, "")).toEqual({ hq: "", hdept: ALL });
    // an empty value is the default
    expect(readFilters(NOT_INCLUDED_URL_DEFAULTS, { ni2show: "" }, "?ni2show=all")).toMatchObject({
      ni2show: "relevant",
    });
  });

  it("writes one patch, dropping values equal to their default", () => {
    expect(filterPatch(NOT_INCLUDED_URL_DEFAULTS, { ni2show: "relevant", ni2q: "kumar" })).toEqual({
      ni2show: "",
      ni2q: "kumar",
    });
    expect(clearPatch(HOLD_URL_DEFAULTS)).toEqual({ hq: "", hdept: "" });
    expect(narrowedBy(HOLD_URL_DEFAULTS, { hq: "", hdept: "ACCOUNTS" })).toBe(1);
  });
});

describe("filters", () => {
  const rows = [
    row(1, { name: "Asha Devi", department: "ACCOUNTS" }),
    row(2, { name: "Ravi Kumar", department: "CUTTING", code: "C-77" }),
    row(3, { name: "Mani", department: "" }),
  ];

  it("searches name, code, department, designation and unit", () => {
    expect(filterPeople(rows, { q: "c-77", dept: ALL }).map((r) => r.employeeId)).toEqual([2]);
    expect(filterPeople(rows, { q: "  asha  ", dept: ALL }).map((r) => r.employeeId)).toEqual([1]);
    expect(filterPeople(rows, { q: "accountant", dept: ALL })).toHaveLength(3);
  });

  it("lists the departments A-Z with counts, no department last", () => {
    expect(departmentOptions(rows)).toEqual([
      { value: "ACCOUNTS", label: "ACCOUNTS", count: 1 },
      { value: "CUTTING", label: "CUTTING", count: 1 },
      { value: NO_DEPARTMENT, label: "No department", count: 1 },
    ]);
    expect(filterPeople(rows, { q: "", dept: NO_DEPARTMENT }).map((r) => r.employeeId)).toEqual([3]);
    expect(filterPeople(rows, { q: "", dept: "CUTTING" }).map((r) => r.employeeId)).toEqual([2]);
  });

  it("reads the page selects safely", () => {
    expect(joinedWhen("this_month")).toBe("this_month");
    expect(joinedWhen("bogus")).toBe(ALL);
    expect(notIncludedShow("all")).toBe(ALL);
    expect(notIncludedShow("x")).toBe("relevant");
    expect(skippedReason("engine")).toBe("engine");
    expect(skippedReason("nope")).toBe(ALL);
    const nj = { ...row(4), joinedThisMonth: true } as StaffNewJoinerRow;
    expect(matchesJoined(nj, "this_month")).toBe(true);
    expect(matchesJoined(nj, "earlier")).toBe(false);
  });
});

describe("what a bulk action may do", () => {
  const ctx = { finalized: false, mayMove: true, periodLabel: "November 2026" };

  it("Move waits for the month to be finalized and says so", () => {
    expect(moveBlock([row(1)], ctx)).toEqual({
      ids: [],
      reason: "Finalize November 2026 first: Move to Missed Payroll is for after the month is finalized.",
    });
    expect(moveBlock([row(1)], { ...ctx, mayMove: false }).reason).toBe(
      "Your role may not change the Missed Payroll page.",
    );
  });

  it("Move takes only the people who may be moved", () => {
    const ok = row(1, { canMove: true, moveProblem: null });
    const moved = row(2, { canMove: false, moveProblem: "Already on the Missed Payroll page." });
    expect(moveBlock([ok, moved], { ...ctx, finalized: true })).toEqual({ ids: [1], reason: null });
    expect(moveBlock([moved], { ...ctx, finalized: true }).reason).toBe("Already on the Missed Payroll page.");
  });

  it("Add needs the right and a salary; Unhold needs the right", () => {
    const open = { phase: "open" as const, loading: false, periodLabel: "November 2026" };
    const a = { ...row(1), canAdd: true, addProblem: null } as StaffNewJoinerRow;
    const b = {
      ...row(2),
      canAdd: false,
      addProblem: "No monthly salary on the profile: set the salary first.",
    } as StaffNewJoinerRow;
    expect(addBlock([a, b], { ...open, mayAdd: true })).toEqual({ ids: [1], reason: null });
    expect(addBlock([b], { ...open, mayAdd: true }).reason).toBe(
      "No monthly salary on the profile: set the salary first.",
    );
    expect(addBlock([a], { ...open, mayAdd: false }).reason).toBe(
      "Your login may not add employees to the payroll (Add to Payroll approval).",
    );
    expect(addBlock([a], { ...open, mayAdd: true, loading: true }).reason).toBe("Loading the month's status");
    const held = row(5) as StaffHoldRow;
    expect(unholdBlock([held], { ...open, mayUnhold: true })).toEqual({ ids: [5], reason: null });
    expect(unholdBlock([held], { ...open, mayUnhold: false }).reason).toBe(
      "Your login may not unhold salaries (Hold approval).",
    );
  });

  it("a confirmed month closes Unhold and Add with the Undo confirm reason, whatever the rights say", () => {
    const confirmed = { phase: "confirmed" as const, loading: false, periodLabel: "November 2026" };
    const reason = "November 2026 is confirmed: press Undo confirm on This Month to change who is in it.";
    expect(unholdProblem({ ...confirmed, mayUnhold: false })).toBe(reason);
    expect(unholdBlock([row(5) as StaffHoldRow], { ...confirmed, mayUnhold: true })).toEqual({ ids: [], reason });
    expect(addMonthProblem({ ...confirmed, mayAdd: false })).toBe(reason);
    // known from the page's own answer before the month's status arrives
    expect(unholdProblem({ ...confirmed, loading: true, mayUnhold: false })).toBe(reason);
  });

  it("a finalized month sends everyone to Missed Payroll", () => {
    const finalized = { phase: "finalized" as const, loading: false, periodLabel: "November 2026" };
    expect(unholdProblem({ ...finalized, mayUnhold: true })).toContain("Move them to Missed Payroll to pay them.");
    expect(addMonthProblem({ ...finalized, mayAdd: true })).toContain("can no longer go back to This Month");
    expect(finalizedNote("hold", "November 2026")).toBe(
      "November 2026 is finalized: its salaries can no longer go back to This Month. Move them to Missed Payroll to " +
        "pay them. To release the hold for later months, unhold from the next month's Hold page.",
    );
    expect(finalizedNote("new_joiners", "November 2026")).toContain("add them from the next month's New Joiners page.");
  });

  it("reads the month's phase from the page or the month's status", () => {
    const page = (finalized: boolean, frozen: boolean) => ({ finalized, frozen });
    const st = (state: PayrollMonthState, extra: Partial<PayrollMonthStatus> = {}) =>
      ({ state, locked: false, frozen: false, confirmed: false, ...extra }) as PayrollMonthStatus;
    expect(monthPhase(undefined, undefined)).toBeNull();
    expect(monthPhase(page(false, false), undefined)).toBe("open");
    expect(monthPhase(page(false, true), undefined)).toBe("confirmed");
    expect(monthPhase(page(true, true), st("open"))).toBe("finalized");
    expect(monthPhase(undefined, st("confirmed"))).toBe("confirmed");
    expect(monthPhase(undefined, st("paid"))).toBe("finalized");
    expect(monthPhase(page(false, false), st("open", { locked: true }))).toBe("finalized");
  });
});

describe("the answers", () => {
  it("names a few people and counts the rest", () => {
    expect(names([{ name: "A" }])).toBe("A");
    expect(names([{ name: "A" }, { name: "B" }])).toBe("A and B");
    expect(names([{ name: "A" }, { name: "B" }, { name: "C" }])).toBe("A, B and C");
    expect(
      names(
        [1, 2, 3, 4, 5, 6].map((i) => ({ name: `P${i}` })),
        4,
      ),
    ).toBe("P1, P2, P3, P4 and 2 more");
  });

  it("tells who was added, worked out, and who was refused and why", () => {
    const answer: StaffAddResult = {
      month: 11,
      year: 2026,
      added: [{ employeeId: 1, employeeCode: "S1", name: "Asha" }],
      refused: [
        { employeeId: 2, employeeCode: "S2", name: "Ravi", reason: "Inactive employee: make them active first." },
      ],
      generated: [{ employeeId: 1, employeeCode: "S1", name: "Asha" }],
      notGenerated: [],
      keptFrozen: 0,
    };
    const s = addSummary(answer, "November 2026");
    expect(s.title).toBe("1 employee added to the payroll");
    expect(s.tone).toBe("warning");
    expect(s.lines).toEqual([
      "Added: Asha. They are in This Month from November 2026 on.",
      "Payroll of November 2026 worked out now: Asha.",
      "Not added: Ravi: Inactive employee: make them active first.",
    ]);
    const none = addSummary({ ...answer, added: [], generated: [] }, "November 2026");
    expect(none.title).toBe("Nobody was added to the payroll");
    expect(none.tone).toBe("danger");
  });

  it("says a later frozen month's held salary is paid through Missed Payroll", () => {
    const s = unholdSummary(
      { hold: false, month: 11, year: 2026, employees: 2, rowsChanged: 1, keptFrozen: 1 },
      [{ name: "Asha" }, { name: "Ravi" }],
      "November 2026",
    );
    expect(s.title).toBe("2 salaries released");
    expect(s.tone).toBe("warning");
    expect(s.lines[0]).toBe("Back in This Month from November 2026 and every later month: Asha and Ravi.");
    expect(s.lines[1]).toBe(
      "1 held salary of a later confirmed or finalized month stayed held: move it to Missed Payroll to pay it.",
    );
  });

  it("tells who was moved and who not", () => {
    const s = moveSummary({
      month: 11,
      year: 2026,
      moved: [{ employeeId: 1, employeeCode: "S1", name: "Asha" }],
      skipped: [{ employeeId: 2, employeeCode: "S2", name: "Ravi", reason: "Already paid for this month." }],
    });
    expect(s.title).toBe("1 employee moved to Missed Payroll");
    expect(s.lines[1]).toBe("Not moved: Ravi: Already paid for this month.");
    expect(moveSummary({ month: 11, year: 2026, moved: [], skipped: [] }).tone).toBe("danger");
  });
});

describe("links and exports", () => {
  it("opens the profile (a tab of it) and the Missed Payroll month", () => {
    expect(profilePath(7)).toBe("/hr/employees/7");
    expect(profilePath(7, "salary")).toBe("/hr/employees/7?tab=salary");
    expect(missedPayrollPath(11, 2026)).toBe("/hr/missed-payroll?month=11&year=2026");
  });

  it("each page's file has the columns that matter for it", () => {
    const labels = (cols: { label: string }[]) => cols.map((c) => c.label);
    expect(labels(holdColumns())).toEqual(
      expect.arrayContaining(["Code", "Name", "Held since", "Held by", "Reason", "Net", "Missed Payroll"]),
    );
    expect(labels(newJoinerColumns())).toEqual(
      expect.arrayContaining(["Join date", "Monthly salary", "First 50%", "Second 50%", "Net", "Can be added"]),
    );
    expect(labels(notIncludedColumns())).toEqual(
      expect.arrayContaining(["Status", "Days worked", "Worked or paid this month", "Reason", "Net"]),
    );
    const moved = row(1, {
      missed: { id: 4, status: "generated", net: 9000, movedAt: null, movedBy: null, movedFrom: "hold" },
    });
    expect(missedText(moved.missed)).toBe("Missed Payroll: Generated");
    const missedCol = holdColumns().find((c) => c.key === "missed")!;
    expect(missedCol.value!(moved as StaffHoldRow)).toBe("Missed Payroll: Generated");
    // a held person already paid through Missed Payroll: the payroll is the Missed Payroll's own row
    const viaMissed = {
      ...moved,
      payroll: {
        id: 8,
        gross: 9500,
        deductions: 500,
        net: 9000,
        presentDays: 20,
        workingDays: 26,
        cleared: true,
        onHold: false,
        newJoinerParked: false,
        paymentStatus: "paid",
        computedAt: null,
      },
    } as StaffHoldRow;
    expect(paidViaMissed(viaMissed)).toBe(true);
    expect(paidViaMissed({ ...viaMissed, payroll: { ...viaMissed.payroll!, onHold: true } })).toBe(false);
    expect(paidViaMissed({ ...viaMissed, missed: null })).toBe(false);
    const worked = holdColumns().find((c) => c.key === "worked")!;
    expect(worked.value!(viaMissed)).toBe("Paid through Missed Payroll");
    expect(worked.value!({ ...viaMissed, payroll: null, notWorkedOut: true })).toBe("Not worked out yet");
    const relevant = notIncludedColumns().find((c) => c.key === "relevant")!;
    expect(relevant.value!({ ...row(2), relevant: true, daysWorked: 3, reason: "" } as StaffNotIncludedRow)).toBe(
      "Yes",
    );
  });
});
