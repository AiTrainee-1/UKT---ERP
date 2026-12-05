import { act, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MovedOutRow } from "@/lib/api-client/custom-hooks";
import { WEEK } from "../fixtures";
import {
  batchOf,
  choose,
  click,
  installBrowserStubs,
  installWorld,
  mountPage,
  must,
  params,
  press,
  q,
  settle,
  text,
  typeInto,
  unmountPage,
  waitFor,
  type World,
} from "../harness";

// This Period of the Weekly Production Payroll page (owner 2026-12-04: Weekly payroll is the single source of truth) in
// jsdom, with the fake server of ../harness.tsx: the workflow card (Generate -> Finalize -> Paid, no Confirm; Unlock back
// to Generated with a reason), the week split by pay category with workers of no category closing Finalize, Hold salary
// from a row while the week is open, Mark as Paid (Weekly workers only) and its toast naming the new payment batch with
// View batch, the batch picker and card with its exports and the bank file (checked first, every download logged), the
// payment column and the Moved out sub-page.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  download: vi.fn(),
  batchFile: vi.fn(),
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
vi.mock("@/lib/api-client/custom-hooks/production-payroll-pages", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-hooks/production-payroll-pages")>()),
  downloadProductionBatchFile: h.batchFile,
}));
vi.mock("@/lib/report-download", () => ({ downloadReportFile: h.download }));
vi.mock("@/lib/tab-access", async (original) => ({
  ...(await original<typeof import("@/lib/tab-access")>()),
  useLevel: () => (key: string) => h.levels[key] ?? "edit",
}));

let world: World;

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.clearAllMocks();
  h.levels = {};
  h.batchFile.mockResolvedValue("PPB-W-2026-02-001-Bank-File.xlsx");
  world = installWorld(h.fetch);
});

afterEach(() => {
  expect(world.unexpected).toEqual([]);
  unmountPage();
});

const WEEKLY = "/hr/production-payroll/weekly";
const LABEL = "Weekly 2 Feb - 8 Feb 2026";
const PERIOD = { cycle: "weekly", ...WEEK };

/** Opens This Period and waits until the workflow card is in. */
async function openThisPeriod(url = WEEKLY) {
  mountPage(url);
  await waitFor(() => !!q("pcp-workflow"), "the workflow card");
}

const posts = () => world.writes.filter((w) => w.method === "POST");
const disabled = (id: string) => (must(id) as HTMLButtonElement).disabled;
const stepStates = () => ["generated", "finalized", "paid"].map((k) => must(`pcp-step-${k}`).dataset.state ?? "");

