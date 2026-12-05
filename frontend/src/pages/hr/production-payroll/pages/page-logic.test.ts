import { describe, expect, it } from "vitest";
import { holdRow, joinerRow, movable, notIncludedRow, pagePayroll, skippedRow } from "./fixtures";
import {
  addBlock,
  addPeriodProblem,
  addSummary,
  finalizedNote,
  holdColumns,
  holdSummary,
  joinerWhy,
  matchesWhy,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  newJoinerColumns,
  notIncludedColumns,
  notIncludedShow,
  paidViaMissed,
  periodPhase,
  skippedColumns,
  skippedReason,
  unholdBlock,
  unholdProblem,
} from "./page-logic";

// The Production Payroll sub-pages' rules (owner 2026-12-03; no Confirm step since 2026-12-04): Hold / Unhold / Add only
// while the week is open, gone once it is finalized (Move to Missed Payroll only).

const LABEL = "Weekly 2 Feb - 8 Feb 2026";

describe("where the period stands", () => {
  it("is open or finalized from the page's answer or the week's status, whichever came", () => {
    expect(periodPhase(undefined, undefined)).toBeNull();
    expect(periodPhase({ finalized: false, frozen: false }, undefined)).toBe("open");
    expect(periodPhase(undefined, { state: "generated", locked: false, frozen: false })).toBe("open");
    // frozen = finalized since the Confirm step is gone (2026-12-04)
    expect(periodPhase({ finalized: false, frozen: true }, undefined)).toBe("finalized");
    expect(periodPhase(undefined, { state: "finalized", locked: true, frozen: true })).toBe("finalized");
    expect(periodPhase(undefined, { state: "paid" })).toBe("finalized");
    expect(periodPhase({ finalized: true, frozen: true }, { state: "generated" })).toBe("finalized");
  });
});

describe("Hold / Unhold / Add by the period's state", () => {
  const open = { phase: "open" as const, loading: false, label: LABEL };

  it("Unhold works while the period is open, for a login with the right", () => {
    expect(unholdProblem({ ...open, mayUnhold: true })).toBeNull();
    expect(unholdBlock([holdRow(1, "Asha", "PC-W1")], { ...open, mayUnhold: true })).toEqual({
      ids: [1],
      reason: null,
    });
    expect(unholdBlock([], { ...open, mayUnhold: true }).reason).toBe("Tick the workers to unhold first.");
    expect(unholdProblem({ ...open, mayUnhold: false })).toContain("Production Payroll -> Hold needs Edit");
  });

  it("a finalized period refuses them: its salaries can only go to Missed Payroll", () => {
    const finalized = { ...open, phase: "finalized" as const };
    expect(unholdProblem({ ...finalized, mayUnhold: true })).toContain("Move them to Missed Payroll");
    expect(addPeriodProblem({ ...finalized, mayAdd: true })).toContain("can no longer go back to This Period");
  });

  it("is closed while the period's status loads", () => {
    expect(unholdProblem({ phase: null, loading: true, label: LABEL, mayUnhold: true })).toBe(
      "Loading the period's status",
    );
  });

  it("Add to Payroll takes only the ticked workers who can be added, and says why when none can", () => {
    const ctx = { ...open, mayAdd: true };
    const ok = joinerRow(5, "Devi", "PC-M1");
    const no = joinerRow(6, "Ravi", "PC-M2", { canAdd: false, addProblem: "No salary per shift on the profile." });
    expect(addBlock([ok, no], ctx)).toEqual({ ids: [5], reason: null });
    expect(addBlock([no], ctx).reason).toBe("No salary per shift on the profile.");
    expect(addBlock([], ctx).reason).toBe("Tick the workers to add first.");
    expect(addPeriodProblem({ ...open, mayAdd: false })).toContain("New Joiners needs Edit");
  });

  it("the finalized note points to the next period's page to release or add later periods", () => {
    expect(finalizedNote("hold", LABEL)).toContain("unhold them from the next period's Hold page");
    expect(finalizedNote("new_joiners", LABEL)).toContain("add them from the next period's New Joiners page");
  });
});

