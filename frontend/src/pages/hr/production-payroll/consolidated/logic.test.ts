import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  ASHA_W,
  BALA_W,
  OLD_PERIOD,
  WEEK1,
  WEEK2,
  WINDOW,
  openWeekOf,
  totalsOf,
  weekOf,
  windowItemOf,
  windowStatusOf,
} from "./fixtures";
import {
  defaultWindow,
  holdProblem,
  matchesShow,
  openWeeksReason,
  pickHistory,
  refusedWeeks,
  resolveConsolidatedView,
  weekStateText,
  weeklyPageHref,
  windowFromUrl,
  windowNext,
  windowOptionLabel,
  windowParam,
  windowSteps,
  windowColumns,
  windowSummary,
  workerPayment,
  workerWeeksText,
} from "./logic";

// The BiWeekly / Monthly pages' rules (owner 2026-12-04): nothing is generated there; a window of weeks is finalized
// once every week is finalized on the Weekly page, then paid in one batch.

describe("the page's sub-tabs and window in the address", () => {
  it("opens This Window for anything it does not know, old This Period links included", () => {
    expect(resolveConsolidatedView("hold")).toBe("hold");
    expect(resolveConsolidatedView("history")).toBe("history");
    expect(resolveConsolidatedView("this_period")).toBe("window");
    expect(resolveConsolidatedView("generate")).toBe("window");
    expect(resolveConsolidatedView(undefined)).toBe("window");
  });

  it("reads and writes a window as its first and last day", () => {
    expect(windowFromUrl("2026-01-26_2026-02-08")).toEqual(WINDOW);
    expect(windowFromUrl("nonsense")).toBeNull();
    expect(windowParam(WINDOW)).toBe("2026-01-26_2026-02-08");
  });

  it("opens on the window due next, else the newest", () => {
    const later = windowItemOf({ periodStart: "2026-02-09", periodEnd: "2026-02-22" }, "open");
    const due = windowItemOf(WINDOW, "ready", { isNext: true });
    expect(defaultWindow([later, due])).toEqual(WINDOW);
    expect(defaultWindow([later, windowItemOf(WINDOW, "paid")])).toEqual({
      periodStart: "2026-02-09",
      periodEnd: "2026-02-22",
    });
    expect(defaultWindow([])).toBeNull();
  });

  it("names a window in the picker with where it stands", () => {
    expect(
      windowOptionLabel(windowItemOf(WINDOW, "ready", { isNext: true, weeks: [weekOf(WEEK1), weekOf(WEEK2)] })),
    ).toBe("26 Jan - 8 Feb 2026 · Ready to finalize · 2 of 2 weeks finalized · next due");
    expect(windowOptionLabel(windowItemOf(WINDOW, "paid"))).toBe("26 Jan - 8 Feb 2026 · Paid");
  });
});

describe("the weeks of a window", () => {
  it("each links to its week on the Weekly page", () => {
    expect(weeklyPageHref(WEEK2)).toBe("/hr/production-payroll/weekly?period=2026-02-02_2026-02-08");
  });

  it("says where each week stands on the Weekly page", () => {
    expect(weekStateText(weekOf(WEEK1))).toBe("Finalized on the Weekly page");
    expect(weekStateText(openWeekOf(WEEK2))).toBe("Generated, not finalized yet");
    expect(weekStateText({ state: "not_generated", ended: false, rows: 0 })).toBe("Not ended yet");
    expect(weekStateText({ state: "not_generated", ended: true, rows: 0 })).toBe("Not generated yet");
  });

  it("names the weeks still open", () => {
    expect(openWeeksReason([openWeekOf(WEEK2)])).toBe(
      "1 week of the window is not finalized on the Weekly page yet: 2 Feb - 8 Feb 2026.",
    );
    expect(openWeeksReason([])).toBe("");
  });
});

