import { describe, expect, it } from "vitest";
import type { ProductionPaymentBatch, ProductionPeriodPagesStatus } from "@/lib/api-client/custom-hooks";
import {
  PAYROLL_REPORT_COLUMNS,
  batchLabel,
  confirmPoints,
  finalizeSummary,
  finalizeWarnings,
  generateBlocked,
  isFrozen,
  leftOutByReason,
  markPaidToast,
  mayHoldFromRows,
  pickBatch,
  workflowNext,
  workflowSteps,
} from "./logic";

// This Period's workflow card (owner 2026-12-03): Generated -> Confirmed -> Finalized (the old Payroll Done) -> Paid, the
// ONE next action and the way back, who may hold from a row, and the payment batches.

const LABEL = "Weekly 2 Feb - 8 Feb 2026";

const status = (over: Partial<ProductionPeriodPagesStatus> = {}): ProductionPeriodPagesStatus => ({
  cycle: "weekly",
  label: "Weekly",
  periodStart: "2026-02-02",
  periodEnd: "2026-02-08",
  periodLabel: "2 Feb – 8 Feb 2026",
  state: "generated",
  stateLabel: "Generated",
  locked: false,
  confirmed: false,
  frozen: false,
  confirmedAt: null,
  confirmedBy: null,
  confirmSnapshot: null,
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
  confirmBlockers: [],
  finalizeBlockers: [],
  batches: [],
  wholeCompany: true,
  can: {
    confirm: true,
    unconfirm: false,
    finalize: false,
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

const confirmed = (over: Partial<ProductionPeriodPagesStatus> = {}) =>
  status({
    state: "confirmed",
    confirmed: true,
    frozen: true,
    confirmedAt: "2026-02-09T12:00:00+05:30",
    confirmedBy: "Priya",
    can: { ...status().can, confirm: false, unconfirm: true, finalize: true, hold: false, unhold: false },
    ...over,
  });

const finalized = (over: Partial<ProductionPeriodPagesStatus> = {}) =>
  confirmed({
    state: "finalized",
    locked: true,
    finalizedAt: "2026-02-10T10:00:00+05:30",
    finalizedBy: "Priya",
    can: { ...status().can, confirm: false, finalize: false, markPaid: true, unlock: true, moveToMissed: true },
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

describe("the workflow card's steps", () => {
  it("a generated period: Generated done, Confirm next", () => {
    const steps = workflowSteps(status());
    expect(steps.map((s) => [s.key, s.state])).toEqual([
      ["generated", "done"],
      ["confirmed", "current"],
      ["finalized", "upcoming"],
      ["paid", "upcoming"],
    ]);
    expect(steps[1].detail).toBe("HR checks the period: every record is marked Cleared");
    expect(steps[2].detail).toBe("Payroll Done: locks the period's payroll for good");
  });

  it("nothing generated yet: Generate is the first step", () => {
    const steps = workflowSteps(status({ firstGeneratedAt: null, lastComputedAt: null, state: "not_generated" }));
    expect(steps[0]).toMatchObject({ state: "current", detail: "Not generated yet: press Generate Payroll" });
  });

  it("confirmed, finalized and paid name who did it and when", () => {
    expect(workflowSteps(confirmed())[1]).toMatchObject({ state: "done", detail: "By Priya · every record Cleared" });
    const final = workflowSteps(finalized(), new Date("2026-02-12T12:30:00+05:30"));
    expect(final[2]).toMatchObject({ state: "done", detail: "Payroll Done by Priya · locked for good" });
    expect(final[3]).toMatchObject({ state: "current", detail: "Waiting for payment: 2 days 2 h 30 min so far" });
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
    expect(paid[3].when).toBe("11 Feb 2026");
    expect(paid[3].detail).toBe("Recorded by Ravi · 1 day after finalizing · 1 payment batch");
  });

  it("a period Unlock took back to Confirmed says so, with the reason", () => {
    const back = workflowSteps(
      confirmed({ confirmSnapshot: { fromUnlock: true, reason: "A salary has to be corrected" } }),
    );
    expect(back[1].detail).toBe("Back from Unlock by Priya: A salary has to be corrected");
  });

  it("a period finalized before Confirm existed counts as confirmed", () => {
    const old = workflowSteps(finalized({ confirmed: false, confirmedAt: null }));
    expect(old[1]).toMatchObject({ state: "done", detail: "Finalized before the Confirm step existed" });
  });
});

describe("the ONE next action", () => {
  it("open: Confirm, refused with the server's words, or for a unit login", () => {
    expect(workflowNext(status())).toEqual({ action: "confirm", allowed: true, blocked: "", undo: null });
    const blocked = workflowNext(
      status({ can: { ...status().can, confirm: false }, confirmBlockers: ["Weekly has not ended yet."] }),
    );
    expect(blocked).toMatchObject({ action: "confirm", allowed: false, blocked: "Weekly has not ended yet." });
    expect(workflowNext(status({ wholeCompany: false, can: { ...status().can, confirm: false } })).blocked).toContain(
      "whole-company login",
    );
  });

  it("nothing in This Period yet: no button at all", () => {
    expect(workflowNext(status({ counts: { ...status().counts, inPayroll: 0 } })).action).toBeNull();
    expect(workflowNext(undefined).action).toBeNull();
  });

  it("confirmed: Finalize (needs Confirm) with Undo confirm beside it", () => {
    expect(workflowNext(confirmed())).toEqual({ action: "finalize", allowed: true, blocked: "", undo: "unconfirm" });
    const parked = workflowNext(
      confirmed({
        can: { ...confirmed().can, finalize: false },
        finalizeBlockers: ["1 worker is still waiting in New Joiners."],
      }),
    );
    expect(parked).toMatchObject({ allowed: false, blocked: "1 worker is still waiting in New Joiners." });
  });

  it("finalized: Mark as Paid, with Unlock back to Confirmed; paid: nothing left", () => {
    expect(workflowNext(finalized())).toEqual({ action: "markPaid", allowed: true, blocked: "", undo: "unlock" });
    expect(workflowNext(finalized({ state: "paid" })).action).toBeNull();
  });

  it("a step whose key this role may only view is shown closed, and its way back is not offered", () => {
    const viewOnly = () => false;
    expect(workflowNext(status(), viewOnly)).toMatchObject({
      action: "confirm",
      allowed: false,
      blocked: expect.stringContaining("Production Payroll -> Confirm needs Edit"),
    });
    expect(workflowNext(confirmed(), viewOnly)).toMatchObject({ allowed: false, undo: null });
    expect(workflowNext(finalized(), (step) => step !== "markPaid")).toMatchObject({
      allowed: false,
      undo: "unlock",
      blocked: expect.stringContaining("Mark as Paid needs Edit"),
    });
  });
});

describe("what is frozen, and who may hold from a row", () => {
  it("Generate is off once confirmed (Undo confirm first) and for good once finalized", () => {
    expect(generateBlocked(status(), LABEL)).toBe("");
    expect(generateBlocked(confirmed(), LABEL)).toBe(
      `${LABEL} is confirmed: press Undo confirm before generating it again`,
    );
    expect(generateBlocked(finalized(), LABEL)).toBe(
      `${LABEL} is finalized (Payroll Done): its payroll is locked for good`,
    );
    expect(isFrozen(confirmed())).toBe(true);
    expect(isFrozen(undefined)).toBe(false);
  });

  it("Hold salary only while the period is open, with the server's right and Edit on Hold", () => {
    expect(mayHoldFromRows(status(), "edit")).toBe(true);
    expect(mayHoldFromRows(status(), "view")).toBe(false);
    expect(mayHoldFromRows(confirmed(), "edit")).toBe(false);
    expect(mayHoldFromRows(status({ can: { ...status().can, hold: false } }), "edit")).toBe(false);
    expect(mayHoldFromRows(undefined, "edit")).toBe(false);
  });
});

describe("the dialogs' words", () => {
  it("Confirm says what it marks and freezes", () => {
    const points = confirmPoints(status());
    expect(points[0]).toBe("All 3 records on This Period are marked Cleared (1 is not Cleared yet).");
    expect(points[1]).toContain("refused until someone presses Undo confirm and gives a reason");
  });

  it("Finalize sums up the period and warns about held and new workers", () => {
    expect(finalizeSummary(confirmed())).toContain(
      "3 workers in the payroll, total NET ₹9,000, 2 on hold, 1 new joiner not added",
    );
    const warnings = finalizeWarnings(confirmed());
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

  it("the payroll report has the production columns", () => {
    expect(PAYROLL_REPORT_COLUMNS.map((c) => c.label)).toEqual([
      "Code",
      "Name",
      "Department",
      "Shifts",
      "Gross",
      "Excess",
      "Deductions",
      "Net",
      "Cleared",
      "Payment status",
    ]);
  });
});
