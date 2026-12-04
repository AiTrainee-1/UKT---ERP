import { describe, expect, it } from "vitest";
import { STAFF_URL_DEFAULTS, STAFF_VIEWS, STAFF_VIEW_KEY, resolveStaffView, statementQuery } from "./logic";

describe("statementQuery", () => {
  it("asks for the month of the page as 'YYYY-MM'", () => {
    expect(statementQuery({ month: 3, year: 2026 }).toString()).toBe("period=2026-03");
    expect(statementQuery({ month: 12, year: 2026 }).get("period")).toBe("2026-12");
  });

  it("adds the payment status only when the page shows Cleared or Pending alone", () => {
    expect(statementQuery({ month: 10, year: 2026 }, "all").has("paymentStatus")).toBe(false);
    expect(statementQuery({ month: 10, year: 2026 }, "paid").get("paymentStatus")).toBe("paid");
    expect(statementQuery({ month: 10, year: 2026 }, "pending").get("paymentStatus")).toBe("pending");
    expect(statementQuery({ month: 10, year: 2026 }, "whatever").has("paymentStatus")).toBe(false);
  });
});

describe("the Payroll tab's address", () => {
  it("lists the records as a table, one department at a time, unless the address says otherwise", () => {
    expect(STAFF_URL_DEFAULTS.layout).toBe("table");
    expect(STAFF_URL_DEFAULTS.pdept).toBe("");
  });
});

describe("the Payroll tab's sub-tabs (owner 2026-12-03)", () => {
  it("are This Month, Hold, New Joiners, Skipped, Not Included and Rules, in that order", () => {
    expect(STAFF_VIEWS).toEqual(["this_month", "hold", "new_joiners", "skipped", "not_included", "rules"]);
    expect(STAFF_URL_DEFAULTS.view).toBe("this_month");
  });

  it("opens This Month for an old ?view=records (and ?view=issues), an empty or an unknown view", () => {
    expect(resolveStaffView("records")).toBe("this_month");
    expect(resolveStaffView("issues")).toBe("this_month");
    expect(resolveStaffView("")).toBe("this_month");
    expect(resolveStaffView(undefined)).toBe("this_month");
    expect(resolveStaffView("whatever")).toBe("this_month");
  });

  it("keeps the old addresses of Skipped, Not included and Rules working, and opens the new ones", () => {
    expect(resolveStaffView("skipped")).toBe("skipped");
    expect(resolveStaffView("not_included")).toBe("not_included");
    expect(resolveStaffView("rules")).toBe("rules");
    expect(resolveStaffView("hold")).toBe("hold");
    expect(resolveStaffView("new_joiners")).toBe("new_joiners");
  });

  it("gates each sub-tab with its own permission key (This Month keeps the old Records key)", () => {
    expect(STAFF_VIEW_KEY).toEqual({
      this_month: "payroll.records",
      hold: "payroll.hold",
      new_joiners: "payroll.new_joiners",
      skipped: "payroll.skipped",
      not_included: "payroll.not_included",
      rules: "payroll.rules",
    });
  });
});
