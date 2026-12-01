import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pageHasRefresh, runPageRefreshers, usePageRefresh } from "./page-refresh";

describe("pageHasRefresh", () => {
  it("gives the button to the pages that show data", () => {
    for (const path of [
      "/hr/employees/42",
      "/hr/attendance",
      "/hr/user-management/7",
      "/hr/recruitment/resume-screening",
    ]) {
      expect(pageHasRefresh(path), path).toBe(true);
    }
  });

  it("skips data-entry pages, settings, the report builder and chat", () => {
    for (const path of [
      "/hr/employees/new",
      "/hr/employees/42/edit",
      "/hr/employees/bulk-upload",
      "/hr/attendance/manual-import",
      "/hr/settings",
      "/hr/reports",
      "/hr/chat",
    ]) {
      expect(pageHasRefresh(path), path).toBe(false);
    }
  });

  it("skips the pages whose header the owner asked to have no Refresh (2026-10-10), in any letter case", () => {
    for (const path of [
      "/hr/dashboard",
      "/hr/employees",
      "/hr/departments",
      "/hr/designations",
      "/hr/branches",
      "/hr/attendance/staff",
      "/hr/attendance/production",
      "/hr/attendance/search",
      "/hr/attendance/report-log",
      "/hr/promotion",
      "/hr/increment",
      "/hr/bonus",
      "/hr/id-cards",
      "/hr/payroll",
      "/hr/production-payroll",
      "/hr/production-payroll/weekly",
      "/hr/production-payroll/biweekly",
      "/hr/production-payroll/monthly",
      "/hr/employees/productionEmployee",
      "/hr/compensation",
      "/hr/compensation/ctc-breakdown",
      "/hr/compensation/ot-detection/type-1/allowance",
      "/hr/compensation/ot-detection/type-2/waiting?month=10",
      "/hr/compensation/compensation-leave/holiday-work/claims",
      "/hr/compensation/history/company-windows/early-out?period=week",
      "/hr/compensation/history/ot-pay?period=week",
      "/hr/compensation/reports",
      "/hr/settlement",
      "/hr/Loan&Advance",
      "/hr/Loan&Advance/salary-advance",
      "/hr/Loan&Advance/term-loan?month=11&year=2026",
      "/hr/loan%26advance/term-loan",
      "/hr/account-management",
      "/hr/user-management",
      "/hr/notifications",
      "/hr/Biometric-Connectors/device-status",
      "/hr/Biometric-Connectors/DeviceControl",
      "/hr/Biometric-Connectors/DeviceControl/fetch",
      "/hr/Biometric-Connectors/DeviceControl/push",
      "/hr/Biometric-Connectors/DeviceControl/connectors",
      "/hr/biometric-connectors/devicecontrol",
      "/HR/Dashboard",
    ]) {
      expect(pageHasRefresh(path), path).toBe(false);
    }
  });

  it("skips the payroll details pages, staff and production, whatever follows the id", () => {
    for (const path of [
      "/hr/payroll/details/101",
      "/hr/payroll/details/101?section=issues",
      "/hr/payroll/details/101/",
      "/hr/production-payroll/details/301",
      "/hr/production-payroll/details/301?section=rules#top",
      "/HR/Payroll/Details/101",
    ]) {
      expect(pageHasRefresh(path), path).toBe(false);
    }
    // the rule is about those pages only: a look-alike path still gets the button
    expect(pageHasRefresh("/hr/payroll-details-archive")).toBe(true);
    expect(pageHasRefresh("/hr/payroll/other")).toBe(true);
  });

  it("skips pages that put their own Refresh button in the title row", () => {
    for (const path of [
      "/hr/requests",
      "/hr/activity-logs",
      "/hr/login-devices",
      "/hr/mobile-app-login",
      "/hr/whatsapp-control",
      "/hr/gmail-control",
      "/hr/recruitment/dashboard",
      "/hr/recruitment/new-joinees",
      "/hr/recruitment/resignations",
      "/hr/recruitment/required-roles",
      "/hr/casual-leave",
      "/hr/leave",
      "/hr/shifts",
      "/hr/outpass-visitors",
      "/hr/outpass-visitors/outpass",
      "/hr/outpass-visitors/visitors",
      "/hr/outpass-visitors/tea-break",
      // ...and every tab and nested tab of them
      "/hr/outpass-visitors/outpass/overview/passes",
      "/hr/outpass-visitors/outpass/overview/qr-submissions",
      "/hr/outpass-visitors/outpass/requests",
      "/hr/outpass-visitors/outpass/in-out",
      "/hr/outpass-visitors/outpass/gates",
      "/hr/outpass-visitors/visitors/visits",
      "/hr/outpass-visitors/visitors/desks",
      "/hr/outpass-visitors/tea-break/records",
      "/hr/outpass-visitors/tea-break/rule",
      "/hr/geo-attendance",
      "/hr/missing-punch",
      "/hr/salary-slip",
      "/hr/missed-payroll",
      // Forms: its tabs, the builder and a review; the short address too
      "/hr/Forms-creation",
      "/hr/Forms-creation?tab=submissions&form=3",
      "/hr/Forms-creation/new",
      "/hr/Forms-creation/12/edit",
      "/hr/Forms-creation/submissions/7",
      "/hr/forms",
    ]) {
      expect(pageHasRefresh(path), path).toBe(false);
    }
  });

  it("ignores a trailing slash, a query string and a hash", () => {
    expect(pageHasRefresh("/hr/settings/")).toBe(false);
    expect(pageHasRefresh("/hr/requests?tab=leave")).toBe(false);
    expect(pageHasRefresh("/hr/employees?page=2#top")).toBe(false);
    expect(pageHasRefresh("/hr/attendance?tab=history#top")).toBe(true);
  });
});

describe("usePageRefresh", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const roots: { unmount: () => void }[] = [];
  afterEach(() => {
    roots.splice(0).forEach((r) => act(() => r.unmount()));
  });

  function mount(fn: () => unknown) {
    const host = document.createElement("div");
    const root = createRoot(host);
    roots.push(root);
    function Page() {
      usePageRefresh(fn);
      return null;
    }
    act(() => root.render(createElement(Page)));
    return root;
  }

  it("runs a page's loader when the button is pressed, and stops once the page is gone", async () => {
    const load = vi.fn();
    const root = mount(load);
    await runPageRefreshers();
    expect(load).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    await runPageRefreshers();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("always calls the latest version of the loader (it closes over the page's current filters)", async () => {
    const seen: string[] = [];
    const host = document.createElement("div");
    const root = createRoot(host);
    roots.push(root);
    let setFilter: (v: string) => void = () => {};
    function Page() {
      const [filter, set] = useState("all");
      setFilter = set;
      usePageRefresh(() => seen.push(filter));
      return null;
    }
    act(() => root.render(createElement(Page)));
    await runPageRefreshers();
    act(() => setFilter("approved"));
    await runPageRefreshers();
    expect(seen).toEqual(["all", "approved"]);
  });

  it("one failing loader never stops the others", async () => {
    const ok = vi.fn();
    mount(() => {
      throw new Error("boom");
    });
    mount(ok);
    await expect(runPageRefreshers()).resolves.toBeUndefined();
    expect(ok).toHaveBeenCalledTimes(1);
  });
});
