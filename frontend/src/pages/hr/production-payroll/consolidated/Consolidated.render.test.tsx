import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ProductionPaymentBatch,
  WindowState,
  WindowStatus,
  WindowWeek,
  WindowWorker,
} from "@/lib/api-client/custom-hooks";
import { cyclesOf, payroll } from "../fixtures";
import {
  apiError,
  batchOf,
  choose,
  click,
  installBrowserStubs,
  must,
  params,
  q,
  tab,
  text,
  typeInto,
  waitFor,
} from "../harness";
import ConsolidatedCyclePage from "./ConsolidatedCyclePage";
import {
  ASHA_W,
  BALA_W,
  LATER,
  OLD_PERIOD,
  WEEK1,
  WEEK2,
  WINDOW,
  openWeekOf,
  weekOf,
  windowItemOf,
  windowStatusOf,
} from "./fixtures";

// The BiWeekly page (owner 2026-12-04: Weekly payroll is the single source of truth) in jsdom, with a fake server of the
// consolidated endpoints behind customFetch: no Generate anywhere, the window's weeks linked to the Weekly page, Finalize
// closed (or refused by the server) while a week is open with those weeks named and linked, Finalize -> Mark as Paid ->
// one payment batch, Unlock with a reason, one row per worker with the weeks behind it, Hold, History of the old
// per-cycle periods, and the first week missing in Settings.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), levels: {} as Record<string, string> }));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: null }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/lib/tab-access", async (original) => ({
  ...(await original<typeof import("@/lib/tab-access")>()),
  useLevel: () => (key: string) => h.levels[key] ?? "edit",
}));

const ROOT = "/api/payroll/production/consolidated";
const PAGE = "/hr/production-payroll/biweekly";
const LABEL = "BiWeekly 26 Jan - 8 Feb 2026";
const BODY = { cycle: "biweekly", ...WINDOW };

type Server = {
  state: WindowState;
  weeks: WindowWeek[];
  workers: WindowWorker[];
  batches: ProductionPaymentBatch[];
  /** Fields of the window's status a test sets over the derived ones. */
  over: Partial<WindowStatus>;
  /** Finalize answers 409 with these weeks (the server found them open). */
  refuse: WindowWeek[] | null;
  /** Paths (without the query) that fail with this status and body. */
  failing: Map<string, { status: number; body: unknown }>;
  requests: string[];
  writes: { method: string; url: string; body: Record<string, unknown> }[];
  unexpected: string[];
};

let server: Server;
let root: Root | null = null;
let host: HTMLElement | null = null;

const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const statusNow = () => ({ ...windowStatusOf(server.state, server.weeks), batches: server.batches, ...server.over });

