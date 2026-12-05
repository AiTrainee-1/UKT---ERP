import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lockMutatingControls } from "@/lib/view-only-lock";
import {
  choose,
  click,
  installBrowserStubs,
  installWorld,
  mountPage,
  must,
  params,
  q,
  text,
  unmountPage,
  waitFor,
  type World,
} from "../harness";
import { holdRow, joinerRow, movable, notIncludedRow, pagePayroll, skippedRow } from "./fixtures";

// The Hold / New Joiners / Skipped / Not Included sub-pages of a Production Payroll cycle page (owner 2026-12-03, Staff
// Payroll's pages per pay period) in jsdom, with the fake server of ../harness.tsx: Unhold / Add while the week is open,
// shown closed with why when the server refuses them, gone once it is finalized (Move to Missed Payroll only,
// with a note pointing to the next period's page), a held salary paid through Missed Payroll, the bodies each action
// posts, the filters in the address, and a View-only role.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  excel: vi.fn(),
  csv: vi.fn(),
  levels: {} as Record<string, string>,
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: null }),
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
vi.mock("@/components/payroll/kit/export-table", () => ({ exportTableToExcel: h.excel, exportTableToCsv: h.csv }));
vi.mock("@/lib/tab-access", async (original) => ({
  ...(await original<typeof import("@/lib/tab-access")>()),
  useLevel: () => (key: string) => h.levels[key] ?? "edit",
}));

let world: World;

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.clearAllMocks();
  h.levels = {};
  world = installWorld(h.fetch);
});

afterEach(() => {
  expect(world.unexpected).toEqual([]);
  unmountPage();
});

const WEEKLY = "/hr/production-payroll/weekly";
const LABEL = "Weekly 2 Feb - 8 Feb 2026";
const PERIOD = { cycle: "weekly", periodStart: "2026-02-02", periodEnd: "2026-02-08" };
const NO_UNHOLD = "Your role may not unhold salaries (Production Payroll -> Hold needs Edit).";
const NO_ADD = "Your role may not add workers to the payroll (Production Payroll -> New Joiners needs Edit).";
const NOT_FINAL = `Finalize ${LABEL} first: Move to Missed Payroll is for after the period is finalized.`;

const finalized = () => {
  world.workflow = {
    state: "finalized",
    locked: true,
    frozen: true,
    finalizedAt: "2026-02-10T10:00:00+05:30",
    can: { moveToMissed: true },
  };
};

const posts = () => world.writes.filter((w) => w.method === "POST");
const disabled = (id: string) => (must(id) as HTMLButtonElement).disabled;

async function open(view: string, ready: string) {
  mountPage(`${WEEKLY}?view=${view}`);
  await waitFor(() => !!q(ready), ready);
}

// ── Hold ──────────────────────────────────────────────────────────────────────