/** Types into a textarea the way React sees it (the reason boxes). */
const typeReason = (el: HTMLElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

const finalizedPeriod = () => {
  world.workflow = {
    state: "finalized",
    locked: true,
    frozen: true,
    finalizedAt: "2026-02-10T10:00:00+05:30",
    finalizedBy: "Priya",
    can: { markPaid: true, unlock: true, moveToMissed: true },
  };
};
const paidPeriod = () => {
  finalizedPeriod();
  world.workflow = {
    ...world.workflow,
    state: "paid",
    paidAt: "2026-02-11T10:00:00+05:30",
    paidOn: "2026-02-11",
    paidBy: "Priya",
    daysToPay: 1,
    can: { markPaid: false, unlock: false },
  };
};

// ── the workflow card ─────────────────────────────────────────────────────────

describe("the workflow card", () => {
  it("a generated week: Generated done, Finalize next (no Confirm step), and the header says Generated", async () => {
    await openThisPeriod();
    expect(must("pcp-workflow").dataset.state).toBe("generated");
    expect(stepStates()).toEqual(["done", "current", "upcoming"]);
    expect(q("pcp-step-confirmed")).toBeNull();
    expect(must("pcp-next-action").dataset.action).toBe("finalize");
    expect(text(must("pcp-next-action"))).toBe("Finalize");
    expect(disabled("pcp-next-action")).toBe(false);
    expect(q("pcp-unconfirm-open")).toBeNull();
    await waitFor(() => !!q("pcp-header-state"), "the header chip");
    expect(text(q("pcp-header-state"))).toBe("Generated");
  });

  it("splits the week by pay category, and says Mark as Paid here pays the Weekly workers only", async () => {
    world.workflow = {
      categories: {
        weekly: { label: "Weekly", generated: 1, inPayroll: 1, net: 3000, paid: 0, paidOn: "weekly" },
        biweekly: { label: "BiWeekly", generated: 2, inPayroll: 2, net: 5000, paid: 0, paidOn: "biweekly" },
        monthly: { label: "Monthly", generated: 1, inPayroll: 1, net: 4000, paid: 0, paidOn: "monthly" },
        unassigned: { label: "No pay category", generated: 0, inPayroll: 0, net: 0, paid: 0, paidOn: null },
      },
    };
    await openThisPeriod();
    await waitFor(() => !!q("pcp-categories"), "the category strip");
    expect(text(must("pcp-category-weekly"))).toContain("Paid on this page");
    expect(text(must("pcp-category-biweekly"))).toContain("Paid on the BiWeekly page");
    expect(text(must("pcp-category-monthly"))).toContain("Paid on the Monthly page");
    expect(text(must("pcp-categories-note"))).toContain("cover the Weekly workers only");
    const links = [...must("pcp-categories-note").querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/hr/production-payroll/biweekly", "/hr/production-payroll/monthly"]);
    // nobody without a category: no warning, Finalize open
    expect(q("pcp-unassigned-warning")).toBeNull();
    expect(disabled("pcp-next-action")).toBe(false);
  });

  it("workers with no pay category close Finalize: named, with why and a link to give them one", async () => {
    Object.assign(world.people[0].payroll!, { payCategory: "unassigned" });
    world.workflow = {
      unassignedBlocked: true,
      categories: {
        weekly: { label: "Weekly", generated: 0, inPayroll: 0, net: 0, paid: 0, paidOn: "weekly" },
        biweekly: { label: "BiWeekly", generated: 0, inPayroll: 0, net: 0, paid: 0, paidOn: "biweekly" },
        monthly: { label: "Monthly", generated: 0, inPayroll: 0, net: 0, paid: 0, paidOn: "monthly" },
        unassigned: { label: "No pay category", generated: 1, inPayroll: 1, net: 3000, paid: 0, paidOn: null },
      },
      can: { finalize: false },
    };
    await openThisPeriod();
    await waitFor(() => !!q("pcp-unassigned-people"), "the names");
    expect(text(must("pcp-unassigned-warning"))).toContain("1 worker in This Period has no pay category");
    expect(text(must("pcp-unassigned-people"))).toContain("Asha Worker");
    expect(must("pcp-unassigned-assign").getAttribute("href")).toBe("/hr/employees/productionEmployee");
    expect(world.requests()).toContain(
      "/api/payroll/production?cycle=weekly&periodStart=2026-02-02&periodEnd=2026-02-08&category=unassigned",
    );
    expect(disabled("pcp-next-action")).toBe(true);
    expect(must("pcp-next-action").parentElement!.title).toContain("1 worker in This Period has no pay category");
    expect(text(must("pcp-workflow-blocked"))).toContain("Give them one on Production Employees");
  });

  it("Finalize asks the owner's question and locks the week for every pay category", async () => {
    await openThisPeriod(`${WEEKLY}?layout=table`);
    await waitFor(() => !!q("payroll-record-markpaid-11") && !!q("payroll-record-hold-11"), "the row's actions");
    click(must("pcp-next-action"));
    expect(text(must("pcp-finalize-question"))).toContain("payroll generation and recomputation will be locked");
    expect(text(must("pcp-finalize-summary"))).toContain("1 worker in the payroll, total NET ₹3,000");
    expect(text(must("pcp-finalize-summary"))).toContain("locks the week for every pay category");
    click(must("pcp-finalize-yes"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({ method: "POST", url: "/api/payroll/production/period-finalize", body: PERIOD });
    await waitFor(() => must("pcp-workflow").dataset.state === "finalized", "Finalized");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: `${LABEL} is finalized` }));
    expect(stepStates()).toEqual(["done", "done", "current"]);
    expect(must("pcp-next-action").dataset.action).toBe("markPaid");
    expect(q("pcp-unlock-open")).not.toBeNull();
    expect(text(q("pcp-period-locked"))).toBe("Finalized: locked");
    // locked: no Generate, no Mark as Cleared, no Hold
    expect(disabled("pcp-generate-open")).toBe(true);
    expect(must("pcp-generate-open").parentElement!.title).toBe(
      `${LABEL} is finalized (Payroll Done): its payroll is locked for good`,
    );
    await waitFor(() => !q("payroll-record-markpaid-11") && !q("payroll-record-hold-11"), "the row actions to go");
  });

  it("Finalize is closed with the server's reason while something blocks it", async () => {
    world.workflow = { can: { finalize: false } };
    world.workflow!.finalizeBlockers = ["1 worker is still waiting in New Joiners. Add them to the payroll first."];
    await openThisPeriod();
    expect(disabled("pcp-next-action")).toBe(true);
    expect(must("pcp-next-action").parentElement!.title).toContain("waiting in New Joiners");
    expect(text(must("pcp-workflow-blocked"))).toContain("waiting in New Joiners");
  });

  it("Unlock takes a finalized, unpaid week back to Generated, with a reason", async () => {
    finalizedPeriod();
    await openThisPeriod();
    click(must("pcp-unlock-open"));
    expect(text(must("pcp-unlock-consequence"))).toContain("the week is open again");
    typeReason(must("pcp-unlock-reason"), "A salary has to be corrected");
    click(must("pcp-unlock-yes"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: "/api/payroll/production/period-unlock",
      body: { ...PERIOD, reason: "A salary has to be corrected" },
    });
    await waitFor(() => must("pcp-workflow").dataset.state === "generated", "open again");
    expect(must("pcp-next-action").dataset.action).toBe("finalize");
  });

  it("a paid period is locked for good: nothing to press", async () => {
    paidPeriod();
    world.batches = [batchOf()];
    await openThisPeriod();
    expect(stepStates()).toEqual(["done", "done", "done"]);
    expect(q("pcp-next-action")).toBeNull();
    expect(text(must("pcp-workflow-paid"))).toContain("Paid: locked for good");
    expect(text(must("pcp-step-paid"))).toContain("1 payment batch");
  });

  it("a unit login sees the steps, read only", async () => {
    world.workflow = { wholeCompany: false, can: { finalize: false } };
    await openThisPeriod();
    expect(q("pcp-workflow-actions")).toBeNull();
    expect(text(must("pcp-workflow-readonly"))).toContain("only a whole-company login can finalize it");
  });

  it("a role that may only view Payroll Done sees Finalize closed, with why", async () => {
    h.levels["production_payroll.finalize"] = "view";
    await openThisPeriod();
    expect(disabled("pcp-next-action")).toBe(true);
    expect(text(must("pcp-workflow-blocked"))).toContain("Production Payroll -> Payroll Done needs Edit");
  });
});

// ── Mark as Paid and the payment batches ──────────────────────────────────────

describe("Mark as Paid", () => {
  it("takes the paid day (never in the future), makes a batch, and its toast offers View batch", async () => {
    finalizedPeriod();
    await openThisPeriod();
    click(must("pcp-next-action"));
    expect(text(must("pcp-paid-count"))).toContain("1 Weekly worker will be marked Paid, in one new payment batch");
    expect(q("pcp-paid-other-pages")).toBeNull();
    const day = must("pcp-paid-on") as HTMLInputElement;
    typeInto(day, "2999-01-01");
    await waitFor(() => !!q("pcp-paid-on-problem"), "the problem");
    expect(text(q("pcp-paid-on-problem"))).toContain("cannot be in the future");
    expect(disabled("pcp-paid-yes")).toBe(true);
    typeInto(day, "2026-02-11");
    await waitFor(() => !q("pcp-paid-on-problem"), "a good day");
    click(must("pcp-paid-yes"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: "/api/payroll/production/period-paid",
      body: { ...PERIOD, paidOn: "2026-02-11" },
    });
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    const shown = h.toast.mock.calls.at(-1)![0] as {
      title: string;
      description: string;
      action?: ReactElement<{ altText: string; onClick: () => void; children: ReactNode }>;
    };
    expect(shown.title).toBe(`${LABEL} marked as Paid · batch PPB-W-2026-02-001`);
    expect(shown.description).toBe(
      "1 worker marked Paid on 11 Feb 2026. Its bank file and statements are in payment batch PPB-W-2026-02-001 on This Period.",
    );
    expect(shown.action!.props.children).toBe("View batch");
    expect(shown.action!.props.altText).toBe("View batch PPB-W-2026-02-001");
    act(() => shown.action!.props.onClick());
    expect(params().batch).toBe("70");
    await waitFor(() => !!q("pcp-batch-card"), "the batch");
    expect(text(must("pcp-batch-code"))).toBe("PPB-W-2026-02-001");
  });
});

describe("the payment batches", () => {
  const twoBatches = () => {
    paidPeriod();
    world.batches = [
      batchOf({ id: 71, seq: 2, employeeCount: 2, totalNet: 4500, paidOn: "2026-02-12" }),
      batchOf({ id: 70, seq: 1 }),
    ];
  };

  it("are not shown before the period is paid; the bank file is never on This Period", async () => {
    finalizedPeriod();
    await openThisPeriod();
    expect(q("pcp-batches")).toBeNull();
    expect(q("pcp-export-bank")).toBeNull();
  });

  it("a paid period picks a batch with a select (the newest first) and shows its card", async () => {
    twoBatches();
    world.batchDetail = {
      exports: [
        {
          id: 3,
          exportedAt: "2026-02-12T09:00:00+05:30",
          exportedBy: "Priya",
          fileName: "PPB-W-2026-02-002-Bank-File.xlsx",
          rows: 2,
          total: 4500,
        },
      ],
    };
    await openThisPeriod();
    await waitFor(() => !!q("pcp-batch-card"), "the batch card");
    const select = must("pcp-batch-select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.text.split(" · ")[0])).toEqual(["PPB-W-2026-02-002", "PPB-W-2026-02-001"]);
    expect(select.value).toBe("71");
    expect(text(must("pcp-batch-code"))).toBe("PPB-W-2026-02-002");
    expect(text(must("pcp-batch-count"))).toBe("2");
    expect(text(must("pcp-batch-total"))).toBe("₹4,500.00");
    expect(text(must("pcp-batch-paid-on"))).toBe("12 Feb 2026");
    expect(text(must("pcp-batch-created"))).toContain("by Priya");
    await waitFor(() => text(q("pcp-batch-downloads")).includes("downloaded 1 time"), "the download count");
    // the bank-file history folds open
    click(must("pcp-batch-history-toggle"));
    expect(text(must("pcp-batch-history-row"))).toContain("PPB-W-2026-02-002-Bank-File.xlsx");
    choose(select, "70");
    expect(params().batch).toBe("70");
    await waitFor(() => text(q("pcp-batch-code")) === "PPB-W-2026-02-001", "the other batch");
    expect(world.requests()).toContain("/api/payroll/production/batch?id=70");
  });

  it("exports the batch's Salary statement (PDF / Excel) and payroll statement", async () => {
    twoBatches();
    await openThisPeriod(`${WEEKLY}?batch=70`);
    await waitFor(() => !!q("pcp-batch-export"), "the batch card");
    press(must("pcp-batch-export"), "Enter");
    await waitFor(() => !!q("pcp-batch-export-statement-pdf"), "the menu");
    click(must("pcp-batch-export-statement-pdf"));
    await settle();
    await waitFor(() => h.batchFile.mock.calls.length === 1, "the PDF");
    expect(h.batchFile).toHaveBeenLastCalledWith(
      70,
      { kind: "statement", fmt: "pdf" },
      "PPB-W-2026-02-001-Salary-Statement.pdf",
    );
    await waitFor(() => !q("pcp-batch-export-statement-pdf"), "the menu to close");
    press(must("pcp-batch-export"), "Enter");
    await waitFor(() => !!q("pcp-batch-export-statement-xlsx"), "the menu");
    expect(text(q("pcp-batch-export-report-xlsx"))).toContain("Payroll statement (Excel)");
    click(must("pcp-batch-export-report-xlsx"));
    await settle();
    await waitFor(() => h.batchFile.mock.calls.length === 2, "the payroll statement");
    expect(h.batchFile).toHaveBeenLastCalledWith(70, { kind: "report" }, "PPB-W-2026-02-001-Payroll-Statement.xlsx");
  });

  it("the bank file runs the bank check first, then downloads; downloading again only adds history", async () => {
    twoBatches();
    world.bankCheck = {
      leftOut: [{ employeeId: 2, payrollId: 12, code: "PC-W2", name: "Bala Worker", reason: "No bank account number" }],
    };
    await openThisPeriod(`${WEEKLY}?batch=70`);
    await waitFor(() => !!q("pcp-batch-bank"), "the batch card");
    click(must("pcp-batch-bank"));
    await waitFor(() => !!q("pcp-bank-review"), "the bank check");
    expect(world.requests()).toContain("/api/payroll/production/batch/bank-check?id=70");
    expect(text(must("pcp-bank-included"))).toContain("1 worker will be paid by bank transfer, total ₹3,000.00");
    expect(text(must("pcp-bank-left-out"))).toContain("No bank account number (1)");
    expect(h.batchFile).not.toHaveBeenCalled();
    const detailAsks = () => world.requests().filter((r) => r === "/api/payroll/production/batch?id=70").length;
    const before = detailAsks();
    click(must("pcp-bank-confirm"));
    await waitFor(() => h.batchFile.mock.calls.length === 1, "the download");
    expect(h.batchFile).toHaveBeenCalledWith(70, { kind: "bank-file" }, "PPB-W-2026-02-001-Bank-File.xlsx");
    // its history is asked again (every download is logged on the server)
    await waitFor(() => detailAsks() > before, "the history to refresh");
    await waitFor(() => !q("pcp-bank-review"), "the check to close");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bank file downloaded" }));
  });

  it("a period paid before the batches existed says it has none", async () => {
    paidPeriod();
    await openThisPeriod();
    await waitFor(() => !!q("pcp-batches-none"), "the note");
    expect(text(must("pcp-batches-none"))).toContain("was paid before payment batches existed");
  });
});

// ── Hold salary from a row ────────────────────────────────────────────────────

describe("Hold salary on a row", () => {
  it("holds one worker while the period is open: the salary leaves This Period", async () => {
    await openThisPeriod(`${WEEKLY}?layout=table`);
    await waitFor(() => !!q("payroll-record-hold-11"), "Hold salary");
    click(must("payroll-record-hold-11"));
    expect(text(must("pcp-row-hold-consequence"))).toContain("Held until you press Unhold on the Hold page");
    expect(text(must("pcp-row-hold-who"))).toContain("PC-W1");
    typeInto(must("pcp-row-hold-reason") as HTMLInputElement, "Documents pending");
    click(must("pcp-row-hold-yes"));
    await waitFor(() => posts().length === 1, "the request");
    expect(posts()[0]).toEqual({
      method: "POST",
      url: "/api/payroll/production/hold-workers",
      body: { ...PERIOD, employeeIds: [1], hold: true, reason: "Documents pending" },
    });
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Asha Worker's salary is on hold" }));
    await waitFor(() => !q("payroll-record-row-11"), "the row to leave This Period");
    await waitFor(() => text(q("view-this_period-count")) === "0", "the count");
  });

  it("is not offered to a role that may only view Hold", async () => {
    h.levels["production_payroll.hold"] = "view";
    await openThisPeriod(`${WEEKLY}?layout=table`);
    await waitFor(() => !!q("payroll-record-details-11"), "the row");
    expect(q("payroll-record-hold-11")).toBeNull();
  });
});

// ── the records and Moved out ─────────────────────────────────────────────────

describe("the records", () => {
  it("say whether each payslip is paid", async () => {
    await openThisPeriod(`${WEEKLY}?layout=table`);
    await waitFor(() => !!q("payroll-record-payment-11"), "the payment cell");
    expect(text(q("payroll-record-payment-11"))).toBe("Not paid");
  });
});

describe("Moved out", () => {
  const out = (over: Partial<MovedOutRow> = {}): MovedOutRow => ({
    id: 9,
    fromCycle: "weekly",
    fromLabel: "Weekly",
    cameFrom: "weekly",
    cameFromLabel: "Weekly",
    toCycle: "biweekly",
    toLabel: "BiWeekly",
    changedAt: "2026-02-04T09:00:00+05:30",
    changedOn: "2026-02-04",
    changedBy: "Priya",
    reason: "Moved to the fortnightly line",
    lastPaidThrough: "2026-02-08",
    paysFrom: "2026-02-09",
    paidPeriods: 6,
    paidNet: 21000,
    employeeId: 7,
    employeeCode: "PC-X1",
    name: "Hari Worker",
    departmentName: "Weaving",
    employeeStatus: "active",
    currentCycle: "biweekly",
    generationsSince: 0,
    hidden: false,
    lastPayroll: { ...WEEK, payrollId: 31, status: "pending", paymentStatus: "not_paid", net: 3500 },
    ...over,
  });

  it("is a sub-page: who moved to another cycle and what this cycle paid them", async () => {
    world.movedOut = { moves: [out()], olderCount: 2 };
    mountPage(`${WEEKLY}?view=moved`);
    await waitFor(() => !!q("pcp-moved-row-PC-X1"), "the row");
    const row = text(q("pcp-moved-row-PC-X1"));
    expect(row).toContain("Moved to BiWeekly on 4 Feb 2026 by Priya");
    expect(row).toContain("Paid here up to 8 Feb 2026: 6 pay periods, ₹21,000 net");
    click(must("pcp-moved-older"));
    await waitFor(
      () => world.requests().includes("/api/payroll/production/moved-out?cycle=weekly&older=1"),
      "the older moves",
    );
  });
});
