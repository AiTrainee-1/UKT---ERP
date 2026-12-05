import { describe, expect, it } from "vitest";
import {
  checkProductionSplit,
  defaultProductionSplit,
  overallOf,
  overallPaise,
  productionSplitFrom,
  productionSplitOrDefault,
  productionSplitText,
  sameProductionSplit,
  shortAmount,
  toProductionSplitBody,
} from "./production-split";

// The production salary structure (owner 2026-12-05): Overall Shift Salary = Per-Day Shift Salary + Others (350 + 100 =
// 450). Per-Day Shift Salary more than 0, Others 0 or more (blank = 0), at most two decimals, adding up exactly. The server
// (api/salary_revision/production_split.py) applies the same rules.

describe("defaultProductionSplit", () => {
  it("puts the whole rate in the Per-Day Shift Salary", () => {
    expect(defaultProductionSplit("650.50")).toEqual({ shiftSalary: "650.50", others: "0.00" });
    expect(defaultProductionSplit(450)).toEqual({ shiftSalary: "450.00", others: "0.00" });
  });
  it("has nothing for a missing or zero rate", () => {
    expect(defaultProductionSplit("")).toBeNull();
    expect(defaultProductionSplit("0")).toBeNull();
    expect(defaultProductionSplit("abc")).toBeNull();
    expect(defaultProductionSplit(null)).toBeNull();
  });
});

describe("overallOf", () => {
  it("adds the two parts to the paisa", () => {
    expect(overallOf({ shiftSalary: "350", others: "100" })).toBe("450.00");
    expect(overallOf({ shiftSalary: "350.10", others: "99.95" })).toBe("450.05");
    expect(overallPaise({ shiftSalary: "0.1", others: "0.2" })).toBe(30);
  });
  it("counts a blank Others as 0", () => {
    expect(overallOf({ shiftSalary: "350", others: "" })).toBe("350.00");
    expect(overallOf({ shiftSalary: "350" })).toBe("350.00");
  });
  it("is blank while a box is not a plain amount", () => {
    expect(overallOf({ shiftSalary: "", others: "100" })).toBe("");
    expect(overallOf({ shiftSalary: "35a", others: "100" })).toBe("");
    expect(overallOf({ shiftSalary: "350", others: "-1" })).toBe("");
  });
});

describe("checkProductionSplit", () => {
  it("accepts two valid parts (no rate to match)", () => {
    const c = checkProductionSplit({ shiftSalary: "350", others: "100" });
    expect(c).toMatchObject({ ok: true, message: null, overallPaise: 45000, difference: 0 });
    expect(checkProductionSplit({ shiftSalary: "450", others: "" }).ok).toBe(true);
  });
  it("needs the Per-Day Shift Salary above 0 and plain amounts", () => {
    expect(checkProductionSplit({ shiftSalary: "", others: "100" }).message).toBe("Enter the Per-Day Shift Salary.");
    expect(checkProductionSplit({ shiftSalary: "0", others: "450" }).fieldErrors.shiftSalary).toBe(
      "Must be more than 0",
    );
    expect(checkProductionSplit({ shiftSalary: "-5", others: "0" }).fieldErrors.shiftSalary).toBe("Cannot be negative");
    expect(checkProductionSplit({ shiftSalary: "350.123", others: "0" }).fieldErrors.shiftSalary).toBe(
      "Use a number with at most 2 decimals",
    );
    const neg = checkProductionSplit({ shiftSalary: "350", others: "-1" });
    expect(neg.fieldErrors.others).toBe("Cannot be negative");
    expect(neg.message).toBe("Others: Cannot be negative.");
  });
  it("must add up to a given Overall Shift Salary exactly", () => {
    expect(checkProductionSplit({ shiftSalary: "350", others: "100" }, "450").ok).toBe(true);
    const short = checkProductionSplit({ shiftSalary: "350", others: "50" }, "450");
    expect(short.ok).toBe(false);
    expect(short.difference).toBe(5000);
    expect(short.message).toBe(
      "Per-Day Shift Salary + Others make ₹400.00 but the Overall Shift Salary is ₹450.00; the two must add up to it exactly.",
    );
    expect(checkProductionSplit({ shiftSalary: "450", others: "1" }, 450).difference).toBe(-100);
  });
});

describe("productionSplitFrom", () => {
  it("reads the API shape", () => {
    expect(productionSplitFrom({ shiftSalary: 350, others: 100, overall: 450, recorded: true })).toEqual({
      shiftSalary: "350.00",
      others: "100.00",
    });
    expect(productionSplitFrom({ shiftSalary: 112.5 })).toEqual({ shiftSalary: "112.50", others: "0.00" });
  });
  it("reads the older eight-part shape: Basic = shift salary, the rest = Others", () => {
    expect(
      productionSplitFrom({
        basic: 500,
        da: 0,
        retainingAllowance: 0,
        otherAllowance: 0,
        petrolAllowance: 0,
        hra: 100,
        specialAllowance: 0,
        ca: 50,
      }),
    ).toEqual({ shiftSalary: "500.00", others: "150.00" });
  });
  it("has nothing for a missing or unreadable split", () => {
    expect(productionSplitFrom(null)).toBeNull();
    expect(productionSplitFrom({})).toBeNull();
    expect(productionSplitFrom({ shiftSalary: null })).toBeNull();
    expect(productionSplitFrom("350")).toBeNull();
  });
  it("falls back to the whole rate as the shift salary", () => {
    expect(productionSplitOrDefault(null, 600)).toEqual({ shiftSalary: "600.00", others: "0.00" });
    expect(productionSplitOrDefault(null, null)).toBeNull();
  });
});

describe("bodies and text", () => {
  it("sends exact decimal text, a blank Others as 0", () => {
    expect(toProductionSplitBody({ shiftSalary: "350", others: "100.5" })).toEqual({
      shiftSalary: "350.00",
      others: "100.50",
    });
    expect(toProductionSplitBody({ shiftSalary: "450", others: "" })).toEqual({
      shiftSalary: "450.00",
      others: "0.00",
    });
  });
  it("compares splits to the paisa", () => {
    expect(
      sameProductionSplit({ shiftSalary: "350", others: "100" }, { shiftSalary: "350.00", others: "100.00" }),
    ).toBe(true);
    expect(sameProductionSplit({ shiftSalary: "450", others: "" }, { shiftSalary: "450.00", others: "0" })).toBe(true);
    expect(sameProductionSplit({ shiftSalary: "350", others: "100" }, { shiftSalary: "400", others: "50" })).toBe(
      false,
    );
    expect(sameProductionSplit(null, { shiftSalary: "1", others: "0" })).toBe(false);
  });
  it("reads a split the short way", () => {
    expect(productionSplitText({ shiftSalary: 350, others: 100 })).toBe("350 + 100");
    expect(productionSplitText({ shiftSalary: 350.5, others: 99.5 }, 450)).toBe("350.50 + 99.50");
    // nothing to split: no split, or Others 0 (the whole rate is the Per-Day Shift Salary)
    expect(productionSplitText(null, 450)).toBeNull();
    expect(productionSplitText({ shiftSalary: 450, others: 0, recorded: true })).toBeNull();
    expect(productionSplitText(null, null)).toBeNull();
    expect(shortAmount(1250)).toBe("1,250");
    expect(shortAmount(112.5)).toBe("112.50");
  });
});
