import { describe, expect, it } from "vitest";
import type {
  ProductionPaymentBatch,
  ProductionPayrollItem,
  ProductionWeekStatus,
} from "@/lib/api-client/custom-hooks";
import {
  PAYROLL_REPORT_COLUMNS,
  batchLabel,
  categoryPaidWhere,
  finalizeSummary,
  finalizeWarnings,
  generateBlocked,
  isFrozen,
  leftOutByReason,
  markPaidToast,
  mayHoldFromRows,
  pickBatch,
  unassignedInWeek,
  unassignedReason,
  weekPayCounts,
  workflowNext,
  workflowSteps,
} from "./logic";

// This Period of the Weekly page (owner 2026-12-04: Weekly payroll is the single source of truth): Generated -> Finalized
// (Payroll Done, for every pay category) -> Paid (the Weekly workers), the ONE next action and the way back, the week by
// pay category, who may hold from a row, and the payment batches. There is no Confirm step.

const LABEL = "Weekly 2 Feb - 8 Feb 2026";

const status = (over: Partial<ProductionWeekStatus> = {}): ProductionWeekStatus => ({
  cycle: "weekly",
  label: "Weekly",
  periodStart: "2026-02-02",
  periodEnd: "2026-02-08",
  periodLabel: "2 Feb – 8 Feb 2026",
  state: "generated",
  stateLabel: "Generated",
  locked: false,
  frozen: false,
  periodEnded: true,
  finalizedAt: null,
  finalizedBy: null,
  paidAt: null,
  paidBy: null,
  paidOn: null,
  daysToPay: null,
  firstGeneratedAt: "2026-02-09T10:00:00+05:30",
  lastComputedAt: "2026-02-09T10:00:00+05:30",
  counts: {
    generated: 4,
    inPayroll: 3,
    notCleared: 1,
    parked: 1,
    newJoiners: 1,
    movedIn: 0,
    addedToPayroll: 0,
    paid: 0,
    notPaid: 3,
    mainNet: 9000,
    onHold: 2,
    missedPayroll: 0,
  },
  snapshot: null,
  finalizeBlockers: [],
  batches: [],
  wholeCompany: true,
  history: false,
  consolidatedClose: false,
  categories: {
    weekly: { label: "Weekly", generated: 2, inPayroll: 2, net: 6000, paid: 0, paidOn: "weekly" },
    biweekly: { label: "BiWeekly", generated: 1, inPayroll: 1, net: 3000, paid: 0, paidOn: "biweekly" },
    monthly: { label: "Monthly", generated: 0, inPayroll: 0, net: 0, paid: 0, paidOn: "monthly" },
    unassigned: { label: "No pay category", generated: 0, inPayroll: 0, net: 0, paid: 0, paidOn: null },
  },
  stampChanges: [],
  unassignedBlocked: false,
  can: {
    finalize: true,
    markPaid: false,
    addToPayroll: true,
    hold: true,
    unhold: true,
    adjust: true,
    markCleared: true,
    generate: true,
    unlock: false,
    moveToMissed: false,
    batches: true,
  },
  ...over,
});

const finalized = (over: Partial<ProductionWeekStatus> = {}) =>
  status({
    state: "finalized",
    locked: true,
    frozen: true,
    finalizedAt: "2026-02-10T10:00:00+05:30",
    finalizedBy: "Priya",
    can: { ...status().can, finalize: false, markPaid: true, unlock: true, moveToMissed: true, hold: false },
    ...over,
  });

const batch = (over: Partial<ProductionPaymentBatch> = {}): ProductionPaymentBatch => ({
  id: 70,
  code: "PPB-W-2026-02-001",
  cycle: "weekly",
  periodStart: "2026-02-02",
  periodEnd: "2026-02-08",
  periodLabel: "2 Feb – 8 Feb 2026",
  month: 2,
  year: 2026,
  seq: 1,
  createdAt: "2026-02-11T10:00:00+05:30",
  createdBy: "Priya",
  paidOn: "2026-02-11",
  employeeCount: 3,
  totalNet: 9000,
  ...over,
});

