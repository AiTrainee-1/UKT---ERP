import { describe, expect, it } from "vitest";
import { navChildActive, navGroups, navItemActive } from "./dashboard-sidebar";

// Which sidebar row is lit for the page being viewed. A payroll's details page has an address of its own, and the
// sidebar has to keep the right group open and lit while the reader is on it.

const row = (path: string) => navGroups.flatMap((g) => g.items).find((item) => item.path === path)!;

describe("navItemActive", () => {
  it("keeps Staff Payroll lit on a staff payroll's details page (a page under a row's path is that row)", () => {
    const staff = row("/hr/payroll");
    expect(navItemActive(staff, "/hr/payroll")).toBe(true);
    expect(navItemActive(staff, "/hr/payroll/details/101")).toBe(true);
    expect(navItemActive(staff, "/hr/production-payroll/details/301")).toBe(false);
  });

  it("keeps the Production Payroll group lit (so open) on a production payroll's details page", () => {
    const production = row("/hr/production-payroll");
    for (const path of [
      "/hr/production-payroll/weekly",
      "/hr/production-payroll/biweekly",
      "/hr/production-payroll/monthly",
      "/hr/production-payroll/details/301",
    ]) {
      expect(navItemActive(production, path), path).toBe(true);
    }
    expect(navItemActive(production, "/hr/payroll/details/101")).toBe(false);
    expect(navItemActive(production, "/hr/payroll")).toBe(false);
  });

  it("only the details pages are added: the bare address and look-alikes do not light the group", () => {
    const production = row("/hr/production-payroll");
    // the bare address redirects to Weekly, it is not a page of its own
    expect(navItemActive(production, "/hr/production-payroll")).toBe(false);
    expect(navItemActive(production, "/hr/production-payroll/details-archive")).toBe(false);
  });

  it("does not change any other group", () => {
    const employees = row("/hr/employees");
    expect(employees.alsoActiveFor).toBeUndefined();
    expect(navItemActive(employees, "/hr/employees/42")).toBe(true);
    expect(navItemActive(employees, "/hr/payroll/details/101")).toBe(false);
    const attendance = row("/hr/attendance");
    expect(navItemActive(attendance, "/hr/attendance/staff")).toBe(true);
    expect(navItemActive(attendance, "/hr/payroll/details/101")).toBe(false);
    // only Production Payroll lists extra pages
    const withExtras = navGroups.flatMap((g) => g.items).filter((item) => item.alsoActiveFor);
    expect(withExtras.map((item) => item.path)).toEqual(["/hr/production-payroll"]);
  });
});

describe("the Compensation group", () => {
  const compensation = () => row("/hr/compensation");
  const CHILDREN = [
    ["CTC Breakdown", "/hr/compensation/ctc-breakdown"],
    ["OT Detection", "/hr/compensation/ot-detection"],
    ["Compensation Leave", "/hr/compensation/compensation-leave"],
    ["History", "/hr/compensation/history"],
    ["Reports", "/hr/compensation/reports"],
  ];

  it("is a group with the five pages as children, in the owner's order, in the Payroll section", () => {
    expect(compensation().label).toBe("Compensation");
    expect(compensation().children?.map((c) => [c.label, c.path])).toEqual(CHILDREN);
    const payroll = navGroups.find((g) => g.heading === "Payroll")!;
    expect(payroll.items.map((i) => i.label)).toEqual([
      "Staff Payroll",
      "Production Payroll",
      "Compensation",
      "Loan & Advance",
      "Salary Slip",
      "Missed Payroll",
      "Reports",
      // Forms (2026-12-01): right after Reports, as the owner asked
      "Forms",
    ]);
  });

  it("is lit (so open) on every page and every subtab, and not on look-alikes or other pages", () => {
    for (const path of [
      "/hr/compensation/ctc-breakdown",
      "/hr/compensation/ot-detection/type-1",
      "/hr/compensation/ot-detection/type-1/allowance",
      "/hr/compensation/ot-detection/type-2/waiting",
      "/hr/compensation/ot-detection/earlier",
      "/hr/compensation/compensation-leave/holiday-work",
      "/hr/compensation/compensation-leave/holiday-work/claims",
      "/hr/compensation/history/company-windows",
      "/hr/compensation/history/company-windows/early-out",
      "/hr/compensation/reports",
    ]) {
      expect(navItemActive(compensation(), path), path).toBe(true);
    }
    // the bare address redirects, it is not a page of its own
    expect(navItemActive(compensation(), "/hr/compensation")).toBe(false);
    expect(navItemActive(compensation(), "/hr/compensation/history-archive")).toBe(false);
    expect(navItemActive(compensation(), "/hr/reports")).toBe(false);
    expect(navItemActive(row("/hr/reports"), "/hr/compensation/reports")).toBe(false);
  });

  it("lights exactly the child of the page being viewed, on its subtabs too", () => {
    const lit = (path: string) =>
      compensation()
        .children!.filter((c) => navChildActive(c, path))
        .map((c) => c.label);
    expect(lit("/hr/compensation/ctc-breakdown")).toEqual(["CTC Breakdown"]);
    expect(lit("/hr/compensation/ot-detection")).toEqual(["OT Detection"]);
    expect(lit("/hr/compensation/ot-detection/type-2")).toEqual(["OT Detection"]);
    // a nested subtab keeps its page lit, and only its page
    expect(lit("/hr/compensation/ot-detection/type-2/waiting")).toEqual(["OT Detection"]);
    expect(lit("/hr/compensation/compensation-leave/holiday-work/claims")).toEqual(["Compensation Leave"]);
    expect(lit("/hr/compensation/history/company-windows/early-out")).toEqual(["History"]);
    expect(lit("/hr/compensation/compensation-leave/birthdays")).toEqual(["Compensation Leave"]);
    expect(lit("/hr/compensation/history/ot-pay")).toEqual(["History"]);
    expect(lit("/hr/compensation/reports")).toEqual(["Reports"]);
    expect(lit("/hr/compensation/reports-old")).toEqual([]);
    expect(lit("/hr/compensation")).toEqual([]);
  });

  it("leaves the children of every other group lit on their own exact path only", () => {
    const employees = row("/hr/employees").children!;
    const all = employees.find((c) => c.path === "/hr/employees")!;
    const production = employees.find((c) => c.path === "/hr/employees/productionEmployee")!;
    expect(navChildActive(all, "/hr/employees")).toBe(true);
    expect(navChildActive(all, "/hr/employees/productionEmployee")).toBe(false);
    expect(navChildActive(production, "/hr/employees/productionEmployee")).toBe(true);
  });
});

