import { describe, expect, it } from "vitest";
import type { PayrollMonthStatus } from "@/lib/api-client/custom-hooks";
import { WHOLE_COMPANY_ONLY } from "../month-workflow/logic";
import { monthStatus, run } from "../month-workflow/fixtures";
import {
  PAYROLL_REPORT_COLUMNS,
  confirmPoints,
  generateBlocked,
  isFrozen,
  mayHoldFromRows,
  workflowNext,
  workflowSteps,
} from "./logic";

// This Month's workflow (owner 2026-12-03): Generated -> Confirmed -> Finalized -> Paid, the ONE next action per state,
// the way back (Undo confirm, Unlock), Generate off in a frozen month, Hold salary only while the month is open, and the
// payroll report's columns.

const NOW = new Date("2026-11-12T10:00:00Z");
const can = (over: Partial<PayrollMonthStatus["can"]> = {}): PayrollMonthStatus["can"] => ({
  ...monthStatus().can,
  ...over,
});

const confirmed = (over: Partial<PayrollMonthStatus> = {}) =>
  monthStatus({
    state: "confirmed",
    confirmed: true,
    frozen: true,
    confirmedAt: "2026-11-08T05:00:00Z",
    confirmedBy: "Meena",
    can: can({ confirm: false, unconfirm: true, finalize: true, hold: false, markCleared: false }),
    ...over,
  });
const finalized = (over: Partial<PayrollMonthStatus> = {}) =>
  confirmed({
    state: "finalized",
    locked: true,
    finalizedAt: "2026-11-10T07:48:00Z",
    finalizedBy: "Admin",
    can: can({ confirm: false, finalize: false, markPaid: true, hold: false, unlock: true }),
    ...over,
  });
const paid = (over: Partial<PayrollMonthStatus> = {}) =>
  finalized({
    state: "paid",
    paidAt: "2026-11-11T05:00:00Z",
    paidBy: "Admin",
    daysToPay: 1,
    can: can({ confirm: false, finalize: false, markPaid: false, hold: false, unlock: false }),
    unlockBlocked: "Paid: locked for good.",
    ...over,
  });

const states = (s: PayrollMonthStatus | undefined) => workflowSteps(s, NOW).map((step) => [step.key, step.state]);

describe("the stepper's steps", () => {
  it("an open, generated month: Generated done, Confirmed next, the rest to come", () => {
    expect(states(monthStatus())).toEqual([
      ["generated", "done"],
      ["confirmed", "current"],
      ["finalized", "upcoming"],
      ["paid", "upcoming"],
    ]);
    const steps = workflowSteps(monthStatus(), NOW);
    expect(steps[0].when).not.toBeNull();
    expect(steps[0].detail).toMatch(/^Last computed /);
    expect(steps[1]).toMatchObject({ when: null, detail: "HR checks the month: every record is marked Cleared" });
  });

  it("a month never generated: Generated is the next step", () => {
    const s = monthStatus({ firstGeneratedAt: null, lastComputedAt: null });
    expect(states(s)[0]).toEqual(["generated", "current"]);
    expect(workflowSteps(s, NOW)[0].detail).toBe("Not generated yet: press Generate Payroll");
  });

  it("confirmed, finalized and paid each say when and by whom", () => {
    expect(states(confirmed()).map(([, st]) => st)).toEqual(["done", "done", "current", "upcoming"]);
    expect(workflowSteps(confirmed(), NOW)[1].detail).toBe("By Meena · every record Cleared");

    const f = workflowSteps(finalized(), NOW);
    expect(f.map((step) => step.state)).toEqual(["done", "done", "done", "current"]);
    expect(f[2].detail).toBe("By Admin · locked for good");
    expect(f[3].detail).toBe("Waiting for payment: 2 days 2 h 12 min so far");

    const p = workflowSteps(paid(), NOW);
    expect(p.every((step) => step.state === "done")).toBe(true);
    expect(p[3].detail).toBe("By Admin · 1 day after finalizing");
  });

  it("a month finalized before Confirm existed still reads as confirmed", () => {
    const old = finalized({ confirmed: undefined, confirmedAt: undefined, confirmedBy: undefined });
    const step = workflowSteps(old, NOW)[1];
    expect(step).toMatchObject({ state: "done", when: null, detail: "Finalized before the Confirm step existed" });
  });

  it("waits for the status", () => {
    expect(states(undefined)[0]).toEqual(["generated", "current"]);
  });
});

