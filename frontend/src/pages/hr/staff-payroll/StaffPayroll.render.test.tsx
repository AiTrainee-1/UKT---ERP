import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayrollMonthStatus, PayrollRunItem, StaffPageCounts } from "@/lib/api-client/custom-hooks";
import StaffPayroll from "../StaffPayroll";
import { monthStatus, run } from "./month-workflow/fixtures";

// The Staff Payroll page shell in jsdom with a fake server behind customFetch (owner 2026-12-03): the Payroll tab's
// sub-tabs right under the page's tabs with their counts, the old addresses (?view=records opens This Month), each
// sub-tab's permission key, and This Month's Hold salary on a row (offered while the month is open, gone once it is
// confirmed, with Generate Payroll off and the reason).

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  user: { current: null as unknown },
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: h.user.current }),
}));
vi.mock("@/contexts/PayrollGenerationContext", () => ({
  usePayrollGeneration: () => ({
    isGenerating: false,
    showPipeline: false,
    progress: undefined,
    lastResult: null,
    triggerGenerate: vi.fn(),
    triggerGenerateProduction: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/lib/report-download", () => ({ downloadReportFile: vi.fn() }));
vi.mock("@/lib/payrollExcelExport", () => ({ exportPayrollToExcel: vi.fn() }));

const world = {
  status: monthStatus() as PayrollMonthStatus,
  counts: null as StaffPageCounts | null,
  /** The counts never answer (their loading placeholder). */
  countsPending: false,
  runs: [] as PayrollRunItem[],
  posts: [] as { url: string; body: unknown }[],
};

const COUNTS: StaffPageCounts = {
  month: 10,
  year: 2026,
  state: "open",
  generated: true,
  thisMonth: 2,
  hold: 1,
  newJoiners: 3,
  skipped: 0,
  notIncluded: 12,
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  h.user.current = null;
  world.status = monthStatus();
  world.counts = COUNTS;
  world.countsPending = false;
  world.runs = [
    run({ id: 7, employeeId: 70, employeeName: "Asha Kumar", employeeCode: "E001", departmentId: 1 }),
    run({ id: 8, employeeId: 80, employeeName: "Ravi Nair", employeeCode: "E002", departmentId: 1 }),
  ];
  world.posts = [];
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = url.split("?")[0];
    if (init?.method === "POST") {
      world.posts.push({ url: path, body: init.body ? JSON.parse(String(init.body)) : null });
      return { hold: true, month: 10, year: 2026, employees: 1, rowsChanged: 1, keptFrozen: 0 };
    }
    switch (path) {
      case "/api/payroll/month-status":
        return structuredClone(world.status);
      case "/api/payroll/pages/counts":
        return world.countsPending ? new Promise(() => {}) : structuredClone(world.counts);
      case "/api/payroll":
        return structuredClone(world.runs);
      case "/api/departments":
        return [{ id: 1, name: "Accounts", category: "staff" }];
      case "/api/payroll/issues":
        return {
          scope: {},
          detectedAt: null,
          summary: { employees: 2, employeesWithIssues: 0, total: 0, bySeverity: {}, byCode: [], byDepartment: [] },
          issues: [],
        };
      case "/api/payroll/rules":
        return { scope: {}, settings: [], employees: [] };
      case "/api/payroll-settings":
        return { companyName: "UK Textiles" };
      default:
        // the other sub-pages' own data never arrives here: they stay in their loading state (this tests the shell)
        return new Promise(() => {});
    }
  });
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
  window.history.replaceState(null, "", "/");
});

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null | undefined) =>
  act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function waitFor(check: () => boolean, what: string) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 4000)
      throw new Error(`timed out waiting for ${what}: ${text(document.body).slice(0, 300)}`);
    await settle(8);
  }
}
const params = () => Object.fromEntries(new URLSearchParams(window.location.search));

async function openPage(query = "") {
  window.history.replaceState(null, "", `/hr/payroll?month=10&year=2026${query}`);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(StaffPayroll))));
  await waitFor(() => !!q("view-hold-count") || !!q("staff-nothing-open"), "the sub-tabs");
}

const subTabs = () => [...document.body.querySelectorAll<HTMLElement>('[data-testid="view-switch"] [role="tab"]')];