describe("the Loan & Advance group (owner 2026-11-27: the Settlement page renamed, its types as sub-items)", () => {
  const group = () => row("/hr/Loan&Advance");
  const lit = (path: string) =>
    group()
      .children!.filter((c) => navChildActive(c, path))
      .map((c) => c.label);

  it("is a group with Overview, Salary Advance, Term Loan and Emergency Term Loan, at their own addresses", () => {
    expect(group().label).toBe("Loan & Advance");
    expect(group().children?.map((c) => [c.label, c.path])).toEqual([
      ["Overview", "/hr/Loan&Advance"],
      ["Salary Advance", "/hr/Loan&Advance/salary-advance"],
      ["Term Loan", "/hr/Loan&Advance/term-loan"],
      ["Emergency Term Loan", "/hr/Loan&Advance/emergency-termloan"],
    ]);
    expect(navGroups.flatMap((g) => g.items).some((i) => i.path === "/hr/settlement")).toBe(false);
  });

  it("is lit (so open) on its pages and not elsewhere", () => {
    for (const path of [
      "/hr/Loan&Advance",
      "/hr/Loan&Advance/salary-advance",
      "/hr/Loan&Advance/term-loan",
      "/hr/Loan&Advance/emergency-termloan",
    ]) {
      expect(navItemActive(group(), path), path).toBe(true);
    }
    expect(navItemActive(group(), "/hr/salary-slip")).toBe(false);
    expect(navItemActive(group(), "/hr/Loan&Advances")).toBe(false);
  });

  it("lights exactly the page being viewed: Overview only on its own address", () => {
    expect(lit("/hr/Loan&Advance")).toEqual(["Overview"]);
    expect(lit("/hr/Loan&Advance/salary-advance")).toEqual(["Salary Advance"]);
    expect(lit("/hr/Loan&Advance/term-loan")).toEqual(["Term Loan"]);
    expect(lit("/hr/Loan&Advance/emergency-termloan")).toEqual(["Emergency Term Loan"]);
    expect(lit("/hr/Loan&Advance/term-loans")).toEqual([]);
  });
});

