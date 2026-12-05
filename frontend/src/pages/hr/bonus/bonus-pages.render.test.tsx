import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMdPage, type Fixtures, type RenderedPage } from "@/pages/md/testing/renderMdPage";
import type { BonusCategoryCard, BonusPreview, BonusRegister, BonusRow, BonusRulesSummary } from "./api";
import BonusCategoryPage from "./BonusCategoryPage";
import BonusHub from "./BonusHub";

// Bonus management (owner 2026-12-04) against a fake server: the hub's two category cards (years, live preview, rules,
// links), each category page on its own address calling only its own endpoints (register, preview when nothing is
// generated, Generate, a status change with its note, the status history, the Excel export), and what a role without
// the right to generate or to approve sees.

const { toast, download } = vi.hoisted(() => ({ toast: vi.fn(), download: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));
vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/lib/api-client/custom-hooks", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-hooks")>()),
  downloadAuthedFile: download,
}));

const rules = (category: "staff" | "production", over: Partial<BonusRulesSummary> = {}): BonusRulesSummary => ({
  category,
  percent: category === "staff" ? 8.33 : 10,
  minPercent: 8.33,
  maxPercent: 20,
  wageCeiling: 7000,
  eligibilityCeiling: 21000,
  minDaysWorked: 30,
  enforceMinDays: false,
  fyStartMonth: 4,
  base: category === "staff" ? "basic" : "gross",
  includeLeavers: false,
  rounding: "paise",
  branchOwn: [],
  warnings: [],
  ...over,
});

const year = (fy: string, over: Partial<BonusCategoryCard["years"][number]> = {}) => ({
  financialYear: fy,
  fyMonths: `Apr ${fy.slice(0, 4)} - Mar 20${fy.slice(5)}`,
  generated: false,
  status: null,
  employees: 0,
  total: 0,
  byStatus: null,
  ...over,
});

const SUMMARY: { categories: BonusCategoryCard[] } = {
  categories: [
    {
      category: "staff",
      label: "Staff",
      currentYear: "2026-27",
      rules: rules("staff"),
      years: [
        year("2026-27"),
        year("2025-26", {
          generated: true,
          status: "approved",
          employees: 2,
          total: 13994.4,
          byStatus: {
            calculated: { count: 0, amount: 0 },
            approved: { count: 2, amount: 13994.4 },
            paid: { count: 0, amount: 0 },
          },
        }),
      ],
      preview: {
        financialYear: "2026-27",
        totalEmployees: 3,
        totalEligible: 2,
        totalBonusAmount: 4664.8,
        avgBonusAmount: 2332.4,
        leavers: 0,
      },
      canEdit: true,
      canOpenSettings: true,
    },
    {
      category: "production",
      label: "Production",
      currentYear: "2026-27",
      rules: rules("production"),
      years: [year("2026-27")],
      preview: null,
      canEdit: true,
      canOpenSettings: false,
    },
  ],
};

const bonusRow = (over: Partial<BonusRow>): BonusRow => ({
  id: 12,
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
  createdAt: "2026-04-10T05:00:00Z",
  statusChangedAt: null,
  statusChangedBy: null,
  ...over,
});

const REGISTER: BonusRegister = {
  category: "staff",
  financialYear: "2025-26",
  fyMonths: "Apr 2025 - Mar 2026",
  fyOptions: ["2026-27", "2025-26", "2024-25"],
  currentYear: "2026-27",
  rules: rules("staff"),
  results: [
    bonusRow({}),
    bonusRow({
      id: 13,
      employeeId: 2,
      employeeCode: "S002",
      employeeName: "Bala",
      department: "Stores",
      status: "approved",
    }),
  ],
};