function install() {
  server = {
    state: "ready",
    weeks: [weekOf(WEEK1), weekOf(WEEK2)],
    workers: [ASHA_W(), BALA_W()],
    batches: [],
    over: {},
    refuse: null,
    failing: new Map(),
    requests: [],
    writes: [],
    unexpected: [],
  };
  h.fetch.mockImplementation(async (url: string, options?: RequestInit) => {
    const method = (options?.method ?? "GET").toUpperCase();
    server.requests.push(url);
    const [path, query = ""] = url.split("?");
    const qs = new URLSearchParams(query);
    const failing = server.failing.get(path);
    if (failing) throw apiError(failing.status, failing.body);
    if (method === "POST") {
      const body = JSON.parse(String(options?.body ?? "{}")) as Record<string, unknown>;
      server.writes.push({ method, url, body });
      if (path === `${ROOT}/finalize`) {
        if (server.refuse) {
          throw apiError(409, {
            error: "Finalize every week of the window on the Weekly page first.",
            missingWeeks: server.refuse,
          });
        }
        server.state = "finalized";
        return copy(statusNow());
      }
      if (path === `${ROOT}/unlock`) {
        server.state = "ready";
        return copy(statusNow());
      }
      if (path === `${ROOT}/paid`) {
        const batch = batchOf({
          id: 80,
          code: "PPB-B-2026-02-001",
          cycle: "biweekly",
          ...WINDOW,
          paidOn: String(body.paidOn),
          totalNet: 6000,
        });
        server.batches = [batch];
        server.state = "paid";
        return copy({ ...statusNow(), rowsPaid: 2, batch });
      }
      if (path === `${ROOT}/hold`) {
        const ids = body.employeeIds as number[];
        server.workers = server.workers.map((w) =>
          ids.includes(w.employeeId) ? { ...w, held: !!body.hold, heldByStanding: !!body.hold } : w,
        );
        return copy({
          cycle: "biweekly",
          ...WINDOW,
          hold: !!body.hold,
          employees: ids.length,
          rowsChanged: 2 * ids.length,
          keptFrozen: 0,
          refused: [],
        });
      }
    }
    if (method === "GET") {
      switch (path) {
        case `${ROOT}/windows`:
          return copy({
            cycle: "biweekly",
            label: "BiWeekly",
            windowWeeks: 2,
            next: WINDOW,
            windows: [
              windowItemOf(LATER, "open", { ended: false, label: "9 Feb - 22 Feb 2026" }),
              windowItemOf(WINDOW, server.state, { isNext: true, label: "26 Jan - 8 Feb 2026", weeks: server.weeks }),
            ],
          });
        case `${ROOT}/window`:
          return copy({ ...statusNow(), periodStart: qs.get("periodStart"), periodEnd: qs.get("periodEnd") });
        case `${ROOT}/rows`: {
          const s = statusNow();
          return copy({
            cycle: "biweekly",
            ...WINDOW,
            label: "BiWeekly",
            periodLabel: s.periodLabel,
            weeks: s.weeks,
            counts: s.counts,
            totals: s.totals,
            workers: server.workers,
          });
        }
        case `${ROOT}/history`:
          return copy({ cycle: "biweekly", label: "BiWeekly", periods: [OLD_PERIOD] });
        case "/api/payroll/production/period-workflow":
          return copy(oldPeriodStatus());
        case "/api/payroll/production":
          return copy([
            payroll(501, 1, "Asha Worker", "PC-B1", {
              periodStart: OLD_PERIOD.periodStart,
              periodEnd: OLD_PERIOD.periodEnd,
              payCycle: "biweekly",
              status: "paid",
              finalSalary: 5600,
            }),
          ]);
        case "/api/payroll/production/cycles":
          return copy(cyclesOf());
        case "/api/payroll-settings":
          return { companyName: "UKTextiles" };
        case "/api/payroll/production/batch":
          return copy({ ...server.batches[0], rows: [], exports: [] });
      }
    }
    server.unexpected.push(`${method} ${url}`);
    throw apiError(404);
  });
}

/** The old per-cycle period as the period-workflow endpoint answers it (history: true, paid). */
const oldPeriodStatus = () => ({
  cycle: "biweekly",
  label: "BiWeekly",
  periodStart: OLD_PERIOD.periodStart,
  periodEnd: OLD_PERIOD.periodEnd,
  periodLabel: OLD_PERIOD.label,
  state: "paid",
  stateLabel: "Paid",
  locked: true,
  frozen: true,
  periodEnded: true,
  finalizedAt: "2025-11-24T10:00:00+05:30",
  finalizedBy: "Priya",
  paidAt: "2025-11-25T10:00:00+05:30",
  paidBy: "Priya",
  paidOn: "2025-11-25",
  daysToPay: 1,
  firstGeneratedAt: "2025-11-24T09:00:00+05:30",
  lastComputedAt: "2025-11-24T09:00:00+05:30",
  counts: {
    generated: 1,
    inPayroll: 1,
    notCleared: 0,
    parked: 0,
    newJoiners: 0,
    movedIn: 0,
    addedToPayroll: 0,
    paid: 1,
    notPaid: 0,
    mainNet: 5600,
    onHold: 0,
    missedPayroll: 0,
  },
  snapshot: null,
  finalizeBlockers: [],
  batches: [],
  wholeCompany: true,
  history: true,
  consolidatedClose: false,
  unlockBlocked: "Paid: locked for good.",
  can: {
    finalize: false,
    markPaid: false,
    addToPayroll: false,
    hold: false,
    unhold: false,
    adjust: false,
    markCleared: false,
    generate: false,
    unlock: false,
    moveToMissed: false,
    batches: true,
  },
});

function mount(url = PAGE, cycle: "biweekly" | "monthly" = "biweekly") {
  window.history.replaceState(null, "", url);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, staleTime: Infinity, gcTime: Infinity } },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(createElement(QueryClientProvider, { client }, createElement(ConsolidatedCyclePage, { cycle }))),
  );
}

function unmount() {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
  window.history.replaceState(null, "", "/");
}

/** Opens This Window and waits until the workflow and the workers are in. */
async function openWindow(url = PAGE) {
  mount(url);
  await waitFor(() => !!q("pcw-workflow") && !!q("pcw-row-1"), "the window");
}