describe("the Outpass / Visitors group", () => {
  const gate = () => row("/hr/outpass-visitors");
  const lit = (path: string) =>
    gate()
      .children!.filter((c) => navChildActive(c, path))
      .map((c) => c.label);

  it("keeps its three entries, in this order, with these addresses", () => {
    expect(gate().label).toBe("Outpass / Visitors");
    expect(gate().children?.map((c) => [c.label, c.path])).toEqual([
      ["Gate Pass", "/hr/outpass-visitors/outpass"],
      ["Visitors", "/hr/outpass-visitors/visitors"],
      ["Tea Break", "/hr/outpass-visitors/tea-break"],
    ]);
  });

  it("lights the entry of the page being viewed, on its tabs and nested tabs too, and only that entry", () => {
    expect(lit("/hr/outpass-visitors/outpass")).toEqual(["Gate Pass"]);
    expect(lit("/hr/outpass-visitors/outpass/overview/passes")).toEqual(["Gate Pass"]);
    expect(lit("/hr/outpass-visitors/outpass/overview/qr-submissions")).toEqual(["Gate Pass"]);
    expect(lit("/hr/outpass-visitors/outpass/requests")).toEqual(["Gate Pass"]);
    expect(lit("/hr/outpass-visitors/outpass/in-out")).toEqual(["Gate Pass"]);
    expect(lit("/hr/outpass-visitors/outpass/gates")).toEqual(["Gate Pass"]);
    expect(lit("/hr/outpass-visitors/visitors")).toEqual(["Visitors"]);
    expect(lit("/hr/outpass-visitors/visitors/visits")).toEqual(["Visitors"]);
    expect(lit("/hr/outpass-visitors/visitors/desks")).toEqual(["Visitors"]);
    expect(lit("/hr/outpass-visitors/tea-break")).toEqual(["Tea Break"]);
    expect(lit("/hr/outpass-visitors/tea-break/records")).toEqual(["Tea Break"]);
    expect(lit("/hr/outpass-visitors/tea-break/rule")).toEqual(["Tea Break"]);
    expect(lit("/hr/outpass-visitors/outpass-archive")).toEqual([]);
    for (const path of [
      "/hr/outpass-visitors/outpass/overview/passes",
      "/hr/outpass-visitors/visitors/desks",
      "/hr/outpass-visitors/tea-break/rule",
    ])
      expect(navItemActive(gate(), path), path).toBe(true);
  });
});

describe("Geo Attendance is a module of its own", () => {
  const geo = () => row("/hr/geo-attendance");
  const lit = (path: string) =>
    geo()
      .children!.filter((c) => navChildActive(c, path))
      .map((c) => c.label);

  it("sits right after Attendance and before Outpass / Visitors, and is no longer inside Attendance", () => {
    const top = navGroups[0].items.map((i) => i.label);
    expect(top.indexOf("Geo Attendance")).toBe(top.indexOf("Attendance") + 1);
    expect(top.indexOf("Outpass / Visitors")).toBe(top.indexOf("Geo Attendance") + 1);
    expect(geo().icon).toBeTruthy();
    expect(row("/hr/attendance").children!.map((c) => c.path)).not.toContain("/hr/geo-attendance");
    expect(row("/hr/attendance").children!.map((c) => c.label)).toEqual([
      "Staff Attendance",
      "Production Attendance",
      "Attendance Search",
      "Report Log",
      "Production Report Log",
      "Attendance Notify",
      "Missing Punch",
    ]);
  });

  it("lists its six sections, in the order of the page's tabs, each at its own address", () => {
    expect(geo().children?.map((c) => [c.label, c.path])).toEqual([
      ["On-Duty Approvals", "/hr/geo-attendance/approvals"],
      ["Punch Verifications", "/hr/geo-attendance/verifications"],
      ["Live Map", "/hr/geo-attendance/live-map"],
      ["Journey History", "/hr/geo-attendance/journeys"],
      ["On-Duty Map", "/hr/geo-attendance/on-duty-map"],
      ["Tracking Settings", "/hr/geo-attendance/settings"],
    ]);
  });

  it("is lit on every section, a journey and its replay, and lights exactly the section being viewed", () => {
    for (const path of [
      "/hr/geo-attendance/approvals",
      "/hr/geo-attendance/live-map",
      "/hr/geo-attendance/journeys/12",
      "/hr/geo-attendance/journeys/12/simulate",
      "/hr/geo-attendance/settings",
    ])
      expect(navItemActive(geo(), path), path).toBe(true);
    expect(lit("/hr/geo-attendance/journeys")).toEqual(["Journey History"]);
    expect(lit("/hr/geo-attendance/journeys/12")).toEqual(["Journey History"]);
    expect(lit("/hr/geo-attendance/journeys/12/simulate")).toEqual(["Journey History"]);
    expect(lit("/hr/geo-attendance/live-map")).toEqual(["Live Map"]);
    expect(lit("/hr/geo-attendance/on-duty-map")).toEqual(["On-Duty Map"]);
    expect(navItemActive(row("/hr/attendance"), "/hr/geo-attendance/live-map")).toBe(false);
    expect(navItemActive(geo(), "/hr/attendance/staff")).toBe(false);
  });
});
