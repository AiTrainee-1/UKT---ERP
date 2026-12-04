import { act, createElement, useState, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PayrollMonthStatus,
  StaffHoldRow,
  StaffNewJoinerRow,
  StaffNotIncludedRow,
  StaffPagePayroll,
  StaffPageRow,
  StaffSkippedRow,
} from "@/lib/api-client/custom-hooks";
import { HoldPage } from "./HoldPage";
import { NewJoinersPage } from "./NewJoinersPage";
import { NotIncludedPage } from "./NotIncludedPage";
import { SkippedPage } from "./SkippedPage";
import type { StaffSubPageProps } from "./types";

// The Hold / New Joiners / Skipped / Not Included pages of Staff Payroll -> Payroll in jsdom (owner 2026-12-03), with a
// fake server behind customFetch: the columns, the bulk bar's actions and the bodies they post, Move closed before the
// month is finalized (and why), Add's refusals told back, the empty states, Not Included's "worked or paid" filter, the
// links, the export and a View-only role.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  excel: vi.fn(),
  csv: vi.fn(),
  levels: {} as Record<string, string>,
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/components/payroll/kit/export-table", () => ({ exportTableToExcel: h.excel, exportTableToCsv: h.csv }));
vi.mock("@/lib/tab-access", async (original) => ({
  ...(await original<typeof import("@/lib/tab-access")>()),
  useLevel: () => (key: string) => h.levels[key] ?? "edit",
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

// ── Fixtures ──────────────────────────────────────────────────────────────────

const NOT_FINAL = "Finalize November 2026 first: Move to Missed Payroll is for after the month is finalized.";

const person = (id: number, over: Partial<StaffPageRow> = {}): StaffPageRow => ({
  employeeId: id,
  code: `S${id}`,
  name: `Name ${id}`,
  status: "active",
  departmentId: 1,
  department: "ACCOUNTS",
  designation: "ACCOUNTANT",
  branchId: 1,
  unit: "HO",
  joinDate: "2025-04-21",
  salary: 24000,
  bankIssue: null,
  payroll: null,
  missed: null,
  canMove: false,
  moveProblem: NOT_FINAL,
  ...over,
});

const payroll = (id: number, net: number, over: Partial<StaffPagePayroll> = {}): StaffPagePayroll => ({
  id,
  gross: net + 1000,
  deductions: 1000,
  net,
  presentDays: 24,
  workingDays: 26,
  cleared: false,
  onHold: false,
  newJoinerParked: false,
  paymentStatus: "pending",
  computedAt: "2026-12-01T05:00:00Z",
  ...over,
});

const envelope = <R,>(page: string, rows: R[], over: Record<string, unknown> = {}) => ({
  page,
  month: 11,
  year: 2026,
  periodLabel: "November 2026",
  state: "open",
  finalized: false,
  frozen: false,
  count: rows.length,
  rows,
  ...over,
});

/** Move is open: the month is finalized and nobody was moved yet. */
const finalized = <R extends StaffPageRow>(rows: R[]): R[] =>
  rows.map((r) => (r.missed ? r : { ...r, canMove: true, moveProblem: null }));

const held = (id: number, over: Partial<StaffHoldRow> = {}): StaffHoldRow => ({
  ...person(id),
  holdSince: "2026-12-03T05:00:00Z",
  holdBy: "Priya HR",
  holdReason: "Documents pending",
  holdFrom: "2026-11-01",
  untilUnhold: true,
  notWorkedOut: false,
  payroll: payroll(500 + id, 20000 + id, { onHold: true }),
  ...over,
});

const joiner = (id: number, over: Partial<StaffNewJoinerRow> = {}): StaffNewJoinerRow => ({
  ...person(id, { joinDate: "2026-11-10", salary: 30000 }),
  joinedThisMonth: true,
  portions: { first: 15000, second: 15000, recorded: true },
  canAdd: true,
  addProblem: null,
  ...over,
});

const skipped = (id: number, over: Partial<StaffSkippedRow> = {}): StaffSkippedRow => ({
  ...person(id),
  reasonCode: "engine",
  reason: "Skipped by the payroll: no working days in the month.",
  fix: null,
  ...over,
});

const inactive = (id: number, over: Partial<StaffNotIncludedRow> = {}): StaffNotIncludedRow => ({
  ...person(id, { status: "inactive" }),
  daysWorked: 0,
  relevant: false,
  reason: "Inactive: no work and no payroll in November 2026.",
  ...over,
});

const status = (over: Partial<PayrollMonthStatus> = {}): PayrollMonthStatus => ({
  month: 11,
  year: 2026,
  label: "November 2026",
  state: "open",
  locked: false,
  confirmed: false,
  frozen: false,
  confirmedAt: null,
  confirmedBy: null,
  monthEnded: true,
  finalizedAt: null,
  finalizedBy: null,
  paidAt: null,
  paidBy: null,
  daysToPay: null,
  firstGeneratedAt: null,
  lastComputedAt: null,
  counts: { inPayroll: 40, notCleared: 0, onHold: 2, newJoiners: 0, paidSeparately: 0, paid: 0, notPaid: 40 },
  snapshot: null,
  wholeCompany: true,
  can: {
    finalize: false,
    markPaid: false,
    hold: true,
    unhold: true,
    addToPayroll: true,
    releaseAndPay: false,
  },
  ...over,
});

const CONFIRMED = "November 2026 is confirmed: press Undo confirm on This Month to change who is in it.";
const FINALIZED_HOLD_NOTE =
  "November 2026 is finalized: its salaries can no longer go back to This Month. Move them to Missed Payroll to pay " +
  "them. To release the hold for later months, unhold from the next month's Hold page.";

/** Confirmed / finalized: the server closes Unhold and Add to Payroll (2026-12-03). */
const confirmedStatus = () =>
  status({
    state: "confirmed",
    confirmed: true,
    frozen: true,
    can: { ...status().can, hold: false, unhold: false, addToPayroll: false },
  });
const finalizedStatus = () =>
  status({
    state: "finalized",
    locked: true,
    confirmed: true,
    frozen: true,
    finalizedAt: "2026-12-02T10:00:00Z",
    can: { ...status().can, hold: false, unhold: false, addToPayroll: false },
  });

// ── The fake server ───────────────────────────────────────────────────────────

let pages: Record<string, unknown> = {};
let answers: Record<string, unknown> = {};
const posts: { url: string; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  posts.length = 0;
  h.levels = {};
  window.history.replaceState(null, "", "/hr/payroll");
  pages = {};
  answers = {};
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/payroll-settings") return { companyName: "UK Textiles Test" };
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body });
      if (url in answers) return JSON.parse(JSON.stringify(answers[url]));
      throw new Error(`unexpected POST ${url}`);
    }
    const page = /^\/api\/payroll\/pages\/([a-z-]+)\?month=11&year=2026$/.exec(url)?.[1];
    if (page && page in pages) return JSON.parse(JSON.stringify(pages[page]));
    throw new Error(`unexpected ${url}`);
  });
});