describe("the Payroll tab's sub-tabs", () => {
  it("sit right under the page's tabs, in the owner's order, each with its count", async () => {
    await openPage();
    expect(subTabs().map((t) => t.dataset.testid)).toEqual([
      "view-this_month",
      "view-hold",
      "view-new_joiners",
      "view-skipped",
      "view-not_included",
      "view-rules",
    ]);
    expect(text(q("view-this_month"))).toBe("This Month2");
    expect(text(q("view-hold-count"))).toBe("1");
    expect(text(q("view-new_joiners-count"))).toBe("3");
    expect(text(q("view-skipped-count"))).toBe("0");
    expect(text(q("view-not_included-count"))).toBe("12");
    expect(q("view-rules-count")).toBeNull();
    // the row is part of the page's header, not of the tab's content: no third row of tabs
    expect(q("staff-payroll-tab")!.contains(q("view-switch"))).toBe(false);
    expect(q("view-this_month")!.getAttribute("aria-selected")).toBe("true");
    expect(q("staff-this-month")).not.toBeNull();
  });

  it("an old ?view=records address opens This Month", async () => {
    await openPage("&view=records");
    expect(q("view-this_month")!.getAttribute("aria-selected")).toBe("true");
    expect(q("staff-payroll-tab")!.dataset.view).toBe("this_month");
    expect(q("staff-this-month")).not.toBeNull();
  });

  it("the old ?view=skipped, not_included and rules addresses still open their pages", async () => {
    for (const view of ["skipped", "not_included", "rules"]) {
      await openPage(`&view=${view}`);
      expect(q(`view-${view}`)!.getAttribute("aria-selected")).toBe("true");
      expect(q("staff-payroll-tab")!.dataset.view).toBe(view);
      expect(q("staff-this-month")).toBeNull();
      act(() => root?.unmount());
      host?.remove();
    }
  });

  it("a click opens the page and keeps it in the address (This Month leaves the address clean)", async () => {
    await openPage();
    click(q("view-hold"));
    expect(params().view).toBe("hold");
    expect(q("staff-payroll-tab")!.dataset.view).toBe("hold");
    click(q("view-this_month"));
    expect(params().view).toBeUndefined();
    expect(q("staff-this-month")).not.toBeNull();
  });

  it("shows a placeholder on each count while the counts load", async () => {
    world.countsPending = true;
    window.history.replaceState(null, "", "/hr/payroll?month=10&year=2026");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(StaffPayroll))));
    await waitFor(() => !!q("staff-this-month"), "This Month");
    expect(q("view-hold-count")).toBeNull();
    expect(q("view-hold")!.querySelector(".animate-pulse")).not.toBeNull();
    // Rules has no count at all
    expect(q("view-rules")!.querySelector(".animate-pulse")).toBeNull();
  });

  it("a role that may not see Hold has no Hold sub-tab, and an address asking for it opens This Month", async () => {
    h.user.current = {
      id: 1,
      role: "hr",
      username: "clerk",
      permissions: { payroll: "edit", "payroll.hold": "hidden" },
    };
    await waitForUser("&view=hold");
    expect(q("view-hold")).toBeNull();
    expect(q("staff-payroll-tab")!.dataset.view).toBe("this_month");
  });

  it("a view-only role may still move between the sub-tabs (New Joiners is not a 'new' button)", async () => {
    h.user.current = { id: 1, role: "hr", username: "viewer", permissions: { payroll: "view" } };
    await waitForUser("");
    await waitFor(() => !!q("staff-export-bank"), "the bank file button");
    await settle(20);
    // the page is locked (the bank file is a change-making button) ...
    expect((q("staff-export-bank") as HTMLButtonElement).disabled).toBe(true);
    // ... but the sub-tabs only move between pages
    const newJoiners = q("view-new_joiners") as HTMLButtonElement;
    expect(newJoiners.disabled).toBe(false);
    click(newJoiners);
    expect(params().view).toBe("new_joiners");
  });
});

async function waitForUser(query: string) {
  window.history.replaceState(null, "", `/hr/payroll?month=10&year=2026${query}`);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(StaffPayroll))));
  await waitFor(() => !!q("view-this_month-count"), "the sub-tabs");
}

describe("This Month: Hold salary on a row", () => {
  it("is offered while the month is open and holds the salary until Unhold", async () => {
    await openPage();
    await waitFor(() => !!q("payroll-record-hold-7"), "the Hold action");
    click(q("payroll-record-hold-7"));
    expect(text(q("this-month-hold-dialog"))).toContain("Hold Asha Kumar's salary");
    expect(text(q("this-month-hold-consequence"))).toContain("Held until you press Unhold on the Hold page");
    const reason = q("this-month-hold-reason") as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reason, "Documents pending");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click(q("this-month-hold-yes"));
    await waitFor(() => world.posts.length > 0, "the hold");
    expect(world.posts).toEqual([
      {
        url: "/api/payroll/hold-employees",
        body: { month: 10, year: 2026, employeeIds: [70], hold: true, reason: "Documents pending" },
      },
    ]);
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Asha Kumar's salary is on hold" }));
  });

  it("is gone once the month is confirmed, with Mark as Cleared, and Generate Payroll says why it is off", async () => {
    world.status = monthStatus({
      state: "confirmed",
      confirmed: true,
      frozen: true,
      confirmedAt: "2026-11-08T05:00:00Z",
      confirmedBy: "Meena",
      can: { ...monthStatus().can, confirm: false, unconfirm: true, finalize: true, hold: false, markCleared: false },
    });
    await openPage();
    await waitFor(() => !!q("payroll-record-row-7") && q("month-workflow")?.dataset.state === "confirmed", "the rows");
    expect(q("payroll-record-hold-7")).toBeNull();
    expect(q("payroll-record-markpaid-7")).toBeNull();
    const generate = q("staff-generate-open") as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    expect(generate.parentElement!.title).toBe(
      "October 2026 is confirmed: press Undo confirm before generating it again",
    );
    expect(text(q("staff-month-locked"))).toBe("Confirmed: frozen");
  });

  it("is not offered to a role that may only view the records", async () => {
    h.user.current = {
      id: 1,
      role: "hr",
      username: "clerk",
      permissions: { payroll: "edit", "payroll.records": "view" },
    };
    await waitForUser("");
    await waitFor(() => !!q("payroll-record-row-7"), "the rows");
    expect(q("payroll-record-hold-7")).toBeNull();
  });
});
