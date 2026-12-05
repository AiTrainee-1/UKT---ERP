import { describe, expect, it } from "vitest";
import { checkProductionSplit, defaultProductionSplit, rebaseProductionSplit } from "./production-split";
import { EMPTY_SPLIT, type SplitValues } from "./salary-split";

// The production rate split (owner 2026-12-04): Basic + the optional others add up to the rate per shift exactly, Basic
// more than 0, no 50% + 50% rule. The server (api/salary_revision) applies the same rule.

const split = (over: Partial<SplitValues>): SplitValues =>
  ({ ...EMPTY_SPLIT, ...Object.fromEntries(Object.keys(EMPTY_SPLIT).map((k) => [k, "0"])), ...over }) as SplitValues;

describe("defaultProductionSplit", () => {
  it("puts the whole rate in Basic", () => {
    const d = defaultProductionSplit("650.50")!;
    expect(d.basic).toBe("650.50");
    expect(d.hra).toBe("0.00");
    expect(checkProductionSplit("650.50", d).ok).toBe(true);
  });
  it("has nothing for a missing or zero rate", () => {
    expect(defaultProductionSplit("")).toBeNull();
    expect(defaultProductionSplit("0")).toBeNull();
    expect(defaultProductionSplit("abc")).toBeNull();
  });
});

describe("rebaseProductionSplit", () => {
  it("keeps the others and lets Basic take the difference", () => {
    const r = rebaseProductionSplit(split({ basic: "500", hra: "100", ca: "50" }), "700")!;
    expect(r.basic).toBe("550.00");
    expect(r.hra).toBe("100.00");
    expect(r.ca).toBe("50.00");
    expect(checkProductionSplit("700", r).ok).toBe(true);
  });
  it("refuses when the others reach the new rate", () => {
    expect(rebaseProductionSplit(split({ basic: "100", hra: "400" }), "400")).toBeNull();
  });
  it("starts from the default when there is no split yet", () => {
    expect(rebaseProductionSplit(null, "600")?.basic).toBe("600.00");
  });
});

describe("checkProductionSplit", () => {
  it("accepts a split that adds up to the rate exactly", () => {
    const c = checkProductionSplit("600", split({ basic: "450", hra: "100", specialAllowance: "50" }));
    expect(c).toMatchObject({ ok: true, message: null, sumPaise: 60000, difference: 0 });
  });
  it("names the shortfall or the excess", () => {
    const short = checkProductionSplit("600", split({ basic: "450", hra: "100" }));
    expect(short.ok).toBe(false);
    expect(short.difference).toBe(5000);
    expect(short.message).toContain("add up to ₹550.00 but the rate is ₹600.00");
    expect(checkProductionSplit("600", split({ basic: "600", ca: "1" })).difference).toBe(-100);
  });
  it("needs Basic above 0 and plain amounts in every box", () => {
    expect(checkProductionSplit("600", split({ basic: "0", hra: "600" })).message).toBe(
      "Basic: Basic must be more than 0.",
    );
    expect(checkProductionSplit("600", split({ basic: "600", da: "" })).fieldErrors.da).toBe(
      "Enter an amount (0 if none)",
    );
    expect(checkProductionSplit("600", split({ basic: "600", da: "-1" })).fieldErrors.da).toBe("Cannot be negative");
    expect(checkProductionSplit("600", split({ basic: "599.999", da: "0.001" })).fieldErrors.basic).toBe(
      "Use a number with at most 2 decimals",
    );
  });
  it("asks for the rate first", () => {
    expect(checkProductionSplit("", split({ basic: "1" })).message).toContain("Enter the rate per shift");
  });
});
