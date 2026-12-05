import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Revision, RevisionCheck } from "./api";
import RequestsPage from "./RequestsPage";

// The Staff / Production request pages (owner 2026-12-04) against fixture answers (customFetch is replaced): the open
// list with its figures and row actions, the raise form opened from the address with the approver or the reason nobody
// can approve, what it sends, a view-only role, and the Factory Manager warning on Production.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  calls: [] as { url: string; init?: RequestInit }[],
  user: { role: "hr", isSuperAdmin: true } as Record<string, unknown>,
  check: null as unknown,
  factoryManager: { id: 9, code: "40009", name: "Mani R", designation: "Factory Manager", department: null } as unknown,
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: h.user }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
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

const revision = (over: Partial<Revision>): Revision => ({
  id: 1,
  kind: "staff",
  type: "increment",
  typeLabel: "Increment",
  status: "pending",
  statusLabel: "Waiting for approval",
  employee: {
    id: 12,
    code: "30012",
    name: "Asha Kumar",
    department: "Stitching",
    designation: "Operator",
    branchName: "HO",
  },
  previousAmount: 20000,
  newAmount: 22000,
  changeAmount: 2000,
  changePercent: 10,
  amountUnit: "month",
  previousSplit: null,
  newSplit: null,
  effectiveDate: "2026-12-15",
  effectiveFromLabel: "December 2026 payroll onwards",
  reason: "Annual review",
  promotion: null,
  approver: { id: 4, code: "30004", name: "Suresh Babu", role: "hod", roleLabel: "Department Head" },
  requestedBy: "HR Admin",
  createdAt: "2026-12-04T10:00:00+05:30",
  submittedAt: "2026-12-04T10:00:00+05:30",
  decidedAt: null,
  decidedBy: null,
  decisionNote: null,
  appliedAt: null,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  link: null,
  trail: [{ at: "2026-12-04T10:00:00+05:30", action: "submitted", by: "HR Admin", note: null }],
  canEdit: false,
  canSubmit: false,
  canCancel: true,
  canResend: true,
  payrollNote: null,
  ...over,
});

const OPEN = [
  revision({ id: 1 }),
  revision({
    id: 2,
    status: "draft",
    statusLabel: "Draft",
    employee: {
      id: 13,
      code: "30013",
      name: "Bala Murugan",
      department: "Cutting",
      designation: "Cutter",
      branchName: "HO",
    },
    canEdit: true,
    canSubmit: true,
    canResend: false,
  }),
];

const check = (over: Partial<RevisionCheck> = {}): RevisionCheck => ({
  employee: {
    id: 12,
    code: "30012",
    name: "Asha Kumar",
    department: "Stitching",
    designation: "Operator",
    departmentId: 3,
    designationId: 7,
    branchName: "HO",
    employmentType: "staff",
    currentAmount: 20000,
    currentSplit: null,
    status: "active",
  },
  approver: {
    id: 4,
    code: "30004",
    name: "Suresh Babu",
    role: "hod",
    roleLabel: "Department Head",
    hasEmail: true,
    hasPhone: false,
  },
  problem: null,
  problemCode: null,
  openRequest: null,
  lastEffectiveDate: null,
  earliestEffectiveDate: "2026-12-01",
  history: [],
  ...over,
});

function server(url: string, init?: RequestInit) {
  h.calls.push({ url, init });
  const kind = url.includes("/production/") ? "production" : "staff";
  if (url.endsWith("/overview")) {
    return Promise.resolve({
      kind,
      counts: { draft: 1, pending: 1, approved: 2, applied: 5, rejected: 0, cancelled: 0 },
      factoryManager: kind === "production" ? h.factoryManager : null,
      linkDays: 7,
      approverRule:
        kind === "production" ? "The Factory Manager approves." : "The employee's Department Head approves.",
    });
  }
  if (url.includes("/requests?")) return Promise.resolve({ results: kind === "staff" ? OPEN : [], total: 2 });
  if (url.includes("/check?")) return Promise.resolve(h.check ?? check());
  if (url.endsWith("/requests") && init?.method === "POST") {
    return Promise.resolve(revision({ id: 3, status: "pending" }));
  }
  if (url.startsWith("/api/employees")) {
    return Promise.resolve([
      {
        id: 12,
        employeeCode: "30012",
        firstName: "Asha",
        lastName: "Kumar",
        employmentType: "staff",
        status: "active",
      },
    ]);
  }
  return Promise.resolve([]);
}

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  h.calls = [];
  h.user = { role: "hr", isSuperAdmin: true };
  h.check = null;
  h.factoryManager = { id: 9, code: "40009", name: "Mani R", designation: "Factory Manager", department: null };
  h.fetch.mockImplementation(server);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  });