describe("the workflow card's steps (no Confirm)", () => {
  it("a generated week: Generated done, Finalize next, for every pay category", () => {
    const steps = workflowSteps(status());
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["generated", "done"],
      ["finalized", "current"],
      ["paid", "upcoming"],
    ]);
    expect(steps[1].detail).toBe("Payroll Done: locks the week for every pay category");
    expect(steps[2].detail).toBe("Mark as Paid pays the Weekly workers and makes the payment batch");
  });

  it("nothing generated yet: Generate is the first step", () => {
    const steps = workflowSteps(status({ firstGeneratedAt: null, lastComputedAt: null, state: "not_generated" }));
    expect(steps[0]).toMatchObject({ state: "current", detail: "Not generated yet: press Generate Payroll" });
  });

  it("finalized and paid name who did it and when", () => {
    const final = workflowSteps(finalized(), new Date("2026-02-12T12:30:00+05:30"));
    expect(final[1]).toMatchObject({ state: "done", detail: "Payroll Done by Priya · locked for good" });
    expect(final[2]).toMatchObject({ state: "current", detail: "Waiting for payment: 2 days 2 h 30 min so far" });
    const paid = workflowSteps(
      finalized({
        state: "paid",
        paidAt: "2026-02-11T10:00:00+05:30",
        paidOn: "2026-02-11",
        paidBy: "Ravi",
        daysToPay: 1,
        batches: [batch()],
      }),
    );
    expect(paid.every((s) => s.state === "done")).toBe(true);
    expect(paid[2].when).toBe("11 Feb 2026");
    expect(paid[2].detail).toBe("Recorded by Ravi · 1 day after finalizing · 1 payment batch");
  });

  it("an old BiWeekly / Monthly period (history) reads as history", () => {
    const old = workflowSteps(status({ history: true, firstGeneratedAt: null, lastComputedAt: null }));
    expect(old[0].detail).toBe("Not generated");
    expect(old[1].detail).toBe("Not finalized: its weeks are paid through the Weekly payroll now");
  });
});

describe("the ONE next action", () => {
  it("open: Finalize, refused with the server's words, or for a unit login", () => {
    expect(workflowNext(status())).toEqual({ action: "finalize", allowed: true, blocked: "", undo: null });
    const blocked = workflowNext(
      status({ can: { ...status().can, finalize: false }, finalizeBlockers: ["Weekly has not ended yet."] }),
    );
    expect(blocked).toMatchObject({ action: "finalize", allowed: false, blocked: "Weekly has not ended yet." });
    expect(workflowNext(status({ wholeCompany: false, can: { ...status().can, finalize: false } })).blocked).toContain(
      "whole-company login",
    );
  });

  it("workers with no pay category keep Finalize closed, and say how to sort it out", () => {
    const cats = status().categories!;
    const s = status({
      unassignedBlocked: true,
      can: { ...status().can, finalize: false },
      categories: { ...cats, unassigned: { ...cats.unassigned, inPayroll: 2, generated: 2 } },
    });
    expect(unassignedInWeek(s)).toBe(2);
    expect(unassignedReason(s)).toContain("2 workers in This Period have no pay category");
    expect(workflowNext(s)).toMatchObject({ action: "finalize", allowed: false });
    expect(workflowNext(s).blocked).toContain("Give them one on Production Employees");
    expect(unassignedReason(status())).toBe("");
  });

  it("nothing in This Period yet: no button at all", () => {
    expect(workflowNext(status({ counts: { ...status().counts, inPayroll: 0 } })).action).toBeNull();
    expect(workflowNext(undefined).action).toBeNull();
  });

  it("finalized: Mark as Paid, with Unlock beside it; paid: nothing left", () => {
    expect(workflowNext(finalized())).toEqual({ action: "markPaid", allowed: true, blocked: "", undo: "unlock" });
    expect(workflowNext(finalized({ state: "paid" })).action).toBeNull();
  });

  it("a step whose key this role may only view is shown closed, and its way back is not offered", () => {
    const viewOnly = () => false;
    expect(workflowNext(status(), viewOnly)).toMatchObject({
      action: "finalize",
      allowed: false,
      blocked: expect.stringContaining("Payroll Done needs Edit"),
    });
    expect(workflowNext(finalized(), viewOnly)).toMatchObject({ allowed: false, undo: null });
    expect(workflowNext(finalized(), (step) => step !== "markPaid")).toMatchObject({
      allowed: false,
      undo: "unlock",
      blocked: expect.stringContaining("Mark as Paid needs Edit"),
    });
  });
});

describe("the week by pay category", () => {
  it("Mark as Paid pays the Weekly workers; the others are paid on their own page", () => {
    expect(weekPayCounts(status())).toEqual({
      toPay: 2,
      otherPages: [{ category: "biweekly", label: "BiWeekly", inPayroll: 1 }],
    });
    // an older answer without the split: everyone not paid yet
    expect(weekPayCounts({ counts: status().counts, categories: undefined })).toEqual({ toPay: 3, otherPages: [] });
    expect(categoryPaidWhere("weekly")).toBe("Paid on this page");
    expect(categoryPaidWhere("monthly")).toBe("Paid on the Monthly page");
    expect(categoryPaidWhere("unassigned")).toBe("Paid by nobody until assigned");
  });
});