describe("the window's workflow (no Generate)", () => {
  it("Weeks finalized -> Finalized -> Paid", () => {
    expect(windowSteps(windowStatusOf("ready")).map((s) => s.state)).toEqual(["done", "current", "upcoming"]);
    expect(windowSteps(windowStatusOf("open", [weekOf(WEEK1), openWeekOf(WEEK2)])).map((s) => s.state)).toEqual([
      "current",
      "upcoming",
      "upcoming",
    ]);
    expect(windowSteps(windowStatusOf("paid")).map((s) => s.state)).toEqual(["done", "done", "done"]);
  });

  it("a window waiting for a week shows Finalize closed with the week it waits for", () => {
    const next = windowNext(windowStatusOf("open", [weekOf(WEEK1), openWeekOf(WEEK2)]));
    expect(next).toEqual({
      action: "finalize",
      allowed: false,
      blocked: "1 week of the window is not finalized on the Weekly page yet: 2 Feb - 8 Feb 2026.",
      undo: null,
    });
  });

  it("prefers the server's own reasons", () => {
    const s = windowStatusOf("open", [weekOf(WEEK1), openWeekOf(WEEK2)], { finalizeBlockers: ["Week 2 is open."] });
    expect(windowNext(s).blocked).toBe("Week 2 is open.");
  });

  it("ready: Finalize; finalized: Mark as Paid with Unlock; paid: nothing", () => {
    expect(windowNext(windowStatusOf("ready"))).toMatchObject({ action: "finalize", allowed: true, undo: null });
    expect(windowNext(windowStatusOf("finalized"))).toMatchObject({
      action: "markPaid",
      allowed: true,
      undo: "unlock",
    });
    expect(windowNext(windowStatusOf("paid")).action).toBeNull();
  });

  it("a role that may only view the step sees it closed, with why; a unit login too", () => {
    const viewOnly = windowNext(windowStatusOf("ready"), () => false);
    expect(viewOnly.allowed).toBe(false);
    expect(viewOnly.blocked).toContain("Payroll Done needs Edit");
    const unit = windowNext(
      windowStatusOf("ready", undefined, {
        wholeCompany: false,
        can: { ...windowStatusOf("ready").can, finalize: false },
      }),
    );
    expect(unit.blocked).toContain("whole-company");
  });

  it("reads the weeks a refused Finalize names", () => {
    const err = new ApiError(
      new Response(null, { status: 409 }),
      { error: "Finalize the weeks first.", missingWeeks: [openWeekOf(WEEK2)] },
      { method: "POST", url: "/x" },
    );
    expect(refusedWeeks(err).map((w) => w.label)).toEqual(["2 Feb - 8 Feb 2026"]);
    expect(refusedWeeks(new Error("network"))).toEqual([]);
  });

  it("sums the window up for the Finalize popup", () => {
    expect(windowSummary(windowStatusOf("ready"))).toBe(
      "2 workers in the payroll (4 weekly rows), total NET ₹6,000; 1 on hold (₹2,800, not paid by the window).",
    );
  });
});

describe("the workers", () => {
  it("one payment pill per worker", () => {
    expect(workerPayment(ASHA_W())).toEqual({ label: "To be paid", tone: "neutral" });
    expect(workerPayment(BALA_W())).toEqual({ label: "On hold", tone: "warning" });
    expect(workerPayment(ASHA_W({ paymentStatus: "paid" })).label).toBe("Paid");
    expect(workerPayment(ASHA_W({ payableNet: 0 })).label).toBe("Nothing to pay");
  });

  it("counts their weeks in the window's payroll", () => {
    expect(workerWeeksText(ASHA_W())).toBe("2 of 2 weeks");
    expect(workerWeeksText(BALA_W())).toBe("0 of 2 weeks");
  });

  it("filters by what is left to do", () => {
    expect(matchesShow(ASHA_W(), "to_pay")).toBe(true);
    expect(matchesShow(BALA_W(), "to_pay")).toBe(false);
    expect(matchesShow(BALA_W(), "held")).toBe(true);
    expect(matchesShow(ASHA_W(), "missing")).toBe(false);
  });

  it("closes Hold once the window is finalized, and for a role that may only view holds", () => {
    expect(holdProblem(windowStatusOf("ready"), true)).toBeNull();
    expect(holdProblem(windowStatusOf("finalized"), true)).toBe(
      "BiWeekly 26 Jan - 8 Feb 2026 is finalized: unlock it first to hold or unhold anyone.",
    );
    expect(holdProblem(windowStatusOf("ready"), false)).toBe(
      "Your role may only view holds (Production Payroll -> Hold needs Edit).",
    );
  });
});

describe("History", () => {
  it("opens the old period in the address, else the newest", () => {
    const older = { ...OLD_PERIOD, periodStart: "2025-10-27", periodEnd: "2025-11-09" };
    expect(pickHistory([OLD_PERIOD, older], "2025-10-27_2025-11-09")).toBe(older);
    expect(pickHistory([OLD_PERIOD, older], "")).toBe(OLD_PERIOD);
    expect(pickHistory([], "")).toBeNull();
  });
});

describe("the window's export", () => {
  it("splits each worker's gross into Per-Day Shift Salary and Others (the weeks added up)", () => {
    const cols = windowColumns();
    const cell = (key: string, w: ReturnType<typeof ASHA_W>) => cols.find((c) => c.key === key)!.value!(w);
    const keys = cols.map((c) => c.key);
    expect(keys.slice(keys.indexOf("gross"), keys.indexOf("gross") + 3)).toEqual([
      "gross",
      "shiftSalaryAmount",
      "othersAmount",
    ]);
    const split = ASHA_W({ totals: { ...totalsOf(5000), gross: 6000, shiftSalaryAmount: 4500, othersAmount: 1500 } });
    expect(cell("shiftSalaryAmount", split)).toBe(4500);
    expect(cell("othersAmount", split)).toBe(1500);
    // an older server sends neither: the whole gross is Per-Day Shift Salary
    const old = ASHA_W({ totals: { ...totalsOf(5000), gross: 6000 } });
    expect(cell("shiftSalaryAmount", old)).toBe(6000);
    expect(cell("othersAmount", old)).toBe(0);
  });
});
