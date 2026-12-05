import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Route, Switch } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Analytics from "../Analytics";
import ProductionAnalytics from "./ProductionAnalytics";
import StaffAnalytics from "./StaffAnalytics";
import { fixtureServer, fixtureSummary } from "./fixtures";

// The Analytics pages (owner 2026-12-04: /hr/analytics/staff and /hr/analytics/production, month by month) against the
// fixture answers of the endpoints (customFetch is replaced): the month always in the address, the month picker (arrows
// and the year's grid with its counts), a week of the month and a custom range, the filters in the address both ways,
// the level select of the list, the category and employee drill-downs, and the bare /hr/analytics (old links included)
// landing on the right page.
//
// Replaces the single page's test (Staff | Production tabs, a period button with quick picks): the tab row, the quick
// picks and the period button are gone, so the tests of those became the page / month / redirect tests below.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), urls: [] as string[], user: null as unknown }));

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

function server(url: string) {
  h.urls.push(url);
  if (url.startsWith("/api/hr-analytics/")) {
    try {
      return Promise.resolve(fixtureServer(url));
    } catch (err) {
      return Promise.reject(err);
    }
  }
  if (url.startsWith("/api/payroll-settings")) return Promise.resolve({ companyName: "UK Textiles" });
  return Promise.resolve([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.urls = [];
  h.user = null;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-21T10:00:00") });
  h.fetch.mockImplementation(server);
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0));
  });
const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

/** The app's three analytics routes, as App.tsx has them. */
function Routes() {
  return createElement(
    Switch,
    null,
    createElement(Route, { path: "/hr/analytics/staff", component: StaffAnalytics as ComponentType }),
    createElement(Route, { path: "/hr/analytics/production", component: ProductionAnalytics as ComponentType }),
    createElement(Route, { path: "/hr/analytics", component: Analytics as ComponentType }),
  );
}