const PREVIEW: BonusPreview = {
  category: "production",
  financialYear: "2026-27",
  fyMonths: "Apr 2026 - Mar 2027",
  fyOptions: ["2026-27", "2025-26"],
  rules: rules("production"),
  results: [
    {
      employeeId: 7,
      employeeCode: "P007",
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
      recordsConsidered: 13,
      daysWorked: 140,
      minDaysWorked: 30,
      meetsMinDays: true,
      calculationBase: 91000,
      bonusPercent: 10,
      bonusAmount: 9100,
      base: "gross",
    },
    {
      employeeId: 8,
      employeeCode: "P008",
      employeeName: "Selvi",
      department: "Packing",
      employmentType: "production",
      category: "production",
      employeeStatus: "active",
      leftDuringYear: false,
      monthlyWage: 24600,
      eligible: false,
      reason: "Monthly wage ₹24,600 exceeds the ₹21,000 eligibility ceiling",
      notes: [],
      recordsConsidered: 13,
      daysWorked: 150,
      minDaysWorked: 30,
      meetsMinDays: true,
      calculationBase: 0,
      bonusPercent: 10,
      bonusAmount: 0,
      base: "gross",
    },
  ],
  totalEmployees: 2,
  totalEligible: 1,
  totalBonusAmount: 9100,
  avgBonusAmount: 9100,
  leavers: 0,
};

const superAdmin = { role: "hr", employeeId: null, name: "Test HR", isSuperAdmin: true, permissions: {} };

let page: RenderedPage | undefined;
/** Every write the page sent: [method, path, body]. */
let writes: [string, string, unknown][] = [];

const writing = (method: string, path: string, reply: unknown) => (_params: URLSearchParams, init?: RequestInit) => {
  if ((init?.method ?? "GET") === method)
    writes.push([method, path, init?.body ? JSON.parse(String(init.body)) : null]);
  return reply;
};

beforeEach(() => {
  toast.mockClear();
  download.mockReset();
  download.mockResolvedValue(undefined);
  writes = [];
});
afterEach(() => {
  page?.unmount();
  page = undefined;
  window.history.replaceState(null, "", "/");
});

async function open(path: string, fixtures: Fixtures, address = path) {
  window.history.replaceState(null, "", address);
  // the memory router carries the query string too (wouter memoryLocation): the page reads ?fy= from it
  page = await renderMdPage(
    path === "/hr/bonus" ? BonusHub : BonusCategoryPage,
    { "/api/auth/me": superAdmin, ...fixtures },
    { path: address },
  );
}