describe("the next action", () => {
  it("open with records: Confirm", () => {
    expect(workflowNext(monthStatus())).toEqual({ action: "confirm", allowed: true, blocked: "", undo: null });
  });

  it("open with nothing on This Month: nothing to press (Generate Payroll is in the header)", () => {
    const empty = monthStatus({ counts: { ...monthStatus().counts, inPayroll: 0 }, can: can({ confirm: false }) });
    expect(workflowNext(empty).action).toBeNull();
  });

  it("confirmed: Finalize, and Undo confirm beside it", () => {
    expect(workflowNext(confirmed())).toEqual({ action: "finalize", allowed: true, blocked: "", undo: "unconfirm" });
  });

  it("finalized: Mark as Paid, and Unlock beside it while nothing is paid", () => {
    expect(workflowNext(finalized())).toEqual({ action: "markPaid", allowed: true, blocked: "", undo: "unlock" });
    expect(workflowNext(finalized({ can: can({ markPaid: true, unlock: false }) })).undo).toBeNull();
  });

  it("paid: nothing left to do", () => {
    expect(workflowNext(paid())).toEqual({ action: null, allowed: false, blocked: "", undo: null });
    expect(workflowNext(undefined).action).toBeNull();
  });

  it("says why the next step cannot be pressed: a unit login, or a role without the right", () => {
    const unit = workflowNext(monthStatus({ wholeCompany: false, can: can({ confirm: false }) }));
    expect(unit).toMatchObject({ action: "confirm", allowed: false, blocked: WHOLE_COMPANY_ONLY });
    expect(workflowNext(confirmed({ can: can({ finalize: false, unconfirm: false }) }))).toMatchObject({
      action: "finalize",
      allowed: false,
      undo: null,
    });
    expect(workflowNext(confirmed({ can: can({ finalize: false }) })).blocked).toContain("cannot finalize");
  });
});

describe("Generate Payroll in a frozen month", () => {
  it("is off once confirmed or finalized, with the reason", () => {
    expect(generateBlocked(monthStatus())).toBe("");
    expect(generateBlocked(undefined)).toBe("");
    expect(generateBlocked(confirmed())).toBe(
      "October 2026 is confirmed: press Undo confirm before generating it again",
    );
    expect(generateBlocked(finalized())).toBe("October 2026 is finalized: its payroll is locked for good");
  });

  it("an older server (no frozen flag) is frozen only when finalized", () => {
    expect(isFrozen(monthStatus({ frozen: undefined }))).toBe(false);
    expect(isFrozen(monthStatus({ frozen: undefined, locked: true }))).toBe(true);
  });
});

describe("Hold salary on a row", () => {
  it("is offered while the month is open, to a role that may hold and edit the records", () => {
    expect(mayHoldFromRows(monthStatus(), "edit")).toBe(true);
  });

  it("is hidden once the month is confirmed or finalized", () => {
    expect(mayHoldFromRows(confirmed({ can: can({ hold: true }) }), "edit")).toBe(false);
    expect(mayHoldFromRows(finalized({ can: can({ hold: true }) }), "edit")).toBe(false);
  });

  it("is hidden without the right, for a view-only role, and while the status loads", () => {
    expect(mayHoldFromRows(monthStatus({ can: can({ hold: false }) }), "edit")).toBe(false);
    expect(mayHoldFromRows(monthStatus(), "view")).toBe(false);
    expect(mayHoldFromRows(undefined, "edit")).toBe(false);
  });
});

describe("the Confirm dialog's words", () => {
  it("says every record is marked Cleared and the month is frozen until Undo confirm", () => {
    const points = confirmPoints(monthStatus({ counts: { ...monthStatus().counts, notCleared: 3 } }));
    expect(points[0]).toBe("All 120 records on This Month are marked Cleared (3 are not Cleared yet).");
    expect(points[1]).toContain("refused until someone presses Undo confirm");
  });
});

describe("the payroll report", () => {
  it("has the code, name, department, days, money, Cleared and payment status of each record", () => {
    expect(PAYROLL_REPORT_COLUMNS.map((c) => c.label)).toEqual([
      "Code",
      "Name",
      "Department",
      "Working days",
      "Present days",
      "Gross",
      "Deductions",
      "Net",
      "Cleared",
      "Payment status",
    ]);
    const row = run({ status: "paid", paymentStatus: "not_paid", presentDays: 25.5 });
    expect(PAYROLL_REPORT_COLUMNS.map((c) => c.value!(row))).toEqual([
      "E001",
      "Asha Kumar",
      "Accounts",
      27,
      25.5,
      24000,
      1000,
      23000,
      "Yes",
      "Not paid",
    ]);
  });
});
