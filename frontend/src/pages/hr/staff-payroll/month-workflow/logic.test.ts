import { describe, expect, it } from "vitest";
import { bankFileRows, isBankFileEligible } from "@/lib/payrollExcelExport";
import { monthStatus, run } from "./fixtures";
import {
  FINALIZE_QUESTION,
  daysAfterFinalizing,
  elapsedLabel,
  elapsedShort,
  finalizeWarnings,
  skippedStatementQuery,
} from "./logic";

// The Staff Payroll month workflow's words (owner 2026-11-10, reworked 2026-12-03): the live timer's words, what the
// Finalize popup points out, and the bank files: the month's never pays a held or new employee, the skipped employees'
// pays ONLY them (and never twice). The stepper itself is tested in ../this-month.

const NOW = new Date("2026-11-12T10:00:00Z");

describe("the live timer", () => {
  it("counts days, hours and minutes since finalizing", () => {
    expect(elapsedLabel("2026-11-10T07:48:00Z", NOW)).toBe("2 days 2 h 12 min");
    expect(elapsedLabel("2026-11-11T10:00:00Z", NOW)).toBe("1 day 0 h 0 min");
    expect(elapsedLabel("2026-11-12T06:05:00Z", NOW)).toBe("3 h 55 min");
    expect(elapsedLabel("2026-11-12T09:48:00Z", NOW)).toBe("12 min");
    expect(elapsedLabel("2026-11-12T09:59:40Z", NOW)).toBe("under a minute");
    expect(elapsedLabel(null, NOW)).toBe("—");
    expect(elapsedShort("2026-11-10T07:48:00Z", NOW)).toBe("2d 2h 12m");
    expect(elapsedShort("2026-11-12T06:05:00Z", NOW)).toBe("3h 55m");
  });

  it("never goes negative when the clock is behind the server", () => {
    expect(elapsedLabel("2026-11-12T10:05:00Z", NOW)).toBe("under a minute");
  });

  it("says how many days payment took", () => {
    expect(daysAfterFinalizing(0)).toBe("the same day as finalizing");
    expect(daysAfterFinalizing(1)).toBe("1 day after finalizing");
    expect(daysAfterFinalizing(3)).toBe("3 days after finalizing");
    expect(daysAfterFinalizing(null)).toBe("");
  });
});

describe("the Finalize popup", () => {
  it("asks the owner's question word for word", () => {
    expect(FINALIZE_QUESTION).toBe(
      "Are you sure you want to finalize this month's payroll? Once confirmed, payroll generation and recomputation will be permanently locked for this month.",
    );
  });

  it("points out what is still open, without blocking", () => {
    expect(finalizeWarnings(monthStatus())).toEqual([]);
    const s = monthStatus({
      monthEnded: false,
      counts: { ...monthStatus().counts, notCleared: 3, onHold: 1, newJoiners: 2 },
    });
    expect(finalizeWarnings(s)).toEqual([
      "October 2026 has not ended yet: days still to come are counted as absent.",
      "3 employees in the payroll are not Cleared yet.",
      "1 salary is on hold: not in the statement or the bank file; after finalizing they can be paid through Missed Payroll.",
      "2 new joiners are not added to the payroll: after finalizing they can only be paid through Missed Payroll.",
    ]);
  });
});

describe("the bank file", () => {
  it("never pays a salary on hold or a new joiner not added to the payroll", () => {
    expect(isBankFileEligible(run())).toBe(true);
    expect(isBankFileEligible(run({ onHold: true }))).toBe(false);
    expect(isBankFileEligible(run({ newJoinerParked: true }))).toBe(false);
    // released and paid on their own: their one-person file pays them
    expect(isBankFileEligible(run({ releasedFrom: "hold", paymentStatus: "paid" }))).toBe(true);
    // an older server sends no flags at all
    expect(isBankFileEligible({})).toBe(true);
  });
});

describe("the skipped employees' own bank file and statement (owner 2026-11-10)", () => {
  const MAIN = run({ id: 1, employeeCode: "M1" });
  const HELD = run({ id: 2, employeeCode: "H1", onHold: true });
  const NEW = run({ id: 3, employeeCode: "N1", newJoinerParked: true });
  const PAID = run({ id: 4, employeeCode: "P1", releasedFrom: "hold", paymentStatus: "paid" });
  const codes = (rows: { employeeCode?: string | null }[]) => rows.map((r) => r.employeeCode);

  it("pays ONLY the held and new employees not paid yet: never the main payroll, never someone already paid", () => {
    expect(codes(bankFileRows([MAIN, HELD, NEW, PAID], "skipped"))).toEqual(["H1", "N1"]);
    // a held salary somehow already paid is never paid again
    expect(bankFileRows([run({ onHold: true, paymentStatus: "paid" })], "skipped")).toEqual([]);
  });

  it("leaves the month's own file as it was: everyone but held and new", () => {
    expect(codes(bankFileRows([MAIN, HELD, NEW, PAID]))).toEqual(["M1", "P1"]);
    expect(codes(bankFileRows([MAIN, HELD, NEW, PAID], "payroll"))).toEqual(["M1", "P1"]);
  });

  it("asks the Report Center for the same statement, skipped employees only", () => {
    expect(skippedStatementQuery({ month: 10, year: 2026 }).toString()).toBe("period=2026-10&section=skipped");
  });
});
