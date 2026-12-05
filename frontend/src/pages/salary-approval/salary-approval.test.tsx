import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SalaryApprovalData } from "./api";
import SalaryApproval from "./SalaryApproval";

// The approver's link page (owner 2026-12-04, no login): what it shows, Approve with a confirmation, Reject only with a
// reason, a request that can no longer be approved, and the links that do not open (expired, replaced, not valid).

const h = vi.hoisted(() => ({
  responses: [] as { status: number; body: unknown }[],
  calls: [] as { url: string; init?: RequestInit }[],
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

const TOKEN = "tok_0123456789abcdefghijklmnop";

const page = (over: Partial<SalaryApprovalData> = {}): SalaryApprovalData => ({
  company: "UK Textiles",
  state: "open",
  canDecide: true,
  canApprove: true,
  blockedReason: null,
  expiresAt: "2026-12-11T10:00:00+05:30",
  approver: { name: "Suresh Babu", roleLabel: "Department Head" },
  request: {
    id: 1,
    kind: "staff",
    type: "increment",
    typeLabel: "Increment",
    employee: { code: "30012", name: "Asha Kumar", department: "Stitching", designation: "Operator", branchName: "HO" },
    previousAmount: 20000,
    newAmount: 22000,
    changeAmount: 2000,
    changePercent: 10,
    amountUnit: "month",
    previousSplit: {
      basic: 3333.34,
      da: 3333.33,
      retainingAllowance: 3333.33,
      otherAllowance: 2000,
      petrolAllowance: 2000,
      hra: 2000,
      specialAllowance: 2000,
      ca: 2000,
    },
    newSplit: {
      basic: 3666.67,
      da: 3666.67,
      retainingAllowance: 3666.66,
      otherAllowance: 2200,
      petrolAllowance: 2200,
      hra: 2200,
      specialAllowance: 2200,
      ca: 2200,
    },
    effectiveDate: "2026-12-15",
    effectiveFromLabel: "December 2026 payroll onwards",
    reason: "Annual review",
    requestedBy: "HR Admin",
    createdAt: "2026-12-04T10:00:00+05:30",
    promotion: null,
    decidedAt: null,
    decidedBy: null,
    decisionNote: null,
  },
  history: [
    {
      effectiveDate: "2025-12-01",
      typeLabel: "Increment",
      previousAmount: 18000,
      newAmount: 20000,
      changePercent: 11.11,
      approvedBy: "Suresh Babu",
      status: "applied",
    },
  ],
  ...over,
});

beforeEach(() => {
  h.responses = [];
  h.calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      h.calls.push({ url, init });
      const next = h.responses.shift() ?? { status: 200, body: page() };
      return new Response(JSON.stringify(next.body), { status: next.status });
    }),
  );
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  });