describe("Move to Missed Payroll", () => {
  it("only once the period is finalized", () => {
    const row = holdRow(1, "Asha", "PC-W1");
    expect(moveBlock([row], { finalized: false, mayMove: true, label: LABEL })).toEqual({
      ids: [],
      reason: `Finalize ${LABEL} first: Move to Missed Payroll is for after the period is finalized.`,
    });
    expect(moveBlock([movable(row)], { finalized: true, mayMove: true, label: LABEL })).toEqual({
      ids: [1],
      reason: null,
    });
  });

  it("says why nobody of the ticked can be moved, and never without the Missed Payroll right", () => {
    const moved = holdRow(1, "Asha", "PC-W1", { moveProblem: "Already moved to Missed Payroll from this period." });
    expect(moveBlock([moved], { finalized: true, mayMove: true, label: LABEL }).reason).toBe(
      "Already moved to Missed Payroll from this period.",
    );
    expect(moveBlock([], { finalized: true, mayMove: true, label: LABEL }).reason).toBe(
      "Tick the workers to move first.",
    );
    expect(moveBlock([movable(moved)], { finalized: true, mayMove: false, label: LABEL }).reason).toBe(
      "Your role may not change the Missed Payroll page.",
    );
  });

  it("opens the Missed Payroll page's Production tab on the month", () => {
    expect(missedPayrollPath(2, 2026)).toBe("/hr/missed-payroll?month=2&year=2026&tab=production");
  });

  it("knows a held salary that was paid through Missed Payroll", () => {
    expect(paidViaMissed(holdRow(1, "Asha", "PC-W1"))).toBe(false);
    expect(paidViaMissed(holdRow(1, "Asha", "PC-W1", { payroll: pagePayroll(11, { source: "missed_payroll" }) }))).toBe(
      true,
    );
    expect(
      paidViaMissed(
        holdRow(1, "Asha", "PC-W1", {
          payroll: pagePayroll(11, { onHold: false }),
          missed: {
            id: 1,
            status: "paid",
            statusLabel: "Paid",
            month: 2,
            year: 2026,
            net: 3000,
            movedAt: null,
            movedBy: null,
            fromThisPeriod: true,
          },
        }),
      ),
    ).toBe(true);
  });
});

describe("the filters", () => {
  it("New Joiners: joined this period or moved from another cycle", () => {
    expect(joinerWhy("transfer")).toBe("transfer");
    expect(joinerWhy("odd")).toBe("all");
    expect(matchesWhy(joinerRow(5, "Devi", "PC-M1"), "new_joiner")).toBe(true);
    expect(matchesWhy(joinerRow(5, "Devi", "PC-M1"), "transfer")).toBe(false);
    expect(matchesWhy(joinerRow(5, "Devi", "PC-M1"), "all")).toBe(true);
  });

  it("Not Included opens on the ones who worked or were paid; Skipped reads its reason codes", () => {
    expect(notIncludedShow("")).toBe("relevant");
    expect(notIncludedShow("all")).toBe("all");
    expect(skippedReason("drafts")).toBe("drafts");
    expect(skippedReason("whatever")).toBe("all");
  });
});

describe("the answers, told back", () => {
  it("Hold and Unhold name who moved and who was refused", () => {
    const people = [
      { employeeId: 1, name: "Asha" },
      { employeeId: 2, name: "Bala" },
    ];
    const held = holdSummary(
      {
        cycle: "weekly",
        periodStart: "2026-02-02",
        periodEnd: "2026-02-08",
        hold: true,
        employees: 2,
        rowsChanged: 1,
        keptFrozen: 0,
        refused: [{ employeeId: 2, employeeCode: "PC-W2", name: "Bala", reason: "Already paid on Missed Payroll." }],
      },
      people,
      LABEL,
    );
    expect(held.title).toBe("1 salary on hold");
    expect(held.tone).toBe("warning");
    expect(held.lines[0]).toBe(`On hold from ${LABEL} on, until you press Unhold on the Hold page: Asha.`);
    expect(held.lines[1]).toBe("Not held: Bala: Already paid on Missed Payroll.");
    const released = holdSummary(
      {
        ...{ cycle: "weekly", periodStart: "", periodEnd: "" },
        hold: false,
        employees: 1,
        rowsChanged: 1,
        keptFrozen: 0,
        refused: [],
      },
      [people[0]],
      LABEL,
    );
    expect(released).toMatchObject({ title: "1 salary released", tone: "success" });
    expect(released.lines[0]).toContain("Back in This Period");
  });

  it("Add to Payroll and Move to Missed Payroll", () => {
    const added = addSummary(
      {
        cycle: "weekly",
        periodStart: "",
        periodEnd: "",
        added: [{ employeeId: 5, employeeCode: "PC-M1", name: "Devi" }],
        payrollIds: [25],
        refused: [],
      },
      LABEL,
    );
    expect(added).toMatchObject({ title: "1 worker added to the payroll", tone: "success" });
    const moved = moveSummary({
      cycle: "weekly",
      periodStart: "",
      periodEnd: "",
      month: 2,
      year: 2026,
      moved: [{ employeeId: 1, employeeCode: "PC-W1", name: "Asha", entryId: 9, month: 2, year: 2026 }],
      skipped: [],
    });
    expect(moved.title).toBe("1 worker moved to Missed Payroll");
    expect(moved.lines[0]).toContain("(February 2026)");
    const none = moveSummary({
      cycle: "weekly",
      periodStart: "",
      periodEnd: "",
      month: 2,
      year: 2026,
      moved: [],
      skipped: [],
    });
    expect(none).toMatchObject({ title: "Nobody was moved", tone: "danger" });
  });
});

