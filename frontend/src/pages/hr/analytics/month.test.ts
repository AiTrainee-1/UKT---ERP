import { describe, expect, it } from "vitest";
import { FIXTURE_TODAY } from "./fixtures";
import { serverParams } from "./logic";
import {
  CLEAR_PATCH,
  canPickMonth,
  legacyAnalyticsTarget,
  monthKeyLabel,
  monthPatch,
  pageFilters,
  pageNarrowed,
  pageStateFromUrl,
  parseMonthKey,
  periodToPageUrl,
  rangePatch,
  rangeValue,
  resolvePagePeriod,
  shiftMonthKey,
  weekChoices,
} from "./month";

// HR Analytics month by month (owner 2026-12-04): the month of the Staff / Production pages, its weeks and custom range,
// the address, and where an old link to the single page goes.

const TODAY = FIXTURE_TODAY; // Saturday 21 Nov 2026
const url = (over: Partial<Record<"month" | "week" | "from" | "to", string>> = {}) => ({
  month: "",
  week: "",
  from: "",
  to: "",
  ...over,
});

describe("months", () => {
  it("reads only real months from 2015 on, and steps across a new year", () => {
    expect(parseMonthKey("2026-11")).toEqual({ year: 2026, month: 11 });
    expect(parseMonthKey("2026-13")).toBeNull();
    expect(parseMonthKey("2014-12")).toBeNull();
    expect(parseMonthKey("nope")).toBeNull();
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
    expect(monthKeyLabel("2026-09")).toBe("September 2026");
  });

  it("never offers a month after this one", () => {
    expect(canPickMonth("2026-11", TODAY)).toBe(true);
    expect(canPickMonth("2026-12", TODAY)).toBe(false);
    expect(canPickMonth("2015-01", TODAY)).toBe(true);
  });
});

describe("the period of a page", () => {
  it("a month is its 1st to its last day; this month runs to today; none or a bad one is this month", () => {
    expect(resolvePagePeriod(url({ month: "2026-02" }), TODAY)).toEqual({
      kind: "month",
      month: "2026-02",
      from: "2026-02-01",
      to: "2026-02-28",
    });
    expect(resolvePagePeriod(url({ month: "2026-11" }), TODAY)).toMatchObject({ from: "2026-11-01", to: TODAY });
    expect(resolvePagePeriod(url(), TODAY)).toMatchObject({ kind: "month", month: "2026-11" });
    expect(resolvePagePeriod(url({ month: "2027-01" }), TODAY)).toMatchObject({ month: "2026-11" });
    expect(resolvePagePeriod(url({ month: "2026-1" }), TODAY)).toMatchObject({ month: "2026-11" });
  });

  it("a week is Monday to Sunday, cut to its month and to today; a week outside the month is the whole month", () => {
    // Monday 28 Sep - Sunday 4 Oct, inside October: 1-4 Oct
    expect(resolvePagePeriod(url({ month: "2026-10", week: "2026-09-28" }), TODAY)).toEqual({
      kind: "week",
      month: "2026-10",
      from: "2026-10-01",
      to: "2026-10-04",
    });
    expect(resolvePagePeriod(url({ month: "2026-11", week: "2026-11-18" }), TODAY)).toMatchObject({
      kind: "week",
      from: "2026-11-16",
      to: TODAY,
    });
    expect(resolvePagePeriod(url({ month: "2026-10", week: "2026-11-09" }), TODAY).kind).toBe("month");
  });

  it("a custom range is put in order, ends today at the latest and is at most 366 days", () => {
    expect(resolvePagePeriod(url({ month: "2026-10", from: "2026-10-31", to: "2026-08-01" }), TODAY)).toEqual({
      kind: "custom",
      month: "2026-10",
      from: "2026-08-01",
      to: "2026-10-31",
    });
    expect(resolvePagePeriod(url({ from: "2026-11-10", to: "2026-12-31" }), TODAY)).toMatchObject({
      to: TODAY,
      month: "2026-11",
    });
    expect(resolvePagePeriod(url({ from: "2024-01-01", to: "2026-10-31" }), TODAY)).toMatchObject({
      from: "2025-10-31",
      to: "2026-10-31",
    });
    // one day of the two missing: no range
    expect(resolvePagePeriod(url({ month: "2026-10", from: "2026-10-03" }), TODAY).kind).toBe("month");
  });

  it("lists the weeks of a month for the range select, cut to the month and to today", () => {
    expect(weekChoices("2026-11", TODAY).map((w) => w.label)).toEqual([
      "Week 1: 1 Nov",
      "Week 2: 2 Nov - 8 Nov",
      "Week 3: 9 Nov - 15 Nov",
      "Week 4: 16 Nov - 21 Nov",
    ]);
    const october = weekChoices("2026-10", TODAY);
    expect(october).toHaveLength(5);
    expect(october[0]).toEqual({
      value: "2026-09-28",
      label: "Week 1: 1 Oct - 4 Oct",
      from: "2026-10-01",
      to: "2026-10-04",
    });
    expect(october[4]).toMatchObject({ value: "2026-10-26", from: "2026-10-26", to: "2026-10-31" });
  });

  it("the range select reads and writes the address", () => {
    const month = resolvePagePeriod(url({ month: "2026-10" }), TODAY);
    expect(rangeValue(month)).toBe("month");
    expect(rangePatch("2026-10-12", month)).toEqual({ week: "2026-10-12", from: "", to: "" });
    // a custom range starts from the days on screen, so nothing jumps
    expect(rangePatch("custom", month)).toEqual({ week: "", from: "2026-10-01", to: "2026-10-31" });
    const week = resolvePagePeriod(url({ month: "2026-10", week: "2026-10-14" }), TODAY);
    expect(rangeValue(week)).toBe("2026-10-12");
    expect(rangePatch("month", week)).toEqual({ week: "", from: "", to: "" });
    // a month picked is the whole month again
    expect(monthPatch("2026-09")).toEqual({ month: "2026-09", week: "", from: "", to: "" });
  });
});

