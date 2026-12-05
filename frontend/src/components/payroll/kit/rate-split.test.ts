import { describe, expect, it } from "vitest";
import {
  hasOthers,
  partsText,
  plainAmount,
  profileSplit,
  rateSplitOf,
  rateSplitOfBreakdown,
  rateSplitOr,
  rateWithParts,
  splitAmounts,
  splitRateText,
} from "./rate-split";

const SPLIT = { shiftSalary: 350, others: 100, overall: 450, shiftSalaryAmount: 2100, othersAmount: 600 };

describe("rateSplitOfBreakdown", () => {
  it("reads the stored block of a payroll worked out with the salary structure", () => {
    expect(rateSplitOfBreakdown({ rateSplit: SPLIT, salaryPerShift: 450, earnings: { grossSalary: 2700 } })).toEqual(
      SPLIT,
    );
  });

  it("falls back to the whole rate as Per-Day Shift Salary for an older breakdown", () => {
    expect(rateSplitOfBreakdown({ salaryPerShift: 450, earnings: { salaryPerShift: 450, grossSalary: 2700 } })).toEqual(
      { shiftSalary: 450, others: 0, overall: 450, shiftSalaryAmount: 2700, othersAmount: 0 },
    );
    // the top-level rate when the earnings have none
    expect(rateSplitOfBreakdown({ salaryPerShift: 400, earnings: { grossSalary: 1000 } })?.shiftSalary).toBe(400);
    expect(rateSplitOfBreakdown(null)).toBeNull();
  });

  it("keeps null rates of a merged row", () => {
    const merged = { ...SPLIT, shiftSalary: null, others: null, overall: null };
    expect(rateSplitOfBreakdown({ rateSplit: merged, earnings: { grossSalary: 2700 } })).toEqual(merged);
    expect(splitRateText(merged)).toBe("—");
  });
});

describe("rateSplitOr / rateSplitOf / profileSplit", () => {
  it("prefers the row's own split, else the whole rate and gross", () => {
    expect(rateSplitOr(SPLIT, 999, 999)).toEqual(SPLIT);
    expect(rateSplitOr(null, 450, 2700)).toEqual({
      shiftSalary: 450,
      others: 0,
      overall: 450,
      shiftSalaryAmount: 2700,
      othersAmount: 0,
    });
    expect(rateSplitOf(undefined)).toBeNull();
    expect(rateSplitOf(SPLIT)).toEqual(SPLIT);
  });

  it("reads the profile's split, else the whole rate", () => {
    expect(profileSplit({ shiftSalary: 350, others: 100, overall: 450, recorded: true }, 450)).toEqual({
      shiftSalary: 350,
      others: 100,
      overall: 450,
    });
    expect(profileSplit(undefined, 450)).toEqual({ shiftSalary: 450, others: 0, overall: 450 });
    expect(profileSplit(null, null)).toEqual({ shiftSalary: null, others: null, overall: null });
  });
});

describe("formatting", () => {
  it("shows the parts only when Others is not 0", () => {
    expect(rateWithParts(450, 350, 100)).toBe("₹450 (350 + 100)");
    expect(rateWithParts(450, 350, 100, " / shift")).toBe("₹450 / shift (350 + 100)");
    expect(rateWithParts(450, 450, 0)).toBe("₹450");
    expect(rateWithParts(null, null, null)).toBe("—");
    expect(splitRateText(SPLIT)).toBe("₹450 (350 + 100)");
    expect(partsText(350.5, 99.5)).toBe("350.50 + 99.50");
    expect(plainAmount(12345)).toBe("12,345");
  });

  it("knows when Others pays something and gives the export cells", () => {
    expect(hasOthers(SPLIT)).toBe(true);
    expect(hasOthers({ others: 0, othersAmount: 0 })).toBe(false);
    expect(hasOthers(null)).toBe(false);
    expect(splitAmounts(SPLIT)).toEqual({ shift: 2100, others: 600 });
    expect(splitAmounts(null)).toEqual({ shift: null, others: null });
  });
});