// ── Mounting ──────────────────────────────────────────────────────────────────

let root: Root | null = null;
let host: HTMLElement | null = null;
const patches: Record<string, string>[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
  patches.length = 0;
});

function Harness({
  Page,
  monthStatus,
  initialUrl,
}: {
  Page: ComponentType<StaffSubPageProps>;
  monthStatus: PayrollMonthStatus | undefined;
  initialUrl: Record<string, string>;
}) {
  const [url, setUrl] = useState<Record<string, string>>(initialUrl);
  return createElement(
    "div",
    { "data-testid": "url", "data-url": JSON.stringify(url) },
    createElement(Page, {
      month: 11,
      year: 2026,
      periodLabel: "November 2026",
      status: monthStatus,
      url,
      setUrl: (patch: Record<string, string>) => {
        patches.push(patch);
        setUrl((u) => ({ ...u, ...patch }));
      },
    }),
  );
}

async function mount(
  Page: ComponentType<StaffSubPageProps>,
  ready: string,
  { monthStatus = status(), url = {} }: { monthStatus?: PayrollMonthStatus; url?: Record<string, string> } = {},
) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      createElement(QueryClientProvider, { client }, createElement(Harness, { Page, monthStatus, initialUrl: url })),
    ),
  );
  await waitFor(() => !!q(ready), ready);
}

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const must = (id: string): HTMLElement => {
  const el = q(id);
  if (!el) throw new Error(`no [data-testid="${id}"]: ${text(document.body).slice(0, 400)}`);
  return el;
};
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null | undefined) =>
  act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const press = (el: Element, key: string) =>
  act(() => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
const choose = (id: string, value: string) =>
  act(() => {
    const el = must(id) as HTMLSelectElement;
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
const typeInto = (id: string, value: string) =>
  act(() => {
    const input = must(id) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function waitFor(check: () => boolean, what: string, timeoutMs = 3000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs)
      throw new Error(`timed out waiting for ${what}: ${text(document.body).slice(0, 400)}`);
    await settle(5);
  }
}
const urlState = () => JSON.parse(must("url").dataset.url!) as Record<string, string>;
const tableRows = (prefix: string) =>
  [...document.body.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}-row-"]`)].map((r) =>
    Number(r.dataset.testid!.split("-").pop()),
  );
const disabled = (id: string) => (must(id) as HTMLButtonElement).disabled;

// ── Hold ──────────────────────────────────────────────────────────────────────

describe("Hold", () => {
  const rows = [
    held(1, { name: "Asha Devi" }),
    held(2, { name: "Ravi Kumar", department: "CUTTING", untilUnhold: false, holdReason: null }),
    held(3, { name: "Mani", notWorkedOut: true, payroll: null }),
  ];

  it("lists the held salaries with the hold, since / by, reason and the net held", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 40003 });
    await mount(HoldPage, "staff-hold-row-1");
    expect(text(must("staff-hold-count"))).toBe("3");
    expect(text(must("staff-hold-net"))).toBe("Net held ₹40,003");
    expect(tableRows("staff-hold")).toEqual([1, 2, 3]);
    expect(text(must("staff-hold-hold-1"))).toBe("Held until Unhold");
    expect(text(must("staff-hold-hold-2"))).toBe("This month only");
    expect(text(must("staff-hold-since-1"))).toBe("Since 3 Dec 2026 · by Priya HR");
    expect(text(must("staff-hold-reason-1"))).toBe("Documents pending");
    expect(text(must("staff-hold-pay-1"))).toContain("₹20,001");
    expect(text(must("staff-hold-pay-3"))).toBe("Not worked out yetHeld once generated");
    // the table's headings, in the house's sentence case
    const heads = [...must("staff-hold-table").querySelectorAll("th")].map((th) => text(th)).filter(Boolean);
    expect(heads).toEqual(["Employee", "Department", "Hold", "Reason", "Net held", "Actions"]);
    // Move is not open before the month is finalized: the page says why
    expect(text(must("staff-hold-move-note"))).toContain(
      "Move to Missed Payroll opens once November 2026 is finalized",
    );
  });

  it("unholds the ticked people in one call and tells what happened", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 40003 });
    answers["/api/payroll/hold-employees"] = {
      hold: false,
      month: 11,
      year: 2026,
      employees: 2,
      rowsChanged: 2,
      keptFrozen: 0,
    };
    await mount(HoldPage, "staff-hold-row-1");
    expect(q("staff-hold-bulk")).toBeNull();
    click(must("staff-hold-select-1"));
    click(must("staff-hold-select-2"));
    expect(text(must("staff-hold-bulk-count"))).toBe("2 selected");
    expect(text(must("staff-hold-bulk-unhold"))).toBe("Unhold (2)");
    click(must("staff-hold-bulk-unhold"));
    expect(text(must("staff-hold-confirm-unhold-body"))).toContain(
      "Their salary goes back to This Month from November 2026 and stays in every later month",
    );
    click(must("staff-hold-confirm-unhold-confirm"));
    await waitFor(() => !!q("staff-hold-result"), "the result");
    expect(posts).toEqual([
      { url: "/api/payroll/hold-employees", body: { month: 11, year: 2026, employeeIds: [1, 2], hold: false } },
    ]);
    expect(text(must("staff-hold-result-title"))).toBe("2 salaries released");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "2 salaries released" }));
    // the ticks are cleared
    expect(q("staff-hold-bulk")).toBeNull();
  });

  it("shows Unhold closed in a confirmed month, with the Undo confirm reason", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 1, state: "confirmed", frozen: true });
    await mount(HoldPage, "staff-hold-row-1", { monthStatus: confirmedStatus() });
    expect(disabled("staff-hold-unhold-1")).toBe(true);
    click(must("staff-hold-select-1"));
    expect(disabled("staff-hold-bulk-unhold")).toBe(true);
    expect(must("staff-hold-bulk-unhold-wrap").title).toBe(CONFIRMED);
    const note = text(must("staff-hold-bulk-note"));
    expect(note).toContain(CONFIRMED);
    expect(note).toContain(NOT_FINAL);
    expect(note).not.toContain("may not unhold");
    // a frozen month is never generated again
    expect(text(must("staff-hold-pay-3"))).toBe("Not worked out yetNo payroll this month");
    expect(q("staff-hold-finalized-note")).toBeNull();
    expect(posts).toEqual([]);
  });

  it("keeps Move closed before the month is finalized, with the reason", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 1 });
    await mount(HoldPage, "staff-hold-row-1");
    click(must("staff-hold-select-1"));
    expect(text(must("staff-hold-bulk-move"))).toBe("Move to Missed Payroll (0)");
    expect(disabled("staff-hold-bulk-move")).toBe(true);
    expect(must("staff-hold-bulk-move-wrap").title).toBe(NOT_FINAL);
    expect(text(must("staff-hold-bulk-note"))).toBe(NOT_FINAL);
  });

  it("in a finalized month only Move is left: no Unhold, a note, Move per row and in bulk", async () => {
    const final = finalized(rows).map((r) =>
      r.employeeId === 2
        ? {
            ...r,
            canMove: false,
            moveProblem: "Already on the Missed Payroll page.",
            missed: {
              id: 9,
              status: "moved" as const,
              net: null,
              movedAt: null,
              movedBy: null,
              movedFrom: "hold" as const,
            },
          }
        : r,
    );
    pages.hold = envelope("hold", final, { netTotal: 1, state: "finalized", finalized: true, frozen: true });
    answers["/api/missed-payroll/move"] = {
      month: 11,
      year: 2026,
      moved: [{ employeeId: 1, employeeCode: "S1", name: "Asha Devi" }],
      skipped: [{ employeeId: 3, employeeCode: "S3", name: "Mani", reason: "Already paid for this month." }],
    };
    await mount(HoldPage, "staff-hold-row-1", { monthStatus: finalizedStatus() });
    expect(q("staff-hold-unhold-1")).toBeNull();
    expect(text(must("staff-hold-finalized-note"))).toBe(FINALIZED_HOLD_NOTE);
    expect(q("staff-hold-move-note")).toBeNull();
    // a Move per row for the ones that can be moved; the one already moved shows its status instead
    expect(q("staff-hold-move-1")).not.toBeNull();
    expect(q("staff-hold-move-2")).toBeNull();
    expect(text(must("staff-hold-pay-2-missed"))).toBe("Moved");
    click(must("staff-hold-select-1"));
    click(must("staff-hold-select-3"));
    expect(q("staff-hold-bulk-unhold")).toBeNull();
    expect(disabled("staff-hold-bulk-move")).toBe(false);
    click(must("staff-hold-bulk-move"));
    expect(text(must("staff-hold-confirm-move-body"))).toContain(
      "to release it, unhold them from the next month's Hold page",
    );
    click(must("staff-hold-confirm-move-confirm"));
    await waitFor(() => !!q("staff-hold-result"), "the result");
    expect(posts).toEqual([
      {
        url: "/api/missed-payroll/move",
        body: { kind: "staff", month: 11, year: 2026, employeeIds: [1, 3], from: "hold" },
      },
    ]);
    expect(text(must("staff-hold-result"))).toContain("Not moved: Mani: Already paid for this month.");
  });

  it("moves one person from their row once the month is finalized", async () => {
    pages.hold = envelope("hold", finalized(rows), { netTotal: 1, state: "finalized", finalized: true, frozen: true });
    answers["/api/missed-payroll/move"] = {
      month: 11,
      year: 2026,
      moved: [{ employeeId: 3, employeeCode: "S3", name: "Mani" }],
      skipped: [],
    };
    await mount(HoldPage, "staff-hold-row-3", { monthStatus: finalizedStatus() });
    click(must("staff-hold-move-3"));
    expect(text(must("staff-hold-confirm-move-people"))).toBe("Mani S3");
    click(must("staff-hold-confirm-move-confirm"));
    await waitFor(() => posts.length === 1, "the move");
    expect(posts[0].body).toEqual({ kind: "staff", month: 11, year: 2026, employeeIds: [3], from: "hold" });
  });

  it("shows the Missed Payroll net and status for a held salary already paid there", async () => {
    pages.hold = envelope(
      "hold",
      [
        held(4, {
          payroll: payroll(904, 15000, { onHold: false, cleared: true, paymentStatus: "paid" }),
          missed: {
            id: 12,
            status: "paid",
            net: 15000,
            movedAt: "2026-12-02T11:00:00Z",
            movedBy: "Priya HR",
            movedFrom: "hold",
          },
        }),
      ],
      { netTotal: 0, state: "finalized", finalized: true, frozen: true },
    );
    await mount(HoldPage, "staff-hold-row-4", { monthStatus: finalizedStatus() });
    expect(text(must("staff-hold-pay-4"))).toBe("Missed PayrollPaidNet ₹15,000");
    expect(q("staff-hold-move-4")).toBeNull();
  });

  it("says what to do when nobody is on hold", async () => {
    pages.hold = envelope("hold", [], { netTotal: 0 });
    await mount(HoldPage, "staff-hold-empty");
    expect(text(must("staff-hold-empty"))).toContain("No salary is on hold");
    expect(text(must("staff-hold-empty"))).toContain("Hold someone from This Month");
  });

  it("keeps the search and department in the address, one patch per change", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 1 });
    await mount(HoldPage, "staff-hold-row-1");
    choose("staff-hold-dept", "CUTTING");
    await waitFor(() => tableRows("staff-hold").length === 1, "the department");
    expect(tableRows("staff-hold")).toEqual([2]);
    expect(patches).toEqual([{ hdept: "CUTTING" }]);
    typeInto("staff-hold-filter-search", "nobody");
    await waitFor(() => !!q("staff-hold-no-match"), "no match");
    click(must("staff-hold-filter-clear"));
    await waitFor(() => tableRows("staff-hold").length === 3, "everyone again");
    expect(patches[patches.length - 1]).toEqual({ hq: "", hdept: "" });
  });

  it("opens the payroll details, the profile and the Missed Payroll month", async () => {
    pages.hold = envelope("hold", [
      held(1, {
        missed: { id: 9, status: "generated", net: 18000, movedAt: null, movedBy: null, movedFrom: "hold" },
      }),
    ]);
    await mount(HoldPage, "staff-hold-row-1");
    expect(text(must("staff-hold-pay-1-missed"))).toBe("Generated");
    expect(text(must("staff-hold-pay-1"))).toContain("Missed PayrollGeneratedNet ₹18,000");
    click(must("staff-hold-details-1"));
    expect(window.location.pathname).toBe("/hr/payroll/details/501");
    click(must("staff-hold-name-1"));
    expect(window.location.pathname).toBe("/hr/employees/1");
    click(must("staff-hold-missed-1"));
    expect(window.location.pathname + window.location.search).toBe("/hr/missed-payroll?month=11&year=2026");
  });

  it("exports the list as filtered", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 1 });
    await mount(HoldPage, "staff-hold-row-1");
    choose("staff-hold-dept", "ACCOUNTS");
    await waitFor(() => tableRows("staff-hold").length === 2, "the department");
    press(must("staff-hold-export"), "Enter");
    click(must("staff-hold-export-excel"));
    await waitFor(() => h.excel.mock.calls.length === 1, "the Excel file");
    const arg = h.excel.mock.calls[0][0];
    expect(arg.filename).toBe("Staff_Payroll_Hold_November_2026");
    expect(arg.company).toBe("UK Textiles Test");
    expect(arg.rows.map((r: StaffHoldRow) => r.employeeId)).toEqual([1, 3]);
  });

  it("a View-only role sees the list without ticks or Unhold", async () => {
    h.levels["payroll.hold"] = "view";
    pages.hold = envelope("hold", rows, { netTotal: 1 });
    await mount(HoldPage, "staff-hold-row-1");
    expect(q("staff-hold-select-1")).toBeNull();
    expect(q("staff-hold-unhold-1")).toBeNull();
    expect(q("staff-hold-details-1")).not.toBeNull();
    expect(q("staff-hold-move-note")).toBeNull();
  });

  it("disables Unhold for a login without the right, with the reason", async () => {
    pages.hold = envelope("hold", rows, { netTotal: 1 });
    await mount(HoldPage, "staff-hold-row-1", {
      monthStatus: status({ can: { ...status().can, unhold: false } }),
    });
    expect(disabled("staff-hold-unhold-1")).toBe(true);
    click(must("staff-hold-select-1"));
    expect(must("staff-hold-bulk-unhold-wrap").title).toBe("Your login may not unhold salaries (Hold approval).");
  });

  it("offers Try again when the list cannot be loaded", async () => {
    h.fetch.mockImplementation(async (url: string) => {
      if (url === "/api/payroll-settings") return { companyName: "X" };
      throw Object.assign(new Error("HTTP 500"), { data: { error: "Database is busy." } });
    });
    await mount(HoldPage, "staff-hold-error");
    expect(text(must("staff-hold-error"))).toContain("Could not load the salaries on hold. Database is busy.");
    pages.hold = envelope("hold", rows, { netTotal: 1 });
    h.fetch.mockImplementation(async (url: string) =>
      url === "/api/payroll-settings" ? { companyName: "X" } : JSON.parse(JSON.stringify(pages.hold)),
    );
    click(must("staff-hold-error-retry"));
    await waitFor(() => !!q("staff-hold-row-1"), "the list");
  });
});