describe("Hold", () => {
  const rows = () => [
    holdRow(1, "Asha Worker", "PC-W1"),
    holdRow(2, "Bala Worker", "PC-W2", { untilUnhold: false, holdReason: null }),
    holdRow(3, "Esha Worker", "PC-N1", { payroll: null, notWorkedOut: true }),
  ];

  it("lists the held workers with the hold, since / by, reason and the net held, in amber", async () => {
    world.pages.hold = rows();
    await open("hold", "pcp-hold-row-1");
    expect(text(must("pcp-hold-count"))).toBe("3");
    expect(text(must("pcp-hold-net"))).toBe("Net held ₹6,000");
    expect(text(must("pcp-hold-hold-1"))).toBe("Held until Unhold");
    expect(text(must("pcp-hold-hold-2"))).toBe("This period only");
    expect(text(must("pcp-hold-since-1"))).toBe("Since 9 Feb 2026 · by Priya");
    expect(text(must("pcp-hold-pay-1"))).toContain("₹3,000");
    expect(text(must("pcp-hold-pay-1"))).toContain("7 shifts · 7 days");
    expect(text(must("pcp-hold-pay-3"))).toBe("Not worked out yetHeld once generated");
    const heads = [...must("pcp-hold-table").querySelectorAll("th")].map((th) => text(th)).filter(Boolean);
    expect(heads).toEqual(["Employee", "Department", "Hold", "Reason", "Net held", "Actions"]);
    // the page's accent is the production amber
    expect(must("pcp-hold-count").className).toContain("bg-amber-50");
    expect(text(must("pcp-hold-move-note"))).toContain(`Move to Missed Payroll opens once ${LABEL} is finalized`);
    expect(world.requests()).toContain(
      "/api/payroll/production/period-pages/hold?cycle=weekly&periodStart=2026-02-02&periodEnd=2026-02-08",
    );
  });

  it("unholds while the period is open: the ticked workers in one call, told back", async () => {
    world.pages.hold = rows();
    await open("hold", "pcp-hold-row-1");
    click(must("pcp-hold-select-1"));
    click(must("pcp-hold-select-2"));
    expect(text(must("pcp-hold-bulk-unhold"))).toBe("Unhold (2)");
    click(must("pcp-hold-bulk-unhold"));
    expect(text(must("pcp-hold-confirm-unhold-body"))).toContain(
      `Their salary goes back to This Period from ${LABEL} and stays in every later period`,
    );
    click(must("pcp-hold-confirm-unhold-confirm"));
    await waitFor(() => !!q("pcp-hold-result"), "the result");
    expect(posts()).toEqual([
      {
        method: "POST",
        url: "/api/payroll/production/hold-workers",
        body: { ...PERIOD, employeeIds: [1, 2], hold: false },
      },
    ]);
    expect(text(must("pcp-hold-result-title"))).toBe("2 salaries released");
  });

  it("shows Unhold closed, with why, when the server says this login may not unhold", async () => {
    world.workflow = { can: { unhold: false } };
    world.pages.hold = rows();
    await open("hold", "pcp-hold-row-1");
    await waitFor(() => disabled("pcp-hold-unhold-1"), "Unhold to close");
    click(must("pcp-hold-select-1"));
    expect(disabled("pcp-hold-bulk-unhold")).toBe(true);
    expect(must("pcp-hold-bulk-unhold-wrap").title).toBe(NO_UNHOLD);
    expect(text(must("pcp-hold-bulk-note"))).toContain(NO_UNHOLD);
    expect(q("pcp-hold-finalized-note")).toBeNull();
    expect(posts()).toEqual([]);
  });

  it("keeps Move closed before the period is finalized, with the reason", async () => {
    world.pages.hold = rows();
    await open("hold", "pcp-hold-row-1");
    expect(q("pcp-hold-move-1")).toBeNull();
    click(must("pcp-hold-select-1"));
    expect(text(must("pcp-hold-bulk-move"))).toBe("Move to Missed Payroll (0)");
    expect(disabled("pcp-hold-bulk-move")).toBe(true);
    expect(must("pcp-hold-bulk-move-wrap").title).toBe(NOT_FINAL);
  });

  it("once finalized only Move to Missed Payroll is left, per row and in bulk, with a note for later periods", async () => {
    finalized();
    world.pages.hold = rows().map(movable);
    await open("hold", "pcp-hold-row-1");
    await waitFor(() => !!q("pcp-hold-finalized-note"), "the note");
    expect(text(must("pcp-hold-finalized-note"))).toContain(
      `${LABEL} is finalized: its salaries can no longer go back to This Period.`,
    );
    expect(text(must("pcp-hold-finalized-note"))).toContain("unhold them from the next period's Hold page");
    expect(q("pcp-hold-unhold-1")).toBeNull();
    expect(q("pcp-hold-move-note")).toBeNull();
    // per row
    click(must("pcp-hold-move-1"));
    expect(text(must("pcp-hold-confirm-move-body"))).toContain("(February 2026)");
    expect(text(must("pcp-hold-confirm-move-body"))).toContain("unhold them from the next period's Hold page");
    click(must("pcp-hold-confirm-move-confirm"));
    await waitFor(() => posts().length === 1, "the move");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: "/api/missed-payroll/move",
      body: { kind: "production", ...PERIOD, employeeIds: [1], from: "hold" },
    });
    await waitFor(() => !!q("pcp-hold-result"), "the result");
    expect(text(must("pcp-hold-result-title"))).toBe("1 worker moved to Missed Payroll");
    // in bulk
    click(must("pcp-hold-select-2"));
    click(must("pcp-hold-select-3"));
    expect(q("pcp-hold-bulk-unhold")).toBeNull();
    expect(text(must("pcp-hold-bulk-move"))).toBe("Move to Missed Payroll (2)");
    click(must("pcp-hold-bulk-move"));
    click(must("pcp-hold-confirm-move-confirm"));
    await waitFor(() => posts().length === 2, "the bulk move");
    expect(posts()[1].body).toMatchObject({ employeeIds: [2, 3], from: "hold" });
  });

  it("shows a held salary that was paid through Missed Payroll, and opens it there", async () => {
    finalized();
    world.pages.hold = [
      holdRow(1, "Asha Worker", "PC-W1", {
        payroll: pagePayroll(11, { source: "missed_payroll" }),
        missed: {
          id: 4,
          status: "paid",
          statusLabel: "Paid",
          month: 2,
          year: 2026,
          net: 3000,
          movedAt: "2026-02-12T10:00:00+05:30",
          movedBy: "Priya",
          fromThisPeriod: true,
        },
        moveProblem: "Already paid on the Missed Payroll page.",
      }),
    ];
    await open("hold", "pcp-hold-row-1");
    expect(text(must("pcp-hold-hold-1"))).toBe("Paid through Missed Payroll");
    expect(text(must("pcp-hold-pay-1-missed"))).toBe("Paid");
    // only the Missed Payroll's figures: the held row's own NET is not shown twice
    expect(text(must("pcp-hold-pay-1"))).toBe("Missed PayrollPaidNet ₹3,000");
    click(must("pcp-hold-missed-1"));
    expect(window.location.pathname + window.location.search).toBe(
      "/hr/missed-payroll?month=2&year=2026&tab=production",
    );
  });

  it("filters by name and department, kept in the address", async () => {
    world.pages.hold = [...rows(), holdRow(4, "Hari Worker", "PC-W4", { department: "Stitching" })];
    await open("hold", "pcp-hold-row-1");
    choose(must("pcp-hold-dept") as HTMLSelectElement, "Stitching");
    expect(params().hdept).toBe("Stitching");
    await waitFor(() => !q("pcp-hold-row-1"), "the filter");
    expect(q("pcp-hold-row-4")).not.toBeNull();
    expect(text(must("pcp-hold-filter-shown"))).toBe("1 of 4 shown");
  });

  it("says when nobody is on hold", async () => {
    await open("hold", "pcp-hold-empty");
    expect(text(must("pcp-hold-empty"))).toContain("No salary is on hold");
  });
});

