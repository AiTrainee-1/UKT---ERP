import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayrollMonthStatus } from "@/lib/api-client/custom-hooks";
import { monthStatus } from "../month-workflow/fixtures";
import { FINALIZE_QUESTION } from "../month-workflow/logic";
import { WorkflowStepper } from "./WorkflowStepper";

// This Month's workflow stepper in jsdom (owner 2026-12-03): the four steps, ONE button for the next step per state
// (Confirm, Finalize, Mark as Paid), the way back with a reason (Undo confirm, Unlock), what a unit login sees, and the
// server's own words when it refuses.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn() }));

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
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

let root: Root | null = null;
let host: HTMLElement | null = null;
const posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  posts.length = 0;
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    posts.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === "/api/payroll/month-paid") return { ...monthStatus({ state: "paid" }), employeesPaid: 118 };
    return monthStatus();
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
});

function mount(status: PayrollMonthStatus | undefined) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(WorkflowStepper, { status }))));
}

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null) => act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const typeReason = (id: string, value: string) => {
  const box = q(id) as HTMLTextAreaElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const next = () => q("month-next-action") as HTMLButtonElement | null;
const stepStates = () =>
  ["generated", "confirmed", "finalized", "paid"].map((k) => q(`month-step-${k}`)?.dataset.state ?? "missing");

const can = (over: Partial<PayrollMonthStatus["can"]> = {}) => ({ ...monthStatus().can, ...over });
const confirmedStatus = (over: Partial<PayrollMonthStatus> = {}) =>
  monthStatus({
    state: "confirmed",
    confirmed: true,
    frozen: true,
    confirmedAt: "2026-11-08T05:00:00Z",
    confirmedBy: "Meena",
    can: can({ confirm: false, unconfirm: true, finalize: true, hold: false }),
    ...over,
  });
const finalizedStatus = (over: Partial<PayrollMonthStatus> = {}) =>
  confirmedStatus({
    state: "finalized",
    locked: true,
    finalizedAt: "2026-11-10T07:48:00Z",
    finalizedBy: "Admin",
    can: can({ confirm: false, finalize: false, markPaid: true, hold: false, unlock: true }),
    ...over,
  });

describe("an open month", () => {
  it("shows the four steps with Confirmed next, and Confirm as the one button", () => {
    mount(monthStatus());
    expect(stepStates()).toEqual(["done", "current", "upcoming", "upcoming"]);
    expect(next()!.dataset.action).toBe("confirm");
    expect(text(next())).toBe("Confirm");
    expect(q("month-unconfirm-open")).toBeNull();
    expect(q("month-unlock-open")).toBeNull();
  });

  it("Confirm says what it does, then confirms the month on Yes", async () => {
    mount(monthStatus({ counts: { ...monthStatus().counts, notCleared: 2 } }));
    click(next());
    expect(text(q("month-confirm-points"))).toContain("All 120 records on This Month are marked Cleared (2 are not");
    expect(text(q("month-confirm-points"))).toContain("refused until someone presses Undo confirm");
    click(q("month-confirm-yes"));
    await settle();
    await settle();
    expect(posts).toEqual([{ url: "/api/payroll/month-confirm", body: { month: 10, year: 2026 } }]);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "October 2026 payroll is confirmed" }));
    expect(q("month-confirm-dialog")).toBeNull();
  });

  it("shows the server's own words when Confirm is refused", async () => {
    h.fetch.mockRejectedValueOnce(new Error("HTTP 409 Conflict: A payroll run is in progress."));
    mount(monthStatus());
    click(next());
    click(q("month-confirm-yes"));
    await settle();
    await settle();
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not confirm the month",
        description: "A payroll run is in progress.",
        variant: "destructive",
      }),
    );
    expect(q("month-confirm-dialog")).not.toBeNull();
  });

  it("has nothing to press before the month is generated", () => {
    mount(
      monthStatus({ firstGeneratedAt: null, lastComputedAt: null, counts: { ...monthStatus().counts, inPayroll: 0 } }),
    );
    expect(stepStates()[0]).toBe("current");
    expect(next()).toBeNull();
  });
});