// ── New Joiners ───────────────────────────────────────────────────────────────

describe("New Joiners", () => {
  const rows = [
    joiner(21, { name: "Nila New" }),
    joiner(22, {
      name: "Sam NoSalary",
      salary: null,
      portions: null,
      canAdd: false,
      addProblem: "No monthly salary on the profile: set the salary first.",
    }),
    joiner(23, {
      name: "Old Joiner",
      joinDate: "2026-08-02",
      joinedThisMonth: false,
      portions: { first: 15000, second: 15000, recorded: false },
      payroll: payroll(623, 28000, { newJoinerParked: true, presentDays: 25 }),
    }),
  ];

  it("shows the joining date, the salary with its two 50% portions and the month's pay", async () => {
    pages["new-joiners"] = envelope("new_joiners", rows);
    await mount(NewJoinersPage, "staff-nj-row-21");
    expect(text(must("staff-nj-count"))).toBe("3");
    expect(text(must("staff-nj-joined-now"))).toBe("2 joined in November");
    expect(text(must("staff-nj-joined-21"))).toBe("Joined this month");
    expect(q("staff-nj-joined-23")).toBeNull();
    expect(text(must("staff-nj-salary-21"))).toBe("₹30,000₹15,000 + ₹15,000");
    expect(text(must("staff-nj-salary-23"))).toContain("(halves)");
    expect(text(must("staff-nj-salary-22"))).toContain("No salary");
    expect(text(must("staff-nj-pay-23"))).toBe("₹28,00025 of 26 days");
    expect(text(must("staff-nj-pay-21"))).toContain("Not worked out");
    // no salary: Add is closed with the reason, and Set salary opens the profile's Salary tab
    expect(disabled("staff-nj-add-22")).toBe(true);
    click(must("staff-nj-salary-22-set"));
    expect(window.location.pathname + window.location.search).toBe("/hr/employees/22?tab=salary");
  });

  it("adds the ticked people with a salary and tells who was added and who was refused, and why", async () => {
    pages["new-joiners"] = envelope("new_joiners", rows);
    answers["/api/payroll/add-employees"] = {
      month: 11,
      year: 2026,
      added: [{ employeeId: 21, employeeCode: "S21", name: "Nila New" }],
      refused: [
        {
          employeeId: 23,
          employeeCode: "S23",
          name: "Old Joiner",
          reason: "Inactive employee: make them active first.",
        },
      ],
      generated: [{ employeeId: 21, employeeCode: "S21", name: "Nila New" }],
      notGenerated: [],
      keptFrozen: 0,
    };
    await mount(NewJoinersPage, "staff-nj-row-21");
    click(must("staff-nj-select-all"));
    expect(text(must("staff-nj-bulk-count"))).toBe("3 selected");
    expect(text(must("staff-nj-bulk-add"))).toBe("Add to Payroll (2)");
    click(must("staff-nj-bulk-add"));
    const body = text(must("staff-nj-confirm-add-body"));
    expect(body).toContain("They join This Month from November 2026 and stay in every later month.");
    expect(body).toContain("Their November 2026 payroll is worked out now if the month is already generated.");
    expect(text(must("staff-nj-confirm-add-left-out"))).toContain(
      "1 ticked employee without a monthly salary is left out",
    );
    click(must("staff-nj-confirm-add-confirm"));
    await waitFor(() => !!q("staff-nj-result"), "the result");
    expect(posts).toEqual([
      { url: "/api/payroll/add-employees", body: { month: 11, year: 2026, employeeIds: [21, 23] } },
    ]);
    expect(text(must("staff-nj-result-title"))).toBe("1 employee added to the payroll");
    const note = text(must("staff-nj-result"));
    expect(note).toContain("Added: Nila New.");
    expect(note).toContain("Payroll of November 2026 worked out now: Nila New.");
    expect(note).toContain("Not added: Old Joiner: Inactive employee: make them active first.");
    expect(must("staff-nj-result").dataset.tone).toBe("warning");
  });

  it("shows the server's words when Add is refused", async () => {
    pages["new-joiners"] = envelope("new_joiners", rows);
    await mount(NewJoinersPage, "staff-nj-row-21");
    h.fetch.mockImplementationOnce(async () => {
      throw Object.assign(new Error("HTTP 409"), { data: { error: "A payroll run is in progress." } });
    });
    click(must("staff-nj-add-21"));
    click(must("staff-nj-confirm-add-confirm"));
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Could not add to the payroll",
        description: "A payroll run is in progress.",
        variant: "destructive",
      }),
    );
  });

  it("shows Add closed in a confirmed month, with the Undo confirm reason", async () => {
    pages["new-joiners"] = envelope("new_joiners", rows, { state: "confirmed", frozen: true });
    await mount(NewJoinersPage, "staff-nj-row-21", { monthStatus: confirmedStatus() });
    expect(disabled("staff-nj-add-21")).toBe(true);
    click(must("staff-nj-select-21"));
    expect(disabled("staff-nj-bulk-add")).toBe(true);
    expect(must("staff-nj-bulk-add-wrap").title).toBe(CONFIRMED);
    expect(text(must("staff-nj-bulk-note"))).toContain(CONFIRMED);
    expect(text(must("staff-nj-pay-21"))).toBe("Not worked outNo payroll this month");
  });

  it("in a finalized month only Move is left: no Add, a note, Move per row", async () => {
    pages["new-joiners"] = envelope("new_joiners", finalized(rows), {
      state: "finalized",
      finalized: true,
      frozen: true,
    });
    answers["/api/missed-payroll/move"] = {
      month: 11,
      year: 2026,
      moved: [{ employeeId: 23, employeeCode: "S23", name: "Old Joiner" }],
      skipped: [],
    };
    await mount(NewJoinersPage, "staff-nj-row-21", { monthStatus: finalizedStatus() });
    expect(q("staff-nj-add-21")).toBeNull();
    expect(text(must("staff-nj-finalized-note"))).toBe(
      "November 2026 is finalized: its salaries can no longer go back to This Month. Move them to Missed Payroll to " +
        "pay them. To add them to the payroll for later months, add them from the next month's New Joiners page.",
    );
    click(must("staff-nj-select-21"));
    expect(q("staff-nj-bulk-add")).toBeNull();
    expect(q("staff-nj-bulk-move")).not.toBeNull();
    click(must("staff-nj-move-23"));
    expect(text(must("staff-nj-confirm-move-body"))).toContain("add them from the next month's New Joiners page");
    click(must("staff-nj-confirm-move-confirm"));
    await waitFor(() => posts.length === 1, "the move");
    expect(posts[0]).toEqual({
      url: "/api/missed-payroll/move",
      body: { kind: "staff", month: 11, year: 2026, employeeIds: [23], from: "new_joiners" },
    });
  });

  it("filters by when they joined", async () => {
    pages["new-joiners"] = envelope("new_joiners", rows);
    await mount(NewJoinersPage, "staff-nj-row-21");
    choose("staff-nj-when", "earlier");
    await waitFor(() => tableRows("staff-nj").length === 1, "the earlier joiner");
    expect(tableRows("staff-nj")).toEqual([23]);
    expect(urlState()).toMatchObject({ njwhen: "earlier" });
  });

  it("says everyone is in the payroll when nobody waits", async () => {
    pages["new-joiners"] = envelope("new_joiners", []);
    await mount(NewJoinersPage, "staff-nj-empty");
    expect(text(must("staff-nj-empty"))).toContain("Every staff employee is in the payroll");
  });
});