describe("the page's address", () => {
  it("reads every filter, asks the server for the month's days, and Clear keeps the month", () => {
    const s = pageStateFromUrl(
      { month: "2026-10", dept: "3", emp: "5", q: " surya ", cat: "late", person: "abc" },
      TODAY,
    );
    expect(s).toMatchObject({ dept: 3, emp: 5, cat: "late", person: null });
    expect(serverParams(pageFilters("production", s))).toEqual({
      type: "production",
      from: "2026-10-01",
      to: "2026-10-31",
      departmentId: "3",
      employeeId: "5",
      q: "surya",
    });
    expect(pageNarrowed(s)).toBe(true);
    expect(pageNarrowed(pageStateFromUrl({ month: "2026-10" }, TODAY))).toBe(false);
    expect(pageNarrowed(pageStateFromUrl({ month: "2026-10", week: "2026-10-05" }, TODAY))).toBe(true);
    expect(CLEAR_PATCH).not.toHaveProperty("month");
  });
});

describe("old links to the single page", () => {
  const all = () => true;

  it("the bare address and ?tab= go to their page", () => {
    expect(legacyAnalyticsTarget("", TODAY, all)).toBe("/hr/analytics/staff");
    expect(legacyAnalyticsTarget("?tab=staff", TODAY, all)).toBe("/hr/analytics/staff");
    expect(legacyAnalyticsTarget("?tab=production", TODAY, all)).toBe("/hr/analytics/production");
  });

  it("the old period becomes a month, a week or a custom range; the filters and drill-downs come along", () => {
    expect(legacyAnalyticsTarget("?tab=production&period=last_month&dept=11&q=mur", TODAY, all)).toBe(
      "/hr/analytics/production?month=2026-10&dept=11&q=mur",
    );
    expect(legacyAnalyticsTarget("?period=this_month", TODAY, all)).toBe("/hr/analytics/staff?month=2026-11");
    expect(legacyAnalyticsTarget("?period=last_week&cat=late&person=5", TODAY, all)).toBe(
      "/hr/analytics/staff?month=2026-11&week=2026-11-09&cat=late&person=5",
    );
    expect(legacyAnalyticsTarget("?period=custom&from=2026-08-01&to=2026-10-31", TODAY, all)).toBe(
      "/hr/analytics/staff?month=2026-10&from=2026-08-01&to=2026-10-31",
    );
    // a week across two months stays a range of those days
    expect(legacyAnalyticsTarget("?period=this_week", "2026-12-02", all)).toBe(
      "/hr/analytics/staff?month=2026-12&from=2026-11-30&to=2026-12-02",
    );
    // a new-style month link is kept as it is
    expect(legacyAnalyticsTarget("?tab=production&month=2026-09", TODAY, all)).toBe(
      "/hr/analytics/production?month=2026-09",
    );
  });

  it("a role that cannot see the page asked for lands on the other one, without the other page's drill-down", () => {
    const staffOnly = (tab: string) => tab === "staff";
    expect(legacyAnalyticsTarget("?tab=production&cat=night_work&person=101&period=last_month", TODAY, staffOnly)).toBe(
      "/hr/analytics/staff?month=2026-10",
    );
    const productionOnly = (tab: string) => tab === "production";
    expect(legacyAnalyticsTarget("", TODAY, productionOnly)).toBe("/hr/analytics/production");
    // nothing visible: the page asked for (the route itself then says no)
    expect(legacyAnalyticsTarget("?tab=production", TODAY, () => false)).toBe("/hr/analytics/production");
  });

  it("a day range as the new address", () => {
    expect(periodToPageUrl("2026-10-01", "2026-10-31", TODAY)).toEqual({ month: "2026-10" });
    expect(periodToPageUrl("2026-11-01", TODAY, TODAY)).toEqual({ month: "2026-11" });
    expect(periodToPageUrl("2026-11-02", "2026-11-08", TODAY)).toEqual({ month: "2026-11", week: "2026-11-02" });
    expect(periodToPageUrl("2026-11-03", "2026-11-05", TODAY)).toEqual({
      month: "2026-11",
      from: "2026-11-03",
      to: "2026-11-05",
    });
  });
});