// ── New Joiners ───────────────────────────────────────────────────────────────

describe("New Joiners", () => {
  const rows = () => [
    joinerRow(5, "Devi Worker", "PC-M1"),
    joinerRow(6, "Gita Worker", "PC-M2", {
      parkedReason: "transfer",
      joinedOn: null,
      canAdd: false,
      addProblem: "No salary per shift on the profile.",
      move: {
        id: 9,
        fromCycle: "monthly",
        fromLabel: "Monthly",
        cameFrom: "monthly",
        cameFromLabel: "Monthly",
        toCycle: "weekly",
        toLabel: "Weekly",
        changedAt: "2026-02-04T09:00:00+05:30",
        changedOn: "2026-02-04",
        changedBy: "Priya",
        reason: "Moved to the weekly line",
        lastPaidThrough: "2026-02-04",
        paysFrom: "2026-02-05",
        paidPeriods: 1,
        paidNet: 14000,
      },
    }),
  ];

  it("lists who joined or moved here, why, the days and the pay, and adds them while the period is open", async () => {
    world.pages.newJoiners = rows();
    await open("new_joiners", "pcp-nj-row-5");
    expect(text(must("pcp-nj-why-5"))).toBe("Joined this period");
    expect(text(must("pcp-nj-reason-5"))).toBe("Joined on 4 Feb 2026");
    expect(text(must("pcp-nj-days-5"))).toBe("5 days of 7 in the period");
    expect(text(must("pcp-nj-why-6"))).toBe("Moved from another cycle");
    expect(text(must("pcp-nj-reason-6"))).toBe("Moved from Monthly → Weekly on 4 Feb 2026");
    expect(text(must("pcp-nj-pay-5"))).toContain("₹1,500");
    expect(disabled("pcp-nj-add-6")).toBe(true);
    click(must("pcp-nj-add-5"));
    expect(text(must("pcp-nj-confirm-add-body"))).toContain(`Their payroll of ${LABEL} joins This Period now`);
    click(must("pcp-nj-confirm-add-confirm"));
    await waitFor(() => !!q("pcp-nj-result"), "the result");
    expect(posts()).toEqual([
      { method: "POST", url: "/api/payroll/production/add-workers", body: { ...PERIOD, employeeIds: [5] } },
    ]);
    expect(text(must("pcp-nj-result-title"))).toBe("1 worker added to the payroll");
  });

  it("shows Add closed, with why, when the server says this login may not add", async () => {
    world.workflow = { can: { addToPayroll: false } };
    world.pages.newJoiners = rows();
    await open("new_joiners", "pcp-nj-row-5");
    await waitFor(() => disabled("pcp-nj-add-5"), "Add to close");
    click(must("pcp-nj-select-5"));
    expect(disabled("pcp-nj-bulk-add")).toBe(true);
    expect(must("pcp-nj-bulk-add-wrap").title).toBe(NO_ADD);
  });

  it("once finalized only Move to Missed Payroll is left, with a note for later periods", async () => {
    finalized();
    world.pages.newJoiners = rows().map(movable);
    await open("new_joiners", "pcp-nj-row-5");
    await waitFor(() => !!q("pcp-nj-finalized-note"), "the note");
    expect(text(must("pcp-nj-finalized-note"))).toContain("add them from the next period's New Joiners page");
    expect(q("pcp-nj-add-5")).toBeNull();
    click(must("pcp-nj-select-5"));
    click(must("pcp-nj-select-6"));
    expect(q("pcp-nj-bulk-add")).toBeNull();
    click(must("pcp-nj-bulk-move"));
    click(must("pcp-nj-confirm-move-confirm"));
    await waitFor(() => posts().length === 1, "the move");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: "/api/missed-payroll/move",
      body: { kind: "production", ...PERIOD, employeeIds: [5, 6], from: "new_joiners" },
    });
  });

  it("filters by why they are here", async () => {
    world.pages.newJoiners = rows();
    await open("new_joiners", "pcp-nj-row-5");
    choose(must("pcp-nj-why") as HTMLSelectElement, "transfer");
    expect(params().njwhy).toBe("transfer");
    await waitFor(() => !q("pcp-nj-row-5"), "the filter");
    expect(q("pcp-nj-row-6")).not.toBeNull();
  });
});