// ── Skipped ───────────────────────────────────────────────────────────────────

describe("Skipped", () => {
  const rows = [
    skipped(41, {
      name: "Divya Nair",
      salary: null,
      reasonCode: "no_salary",
      reason: "No monthly salary on the profile.",
      fix: "Add the salary on the employee's profile, then generate the payroll again.",
    }),
    skipped(42, { name: "Karthik" }),
    skipped(43, {
      name: "Latha",
      reasonCode: "not_generated",
      reason: "Not worked out yet for this month.",
      fix: "Generate the payroll again: this employee would be included.",
    }),
  ];

  it("shows a loading state while each employee is checked", async () => {
    let release: (v: unknown) => void = () => {};
    h.fetch.mockImplementation(async (url: string) => {
      if (url === "/api/payroll-settings") return { companyName: "X" };
      return new Promise((resolve) => (release = resolve));
    });
    await mount(SkippedPage, "staff-skipped-loading");
    expect(text(must("staff-skipped-loading"))).toContain("this takes a few seconds");
    await act(async () => release(envelope("skipped", rows, { generated: true })));
    await waitFor(() => !!q("staff-skipped-row-41"), "the list");
  });

  it("says the month must be generated first", async () => {
    pages.skipped = envelope("skipped", [], { generated: false });
    await mount(SkippedPage, "staff-skipped-not-generated");
    expect(text(must("staff-skipped-not-generated"))).toContain("The payroll of November 2026 is not generated yet");
  });

  it("shows each reason and how to fix it, filters by reason, and checks again", async () => {
    pages.skipped = envelope("skipped", rows, { generated: true });
    await mount(SkippedPage, "staff-skipped-row-41");
    expect(must("staff-skipped-reason-41").dataset.reason).toBe("no_salary");
    expect(text(must("staff-skipped-reason-41"))).toContain("No salary");
    expect(text(must("staff-skipped-reason-41-fix"))).toBe(
      "How to fix: Add the salary on the employee's profile, then generate the payroll again.",
    );
    expect(q("staff-skipped-reason-42-fix")).toBeNull();
    click(must("staff-skipped-reason-41-set-salary"));
    expect(window.location.pathname + window.location.search).toBe("/hr/employees/41?tab=salary");

    choose("staff-skipped-reason", "not_generated");
    await waitFor(() => tableRows("staff-skipped").length === 1, "one reason");
    expect(tableRows("staff-skipped")).toEqual([43]);
    expect(patches).toEqual([{ skreason: "not_generated" }]);

    const before = h.fetch.mock.calls.filter(([u]) => String(u).startsWith("/api/payroll/pages/skipped")).length;
    click(must("staff-skipped-check-again"));
    await waitFor(
      () => h.fetch.mock.calls.filter(([u]) => String(u).startsWith("/api/payroll/pages/skipped")).length > before,
      "the check again",
    );
  });

  it("keeps Move closed before the month is finalized, then moves from Skipped", async () => {
    pages.skipped = envelope("skipped", rows, { generated: true });
    await mount(SkippedPage, "staff-skipped-row-41");
    click(must("staff-skipped-select-42"));
    expect(disabled("staff-skipped-bulk-move")).toBe(true);
    expect(text(must("staff-skipped-bulk-note"))).toBe(NOT_FINAL);
    act(() => root?.unmount());
    host?.remove();

    pages.skipped = envelope("skipped", finalized(rows), { generated: true, finalized: true, state: "finalized" });
    answers["/api/missed-payroll/move"] = {
      month: 11,
      year: 2026,
      moved: [{ employeeId: 42, employeeCode: "S42", name: "Karthik" }],
      skipped: [],
    };
    await mount(SkippedPage, "staff-skipped-row-41");
    click(must("staff-skipped-select-42"));
    click(must("staff-skipped-bulk-move"));
    click(must("staff-skipped-confirm-move-confirm"));
    await waitFor(() => posts.length === 1, "the move");
    expect(posts[0]).toEqual({
      url: "/api/missed-payroll/move",
      body: { kind: "staff", month: 11, year: 2026, employeeIds: [42], from: "skipped" },
    });
  });
});

