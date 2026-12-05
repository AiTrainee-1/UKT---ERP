import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SPLIT } from "@/lib/salary-split";
import { SalaryEditDialog } from "../employee-profile/dialogs";
import { PayrollFields } from "../factory-employees/PayrollFields";
import LockedSalary, { salaryIsSet } from "./LockedSalary";

// The fixed salary (owner 2026-12-04): once on record, a salary / rate is read-only on every edit path, with the way to
// Promotion & Increment; a salary still empty can be entered once. The server refuses a change anyway (salary_locked).

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), calls: [] as { url: string; init?: RequestInit }[] }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: { role: "hr", isSuperAdmin: true } }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

beforeEach(() => {
  vi.clearAllMocks();
  h.calls = [];
  h.fetch.mockImplementation((url: string, init?: RequestInit) => {
    h.calls.push({ url, init });
    return Promise.resolve({ ok: true, section: "salary", changes: [], profile: null });
  });
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
});

function mount(el: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, el)));
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

const SPLIT = {
  basic: 4000,
  da: 4000,
  retainingAllowance: 4000,
  otherAllowance: 2400,
  petrolAllowance: 2400,
  hra: 2400,
  specialAllowance: 2400,
  ca: 2400,
};

describe("LockedSalary", () => {
  it("knows a salary on record from an empty one", () => {
    expect(salaryIsSet(24000)).toBe(true);
    expect(salaryIsSet("650.00")).toBe(true);
    expect(salaryIsSet(0)).toBe(false);
    expect(salaryIsSet(null)).toBe(false);
    expect(salaryIsSet("")).toBe(false);
  });

  it("shows the salary read-only, its split and the way to the staff page", () => {
    mount(createElement(LockedSalary, { kind: "staff", employeeId: 12, amount: 24000, split: SPLIT }));
    expect(text(q("locked-salary-amount"))).toBe("₹24,000.00");
    expect(text(q("locked-salary-split"))).toContain("Basic₹4,000.00");
    expect(q("locked-salary-link")?.getAttribute("href")).toBe("/hr/increment/staff?employee=12");
    expect(document.querySelector("input")).toBeNull();
  });

  it("shows a production rate per shift with the way to the production page", () => {
    mount(createElement(LockedSalary, { kind: "production", employeeId: 14, amount: 650 }));
    expect(text(q("locked-salary-amount"))).toBe("₹650.00/shift");
    expect(q("locked-salary-link")?.getAttribute("href")).toBe("/hr/increment/production?employee=14");
  });
});

describe("Factory Employees: the payroll fields", () => {
  const form = {
    category: "staff" as const,
    payCycle: "" as const,
    salaryAmount: "24000",
    split: EMPTY_SPLIT,
    salaryPerShift: "",
  };

  it("show a salary on record read-only", () => {
    mount(
      createElement(PayrollFields, {
        form,
        onChange: () => {},
        problems: {},
        testId: "fe",
        locked: { employeeId: 12, amount: 24000, split: SPLIT },
      }),
    );
    expect(q("fe-salary")).toBeNull();
    expect(text(q("fe-locked-amount"))).toBe("₹24,000.00");
  });

  it("let an empty salary be entered", () => {
    mount(
      createElement(PayrollFields, {
        form: { ...form, salaryAmount: "" },
        onChange: () => {},
        problems: {},
        testId: "fe",
      }),
    );
    expect(q("fe-salary")).not.toBeNull();
    expect(q("fe-locked")).toBeNull();
  });
});

describe("Employee profile: Edit salary", () => {
  it("keeps a staff salary and its salary type read-only, with nothing to save", () => {
    mount(
      createElement(SalaryEditDialog, {
        employeeId: 12,
        data: { salaryType: "monthly", salaryAmount: 24000, salaryBreakup: SPLIT, salaryPerShift: null },
        employmentType: "staff",
        onClose: () => {},
      }),
    );
    expect(q("input-salaryAmount")).toBeNull();
    expect(text(q("locked-salary-amount"))).toBe("₹24,000.00");
    expect(text(q("edit-dialog-salary"))).toContain("The salary is changed through Promotion & Increment.");
    // the salary type is fixed when the employee is created (owner 2026-12-04): shown, not a control
    expect(q("input-salaryType")).toBeNull();
    expect(text(q("salary-type-fixed"))).toContain("Monthly");
    expect(text(q("salary-type-fixed"))).toContain("Fixed when the employee is created.");
    expect((q("edit-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps a production rate read-only, with nothing to save", () => {
    mount(
      createElement(SalaryEditDialog, {
        employeeId: 14,
        data: { salaryType: "weekly", salaryAmount: null, salaryPerShift: 650 },
        employmentType: "production",
        onClose: () => {},
      }),
    );
    expect(q("input-salaryPerShift")).toBeNull();
    expect(text(q("locked-salary-amount"))).toBe("₹650.00/shift");
    expect((q("edit-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets an empty rate be entered", () => {
    mount(
      createElement(SalaryEditDialog, {
        employeeId: 14,
        data: { salaryType: "weekly", salaryAmount: null, salaryPerShift: null },
        employmentType: "production",
        onClose: () => {},
      }),
    );
    expect(q("input-salaryPerShift")).not.toBeNull();
    expect(q("locked-salary")).toBeNull();
  });
});
