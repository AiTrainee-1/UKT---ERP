import { describe, expect, it } from "vitest";
import { EMPTY_SPLIT, defaultSplit, type SplitValues } from "@/lib/salary-split";
import type { Revision } from "./api";
import {
  EMPTY_FORM,
  amountForPercent,
  changeOf,
  changeText,
  deliveryText,
  employeeFromSearch,
  formFromRevision,
  kindOfEmployment,
  kindPath,
  laterDate,
  linkDelivered,
  matchesRevision,
  raisePayload,
  raiseProblems,
  sortOpen,
  type RaiseContext,
  type RaiseForm,
} from "./logic";

// The Promotion & Increment raise form and lists (owner 2026-12-04): the checks the form makes before anything is sent,
// the body it sends, and how the lists read. The server decides; these only say early what it would refuse.

const staffCtx = (over: Partial<RaiseContext> = {}): RaiseContext => ({
  kind: "staff",
  currentAmount: 20000,
  currentSplit: defaultSplit("20000"),
  currentDepartmentId: 3,
  currentDesignationId: 7,
  minDate: "2026-12-01",
  blocked: null,
  ...over,
});

const productionCtx = (over: Partial<RaiseContext> = {}): RaiseContext =>
  staffCtx({
    kind: "production",
    currentAmount: 450,
    currentSplit: null,
    currentProduction: { shiftSalary: "350.00", others: "100.00" },
    ...over,
  });

const form = (over: Partial<RaiseForm> = {}): RaiseForm => ({
  ...EMPTY_FORM,
  employeeId: 12,
  newAmount: "22000",
  effectiveDate: "2026-12-15",
  reason: "Annual review",
  ...over,
});

const zeros = (over: Partial<SplitValues>): SplitValues =>
  ({ ...Object.fromEntries(Object.keys(EMPTY_SPLIT).map((k) => [k, "0"])), ...over }) as SplitValues;

const revision = (over: Partial<Revision> = {}): Revision => ({
  id: 1,
  kind: "staff",
  type: "increment",
  typeLabel: "Increment",
  status: "pending",
  statusLabel: "Waiting for approval",
  employee: {
    id: 12,
    code: "30012",
    name: "Asha Kumar",
    department: "Stitching",
    designation: "Operator",
    branchName: "HO",
  },
  previousAmount: 20000,
  newAmount: 22000,
  changeAmount: 2000,
  changePercent: 10,
  amountUnit: "month",
  previousSplit: null,
  newSplit: null,
  effectiveDate: "2026-12-15",
  effectiveFromLabel: "December 2026 payroll onwards",
  reason: "Annual review",
  promotion: null,
  approver: { id: 4, code: "30004", name: "Suresh Babu", role: "hod", roleLabel: "Department Head" },
  requestedBy: "HR Admin",
  createdAt: "2026-12-04T10:00:00+05:30",
  submittedAt: "2026-12-04T10:00:00+05:30",
  decidedAt: null,
  decidedBy: null,
  decisionNote: null,
  appliedAt: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  link: null,
  trail: [],
  canEdit: false,
  canSubmit: false,
  canCancel: true,
  canResend: true,
  payrollNote: null,
  ...over,
});

describe("the change", () => {
  it("works out the amount and the percentage of the current figure", () => {
    expect(changeOf(20000, "22000")).toEqual({ amount: 2000, percent: 10 });
    expect(changeOf(30000, "29500")).toEqual({ amount: -500, percent: -1.67 });
    expect(changeOf(null, "100")).toBeNull();
    expect(changeOf(20000, "abc")).toBeNull();
  });
  it("turns a percentage into the new amount, to the paisa", () => {
    expect(amountForPercent(20000, "10")).toBe("22000.00");
    expect(amountForPercent(8000, "7.5")).toBe("8600.00");
    expect(amountForPercent(333.33, "10")).toBe("366.66");
    expect(amountForPercent(20000, "ten")).toBeNull();
    expect(amountForPercent(0, "10")).toBeNull();
  });
  it("writes the change with its sign", () => {
    expect(changeText(2000, 10)).toBe("+₹2,000.00 (+10%)");
    expect(changeText(-500, -1.67)).toBe("−₹500.00 (−1.67%)");
  });
});

