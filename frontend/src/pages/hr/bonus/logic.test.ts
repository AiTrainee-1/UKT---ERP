import { describe, expect, it } from "vitest";
import type { BonusPreviewRow, BonusRow, BonusRules } from "./api";
import {
  departmentsOf,
  EMPTY_FILTER,
  filterPreview,
  filterRegister,
  fyLabelFor,
  money,
  pageOf,
  registerTotals,
  rowActions,
  rulesChips,
  yearChoices,
} from "./logic";
import { bonusPageOf, bonusPath, legacyBonusTarget, SETTINGS_PATH } from "./routes";

// Bonus management's arithmetic and wording (owner 2026-12-04): the rules chips of each category, the filters, the
// register totals, the status steps offered on a row, the financial year and the addresses of the hub and both pages.

const RULES: BonusRules = {
  percent: 8.33,
  minPercent: 8.33,
  maxPercent: 20,
  wageCeiling: 7000,
  eligibilityCeiling: 21000,
  minDaysWorked: 30,
  enforceMinDays: false,
  fyStartMonth: 4,
  base: "basic",
  includeLeavers: false,
  rounding: "paise",
};

const row = (over: Partial<BonusRow>): BonusRow => ({
  id: 1,
  employeeId: 1,
  employeeCode: "S001",
  employeeName: "Asha Kumar",
  department: "Accounts",
  employeeStatus: "active",
  leftDuringYear: false,
  financialYear: "2025-26",
  category: "staff",
  recordsConsidered: 12,
  daysWorked: 300,
  calculationBase: 84000,
  bonusPercentApplied: 8.33,
  bonusAmount: 6997.2,
  status: "calculated",
  notes: null,
  computedBy: "hr",
  createdAt: null,
  statusChangedAt: null,
  statusChangedBy: null,
  ...over,
});

const preview = (over: Partial<BonusPreviewRow>): BonusPreviewRow => ({
  employeeId: 1,
  employeeCode: "P001",
  employeeName: "Ravi",
  department: "Stitching",
  employmentType: "production",
  category: "production",
  employeeStatus: "active",
  leftDuringYear: false,
  monthlyWage: 9600,
  eligible: true,
  reason: null,
  notes: [],
  recordsConsidered: 26,
  daysWorked: 280,
  minDaysWorked: 30,
  meetsMinDays: true,
  calculationBase: 182000,
  bonusPercent: 8.33,
  bonusAmount: 15160.6,
  base: "gross",
  ...over,
});

describe("the rules chips", () => {
  it("say each rule in words, with the category's own wage base", () => {
    const chips = Object.fromEntries(rulesChips("staff", RULES).map((c) => [c.key, c.value]));
    expect(chips).toEqual({
      percent: "8.33%",
      wageCeiling: "₹7,000.00 a payslip",
      eligibilityCeiling: "₹21,000.00",
      minDaysWorked: "30 (not enforced)",
      base: "Basic on each payslip",
      fyStartMonth: "April",
      includeLeavers: "Left out",
      rounding: "To the paisa",
    });
    const production = Object.fromEntries(
      rulesChips("production", {
        ...RULES,
        base: "gross",
        enforceMinDays: true,
        includeLeavers: true,
        rounding: "rupee_up",
        fyStartMonth: 1,
      }).map((c) => [c.key, c.value]),
    );
    expect(production.base).toBe("Whole period pay on each payslip");
    expect(production.minDaysWorked).toBe("30");
    expect(production.includeLeavers).toBe("Included");
    expect(production.rounding).toBe("Up to the next rupee");
    expect(production.fyStartMonth).toBe("January");
  });
});

describe("money", () => {
  it("always shows the paise, as the payroll pages do", () => {
    expect([money(3498.6), money(1168.7), money(7507.5), money(0), money(104270.79)]).toEqual([
      "₹3,498.60",
      "₹1,168.70",
      "₹7,507.50",
      "₹0.00",
      "₹1,04,270.79",
    ]);
  });
});