describe("what is frozen, and who may hold from a row", () => {
  it("Generate is off for good once the week is finalized", () => {
    expect(generateBlocked(status(), LABEL)).toBe("");
    expect(generateBlocked(finalized(), LABEL)).toBe(
      `${LABEL} is finalized (Payroll Done): its payroll is locked for good`,
    );
    expect(isFrozen(finalized())).toBe(true);
    expect(isFrozen(status())).toBe(false);
    expect(isFrozen(undefined)).toBe(false);
  });

  it("Hold salary only while the week is open, with the server's right and Edit on Hold", () => {
    expect(mayHoldFromRows(status(), "edit")).toBe(true);
    expect(mayHoldFromRows(status(), "view")).toBe(false);
    expect(mayHoldFromRows(finalized(), "edit")).toBe(false);
    expect(mayHoldFromRows(status({ can: { ...status().can, hold: false } }), "edit")).toBe(false);
    expect(mayHoldFromRows(undefined, "edit")).toBe(false);
  });
});

describe("the dialogs' words", () => {
  it("Finalize sums up the week and warns about held and new workers", () => {
    expect(finalizeSummary(status())).toContain(
      "3 workers in the payroll, total NET ₹9,000, 2 on hold, 1 new joiner not added",
    );
    expect(finalizeSummary(status())).toContain("locks the week for every pay category");
    const warnings = finalizeWarnings(status());
    expect(warnings).toHaveLength(3);
    expect(warnings[1]).toContain("2 salaries are on hold");
  });
});

describe("payment batches", () => {
  it("the picker names each batch, and opens the one in the address or the newest", () => {
    const older = batch({ id: 69, code: "PPB-W-2026-02-001", seq: 1 });
    const newer = batch({ id: 71, code: "PPB-W-2026-02-002", seq: 2, employeeCount: 1, totalNet: 1500 });
    // the code, when it was made (in the viewer's own time zone), how many and the total
    expect(batchLabel(newer)).toMatch(/^PPB-W-2026-02-002 · 11 Feb 2026, \d\d:\d\d · 1 worker · ₹1,500$/);
    // a window's batch counts its weekly rows
    expect(batchLabel(batch({ cycle: "biweekly", employeeCount: 4 }))).toContain("4 weekly rows");
    expect(pickBatch([newer, older], undefined)).toBe(newer);
    expect(pickBatch([newer, older], "69")).toBe(older);
    expect(pickBatch([newer, older], "999")).toBe(newer);
    expect(pickBatch([], "69")).toBeNull();
  });

  it("Mark as Paid's toast names the new batch", () => {
    expect(markPaidToast({ workersPaid: 3, batch: batch() }, LABEL, "2026-02-11")).toEqual({
      title: `${LABEL} marked as Paid · batch PPB-W-2026-02-001`,
      description:
        "3 workers marked Paid on 11 Feb 2026. Its bank file and statements are in payment batch PPB-W-2026-02-001 on This Period.",
    });
    expect(markPaidToast({ workersPaid: 0, batch: null }, LABEL, "2026-02-11").title).toBe(`${LABEL} marked as Paid`);
  });

  it("groups who a bank file leaves out by reason", () => {
    expect(
      leftOutByReason({
        leftOut: [
          { employeeId: 1, payrollId: 1, code: "A", name: "A", reason: "No bank account number" },
          { employeeId: 2, payrollId: 2, code: "B", name: "B", reason: "No bank account number" },
          { employeeId: 3, payrollId: 3, code: "C", name: "C", reason: "No IFSC code" },
        ],
      }),
    ).toEqual([
      { reason: "No bank account number", count: 2 },
      { reason: "No IFSC code", count: 1 },
    ]);
  });

  it("the payroll report has the production columns, with the pay category", () => {
    expect(PAYROLL_REPORT_COLUMNS.map((c) => c.label)).toEqual([
      "Code",
      "Name",
      "Department",
      "Pay category",
      "Shifts",
      "Gross",
      "Per-Day Shift Salary",
      "Others",
      "Excess",
      "Deductions",
      "Net",
      "Cleared",
      "Payment status",
    ]);
  });

  it("the payroll report splits the gross into Per-Day Shift Salary and Others", () => {
    const cell = (key: string, row: Partial<ProductionPayrollItem>) =>
      PAYROLL_REPORT_COLUMNS.find((c) => c.key === key)!.value!(row as ProductionPayrollItem);
    const split = {
      grossSalary: 3150,
      rateSplit: { shiftSalary: 350, others: 100, overall: 450, shiftSalaryAmount: 2450, othersAmount: 700 },
    };
    expect(cell("shiftSalaryAmount", split)).toBe(2450);
    expect(cell("othersAmount", split)).toBe(700);
    // a row from before the salary structure: the whole gross is Per-Day Shift Salary
    expect(cell("shiftSalaryAmount", { grossSalary: 3500 })).toBe(3500);
    expect(cell("othersAmount", { grossSalary: 3500, rateSplit: null })).toBe(0);
  });
});