// ── Skipped ───────────────────────────────────────────────────────────────────

describe("Skipped", () => {
  it("shows each reason and how to fix it, filters by reason, and checks again", async () => {
    world.pages.skipped = [
      skippedRow(3, "Esha Worker", "PC-N1"),
      skippedRow(4, "Hari Worker", "PC-W4", {
        salaryPerShift: 500,
        productionSplit: { shiftSalary: 400, others: 100, overall: 500, recorded: true },
        reasonCode: "drafts",
        reason: "Draft payslips of another period share these days.",
        fix: "Generate with Replace the overlapping draft payslips.",
      }),
    ];
    await open("skipped", "pcp-skipped-row-3");
    expect(must("pcp-skipped-reason-3").dataset.reason).toBe("no_salary");
    expect(text(must("pcp-skipped-reason-3"))).toContain("No salary per shift");
    expect(text(must("pcp-skipped-reason-3-fix"))).toContain("Set the salary per shift on the profile");
    expect(text(must("pcp-skipped-reason-4"))).toContain("Draft payslips in the way");
    // the rate with its Per-Day Shift Salary + Others under it
    expect(text(must("pcp-skipped-row-4"))).toContain("₹500 / shift400 + 100");
    choose(must("pcp-skipped-reason") as HTMLSelectElement, "drafts");
    expect(params().skreason).toBe("drafts");
    await waitFor(() => !q("pcp-skipped-row-3"), "the filter");
    const asked = () => world.requests().filter((r) => r.includes("/period-pages/skipped")).length;
    expect(asked()).toBe(1);
    click(must("pcp-skipped-check-again"));
    await waitFor(() => asked() === 2, "a second check");
  });

  it("says nobody is skipped yet while the period is not generated", async () => {
    world.people = world.people.map((p) => ({ ...p, payroll: null }));
    await open("skipped", "pcp-skipped-not-generated");
    expect(text(must("pcp-skipped-not-generated"))).toContain("is not generated yet");
  });
});