describe("a confirmed month", () => {
  it("offers Finalize with the owner's question, and finalizes on Yes", async () => {
    mount(confirmedStatus());
    expect(stepStates()).toEqual(["done", "done", "current", "upcoming"]);
    expect(text(q("month-step-confirmed"))).toContain("By Meena · every record Cleared");
    expect(next()!.dataset.action).toBe("finalize");
    click(next());
    expect(text(q("month-finalize-dialog"))).toContain("Finalize: October 2026");
    expect(text(q("month-finalize-question"))).toBe(FINALIZE_QUESTION);
    click(q("month-finalize-yes"));
    await settle();
    await settle();
    expect(posts).toEqual([{ url: "/api/payroll/month-finalize", body: { month: 10, year: 2026 } }]);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "October 2026 payroll is finalized" }));
  });

  it("Undo confirm asks for a reason of a few letters, then opens the month again", async () => {
    mount(confirmedStatus());
    click(q("month-unconfirm-open"));
    const yes = q("month-unconfirm-yes") as HTMLButtonElement;
    expect(yes.disabled).toBe(true);
    typeReason("month-unconfirm-reason", "ok");
    expect((q("month-unconfirm-yes") as HTMLButtonElement).disabled).toBe(true);
    typeReason("month-unconfirm-reason", "  Late punches corrected ");
    click(q("month-unconfirm-yes"));
    await settle();
    await settle();
    expect(posts).toEqual([
      { url: "/api/payroll/month-unconfirm", body: { month: 10, year: 2026, reason: "Late punches corrected" } },
    ]);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "October 2026 payroll is open again" }));
  });

  it("a role without the Finalize right sees it off, with the reason", () => {
    mount(confirmedStatus({ can: can({ confirm: false, finalize: false, unconfirm: false, hold: false }) }));
    expect(next()!.disabled).toBe(true);
    expect(next()!.parentElement!.title).toContain("cannot finalize");
    expect(q("month-unconfirm-open")).toBeNull();
  });
});

describe("a finalized month", () => {
  it("offers Mark as Paid, which asks first and then marks the month paid", async () => {
    mount(finalizedStatus());
    expect(stepStates()).toEqual(["done", "done", "done", "current"]);
    expect(text(q("month-step-paid"))).toContain("Waiting for payment");
    expect(next()!.dataset.action).toBe("markPaid");
    click(next());
    expect(text(q("month-paid-question"))).toContain("Every employee in the payroll will be marked Paid");
    expect(text(q("month-paid-count"))).toBe("120 employees will be marked Paid.");
    click(q("month-paid-yes"));
    await settle();
    await settle();
    expect(posts).toEqual([{ url: "/api/payroll/month-paid", body: { month: 10, year: 2026 } }]);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: "118 employees marked Paid and told on their phone." }),
    );
  });

  it("Unlock (nothing paid yet) asks for a reason and takes the month back to Confirmed", async () => {
    mount(finalizedStatus());
    click(q("month-unlock-open"));
    expect(text(q("month-unlock-consequence"))).toContain("goes back to Confirmed");
    typeReason("month-unlock-reason", "A salary has to be corrected");
    click(q("month-unlock-yes"));
    await settle();
    await settle();
    expect(posts).toEqual([
      { url: "/api/payroll/month-unlock", body: { month: 10, year: 2026, reason: "A salary has to be corrected" } },
    ]);
  });
});

describe("a paid month", () => {
  it("is done: every step green, no button, locked for good", () => {
    mount(
      finalizedStatus({
        state: "paid",
        paidAt: "2026-11-13T09:00:00Z",
        paidBy: "Admin",
        daysToPay: 3,
        can: can({ confirm: false, finalize: false, markPaid: false, hold: false, unlock: false }),
      }),
    );
    expect(stepStates()).toEqual(["done", "done", "done", "done"]);
    expect(text(q("month-step-paid"))).toContain("By Admin · 3 days after finalizing");
    expect(next()).toBeNull();
    expect(q("month-unlock-open")).toBeNull();
    expect(text(q("month-workflow-paid"))).toBe("Paid: locked for good");
  });
});

describe("a unit login", () => {
  it("sees the steps read only, with one line saying why", () => {
    mount(monthStatus({ wholeCompany: false, can: can({ confirm: false }) }));
    expect(stepStates()).toEqual(["done", "current", "upcoming", "upcoming"]);
    expect(q("month-workflow-actions")).toBeNull();
    expect(next()).toBeNull();
    expect(text(q("month-workflow-readonly"))).toContain(
      "only a whole-company login can confirm, finalize or mark it paid",
    );
  });
});

it("waits while the status loads", () => {
  mount(undefined);
  expect(q("month-workflow-loading")).not.toBeNull();
  expect(q("month-workflow")).toBeNull();
});