const posts = () => server.writes.filter((w) => w.method === "POST");
const disabled = (id: string) => (must(id) as HTMLButtonElement).disabled;
const stepStates = () => ["weeks", "finalized", "paid"].map((k) => must(`pcw-step-${k}`).dataset.state ?? "");
const typeReason = (el: HTMLElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.clearAllMocks();
  h.levels = {};
  install();
});

afterEach(() => {
  expect(server.unexpected).toEqual([]);
  unmount();
});

describe("the BiWeekly page", () => {
  it("generates nothing: it pays windows of the Weekly payroll and links back to it", async () => {
    await openWindow();
    expect(q("production-payroll-biweekly")).not.toBeNull();
    expect(text(q("pcp-cycle-badge"))).toBe("BiWeekly");
    expect(text(q("pcw-blurb"))).toBe(
      "BiWeekly workers are paid every 2 weeks from their finalized weeks of Weekly payroll. Nothing is generated on this page.",
    );
    // no Generate anywhere on the page
    expect(q("pcp-generate-open")).toBeNull();
    const buttons = [...document.body.querySelectorAll("button, a")].map((b) => text(b));
    expect(buttons.some((t) => /generate payroll/i.test(t))).toBe(false);
    expect(must("pcw-open-weekly").getAttribute("href")).toBe("/hr/production-payroll/weekly");
    expect(
      document.body.querySelector('a[href="/hr/settings?tab=production_payroll#biweekly-first-period"]'),
    ).not.toBeNull();
    // one row of sub-tabs
    const tabs = [...document.body.querySelectorAll('[role="tab"]')].map((t) => text(t.querySelector(".ptab-label")));
    expect(tabs.map((t) => t.replace(/\(\d+\)$/, ""))).toEqual(["This Window", "Hold", "Tiffin Allowance", "Moved out", "History"]);
  });

  it("opens on the window due next, lists its weeks with their state, each linked to its week on the Weekly page", async () => {
    await openWindow();
    expect(server.requests).toContain(`${ROOT}/windows?cycle=biweekly&back=6`);
    expect(server.requests).toContain(`${ROOT}/window?cycle=biweekly&periodStart=2026-01-26&periodEnd=2026-02-08`);
    expect((must("pcw-select") as HTMLSelectElement).value).toBe("2026-01-26_2026-02-08");
    expect(text(must("pcw-week-0"))).toContain("Week 1: 26 Jan - 1 Feb 2026");
    expect(text(must("pcw-week-0-state"))).toBe("Finalized");
    expect(must("pcw-week-0-open").getAttribute("href")).toBe(
      "/hr/production-payroll/weekly?period=2026-01-26_2026-02-01",
    );
    expect(text(must("pcw-week-1-open"))).toBe("Open on Weekly payroll");
    expect(text(q("pcw-header-state"))).toBe("Ready to finalize");
    expect(stepStates()).toEqual(["done", "current", "upcoming"]);
  });

  it("puts a window picked in the address, and opens the window the address names", async () => {
    await openWindow();
    choose(must("pcw-select") as HTMLSelectElement, "2026-02-09_2026-02-22");
    await waitFor(() => params().window === "2026-02-09_2026-02-22", "the window in the address");
    await waitFor(
      () => server.requests.includes(`${ROOT}/rows?cycle=biweekly&periodStart=2026-02-09&periodEnd=2026-02-22`),
      "the window's workers",
    );
  });

  it("a window waiting for a week keeps Finalize closed, naming the week, with its link to the Weekly page", async () => {
    server.state = "open";
    server.weeks = [weekOf(WEEK1), openWeekOf(WEEK2)];
    await openWindow();
    expect(stepStates()).toEqual(["current", "upcoming", "upcoming"]);
    expect(text(must("pcw-week-1-state"))).toBe("Generated");
    expect(text(must("pcw-week-1-open"))).toBe("Generate / finalize it on Weekly payroll");
    expect(must("pcw-week-1-open").getAttribute("href")).toBe(
      "/hr/production-payroll/weekly?period=2026-02-02_2026-02-08",
    );
    expect(must("pcw-next-action").dataset.action).toBe("finalize");
    expect(disabled("pcw-next-action")).toBe(true);
    expect(text(must("pcw-workflow-blocked"))).toBe(
      "1 week of the window is not finalized on the Weekly page yet: 2 Feb - 8 Feb 2026.",
    );
  });

  it("Finalize refused by the server lists the weeks still open, each with a link to the Weekly page", async () => {
    server.refuse = [openWeekOf(WEEK2)];
    await openWindow();
    click(must("pcw-next-action"));
    click(must("pcw-finalize-yes"));
    await waitFor(() => !!q("pcw-finalize-refused"), "the refusal");
    expect(text(must("pcw-finalize-refused"))).toContain("Finalize every week of the window on the Weekly page first");
    expect(text(must("pcw-finalize-refused-weeks"))).toContain("2 Feb - 8 Feb 2026");
    expect(must("pcw-finalize-refused-weeks-open").getAttribute("href")).toBe(
      "/hr/production-payroll/weekly?period=2026-02-02_2026-02-08",
    );
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not finalize the window" }));
    expect(must("pcw-workflow").dataset.state).toBe("ready");
  });

  it("Finalize, then Mark as Paid: one payment batch, and the toast offers View batch", async () => {
    await openWindow();
    click(must("pcw-next-action"));
    expect(text(must("pcw-finalize-summary"))).toBe(
      "2 workers in the payroll (4 weekly rows), total NET ₹6,000; 1 on hold (₹2,800, not paid by the window).",
    );
    click(must("pcw-finalize-yes"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({ method: "POST", url: `${ROOT}/finalize`, body: BODY });
    await waitFor(() => must("pcw-workflow").dataset.state === "finalized", "Finalized");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: `${LABEL} is finalized` }));
    expect(must("pcw-next-action").dataset.action).toBe("markPaid");
    expect(q("pcw-unlock-open")).not.toBeNull();
    await waitFor(() => !!q("pcw-locked-note"), "the locked note");
    expect(text(q("pcw-locked-note"))).toContain("Hold and Unhold are closed until it is unlocked");

    click(must("pcw-next-action"));
    expect(text(must("pcw-paid-count"))).toBe(
      "1 worker will be marked Paid, total NET ₹6,000, in one new payment batch. 1 worker on hold is not paid (₹2,800).",
    );
    typeInto(must("pcw-paid-on") as HTMLInputElement, "2999-01-01");
    await waitFor(() => !!q("pcw-paid-on-problem"), "the problem");
    expect(disabled("pcw-paid-yes")).toBe(true);
    typeInto(must("pcw-paid-on") as HTMLInputElement, "2026-02-11");
    await waitFor(() => !q("pcw-paid-on-problem"), "a good day");
    click(must("pcw-paid-yes"));
    await waitFor(() => posts().length === 2, "the request");
    expect(posts()[1]).toEqual({ method: "POST", url: `${ROOT}/paid`, body: { ...BODY, paidOn: "2026-02-11" } });
    await waitFor(() => must("pcw-workflow").dataset.state === "paid", "Paid");
    const shown = h.toast.mock.calls.at(-1)![0] as {
      title: string;
      description: string;
      action?: ReactElement<{ altText: string; onClick: () => void; children: ReactNode }>;
    };
    expect(shown.title).toBe(`${LABEL} is marked as paid`);
    expect(shown.description).toContain("2 weekly rows marked Paid in payment batch PPB-B-2026-02-001");
    expect(shown.action!.props.altText).toBe("View batch PPB-B-2026-02-001");
    expect(text(must("pcw-workflow-paid"))).toContain("Paid: locked for good");
    expect(q("pcw-next-action")).toBeNull();
    await waitFor(() => !!q("pcp-batches"), "the payment batches");
  });

  it("Unlock of a finalized, unpaid window needs a reason", async () => {
    server.state = "finalized";
    await openWindow();
    click(must("pcw-unlock-open"));
    expect(text(must("pcw-unlock-consequence"))).toContain("its weeks can be unlocked and changed on the Weekly page");
    expect(disabled("pcw-unlock-yes")).toBe(true);
    typeReason(must("pcw-unlock-reason"), "A week has to be corrected");
    click(must("pcw-unlock-yes"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: `${ROOT}/unlock`,
      body: { ...BODY, reason: "A week has to be corrected" },
    });
    await waitFor(() => must("pcw-workflow").dataset.state === "ready", "open again");
  });

  it("a role that may only view Payroll Done sees Finalize closed, with why", async () => {
    h.levels["production_payroll.finalize"] = "view";
    await openWindow();
    expect(disabled("pcw-next-action")).toBe(true);
    expect(text(must("pcw-workflow-blocked"))).toContain("Production Payroll -> Payroll Done needs Edit");
  });
});

