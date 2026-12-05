import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayrollBreakdown, PayrollBreakdownResponse } from "@/lib/api-client/custom-hooks";
import { BreakdownDrawer } from "./BreakdownDrawer";

// The salary Breakdown dialog of a payroll record in jsdom, with a fake server behind customFetch: what its Deductions say
// about PF, ESI and TDS. A payroll generated before the PF / ESI redesign keeps its fixed wording; a new one names the
// rate and the base payroll stored, and a TDS line appears only for an employee on the TDS list.

const h = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  // the dialog has no description of its own (long-standing): that warning is not news here, every other one gets through
  for (const level of ["warn", "error"] as const) {
    const report = console[level].bind(console);
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("Missing `Description`")) report(...args);
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
});

type Deductions = PayrollBreakdown["deductions"];

function staff(deductions: Partial<Deductions>): PayrollBreakdownResponse {
  return {
    payrollId: 1,
    employee: { id: 1, code: "E1", name: "Asha Kumar", employmentType: "staff", salary: 30000 },
    month: 10,
    year: 2026,
    salaryMode: "monthly",
    status: "pending",
    summary: { grossSalary: 30000, deductions: 3000, bonus: 0, netSalary: 27000 },
    breakdown: {
      type: "staff",
      days: [],
      summary: { totalWorkingDays: 26, presentDays: 26, effectivePaidDays: 26 },
      earnings: {
        monthlySalary: 30000,
        dailyRate: 1153.85,
        basic: 15000,
        hra: 6000,
        allowances: 9000,
        grossSalary: 30000,
      },
      deductions: { advances: 0, advanceDetails: [], total: 3000, ...deductions },
      netSalary: 27000,
    },
  };
}

function production(deductions: Partial<Deductions>): PayrollBreakdownResponse {
  return {
    payrollId: 1,
    employee: { id: 2, code: "P1", name: "Bala Worker", employmentType: "production", salary: 0 },
    month: 10,
    year: 2026,
    salaryMode: "shift",
    status: "pending",
    summary: { grossSalary: 3500, deductions: 500, bonus: 0, netSalary: 3000 },
    breakdown: {
      type: "production",
      salaryPerShift: 500,
      dateFrom: "2026-10-05",
      dateTo: "2026-10-11",
      days: [],
      summary: { daysWorked: 7, daysAbsent: 0, totalShifts: 7 },
      earnings: { totalShifts: 7, salaryPerShift: 500, grossSalary: 3500 },
      deductions: { advances: 0, advanceDetails: [], total: 500, ...deductions },
      netSalary: 3000,
    },
  };
}

async function open(answer: PayrollBreakdownResponse) {
  h.fetch.mockResolvedValue(JSON.parse(JSON.stringify(answer)));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  act(() =>
    root!.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(BreakdownDrawer, { payrollId: 1, onClose: vi.fn() }),
      ),
    ),
  );
  for (let i = 0; i < 100 && !document.body.textContent?.includes("Deductions"); i++) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
  }
}

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ").trim();
const tds = () => document.body.querySelector<HTMLElement>('[data-testid="breakdown-tds"]');

const STATUTORY = {
  category: "co_emp" as const,
  pfWages: 12500,
  pfRule: {
    id: "a",
    label: "PF below 25,000",
    basis: "basic",
    minAmount: 0,
    maxAmount: 25000,
    ratePercent: 12,
    amountTested: 10000,
  },
  esiRule: null,
};