// ── Not Included ──────────────────────────────────────────────────────────────

describe("Not Included", () => {
  const rows = () => [
    notIncludedRow(7, "Kavi Worker", "PC-X1"),
    notIncludedRow(8, "Lata Worker", "PC-X2", { relevant: false, daysWorked: 0 }),
  ];

  it("opens on the inactive workers who worked or were paid this period, and shows everyone on request", async () => {
    world.pages.notIncluded = rows();
    await open("not_included", "pcp-ni2-row-7");
    expect(q("pcp-ni2-row-8")).toBeNull();
    expect(text(must("pcp-ni2-count"))).toBe("1");
    expect(text(must("pcp-ni2-totals"))).toBe("1 of 2 worked or paid in the period");
    expect(text(must("pcp-ni2-days-7"))).toBe("Worked 3 days in the period");
    choose(must("pcp-ni2-show") as HTMLSelectElement, "all");
    expect(params().ni2show).toBe("all");
    await waitFor(() => !!q("pcp-ni2-row-8"), "everyone");
  });

  it("moves the relevant ones to Missed Payroll once the period is finalized", async () => {
    finalized();
    world.pages.notIncluded = rows().map((r) => (r.relevant ? movable(r) : r));
    await open("not_included", "pcp-ni2-row-7");
    click(must("pcp-ni2-select-7"));
    click(must("pcp-ni2-bulk-move"));
    click(must("pcp-ni2-confirm-move-confirm"));
    await waitFor(() => posts().length === 1, "the move");
    expect(posts()[0].body).toEqual({ kind: "production", ...PERIOD, employeeIds: [7], from: "not_included" });
  });
});

// ── A View-only role ──────────────────────────────────────────────────────────

describe("a View-only role", () => {
  it("can read, filter and export the Hold page, but has no Unhold and no tick boxes", async () => {
    h.levels["production_payroll.hold"] = "view";
    world.pages.hold = [holdRow(1, "Asha Worker", "PC-W1")];
    await open("hold", "pcp-hold-row-1");
    expect(q("pcp-hold-unhold-1")).toBeNull();
    expect(q("pcp-hold-select-1")).toBeNull();
    lockMutatingControls(document.body);
    expect(disabled("pcp-hold-export")).toBe(false);
    expect(disabled("pcp-hold-profile-1")).toBe(false);
    // the sub-tabs only move between pages ("New Joiners" is no "new" button)
    expect(disabled("view-new_joiners")).toBe(false);
  });

  it("New Joiners has no Add to Payroll for a role that may only view it", async () => {
    h.levels["production_payroll.new_joiners"] = "view";
    world.pages.newJoiners = [joinerRow(5, "Devi Worker", "PC-M1")];
    await open("new_joiners", "pcp-nj-row-5");
    expect(q("pcp-nj-add-5")).toBeNull();
    expect(q("pcp-nj-select-5")).toBeNull();
  });
});
