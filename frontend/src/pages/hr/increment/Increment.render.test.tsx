import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Increment from "../Increment";

// The Promotion & Increment hub (owner 2026-12-04): no direct increment any more; the Overview shows the Staff and
// Production pages with their figures and approvers (a missing Factory Manager is said), and the History tab marks a
// production rate "/shift" and who approved a change.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  urls: [] as string[],
  user: { role: "hr", isSuperAdmin: true } as Record<string, unknown>,
  factoryManager: null as unknown,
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

const HISTORY = [
  {
    id: 1,
    employeeId: 12,
    employeeCode: "30012",
    employeeName: "Asha Kumar",
    previousSalary: 20000,
    newSalary: 22000,
    percent: 10,
    effectiveDate: "2026-11-01",
    notes: "Annual review",
    addedBy: "HR Admin",
    approvedBy: "Suresh Babu",
    payBasis: "monthly",
    department: "Stitching",
    designation: "Operator",
    branchName: "HO",
    employmentType: "staff",
  },
  {
    id: 2,
    employeeId: 14,
    employeeCode: "50014",
    employeeName: "Ravi S",
    previousSalary: 600,
    newSalary: 650,
    percent: 8.33,
    effectiveDate: "2026-11-02",
    notes: null,
    addedBy: "HR Admin",
    approvedBy: "Mani R",
    payBasis: "per_shift",
    department: "Weaving",
    designation: "Weaver",
    branchName: "HO",
    employmentType: "production",
  },
];

function server(url: string) {
  h.urls.push(url);
  if (url.startsWith("/api/increments/history")) return Promise.resolve({ results: HISTORY, total: 2 });
  if (url.endsWith("/overview")) {
    const production = url.includes("/production/");
    return Promise.resolve({
      kind: production ? "production" : "staff",
      counts: production
        ? { draft: 0, pending: 3, approved: 0, applied: 4, rejected: 1, cancelled: 0 }
        : { draft: 1, pending: 2, approved: 1, applied: 9, rejected: 0, cancelled: 0 },
      factoryManager: production ? h.factoryManager : null,
      linkDays: 7,
      approverRule: production ? "The Factory Manager approves." : "The employee's Department Head approves.",
    });
  }
  if (url.startsWith("/api/employees")) return Promise.resolve([]);
  return Promise.resolve([]);
}

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  h.urls = [];
  h.user = { role: "hr", isSuperAdmin: true };
  h.factoryManager = null;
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

async function mount() {
  window.history.replaceState(null, "", "/hr/increment");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(Increment))));
  await flush();
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const tabButton = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => text(b).startsWith(label)) ?? null;

describe("the Promotion & Increment hub", () => {
  it("opens on the Overview: both pages with their figures, no direct increment", async () => {
    await mount();
    expect(document.body.textContent).toContain("Promotion & Increment");
    expect(document.body.textContent).not.toContain("Apply increment");
    expect(text(q("overview-staff-pending"))).toContain("2");
    expect(text(q("overview-staff-applied"))).toContain("9");
    expect(text(q("overview-production-pending"))).toContain("3");
    expect(q("overview-staff-open")?.getAttribute("href")).toBe("/hr/increment/staff");
    expect(q("overview-production-open")?.getAttribute("href")).toBe("/hr/increment/production");
    expect(
      h.urls.some(
        (u) => u.startsWith("/api/increments") && u !== "/api/increments/history" && !u.endsWith("/overview"),
      ),
    ).toBe(false);
  });

  it("says when no Factory Manager is set, and names the one that is", async () => {
    await mount();
    expect(text(q("overview-no-factory-manager"))).toContain("No Factory Manager is set");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    h.factoryManager = { id: 9, code: "40009", name: "Mani R", designation: "Factory Manager", department: null };
    await mount();
    expect(text(q("overview-factory-manager"))).toContain("Mani R");
  });

  it("shows only the page a role may open", async () => {
    h.user = { role: "hr", permissions: { increment: "view", "increment.production": "hidden" } };
    await mount();
    expect(q("overview-staff")).not.toBeNull();
    expect(q("overview-production")).toBeNull();
  });

  it("marks a production rate per shift and who approved each change in History", async () => {
    await mount();
    act(() => {
      tabButton("History")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(text(q("increment-row-2"))).toContain("₹650/shift");
    expect(text(q("increment-approved-1"))).toBe("Approved by Suresh Babu");
  });
});