describe("raiseProblems", () => {
  it("passes a complete increment", () => {
    expect(raiseProblems(form(), staffCtx())).toEqual({});
  });
  it("asks for the employee first", () => {
    expect(raiseProblems({ ...EMPTY_FORM }, staffCtx())).toEqual({ employeeId: "Choose the employee." });
  });
  it("keeps a request from going out when nobody can approve it", () => {
    const blocked = "Asha Kumar (30012) has no Department Head, so nobody can approve this change.";
    expect(raiseProblems(form(), staffCtx({ blocked })).approver).toBe(blocked);
  });
  it("needs an increment to raise the amount", () => {
    expect(raiseProblems(form({ newAmount: "20000" }), staffCtx()).newAmount).toContain("must raise the salary");
    expect(raiseProblems(form({ newAmount: "19000" }), staffCtx()).newAmount).toContain("salary correction");
  });
  it("lets a correction lower the amount, or change only the split, but not nothing", () => {
    expect(raiseProblems(form({ type: "correction", newAmount: "19000" }), staffCtx())).toEqual({});
    expect(raiseProblems(form({ type: "correction", newAmount: "20000" }), staffCtx()).newAmount).toContain(
      "Nothing changes",
    );
    const moved = { ...defaultSplit("20000")!, basic: "4000.00", da: "3000.00", retainingAllowance: "3000.00" };
    expect(raiseProblems(form({ type: "correction", newAmount: "20000", split: moved }), staffCtx())).toEqual({});
  });
  it("needs a promotion to change the designation or department and the salary", () => {
    const p = raiseProblems(form({ type: "promotion" }), staffCtx());
    expect(p.promotion).toBe("Choose the new designation or department.");
    expect(raiseProblems(form({ type: "promotion", newDesignationId: "9" }), staffCtx())).toEqual({});
    expect(
      raiseProblems(form({ type: "promotion", newDesignationId: "9", newAmount: "20000" }), staffCtx()).newAmount,
    ).toContain("Promotion page");
  });
  it("checks a staff split against the 50% + 50% rule", () => {
    const bad = raiseProblems(form({ split: zeros({ basic: "22000" }) }), staffCtx());
    expect(bad.split).toContain("50% of the salary");
    expect(raiseProblems(form({ split: defaultSplit("22000") }), staffCtx())).toEqual({});
  });
  it("production: the new Per-Day Shift Salary + Others make the new Overall Shift Salary", () => {
    const ctx = productionCtx();
    // 400 + 100 = 500 > 450: an increment
    expect(raiseProblems(form({ newAmount: "", production: { shiftSalary: "400", others: "100" } }), ctx)).toEqual({});
    // the typed newAmount is not used for production: the parts are
    expect(
      raiseProblems(form({ newAmount: "999", production: { shiftSalary: "300", others: "100" } }), ctx).newAmount,
    ).toContain("An increment must raise the Overall Shift Salary");
    expect(raiseProblems(form({ production: { shiftSalary: "", others: "100" } }), ctx).split).toBe(
      "Enter the Per-Day Shift Salary.",
    );
    expect(raiseProblems(form({ production: { shiftSalary: "400", others: "-5" } }), ctx).split).toBe(
      "Others: Cannot be negative.",
    );
  });
  it("production: a correction may keep the Overall Shift Salary with a new split, not the same split", () => {
    const ctx = productionCtx();
    const moved = raiseProblems(form({ type: "correction", production: { shiftSalary: "400", others: "50" } }), ctx);
    expect(moved).toEqual({});
    const same = raiseProblems(form({ type: "correction", production: { shiftSalary: "350", others: "100" } }), ctx);
    expect(same.newAmount).toBe("Nothing changes: give a different Per-Day Shift Salary or Others.");
    // a lower figure is a correction, never an increment
    expect(raiseProblems(form({ type: "correction", production: { shiftSalary: "300", others: "100" } }), ctx)).toEqual(
      {},
    );
    // nothing recorded before: the whole rate counts as the Per-Day Shift Salary
    const unrecorded = productionCtx({ currentProduction: null });
    expect(
      raiseProblems(form({ type: "correction", production: { shiftSalary: "450", others: "0" } }), unrecorded)
        .newAmount,
    ).toContain("Nothing changes");
  });
  it("refuses a date before the first one allowed, and a short reason", () => {
    const p = raiseProblems(form({ effectiveDate: "2026-11-30", reason: "ok" }), staffCtx());
    expect(p.effectiveDate).toContain("earlier than the first date allowed");
    expect(p.reason).toBe("Write the reason (at least 3 characters).");
    expect(raiseProblems(form({ effectiveDate: "" }), staffCtx()).effectiveDate).toBe("Pick the effective date.");
  });
  it("works from a percentage too", () => {
    expect(raiseProblems(form({ by: "percent", percent: "10", newAmount: "" }), staffCtx())).toEqual({});
    expect(raiseProblems(form({ by: "percent", percent: "", newAmount: "" }), staffCtx()).newAmount).toContain(
      "percentage",
    );
  });
});