describe("the workers of the window", () => {
  it("one row per worker with the weeks added up; Show the weeks opens each week's figures", async () => {
    await openWindow();
    expect(text(must("pcw-kpi-all"))).toContain("2");
    expect(text(must("pcw-kpi-to_pay"))).toContain("₹6,000");
    expect(text(must("pcw-kpi-held"))).toContain("₹2,800 not paid by the window");
    expect(text(must("pcw-weeks-1"))).toContain("2 of 2 weeks");
    expect(text(must("pcw-net-1"))).toContain("₹6,000");
    expect(text(must("pcw-payment-1"))).toBe("To be paid");
    expect(text(must("pcw-payment-2"))).toBe("On hold");
    expect(q("pcw-weeks-of-1")).toBeNull();
    click(must("pcw-expand-1"));
    await waitFor(() => !!q("pcw-weeks-of-1"), "the weeks");
    const weeks = text(must("pcw-weeks-of-1"));
    expect(weeks).toContain("26 Jan - 1 Feb 2026");
    expect(weeks).toContain("2 Feb - 8 Feb 2026");
    expect(weeks).toContain("₹3,000");
    expect(text(must("pcw-weeks-of-1-total"))).toContain("Window total (2 weeks in the payroll)");
    expect(text(must("pcw-weeks-of-1-total"))).toContain("net ₹6,000");
    click(must("pcw-expand-1"));
    await waitFor(() => !q("pcw-weeks-of-1"), "the weeks to close");
  });

  it("filters to the workers still to pay, in the address", async () => {
    await openWindow();
    click(must("pcw-kpi-to_pay"));
    await waitFor(() => params().cshow === "to_pay", "the filter in the address");
    await waitFor(() => !q("pcw-row-2"), "Bala to leave the list");
    expect(q("pcw-row-1")).not.toBeNull();
  });

  it("holds a worker from the row until Unhold, with an optional reason", async () => {
    await openWindow();
    click(must("pcw-hold-1"));
    expect(text(must("pcw-hold-confirm-body"))).toContain("until Unhold");
    typeInto(must("pcw-hold-reason") as HTMLInputElement, "Documents pending");
    click(must("pcw-hold-confirm-confirm"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: `${ROOT}/hold`,
      body: { ...BODY, employeeIds: [1], hold: true, reason: "Documents pending" },
    });
    await waitFor(() => !!q("pcw-hold-result"), "the result");
    expect(text(q("pcw-hold-result"))).toContain(`1 worker held from ${LABEL} on`);
  });

  it("the Hold sub-tab lists the held workers with Unhold", async () => {
    await openWindow();
    click(tab("Hold"));
    await waitFor(() => !!q("pcw-held-row-2"), "the held worker");
    expect(params().view).toBe("hold");
    expect(q("pcw-held-row-1")).toBeNull();
    click(must("pcw-held-unhold-2"));
    click(must("pcw-unhold-confirm-confirm"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0].body).toEqual({ ...BODY, employeeIds: [2], hold: false });
  });
});