describe("the exports", () => {
  it("hold says whether the salary was paid through Missed Payroll", () => {
    const worked = holdColumns().find((c) => c.key === "worked")!;
    expect(worked.value!(holdRow(1, "Asha", "PC-W1"))).toBe("Worked out, held");
    expect(worked.value!(holdRow(1, "Asha", "PC-W1", { payroll: null, notWorkedOut: true }))).toBe(
      "Not worked out yet",
    );
    expect(worked.value!(holdRow(1, "Asha", "PC-W1", { payroll: pagePayroll(11, { source: "missed_payroll" }) }))).toBe(
      "Paid through Missed Payroll",
    );
  });

  it("carries the Per-Day Shift Salary and Others: the profile's rates and what the payslip paid", () => {
    const cols = holdColumns();
    const cell = (key: string, row: ReturnType<typeof holdRow>) => cols.find((c) => c.key === key)!.value!(row);
    const split = holdRow(1, "Asha", "PC-W1", {
      productionSplit: { shiftSalary: 400, others: 100, overall: 500, recorded: true },
      payroll: pagePayroll(11, {
        gross: 3500,
        rateSplit: { shiftSalary: 400, others: 100, overall: 500, shiftSalaryAmount: 2800, othersAmount: 700 },
      }),
    });
    expect(cell("shiftSalaryRate", split)).toBe(400);
    expect(cell("othersRate", split)).toBe(100);
    expect(cell("shiftSalaryAmount", split)).toBe(2800);
    expect(cell("othersAmount", split)).toBe(700);
    // nothing recorded / a payslip from before: the whole rate and gross are Per-Day Shift Salary, Others 0
    const old = holdRow(1, "Asha", "PC-W1", { payroll: pagePayroll(11, { gross: 3500 }) });
    expect(cell("shiftSalaryRate", old)).toBe(500);
    expect(cell("othersRate", old)).toBe(0);
    expect(cell("shiftSalaryAmount", old)).toBe(3500);
    expect(cell("othersAmount", old)).toBe(0);
    expect(cell("shiftSalaryAmount", holdRow(1, "Asha", "PC-W1", { payroll: null }))).toBeNull();
  });

  it("each page has the shared head, the payroll figures and the Missed Payroll tail", () => {
    for (const cols of [holdColumns(), newJoinerColumns(), notIncludedColumns()]) {
      const keys = cols.map((c) => c.key);
      expect(keys.slice(0, 2)).toEqual(["code", "name"]);
      expect(keys).toContain("salaryPerShift");
      expect(keys).toContain("net");
      expect(keys.slice(-2)).toEqual(["missed", "missedNet"]);
    }
    const why = newJoinerColumns().find((c) => c.key === "why")!;
    expect(why.value!(joinerRow(5, "Devi", "PC-M1"))).toBe("Joined on 4 Feb 2026");
    const skipped = skippedColumns();
    expect(skipped.find((c) => c.key === "reasonType")!.value!(skippedRow(3, "Esha", "PC-N1"))).toBe(
      "No salary per shift",
    );
    expect(notIncludedColumns().find((c) => c.key === "relevant")!.value!(notIncludedRow(7, "Kavi", "PC-X1"))).toBe(
      "Yes",
    );
  });
});