async function mount(address = "/hr/analytics/staff") {
  window.history.replaceState(null, "", address);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(Routes))));
  await flush();
  return host;
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const all = (prefix: string) => [...document.querySelectorAll(`[data-testid^="${prefix}"]`)];
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const params = () => new URLSearchParams(window.location.search);
const click = (el: Element | null) => {
  expect(el, "element to click").not.toBeNull();
  act(() => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
function type(el: Element | null, value: string) {
  expect(el, "field to type in").not.toBeNull();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function choose(el: Element | null, value: string) {
  expect(el, "select").not.toBeNull();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
const rowIds = () =>
  all("attention-row-").map((r) => Number(r.getAttribute("data-testid")!.replace("attention-row-", "")));
const lastSummaryUrl = () => [...h.urls].reverse().find((u) => u.startsWith("/api/hr-analytics/summary")) ?? "";
const cards = () => all("category-card-").filter((c) => !c.getAttribute("data-testid")!.endsWith("-value"));

describe("the Staff analytics page", () => {
  it("opens on this month, puts it in the address, and shows only the staff checks", async () => {
    await mount();
    expect(params().get("month")).toBe("2026-11");
    expect(window.location.pathname).toBe("/hr/analytics/staff");
    expect(text(q("analytics-title"))).toBe("Staff analytics");
    expect(lastSummaryUrl()).toBe("/api/hr-analytics/summary?type=staff&from=2026-11-01&to=2026-11-21");
    expect(text(q("period-label"))).toBe("1 Nov - 21 Nov 2026");
    expect(text(q("month-name"))).toBe("November 2026");
    // no tab row any more: the page is Staff only
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(text(q("kpi-scope-value"))).toBe("104");
    expect(text(q("kpi-scope"))).toContain("Employees with records");
    expect(text(q("kpi-attention-value"))).toBe("8");
    expect(text(q("kpi-high-value"))).toBe("3");
    expect(q("insight-high")).not.toBeNull();
    expect(cards()).toHaveLength(11);
    expect(q("category-card-late")?.getAttribute("data-state")).toBe("high");
    // the list opens on those needing attention, worst first, each with a level in words
    expect(rowIds()).toEqual([6, 7, 5, 15, 14, 9, 10, 8]);
    expect(text(q("attention-row-5"))).toContain("High");
    expect(text(q("attention-count"))).toBe("8 needing attention listed");
    expect(q("hod-view")).not.toBeNull();
    expect(q("data-gap-note")).toBeNull();
  });

  it("a shared link opens the same month and filters (round trip), and the server is asked for them", async () => {
    await mount("/hr/analytics/staff?month=2026-10&dept=3&q=surya");
    expect(params().get("month")).toBe("2026-10");
    expect(lastSummaryUrl()).toBe(
      "/api/hr-analytics/summary?type=staff&from=2026-10-01&to=2026-10-31&departmentId=3&q=surya",
    );
    expect(text(q("month-name"))).toBe("October 2026");
    expect(text(q("analytics-page"))).toContain('Search: "surya"');
    expect((q("analytics-search") as HTMLInputElement).value).toBe("surya");
  });

  it("the month arrows step a month; next stops at this month", async () => {
    await mount();
    expect((q("month-next") as HTMLButtonElement).disabled).toBe(true);
    click(q("month-prev"));
    await flush();
    expect(params().get("month")).toBe("2026-10");
    expect(lastSummaryUrl()).toContain("from=2026-10-01&to=2026-10-31");
    expect((q("month-next") as HTMLButtonElement).disabled).toBe(false);
    click(q("month-next"));
    expect(params().get("month")).toBe("2026-11");
  });

  it("the month name opens the year's months with their counts; a later month cannot be picked", async () => {
    await mount("/hr/analytics/staff?month=2026-11&week=2026-11-09&dept=3");
    click(q("month-name"));
    await flush();
    expect(q("month-panel")).not.toBeNull();
    expect(text(q("month-year"))).toBe("2026");
    expect(h.urls).toContain("/api/hr-analytics/months?type=staff&year=2026");
    // counts: employees with records in each month; none before August
    expect(text(q("month-count-2026-09"))).toBe("10");
    expect(text(q("month-count-2026-03"))).toBe("none");
    expect((q("month-pick-2026-12") as HTMLButtonElement).disabled).toBe(true);
    expect(q("month-pick-2026-11")?.getAttribute("aria-pressed")).toBe("true");
    // picking a month shows the whole month and keeps the other filters
    click(q("month-pick-2026-09"));
    await flush();
    expect(params().get("month")).toBe("2026-09");
    expect(params().get("week")).toBeNull();
    expect(params().get("dept")).toBe("3");
    expect(lastSummaryUrl()).toContain("from=2026-09-01&to=2026-09-30");
    // another year
    click(q("month-name"));
    click(q("month-year-prev"));
    await flush();
    expect(text(q("month-year"))).toBe("2025");
    expect(h.urls).toContain("/api/hr-analytics/months?type=staff&year=2025");
    click(q("month-pick-2025-12"));
    expect(params().get("month")).toBe("2025-12");
  });

  it("a week of the month or a custom range narrows the days, Clear goes back to the whole month", async () => {
    await mount("/hr/analytics/staff?month=2026-11");
    const range = q("filter-range") as HTMLSelectElement;
    expect([...range.options].map((o) => o.text)).toEqual([
      "Whole month",
      "Week 1: 1 Nov",
      "Week 2: 2 Nov - 8 Nov",
      "Week 3: 9 Nov - 15 Nov",
      "Week 4: 16 Nov - 21 Nov",
      "Custom range",
    ]);
    choose(range, "2026-11-09");
    await flush();
    expect(params().get("week")).toBe("2026-11-09");
    expect(lastSummaryUrl()).toContain("from=2026-11-09&to=2026-11-15");
    expect(text(q("period-label"))).toBe("9 Nov - 15 Nov 2026");

    choose(q("filter-range"), "custom");
    expect(params().get("from")).toBe("2026-11-09");
    expect(params().get("to")).toBe("2026-11-15");
    expect(q("custom-range")).not.toBeNull();
    type(q("range-from"), "2026-10-20");
    await flush();
    expect(params().get("from")).toBe("2026-10-20");
    expect(lastSummaryUrl()).toContain("from=2026-10-20&to=2026-11-15");

    click(q("clear-filters"));
    expect(params().get("month")).toBe("2026-11");
    expect(params().get("from")).toBeNull();
    expect(params().get("week")).toBeNull();
  });

  it("the search reaches the address and the server 300 ms after the last key", async () => {
    await mount();
    type(q("analytics-search"), "gokul");
    // the list narrows at once
    expect(rowIds()).toEqual([15]);
    expect(params().get("q")).toBeNull();
    await wait(350);
    await flush();
    expect(params().get("q")).toBe("gokul");
    expect(lastSummaryUrl()).toContain("q=gokul");
    click(document.querySelector('[aria-label="Clear search"]'));
    expect(params().get("q")).toBeNull();
  });

  it("the level select chooses who is listed, and a figure tile does the same", async () => {
    await mount();
    choose(q("level-filter"), "high");
    expect(rowIds()).toEqual([6, 5, 15]);
    choose(q("level-filter"), "watch");
    expect(rowIds()).toEqual([11, 12, 13, 16]);
    click(q("kpi-issues"));
    expect(rowIds()).toHaveLength(12);
    expect(text(q("attention-count"))).toBe("12 everyone with an issue listed");
    expect((q("level-filter") as HTMLSelectElement).value).toBe("all");
  });

  it("sorts the list by a column heading", async () => {
    await mount();
    click(q("sort-name"));
    expect(rowIds()[0]).toBe(6); // ANITHA R
    click(q("sort-name"));
    expect(rowIds()[0]).toBe(9); // VIJAY K, Z to A
    click(q("sort-lastDate"));
    expect(rowIds().slice(0, 2)).toEqual([15, 5]); // the 20 Nov ones first, then A to Z
  });

  it("the employee picker offers only the employees the server says have records in the period", async () => {
    await mount("/hr/analytics/staff?month=2026-11&dept=3");
    click(q("filter-employee"));
    await flush();
    const picker = document.querySelector("[data-radix-popper-content-wrapper]");
    const offered = fixtureSummary("staff", { departmentId: 3 }).options.employees;
    expect(offered.length).toBeGreaterThan(0);
    // "All employees" and the department's employees with records, nobody else (no production employee either)
    expect(picker?.querySelectorAll("button")).toHaveLength(offered.length + 1);
    expect(text(picker)).toContain("30020");
    expect(text(picker)).not.toContain("50011");
  });

  it("a category card opens its drill-down; an employee opens from it with a way back", async () => {
    await mount();
    click(q("category-card-late"));
    expect(params().get("cat")).toBe("late");
    await flush();
    expect(text(q("category-sheet"))).toContain("Frequent late arrival");
    expect(text(q("category-person-5"))).toContain("6 / 3 days");
    click(document.querySelector('[aria-label="Open SURYA M, 30020"]'));
    expect(params().get("person")).toBe("5");
    await flush();
    expect(text(q("employee-sheet"))).toContain("SURYA M");
    expect(h.urls).toContain("/api/hr-analytics/employee/5?type=staff&from=2026-11-01&to=2026-11-21");
    click(q("employee-back"));
    expect(params().get("person")).toBeNull();
    expect(params().get("cat")).toBe("late");
  });

  it("an employee opens from the row's ghost Open action, and the address reopens it after a reload", async () => {
    await mount();
    click(q("attention-open-7"));
    expect(params().get("person")).toBe("7");
    await flush();
    expect(text(q("employee-sheet"))).toContain("KARTHIK S");
    act(() => root!.unmount());
    host!.remove();
    await mount(`${window.location.pathname}${window.location.search}`);
    expect(text(q("employee-sheet"))).toContain("KARTHIK S");
  });

  it("an insight opens what it talks about", async () => {
    await mount();
    click(q("insight-top-late-action"));
    expect(params().get("cat")).toBe("late");
    act(() => root!.unmount());
    host!.remove();
    await mount();
    click(q("insight-dept-5-action"));
    expect(params().get("dept")).toBe("5");
  });
});

describe("the Production analytics page", () => {
  it("its five checks, the reference-only one calm, no HOD view, the device gap note", async () => {
    await mount("/hr/analytics/production");
    expect(text(q("analytics-title"))).toBe("Production analytics");
    expect(params().get("month")).toBe("2026-11");
    expect(lastSummaryUrl()).toBe("/api/hr-analytics/summary?type=production&from=2026-11-01&to=2026-11-21");
    expect(cards()).toHaveLength(5);
    expect(q("category-card-late_details")?.getAttribute("data-state")).toBe("info");
    expect(q("hod-view")).toBeNull();
    expect(text(q("data-gap-note"))).toContain(
      "3 days left out: no punches arrived from the devices (3 Nov - 4 Nov, 11 Nov)",
    );
    // its month picker counts production employees
    click(q("month-name"));
    await flush();
    expect(h.urls).toContain("/api/hr-analytics/months?type=production&year=2026");
  });
});

describe("the bare /hr/analytics address", () => {
  it("goes to Staff, and puts this month in the address", async () => {
    await mount("/hr/analytics");
    expect(window.location.pathname).toBe("/hr/analytics/staff");
    expect(params().get("month")).toBe("2026-11");
    expect(text(q("analytics-title"))).toBe("Staff analytics");
  });

  it("an old ?tab=production link lands on the Production page with its month and filters", async () => {
    await mount("/hr/analytics?tab=production&period=last_month&dept=11&q=mur");
    expect(window.location.pathname).toBe("/hr/analytics/production");
    expect(params().get("month")).toBe("2026-10");
    expect(params().get("dept")).toBe("11");
    expect(lastSummaryUrl()).toBe(
      "/api/hr-analytics/summary?type=production&from=2026-10-01&to=2026-10-31&departmentId=11&q=mur",
    );
  });

  it("a role that may see only Production lands there", async () => {
    h.user = { role: "hr", employeeId: null, permissions: { attendance: "view", "analytics.staff": "hidden" } };
    await mount("/hr/analytics");
    expect(window.location.pathname).toBe("/hr/analytics/production");
  });
});