describe("History and set-up", () => {
  it("History reads the old per-cycle periods, read only", async () => {
    mount(`${PAGE}?view=history`);
    await waitFor(() => !!q("pcw-history") && !!q("pcp-workflow"), "the old period");
    expect(text(must("pcw-history-select"))).toContain("10 Nov - 23 Nov 2025 · Paid · 1 worker");
    expect(server.requests).toContain(
      "/api/payroll/production/period-workflow?cycle=biweekly&periodStart=2025-11-10&periodEnd=2025-11-23",
    );
    expect(must("pcp-workflow").dataset.state).toBe("paid");
    expect(q("pcp-next-action")).toBeNull();
    expect(q("pcp-unlock-open")).toBeNull();
    await waitFor(() => text(q("pcw-history-records")).includes("Asha Worker"), "its payroll");
    // nothing about the windows is asked for on History
    expect(server.requests.some((r) => r.startsWith(`${ROOT}/window?`))).toBe(false);
  });

  it("asks for the first week in Settings when there is none", async () => {
    server.failing.set(`${ROOT}/windows`, {
      status: 400,
      body: { error: "Set the first week of BiWeekly in Settings -> Production Payroll -> BiWeekly." },
    });
    mount();
    await waitFor(() => !!q("pcp-setup-needed"), "the set-up notice");
    expect(text(q("pcp-setup-needed"))).toContain("BiWeekly payroll is not set up yet");
    expect(text(q("pcp-setup-needed"))).toContain("Set the first week of BiWeekly");
    expect(q("pcw-picker")).toBeNull();
    expect(q("pcw-workflow")).toBeNull();
  });
});