describe("a staff payroll", () => {
  it("generated before the redesign keeps its fixed wording, and has no TDS line", async () => {
    await open(staff({ pf: 1800, pfRate: 12, esi: 225, esiRate: 0.75 }));
    expect(text()).toContain("PF (12% of Basic)");
    expect(text()).toContain("ESI (0.75% of Gross)");
    expect(text()).toContain("- ₹1,800");
    expect(tds()).toBeNull();
    expect(text()).not.toContain("TDS");
  });

  it("generated after it names the rate and the base payroll stored", async () => {
    await open(staff({ pf: 1500, pfRate: 12, statutory: STATUTORY }));
    expect(text()).toContain("PF (12% of ₹12,500.00)");
    expect(text()).not.toContain("PF (12% of Basic)");
    expect(text()).toContain("- ₹1,500");
    expect(text()).not.toContain("ESI"); // no ESI rule matched: no ESI line
    expect(tds()).toBeNull();
  });

  it("of a TDS employee shows TDS with its percentage and no PF or ESI", async () => {
    await open(
      staff({
        tds: 3000,
        tdsPercent: 10,
        statutory: { category: "tds", tds: { percent: 10, base: 30000, amount: 3000 } },
      }),
    );
    expect(text()).toContain("TDS (10%) of gross");
    expect(tds()!.textContent).toContain("- ₹3,000");
    expect(text()).not.toContain("PF (");
    expect(text()).not.toContain("ESI (");
  });

  it("takes the percentage from the statutory block when the deductions do not carry it", async () => {
    await open(staff({ tds: 1250, statutory: { category: "tds", tds: { percent: 12.5, base: 10000, amount: 1250 } } }));
    expect(tds()!.textContent).toContain("TDS (12.5%) of gross");
  });

  it("shows the Emergency Term Loan EMI as a line of its own, apart from the advance", async () => {
    await open(
      staff({
        advances: 1000,
        advanceDetails: [{ advanceId: 3, repaymentId: 9, amount: 1000 }],
        emergencyTermLoan: 3334,
        emergencyLoanDetails: [
          { loanId: 1, loanNumber: "ETL/2026/0001", repaymentId: 4, instalment: 2, of: 3, amount: 3334 },
        ],
      }),
    );
    const line = document.body.querySelector<HTMLElement>('[data-testid="breakdown-emergency-loan"]');
    expect(line!.textContent).toContain("Emergency Term Loan");
    expect(line!.textContent).toContain("ETL/2026/0001: EMI 2 of 3");
    expect(line!.textContent).toContain("- ₹3,334");
    expect(text()).toContain("Advance Recovery (1 advance)");
    expect(text()).toContain("- ₹1,000");
  });

  it("of a payroll from before the loans has no Emergency Term Loan line", async () => {
    await open(staff({ pf: 1800, pfRate: 12 }));
    expect(document.body.querySelector('[data-testid="breakdown-emergency-loan"]')).toBeNull();
    expect(text()).not.toContain("Emergency Term Loan");
  });
});

describe("a production payroll", () => {
  it("generated before the redesign keeps the PF / EF wording and the salary-band rule", async () => {
    await open(
      production({
        pf: 420,
        pfRate: 12,
        esi: 35,
        esiRate: 1,
        pfEfRule: { label: "Band 1", pfRate: 12, efRate: 1 },
      }),
    );
    expect(text()).toContain("rule: Band 1");
    expect(text()).toContain("PF (12%)");
    expect(text()).toContain("EF (1%)");
    expect(tds()).toBeNull();
  });

  it("generated after it says ESI (never EF), with the base, and shows TDS only for a TDS employee", async () => {
    await open(
      production({ pf: 210, pfRate: 12, esi: 13.13, esiRate: 0.75, statutory: { ...STATUTORY, pfWages: 1750 } }),
    );
    expect(text()).toContain("PF (12% of ₹1,750.00)");
    expect(text()).toContain("ESI (0.75% of ₹1,750.00)");
    expect(text()).not.toContain("EF (");
    expect(tds()).toBeNull();
  });

  it("shows the Per-Day Shift Salary and Others the rate split paid", async () => {
    const answer = production({});
    answer.breakdown!.salaryPerShift = 450;
    answer.breakdown!.earnings = {
      totalShifts: 7,
      salaryPerShift: 450,
      grossSalary: 3150,
      shiftSalaryRate: 350,
      othersRate: 100,
      shiftSalaryAmount: 2450,
      othersAmount: 700,
    };
    answer.breakdown!.rateSplit = {
      shiftSalary: 350,
      others: 100,
      overall: 450,
      shiftSalaryAmount: 2450,
      othersAmount: 700,
    };
    await open(answer);
    const cell = (id: string) => document.body.querySelector(`[data-testid="${id}"]`)?.textContent ?? "";
    expect(cell("breakdown-overall-rate")).toContain("₹450 / shift (350 + 100)");
    expect(cell("breakdown-shift-salary")).toContain("7 × ₹350");
    expect(cell("breakdown-shift-salary")).toContain("₹2,450");
    expect(cell("breakdown-others")).toContain("7 × ₹100");
    expect(cell("breakdown-others")).toContain("₹700");
  });

  it("of a row worked out before the salary structure shows the whole rate as Per-Day Shift Salary", async () => {
    await open(production({}));
    const cell = (id: string) => document.body.querySelector(`[data-testid="${id}"]`)?.textContent ?? "";
    expect(cell("breakdown-overall-rate")).toContain("₹500 / shift");
    expect(cell("breakdown-overall-rate")).not.toContain("+");
    expect(cell("breakdown-shift-salary")).toContain("7 × ₹500");
    expect(cell("breakdown-shift-salary")).toContain("₹3,500");
    expect(cell("breakdown-others")).toContain("₹0");
  });

  it("of a TDS employee has a Deductions block with just the TDS", async () => {
    await open(
      production({
        tds: 350,
        tdsPercent: 10,
        statutory: { category: "tds", tds: { percent: 10, base: 3500, amount: 350 } },
      }),
    );
    expect(text()).toContain("TDS (10%) of gross");
    expect(tds()!.textContent).toContain("- ₹350");
    expect(text()).not.toContain("PF (");
  });
});