describe("raisePayload", () => {
  it("sends the exact amount, the split only when set by hand, and the promotion's ids", () => {
    const body = raisePayload(form({ by: "percent", percent: "10" }), staffCtx(), { submit: true, withEmployee: true });
    expect(body).toEqual({
      employeeId: 12,
      type: "increment",
      newAmount: "22000.00",
      effectiveDate: "2026-12-15",
      reason: "Annual review",
      submit: true,
    });
    const promo = raisePayload(
      form({ type: "promotion", newDesignationId: "9", split: defaultSplit("22000") }),
      staffCtx(),
      { submit: false, withEmployee: false },
    );
    expect(promo.employeeId).toBeUndefined();
    expect(promo.newDesignationId).toBe(9);
    expect(promo.newDepartmentId).toBeNull();
    expect((promo.newSplit as Record<string, string> | undefined)?.basic).toBe("3666.67");
  });
  it("production: sends the new Overall Shift Salary with its two parts", () => {
    const body = raisePayload(
      form({ newAmount: "", production: { shiftSalary: "400", others: "" } }),
      { currentAmount: 450, kind: "production" },
      { submit: true, withEmployee: true },
    );
    expect(body.newAmount).toBe("400.00");
    expect(body.newSplit).toEqual({ shiftSalary: "400.00", others: "0.00" });
    const both = raisePayload(
      form({ production: { shiftSalary: "380", others: "120.5" } }),
      { currentAmount: 450, kind: "production" },
      { submit: false, withEmployee: false },
    );
    expect(both.newAmount).toBe("500.50");
    expect(both.newSplit).toEqual({ shiftSalary: "380.00", others: "120.50" });
  });
  it("reads a draft back into the form", () => {
    const f = formFromRevision(
      revision({
        status: "draft",
        type: "promotion",
        newAmount: 22000.5,
        promotion: {
          previousDepartment: "A",
          previousDesignation: "B",
          newDepartment: "A",
          newDesignation: "C",
          newDesignationId: 9,
          newDepartmentId: null,
        },
      }),
    );
    expect(f).toMatchObject({ employeeId: 12, type: "promotion", newAmount: "22000.50", newDesignationId: "9" });
    expect(f.split).toBeNull();
  });
  it("reads a production draft's two parts back (an older draft with none: the whole amount)", () => {
    const f = formFromRevision(
      revision({
        kind: "production",
        status: "draft",
        newAmount: 500,
        newSplit: { shiftSalary: 380, others: 120, overall: 500, recorded: true },
      }),
    );
    expect(f.split).toBeNull();
    expect(f.production).toEqual({ shiftSalary: "380.00", others: "120.00" });
    const old = formFromRevision(revision({ kind: "production", status: "draft", newAmount: 500, newSplit: null }));
    expect(old.production).toEqual({ shiftSalary: "500.00", others: "0.00" });
  });
});

describe("the lists", () => {
  it("puts waiting requests first, then approved, then drafts", () => {
    const rows = sortOpen([
      revision({ id: 1, status: "draft" }),
      revision({ id: 2, status: "approved" }),
      revision({ id: 3, status: "pending" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual([3, 2, 1]);
  });
  it("searches the employee, the reason and the approver", () => {
    expect(matchesRevision(revision(), "asha")).toBe(true);
    expect(matchesRevision(revision(), "suresh")).toBe(true);
    expect(matchesRevision(revision(), "annual")).toBe(true);
    expect(matchesRevision(revision(), "nobody")).toBe(false);
  });
  it("says how the approval link went out", () => {
    const r = revision({
      link: {
        sentAt: "2026-12-04T10:00:00Z",
        expiresAt: "2026-12-11T10:00:00Z",
        active: true,
        expired: false,
        usedAt: null,
        openedAt: null,
        openCount: 0,
        channels: { email: { status: "blocked", to: "s***@uk.in" }, whatsapp: { status: "queued", to: "******1234" } },
      },
    });
    expect(deliveryText(r)).toBe("Email not sent to s***@uk.in · WhatsApp queued to ******1234");
    expect(linkDelivered(r)).toBe(true);
    expect(deliveryText(revision())).toBeNull();
  });
});

describe("addresses", () => {
  it("opens the raise form for an employee from the address", () => {
    expect(kindPath("production", 12)).toBe("/hr/increment/production?employee=12");
    expect(kindPath("staff")).toBe("/hr/increment/staff");
    expect(employeeFromSearch("?employee=12")).toBe(12);
    expect(employeeFromSearch("?employee=x")).toBeNull();
    expect(employeeFromSearch("")).toBeNull();
    expect(kindOfEmployment("production")).toBe("production");
    expect(kindOfEmployment(null)).toBe("staff");
    expect(laterDate("2026-12-01", "2026-12-15")).toBe("2026-12-15");
    expect(laterDate(null, "2026-12-15")).toBe("2026-12-15");
  });
});