async function mount(kind: "staff" | "production", search = "") {
  window.history.replaceState(null, "", `/hr/increment/${kind}${search}`);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RequestsPage, { kind }))));
  await flush();
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null) => {
  expect(el, "element to click").not.toBeNull();
  act(() => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
function type(el: Element | null, value: string) {
  expect(el, "field to type in").not.toBeNull();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the Staff increments page", () => {
  it("lists the open requests, waiting first, with their figures and the actions HR may take", async () => {
    await mount("staff");
    expect(text(q("rev-stat-pending-value"))).toBe("1");
    expect(text(q("rev-stat-applied-value"))).toBe("5");
    const rows = [...document.querySelectorAll('[data-testid^="rev-row-"]')].map((r) => r.getAttribute("data-testid"));
    expect(rows).toEqual(["rev-row-1", "rev-row-2"]);
    expect(text(q("rev-row-1"))).toContain("₹20,000.00");
    expect(text(q("rev-row-1"))).toContain("+₹2,000.00 (+10%)");
    expect(text(q("rev-status-1"))).toBe("Waiting for approval");
    // a waiting request can be resent or cancelled; a draft can be sent or edited
    expect(q("rev-resend-1")).not.toBeNull();
    expect(q("rev-cancel-1")).not.toBeNull();
    expect(q("rev-submit-1")).toBeNull();
    expect(q("rev-submit-2")).not.toBeNull();
    expect(q("rev-edit-2")).not.toBeNull();
    expect(h.calls.some((c) => c.url.startsWith("/api/increments/staff/requests?status=open"))).toBe(true);
  });

  it("shows a request in full with its steps", async () => {
    await mount("staff");
    click(q("rev-view-1"));
    await flush();
    expect(text(q("revision-sheet-status"))).toBe("Waiting for approval");
    expect(text(q("revision-sheet-reason"))).toBe("Annual review");
    expect(text(q("revision-sheet-trail"))).toContain("Sent for approval");
  });

  it("opens the raise form for the employee in the address, names the approver and sends the request", async () => {
    await mount("staff", "?employee=12");
    expect(q("raise-dialog")).not.toBeNull();
    expect(text(q("raise-current-amount"))).toContain("₹20,000.00");
    expect(text(q("raise-approver"))).toContain("Suresh Babu");
    expect(text(q("raise-approver-contact"))).toBe("No phone on their profile: the link goes by email only.");
    type(q("raise-amount"), "22000");
    expect(text(q("raise-change"))).toBe("+₹2,000.00 (+10%)");
    type(q("raise-date"), "2026-12-15");
    type(q("raise-reason"), "Annual review");
    click(q("raise-send"));
    await flush();
    const post = h.calls.find((c) => c.url === "/api/increments/staff/requests" && c.init?.method === "POST");
    expect(post).toBeDefined();
    expect(JSON.parse(String(post!.init!.body))).toEqual({
      employeeId: 12,
      type: "increment",
      newAmount: "22000.00",
      effectiveDate: "2026-12-15",
      reason: "Annual review",
      submit: true,
    });
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Sent to Suresh Babu for approval" }));
  });

  it("does not send a request nobody can approve, and says why", async () => {
    h.check = check({
      approver: null,
      problem: "Asha Kumar (30012) has no Department Head, so nobody can approve this change.",
      problemCode: "no_approver",
    });
    await mount("staff", "?employee=12");
    expect(text(q("raise-blocked"))).toContain("has no Department Head");
    expect((q("raise-send") as HTMLButtonElement).disabled).toBe(true);
    // a draft can still be kept
    expect((q("raise-save-draft") as HTMLButtonElement).disabled).toBe(false);
  });

  it("stops a too-small increment before sending", async () => {
    await mount("staff", "?employee=12");
    type(q("raise-amount"), "19000");
    type(q("raise-date"), "2026-12-15");
    type(q("raise-reason"), "Annual review");
    click(q("raise-send"));
    await flush();
    expect(text(q("raise-dialog"))).toContain("An increment must raise the salary");
    expect(h.calls.some((c) => c.init?.method === "POST")).toBe(false);
  });

  it("only reads for a view-only role", async () => {
    h.user = { role: "hr", permissions: { increment: "view" } };
    await mount("staff", "?employee=12");
    expect(q("raise-dialog")).toBeNull();
    expect(q("raise-open")).toBeNull();
    expect(q("rev-view-1")).not.toBeNull();
    expect(q("rev-cancel-1")).toBeNull();
    expect(q("rev-submit-2")).toBeNull();
  });
});

describe("the Production increments page", () => {
  it("warns that nothing can be sent without a Factory Manager", async () => {
    h.factoryManager = null;
    await mount("production");
    expect(text(q("no-factory-manager"))).toContain("No Factory Manager is set");
    expect(text(q("rev-empty"))).toContain("Nothing open right now");
  });

  it("has no warning when the Factory Manager is set", async () => {
    await mount("production");
    expect(q("no-factory-manager")).toBeNull();
  });

  it("raises the Per-Day Shift Salary and Others; their total is the new Overall Shift Salary", async () => {
    const base = check();
    h.check = check({
      employee: {
        ...base.employee,
        employmentType: "production",
        currentAmount: 450,
        currentSplit: { shiftSalary: 350, others: 100, overall: 450, recorded: true },
      },
    });
    await mount("production", "?employee=12");
    expect(text(q("raise-current-split"))).toBe("Per-Day Shift Salary ₹350.00 + Others ₹100.00");
    // no amount / percentage choice for production: the two parts start from the current ones
    expect(q("raise-by")).toBeNull();
    expect(q("raise-amount")).toBeNull();
    expect((q("raise-psplit-shiftSalary") as HTMLInputElement).value).toBe("350.00");
    expect((q("raise-psplit-others") as HTMLInputElement).value).toBe("100.00");
    expect(text(q("raise-change"))).toBe("No change in the Overall Shift Salary");
    type(q("raise-psplit-shiftSalary"), "380");
    type(q("raise-psplit-others"), "120");
    expect(text(q("raise-psplit-overall"))).toContain("₹500.00");
    expect(text(q("raise-change"))).toContain("+₹50.00");
    expect(text(q("raise-change"))).toContain("on ₹450.00");
    type(q("raise-date"), "2026-12-15");
    type(q("raise-reason"), "Annual review");
    click(q("raise-send"));
    await flush();
    const post = h.calls.find((c) => c.url === "/api/increments/production/requests" && c.init?.method === "POST");
    expect(post).toBeDefined();
    expect(JSON.parse(String(post!.init!.body))).toEqual({
      employeeId: 12,
      type: "increment",
      newAmount: "500.00",
      newSplit: { shiftSalary: "380.00", others: "120.00" },
      effectiveDate: "2026-12-15",
      reason: "Annual review",
      submit: true,
    });
  });

  it("stops a production increment that does not raise the Overall Shift Salary", async () => {
    const base = check();
    h.check = check({
      employee: { ...base.employee, employmentType: "production", currentAmount: 450, currentSplit: null },
    });
    await mount("production", "?employee=12");
    // nothing recorded: the whole rate is the Per-Day Shift Salary
    expect(text(q("raise-current-split"))).toBe("Per-Day Shift Salary ₹450.00 + Others ₹0.00");
    type(q("raise-psplit-shiftSalary"), "400");
    type(q("raise-psplit-others"), "50");
    type(q("raise-date"), "2026-12-15");
    type(q("raise-reason"), "Annual review");
    click(q("raise-send"));
    await flush();
    expect(text(q("raise-amount-error"))).toContain("An increment must raise the Overall Shift Salary");
    expect(h.calls.some((c) => c.url === "/api/increments/production/requests" && c.init?.method === "POST")).toBe(
      false,
    );
  });
});