async function mount() {
  window.history.replaceState(null, "", `/salary-approval/${TOKEN}`);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(SalaryApproval))));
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
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("the salary approval link", () => {
  it("shows the request: now and new, the change, the date, the reason, the split and the history", async () => {
    await mount();
    expect(h.calls[0].url).toContain(`/api/salary-approval/${TOKEN}`);
    expect(h.calls[0].init?.credentials).toBe("omit");
    expect(text(q("link-employee"))).toContain("Asha Kumar");
    expect(text(q("link-state"))).toBe("Waiting for your decision");
    expect(text(q("link-current"))).toBe("₹20,000.00");
    expect(text(q("link-new"))).toBe("₹22,000.00");
    expect(text(q("link-change"))).toBe("+₹2,000.00 (+10%)");
    expect(text(q("link-effective"))).toContain("December 2026 payroll onwards");
    expect(text(q("link-reason"))).toBe("Annual review");
    expect(text(q("link-split-basic"))).toContain("₹3,666.67");
    expect(text(q("link-history"))).toContain("approved by Suresh Babu");
  });

  it("production: the Per-Day Shift Salary and Others, now and new, adding up to the Overall Shift Salary", async () => {
    const production = page({
      request: {
        ...page().request,
        kind: "production",
        previousAmount: 450,
        newAmount: 500,
        changeAmount: 50,
        changePercent: 11.11,
        amountUnit: "shift",
        // nothing recorded before: the whole rate counted as the Per-Day Shift Salary
        previousSplit: null,
        newSplit: { shiftSalary: 380, others: 120, overall: 500, recorded: true },
      },
    });
    h.responses.push({ status: 200, body: production });
    await mount();
    expect(document.body.textContent).toContain("Current Overall Shift Salary");
    expect(document.body.textContent).toContain("Per-Day Shift Salary and Others");
    const cells = (id: string) => [...(q(id)?.querySelectorAll("td") ?? [])].map((td) => text(td));
    expect(cells("link-split-shiftSalary")).toEqual(["Per-Day Shift Salary", "₹450.00", "₹380.00"]);
    expect(cells("link-split-others")).toEqual(["Others", "₹0.00", "₹120.00"]);
    expect(cells("link-split-overall")).toEqual(["Overall Shift Salary", "₹450.00", "₹500.00"]);
    expect(q("link-split-basic")).toBeNull();
  });

  it("approves after a confirmation that says what happens", async () => {
    await mount();
    click(q("link-approve"));
    expect(text(q("link-dialog-approve"))).toContain("becomes ₹22,000.00 from December 2026 payroll onwards");
    h.responses.push({
      status: 200,
      body: page({
        state: "approved",
        canDecide: false,
        request: { ...page().request, decidedAt: "2026-12-04T11:00:00+05:30", decidedBy: "Suresh Babu" },
      }),
    });
    click(q("link-confirm"));
    await flush();
    const post = h.calls.find((c) => c.init?.method === "POST");
    expect(post?.url).toContain(`/api/salary-approval/${TOKEN}/decide`);
    expect(JSON.parse(String(post!.init!.body))).toEqual({ decision: "approve", note: "" });
    expect(text(q("link-outcome"))).toContain("Approved by Suresh Babu");
    expect(q("link-approve")).toBeNull();
  });

  it("rejects only with a reason", async () => {
    await mount();
    click(q("link-reject"));
    click(q("link-confirm"));
    expect(text(q("link-note-problem"))).toContain("at least 3 characters");
    expect(h.calls.some((c) => c.init?.method === "POST")).toBe(false);
    type(q("link-note"), "Not this year");
    h.responses.push({ status: 200, body: page({ state: "rejected", canDecide: false }) });
    click(q("link-confirm"));
    await flush();
    const post = h.calls.find((c) => c.init?.method === "POST");
    expect(JSON.parse(String(post!.init!.body))).toEqual({ decision: "reject", note: "Not this year" });
    expect(text(q("link-outcome"))).toContain("stays as it is");
  });

  it("can only be rejected when the effective period was finalized meanwhile", async () => {
    h.responses.push({
      status: 200,
      body: page({
        canApprove: false,
        blockedReason: "December 2026 payroll was finalized after the request was raised.",
      }),
    });
    await mount();
    expect(text(q("link-blocked"))).toContain("finalized");
    expect((q("link-approve") as HTMLButtonElement).disabled).toBe(true);
    expect((q("link-reject") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the server's refusal of a second decision", async () => {
    await mount();
    click(q("link-approve"));
    h.responses.push({
      status: 409,
      body: { error: "This link was already used to decide the request.", code: "link_used" },
    });
    h.responses.push({ status: 200, body: page({ state: "used", canDecide: false }) });
    click(q("link-confirm"));
    await flush();
    expect(text(q("link-outcome"))).toContain("already used");
  });

  it.each([
    [410, "link_expired", "This link has expired"],
    [410, "link_revoked", "This link was replaced"],
    [404, "link_invalid", "This link is not valid"],
  ])("explains a link that does not open (%s %s)", async (status, code, title) => {
    h.responses.push({ status, body: { error: "x", code } });
    await mount();
    expect(text(q("link-problem-title"))).toBe(title);
    expect(q("link-request")).toBeNull();
  });
});
