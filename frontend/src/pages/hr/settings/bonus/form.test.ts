import { describe, expect, it } from "vitest";
import type { BonusRules } from "@/pages/hr/bonus/api";
import { actWarning, BASE_CHOICES, changesOf, errorsOf, formOf, hasErrors, lastChangedText, payloadOf } from "./form";

// Settings -> Bonus, one category's form (2026-12-04): the boxes start from the saved values, the server's checks are made
// before a Save (the band, the rate inside it only when the rate or the band changes), a Save sends only what changed,
// the confirmation says each change in words, and a rate outside the Act is a warning, never a refusal.

const SAVED: BonusRules = {
  percent: 8.33,
  minPercent: 8.33,
  maxPercent: 20,
  wageCeiling: 7000,
  eligibilityCeiling: 21000,
  minDaysWorked: 30,
  enforceMinDays: false,
  fyStartMonth: 4,
  base: "gross",
  includeLeavers: false,
  rounding: "paise",
};

describe("the form", () => {
  const saved = formOf(SAVED);

  it("starts from the saved values, as text boxes", () => {
    expect(saved).toEqual({
      percent: "8.33",
      minPercent: "8.33",
      maxPercent: "20",
      wageCeiling: "7000",
      eligibilityCeiling: "21000",
      minDaysWorked: "30",
      enforceMinDays: false,
      fyStartMonth: "4",
      base: "gross",
      includeLeavers: false,
      rounding: "paise",
    });
    expect(BASE_CHOICES.staff[0]).toBe("basic");
    expect(BASE_CHOICES.production[0]).toBe("gross");
  });

  it("refuses what the server refuses, and keeps the rate inside the band", () => {
    expect(errorsOf(saved, saved)).toEqual({});
    expect(errorsOf({ ...saved, percent: "101", minDaysWorked: "2.5", wageCeiling: "-1" }, saved)).toEqual({
      percent: "Must be from 0 to 100.",
      minDaysWorked: "Use a whole number.",
      wageCeiling: "Must be 0 or more.",
    });
    expect(errorsOf({ ...saved, minPercent: "15", maxPercent: "10" }, saved).maxPercent).toBe(
      "The highest rate cannot be below the lowest.",
    );
    expect(errorsOf({ ...saved, percent: "25" }, saved).percent).toBe(
      "Must be between the lowest (8.33%) and the highest (20%) rate allowed.",
    );
    // widening the band on purpose allows the rate
    expect(hasErrors(errorsOf({ ...saved, percent: "25", maxPercent: "30" }, saved))).toBe(false);
    // a value left as saved is never judged
    const odd = formOf({ ...SAVED, percent: 30 });
    expect(errorsOf(odd, odd)).toEqual({});
  });

  it("warns, without refusing, about a rate or a band outside the Act", () => {
    expect(actWarning(saved)).toBeNull();
    expect(actWarning({ ...saved, percent: "5", minPercent: "5" })).toContain("8.33% to 20%");
    expect(actWarning({ ...saved, maxPercent: "25" })).toContain("8.33% to 20%");
  });

  it("sends only the changed keys, as the server takes them", () => {
    expect(payloadOf(saved, [])).toEqual({});
    expect(
      payloadOf({ ...saved, percent: " 12.5 ", includeLeavers: true, base: "basic", rounding: "rupee" }, [
        "percent",
        "includeLeavers",
        "base",
        "rounding",
      ]),
    ).toEqual({ percent: 12.5, includeLeavers: true, base: "basic", rounding: "rupee" });
  });

  it("says each change in words, in the category's own terms", () => {
    const form = { ...saved, percent: "12.5", base: "basic" as const, fyStartMonth: "1", enforceMinDays: true };
    expect(changesOf("production", ["percent", "base", "fyStartMonth", "enforceMinDays"], saved, form)).toEqual([
      { label: "Bonus rate", from: "8.33%", to: "12.5%" },
      { label: "Bonus wage base", from: "Whole period pay on each payslip", to: "Basic share of the pay (rate split)" },
      { label: "Financial year start month", from: "April", to: "January" },
      { label: "Leave out employees below the minimum", from: "Off", to: "On" },
    ]);
    expect(changesOf("staff", ["base"], { ...saved, base: "basic" }, { ...saved, base: "gross" })).toEqual([
      { label: "Bonus wage base", from: "Basic on each payslip", to: "Gross earned on each payslip" },
    ]);
    expect(changesOf("staff", ["wageCeiling"], saved, { ...saved, wageCeiling: "7507.5" })).toEqual([
      { label: "Wage ceiling", from: "₹7,000.00", to: "₹7,507.50" },
    ]);
  });

  it("says who last changed the values, and never names the upgrade that copied them", () => {
    expect(lastChangedText(null, null)).toBe("");
    expect(lastChangedText("hr.admin", null)).toBe(" Last changed by hr.admin.");
    expect(lastChangedText("hr.admin", "2026-12-05T06:30:00Z")).toBe(" Last changed by hr.admin on 5 Dec 2026.");
    expect(lastChangedText("migration 0216", "2026-12-04T06:30:00Z")).toBe(
      " Copied from the old bonus settings on 4 Dec 2026.",
    );
  });
});