describe("the filters", () => {
  const rows = [
    row({ id: 1, employeeCode: "S001", employeeName: "Asha Kumar", department: "Accounts", status: "calculated" }),
    row({ id: 2, employeeCode: "S002", employeeName: "Bala", department: "Stores", status: "approved" }),
    row({ id: 3, employeeCode: "S003", employeeName: "Chitra", department: null, status: "paid" }),
  ];

  it("find a register row by name or code, department and status", () => {
    expect(filterRegister(rows, EMPTY_FILTER).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(filterRegister(rows, { ...EMPTY_FILTER, search: " asha " }).map((r) => r.id)).toEqual([1]);
    expect(filterRegister(rows, { ...EMPTY_FILTER, search: "s002" }).map((r) => r.id)).toEqual([2]);
    expect(filterRegister(rows, { ...EMPTY_FILTER, department: "" }).map((r) => r.id)).toEqual([3]);
    expect(filterRegister(rows, { ...EMPTY_FILTER, state: "paid" }).map((r) => r.id)).toEqual([3]);
    expect(departmentsOf(rows)).toEqual(["", "Accounts", "Stores"]);
  });

  it("find a preview row by eligibility", () => {
    const people = [preview({ employeeCode: "P001" }), preview({ employeeCode: "P002", eligible: false })];
    expect(filterPreview(people, { ...EMPTY_FILTER, state: "eligible" }).map((r) => r.employeeCode)).toEqual(["P001"]);
    expect(filterPreview(people, { ...EMPTY_FILTER, state: "ineligible" }).map((r) => r.employeeCode)).toEqual([
      "P002",
    ]);
  });
});

describe("the register totals", () => {
  it("add the amounts by status, to the paisa", () => {
    const totals = registerTotals([
      row({ bonusAmount: 100.1, status: "calculated" }),
      row({ bonusAmount: 200.2, status: "approved" }),
      row({ bonusAmount: 0.3, status: "approved" }),
    ]);
    expect(totals.employees).toBe(3);
    expect(totals.total).toBe(300.6);
    expect(totals.average).toBe(100.2);
    expect(totals.byStatus.approved).toEqual({ count: 2, amount: 200.5 });
    expect(totals.byStatus.paid).toEqual({ count: 0, amount: 0 });
    expect(registerTotals([]).average).toBe(0);
  });
});

describe("the status steps of a row", () => {
  it("go one step forward, and one back", () => {
    expect(rowActions("calculated").map((a) => a.to)).toEqual(["approved"]);
    expect(rowActions("approved").map((a) => a.to)).toEqual(["paid", "calculated"]);
    expect(rowActions("paid").map((a) => a.to)).toEqual(["approved"]);
  });
});

describe("the financial year", () => {
  it("is labelled from the category's own first month", () => {
    expect(fyLabelFor(new Date(2026, 2, 31), 4)).toBe("2025-26");
    expect(fyLabelFor(new Date(2026, 3, 1), 4)).toBe("2026-27");
    expect(fyLabelFor(new Date(2026, 0, 1), 1)).toBe("2026-27");
    expect(fyLabelFor(new Date(2026, 11, 4), 1)).toBe("2026-27");
  });

  it("keeps the year asked for in the picker", () => {
    expect(yearChoices(["2026-27", "2025-26"], "2025-26")).toEqual(["2026-27", "2025-26"]);
    expect(yearChoices(["2026-27"], "2019-20")).toEqual(["2019-20", "2026-27"]);
    expect(yearChoices(["2026-27"], "")).toEqual(["2026-27"]);
  });
});

describe("paging", () => {
  it("never goes past the last page", () => {
    const rows = Array.from({ length: 30 }, (_, i) => i);
    expect(pageOf(rows, 2, 25)).toEqual({ rows: [25, 26, 27, 28, 29], pages: 2, page: 2 });
    expect(pageOf(rows, 9, 25).page).toBe(2);
    expect(pageOf([], 1, 25)).toEqual({ rows: [], pages: 1, page: 1 });
  });
});

describe("the addresses", () => {
  it("name the hub and the two pages, and each category's settings", () => {
    expect([bonusPath("overview"), bonusPath("staff"), bonusPath("production")]).toEqual([
      "/hr/bonus",
      "/hr/bonus/staff",
      "/hr/bonus/production",
    ]);
    expect(bonusPageOf("/hr/bonus/")).toBe("overview");
    expect(bonusPageOf("/HR/Bonus/Production?fy=2025-26")).toBe("production");
    expect(bonusPageOf("/hr/bonus/other")).toBeNull();
    expect(SETTINGS_PATH.staff).toBe("/hr/settings?tab=bonus#staff-bonus-percent");
    expect(SETTINGS_PATH.production).toBe("/hr/settings?tab=bonus#production-bonus-percent");
  });

  it("send the single Bonus page's old ?category= links to that category's page", () => {
    expect(legacyBonusTarget("?category=staff")).toBe("/hr/bonus/staff");
    expect(legacyBonusTarget("category=production&fy=2025-26")).toBe("/hr/bonus/production?fy=2025-26");
    expect(legacyBonusTarget("?category=all")).toBeNull();
    expect(legacyBonusTarget("")).toBeNull();
  });
});