const q = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const text = (selector: string) => (q(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("/hr/bonus: the hub", () => {
  it("shows one card per category with its years, the live preview, its rules and its links", async () => {
    await open("/hr/bonus", { "/api/bonus/summary": SUMMARY });
    expect(q('[data-testid="bonus-hub"]')).not.toBeNull();
    const staff = text('[data-testid="bonus-card-staff"]');
    expect(staff).toContain("Staff bonus");
    expect(staff).toContain("Current financial year 2026-27");
    expect(text('[data-testid="bonus-preview-staff"]')).toContain("2 of 3 eligible, ₹4,664.80");
    const last = text('[data-testid="bonus-year-staff-2025-26"]');
    expect(last).toContain("All approved");
    expect(last).toContain("0 paid · 2 approved · 0 calculated");
    expect(last).toContain("₹13,994.40");
    expect(text('[data-testid="bonus-year-staff-2026-27"]')).toContain("Not generated");
    expect(q('[data-testid="bonus-open-staff"]')?.getAttribute("href")).toBe("/hr/bonus/staff");
    expect(q('[data-testid="bonus-open-production"]')?.getAttribute("href")).toBe("/hr/bonus/production");
    // each card's rules are its own
    expect(text('[data-testid="bonus-rules-staff"]')).toContain("8.33%");
    expect(text('[data-testid="bonus-rules-production"]')).toContain("10%");
    expect(text('[data-testid="bonus-rules-production"]')).toContain("Whole period pay on each payslip");
    // the settings link only where the login may open Settings
    expect(q('[data-testid="bonus-settings-link-staff"]')?.getAttribute("href")).toBe(
      "/hr/settings?tab=bonus#staff-bonus-percent",
    );
    expect(q('[data-testid="bonus-card-production"] [data-testid="bonus-settings-link-production"]')).toBeNull();
    expect(q('[data-testid="bonus-preview-production"]')).toBeNull();
    // the Act, collapsed
    expect(text('[data-testid="bonus-about-act"]')).not.toContain("Calculation ceiling");
    await page!.click('[data-testid="bonus-about-act"] button');
    expect(text('[data-testid="bonus-about-act"]')).toContain("Calculation ceiling");
    expect(page!.requests().filter((r) => r.startsWith("/api/bonus"))).toEqual(["/api/bonus/summary"]);
  });

  it("says so when neither page is open to the role", async () => {
    await open("/hr/bonus", { "/api/bonus/summary": { categories: [] } });
    expect(page!.text()).toContain("Neither bonus page is open to your role.");
  });
});

describe("/hr/bonus/staff: a generated register", () => {
  const fixtures = (): Fixtures => ({
    "/api/bonus/staff": REGISTER,
    "/api/bonus/staff/12": writing("PATCH", "/api/bonus/staff/12", bonusRow({ status: "approved" })),
    "/api/bonus/staff/generate": writing("POST", "/api/bonus/staff/generate", {
      category: "staff",
      financialYear: "2025-26",
      generated: 2,
      keptPaid: 1,
    }),
    "/api/bonus/staff/13/history": {
      id: 13,
      status: "approved",
      computedBy: "hr",
      createdAt: null,
      results: [
        {
          id: 5,
          fromStatus: "calculated",
          toStatus: "approved",
          changedBy: "accounts.head",
          changedAt: "2026-05-02T06:30:00Z",
          note: "Checked against the ledger",
        },
      ],
    },
  });

  it("opens the year in the address, lists the register with its totals and only asks for staff", async () => {
    await open("/hr/bonus/staff", fixtures(), "/hr/bonus/staff?fy=2025-26");
    expect(q('[data-testid="bonus-page-staff"]')).not.toBeNull();
    expect(text('[data-testid="bonus-title"]')).toBe("Staff bonus");
    expect(q('[data-testid="bonus-row-12"]')).not.toBeNull();
    expect(q('[data-testid="bonus-row-13"]')).not.toBeNull();
    expect(text('[data-testid="bonus-kpi-employees"]')).toContain("2");
    expect(text('[data-testid="bonus-kpi-total"]')).toContain("₹13,994.40");
    expect(text('[data-testid="bonus-row-12"]')).toContain("₹6,997.20");
    expect(text('[data-testid="bonus-kpi-approved"]')).toContain("1");
    expect(q('[data-testid="bonus-preview-note"]')).toBeNull();
    expect(q('[data-testid="bonus-settings-link-staff"]')?.getAttribute("href")).toBe(
      "/hr/settings?tab=bonus#staff-bonus-percent",
    );
    const asked = page!.requests().filter((r) => r.startsWith("/api/bonus"));
    expect(asked).toEqual(["/api/bonus/staff?financialYear=2025-26"]);
    // the search narrows the table
    await page!.type('[data-testid="bonus-search"]', "bala");
    expect(q('[data-testid="bonus-row-12"]')).toBeNull();
    expect(q('[data-testid="bonus-row-13"]')).not.toBeNull();
  });

  it("approves a row after asking, with the note, and shows a row's status history", async () => {
    await open("/hr/bonus/staff", fixtures(), "/hr/bonus/staff?fy=2025-26");
    // a calculated row can be approved; an approved one paid or sent back
    expect(q('[data-testid="bonus-action-approved-12"]')).not.toBeNull();
    expect(q('[data-testid="bonus-action-paid-12"]')).toBeNull();
    expect(q('[data-testid="bonus-action-paid-13"]')).not.toBeNull();
    expect(q('[data-testid="bonus-action-calculated-13"]')).not.toBeNull();
    await page!.click('[data-testid="bonus-action-approved-12"]');
    expect(text('[role="alertdialog"]')).toContain("Approve: Asha Kumar?");
    expect(text('[role="alertdialog"]')).toContain("Calculated -> Approved");
    await page!.type('[data-testid="bonus-status-note"]', "Checked");
    await page!.click('[data-testid="bonus-status-confirm"]');
    expect(writes).toEqual([["PATCH", "/api/bonus/staff/12", { status: "approved", note: "Checked" }]]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Asha Kumar: Approved" }));

    await page!.click('[data-testid="bonus-history-13"]');
    const history = text('[data-testid="bonus-history-dialog"]');
    expect(history).toContain("accounts.head");
    expect(history).toContain("Checked against the ledger");
  });

  it("generates the year again after asking, and says how many paid rows were kept", async () => {
    await open("/hr/bonus/staff", fixtures(), "/hr/bonus/staff?fy=2025-26");
    await page!.click('[data-testid="bonus-generate"]');
    await page!.click('[data-testid="bonus-generate-confirm"]');
    expect(writes).toEqual([["POST", "/api/bonus/staff/generate", { financialYear: "2025-26" }]]);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Generated the staff bonus for 2 employee(s)",
        description: "Financial year 2025-26. 1 paid row(s) were kept as they were.",
      }),
    );
  });

  it("exports the category's own register", async () => {
    await open("/hr/bonus/staff", fixtures(), "/hr/bonus/staff?fy=2025-26");
    await page!.click('[data-testid="bonus-export"]');
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0].slice(0, 2)).toEqual([
      "/api/bonus/staff/export?financialYear=2025-26",
      "staff-bonus-register-2025-26.xlsx",
    ]);
  });

  it("offers no Generate, Export or status step to a role without them", async () => {
    await open(
      "/hr/bonus/staff",
      {
        ...fixtures(),
        "/api/auth/me": {
          role: "hr",
          employeeId: null,
          name: "Clerk",
          isSuperAdmin: false,
          approvalMode: "explicit",
          approvals: {},
          permissions: { bonus: "view", "bonus.staff.generate": "hidden", "bonus.staff.export": "hidden" },
        },
      },
      "/hr/bonus/staff?fy=2025-26",
    );
    expect(q('[data-testid="bonus-row-12"]')).not.toBeNull();
    expect(q('[data-testid="bonus-generate"]')).toBeNull();
    expect(q('[data-testid="bonus-export"]')).toBeNull();
    expect(q('[data-testid="bonus-action-approved-12"]')).toBeNull();
    // the history stays open to read
    expect(q('[data-testid="bonus-history-12"]')).not.toBeNull();
  });
});