// ── Not Included ──────────────────────────────────────────────────────────────

describe("Not Included", () => {
  const rows = [
    inactive(31, {
      name: "Paid Before Leaving",
      relevant: true,
      daysWorked: 12,
      payroll: payroll(731, 9000),
      reason: "Inactive: a payroll of November 2026 was worked out before they were made inactive.",
    }),
    inactive(32, {
      name: "Worked Unpaid",
      relevant: true,
      daysWorked: 5,
      reason: "Inactive, but worked in November 2026: inactive employees are left out of the payroll.",
    }),
    inactive(33, { name: "Long Gone" }),
  ];
  const page = (over: Record<string, unknown> = {}) => envelope("not_included", rows, { relevantCount: 2, ...over });

  it("shows the ones who worked or were paid this month first, and everyone on request", async () => {
    pages["not-included"] = page();
    await mount(NotIncludedPage, "staff-ni2-row-31");
    expect(tableRows("staff-ni2")).toEqual([31, 32]);
    expect(text(must("staff-ni2-totals"))).toBe("2 of 3 worked or paid in November");
    expect(text(must("staff-ni2-status-31"))).toBe("Inactive");
    expect(text(must("staff-ni2-days-31"))).toBe("Worked 12 days in November");
    expect(text(must("staff-ni2-pay-31"))).toContain("₹9,000");
    expect(text(must("staff-ni2-pay-32"))).toContain("No payroll");
    choose("staff-ni2-show", "all");
    await waitFor(() => tableRows("staff-ni2").length === 3, "every inactive employee");
    expect(text(must("staff-ni2-days-33"))).toBe("No work in November");
    expect(patches).toEqual([{ ni2show: "all" }]);
    // back to the default: the key leaves the address
    choose("staff-ni2-show", "relevant");
    await waitFor(() => tableRows("staff-ni2").length === 2, "the relevant ones");
    expect(patches[1]).toEqual({ ni2show: "" });
  });

  it("opens with everyone when the address says so", async () => {
    pages["not-included"] = page();
    await mount(NotIncludedPage, "staff-ni2-row-33", { url: { ni2show: "all" } });
    expect(tableRows("staff-ni2")).toEqual([31, 32, 33]);
  });

  it("offers the full list when nobody worked or was paid", async () => {
    pages["not-included"] = envelope("not_included", [rows[2]], { relevantCount: 0 });
    await mount(NotIncludedPage, "staff-ni2-none-relevant");
    click(must("staff-ni2-show-all"));
    await waitFor(() => tableRows("staff-ni2").length === 1, "the full list");
    expect(urlState()).toMatchObject({ ni2show: "all" });
  });

  it("moves the relevant ones to Missed Payroll once the month is finalized", async () => {
    const final = finalized(rows).map((r) =>
      r.relevant
        ? r
        : { ...r, canMove: false, moveProblem: "Nothing to pay: no work and no payroll in November 2026." },
    );
    pages["not-included"] = envelope("not_included", final, {
      relevantCount: 2,
      finalized: true,
      state: "finalized",
    });
    answers["/api/missed-payroll/move"] = {
      month: 11,
      year: 2026,
      moved: [
        { employeeId: 31, employeeCode: "S31", name: "Paid Before Leaving" },
        { employeeId: 32, employeeCode: "S32", name: "Worked Unpaid" },
      ],
      skipped: [],
    };
    await mount(NotIncludedPage, "staff-ni2-row-31", { url: { ni2show: "all" } });
    click(must("staff-ni2-select-all"));
    expect(text(must("staff-ni2-bulk-move"))).toBe("Move to Missed Payroll (2)");
    click(must("staff-ni2-bulk-move"));
    click(must("staff-ni2-confirm-move-confirm"));
    await waitFor(() => !!q("staff-ni2-result"), "the result");
    expect(posts[0]).toEqual({
      url: "/api/missed-payroll/move",
      body: { kind: "staff", month: 11, year: 2026, employeeIds: [31, 32], from: "not_included" },
    });
    expect(text(must("staff-ni2-result-title"))).toBe("2 employees moved to Missed Payroll");
  });

  it("a role that may not change Missed Payroll gets no ticks", async () => {
    h.levels.missed_payroll = "view";
    pages["not-included"] = page();
    await mount(NotIncludedPage, "staff-ni2-row-31");
    expect(q("staff-ni2-select-31")).toBeNull();
    expect(q("staff-ni2-move-note")).toBeNull();
  });
});
