import { describe, expect, it } from "vitest";
import {
  ETL_DEFAULTS,
  etlChanges,
  etlFieldOf,
  etlFormOf,
  etlProblems,
  etlRulesOf,
  hasEtlProblems,
  tenureCap,
} from "./emergency-rules";

// Settings -> Loan & Advance -> Emergency Term Loan Rules (2026-12-05): the form's checks mirror rules.py clean (whole
// numbers in LIMITS), Save sends only what changed, the preview keeps a saved value while a box is wrong.

const saved = { ...ETL_DEFAULTS };

describe("the Emergency Term Loan rules form", () => {
  it("starts from the saved rules and has nothing to save", () => {
    const form = etlFormOf(saved);
    expect(form.maxTenureMonths).toBe("12");
    expect(etlProblems(form)).toEqual({});
    expect(etlChanges(saved, form)).toEqual({});
  });

  it("asks for whole numbers in range: 1 to 12 months, ₹0 to ₹10 crore, 0 to 120 months of service", () => {
    const p = etlProblems({
      ...etlFormOf(saved),
      maxTenureMonths: "0",
      minAmount: "100000001",
      minServiceMonths: "2.5",
    });
    expect(p).toEqual({
      maxTenureMonths: "Enter a whole number from 1 to 12.",
      minAmount: "Enter a whole number from 0 to 10,00,00,000.",
      minServiceMonths: "Enter a whole number from 0 to 120.",
    });
    expect(hasEtlProblems(p)).toBe(true);
    expect(etlProblems({ ...etlFormOf(saved), maxTenureMonths: "" }).maxTenureMonths).toBeDefined();
    expect(etlProblems({ ...etlFormOf(saved), maxTenureMonths: "10" }, 9).maxTenureMonths).toBe(
      "Enter a whole number from 1 to 9.",
    );
  });

  it("never lets the cap go above 12", () => {
    expect(tenureCap({ absoluteMaxMonths: 24 })).toBe(12);
    expect(tenureCap({ absoluteMaxMonths: 6 })).toBe(6);
    expect(tenureCap(null)).toBe(12);
  });

  it("sends only what changed, numbers as numbers", () => {
    const form = {
      ...etlFormOf(saved),
      maxTenureMonths: " 6 ",
      firstDeduction: "same" as const,
      oneOpenAtATime: false,
      minAmount: "abc",
    };
    expect(etlChanges(saved, form)).toEqual({ maxTenureMonths: 6, firstDeduction: "same", oneOpenAtATime: false });
  });

  it("previews with the saved value while a box is wrong", () => {
    const r = etlRulesOf({ ...etlFormOf(saved), maxTenureMonths: "40", minAmount: "2500" }, saved);
    expect(r.maxTenureMonths).toBe(12);
    expect(r.minAmount).toBe(2500);
  });

  it("knows the fields a refusal names", () => {
    expect(etlFieldOf("minServiceMonths")).toBe("minServiceMonths");
    expect(etlFieldOf("emiRounding")).toBe("emiRounding");
    expect(etlFieldOf("tl_min_amount")).toBeNull();
    expect(etlFieldOf(undefined)).toBeNull();
  });
});