describe("/hr/bonus/production: a year not generated yet", () => {
  it("shows the live preview of production workers with the production rules, and asks only for production", async () => {
    await open("/hr/bonus/production", {
      "/api/bonus/production": { ...REGISTER, category: "production", rules: rules("production"), results: [] },
      "/api/bonus/production/calculate": PREVIEW,
    });
    expect(q('[data-testid="bonus-page-production"]')).not.toBeNull();
    expect(text('[data-testid="bonus-title"]')).toBe("Production bonus");
    expect(text('[data-testid="bonus-preview-note"]')).toContain("has not been generated yet");
    expect(q('[data-testid="bonus-preview-row-P007"]')).not.toBeNull();
    expect(text('[data-testid="bonus-preview-row-P008"]')).toContain("exceeds the ₹21,000 eligibility ceiling");
    expect(text('[data-testid="bonus-kpi-eligible"]')).toContain("1");
    expect(text('[data-testid="bonus-kpi-leavers"]')).toContain("Left out by the settings");
    expect(text('[data-testid="bonus-rules-production"]')).toContain("10%");
    expect(q('[data-testid="bonus-export"]')).toBeNull();
    expect(q('[data-testid="bonus-settings-link-production"]')?.getAttribute("href")).toBe(
      "/hr/settings?tab=bonus#production-bonus-percent",
    );
    const asked = page!.requests().filter((r) => r.startsWith("/api/bonus"));
    expect(asked.every((r) => r.startsWith("/api/bonus/production"))).toBe(true);
    expect(asked.some((r) => r.startsWith("/api/bonus/production/calculate"))).toBe(true);
  });
});
