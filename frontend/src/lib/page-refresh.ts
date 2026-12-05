import { useEffect, useRef } from "react";

/**
 * The shared Refresh button (components/PageRefreshBar.tsx) appears at the top of every HR page
 * EXCEPT the ones listed here. To skip a new page, add its path; a page that isn't listed gets the
 * button automatically.
 */
const PAGES_WITHOUT_REFRESH: (string | RegExp)[] = [
  // Data-entry pages: there is nothing to refresh, and a refetch must never replace what someone is typing.
  "/hr/employees/new",
  /^\/hr\/employees\/[^/]+\/edit$/,
  "/hr/employees/bulk-upload",
  "/hr/attendance/manual-import",
  // Settings, and its tabs that open from a path (/hr/settings/endpoint_sharing)
  /^\/hr\/settings(\/|$)/,
  // The report builder has its own full-height layout, and chat is live already.
  "/hr/reports",
  "/hr/chat",
  // The owner asked for the Refresh strip to go from these pages' headers (2026-10-10).
  "/hr/dashboard",
  "/hr/employees",
  "/hr/departments",
  "/hr/designations",
  "/hr/branches",
  "/hr/attendance/staff",
  "/hr/attendance/production",
  "/hr/attendance/search",
  "/hr/attendance/report-log",
  "/hr/attendance/production-report-log",
  // Attendance Notify puts the Refresh button in its title row
  "/hr/attendance/attendance-notify",
  "/hr/promotion",
  "/hr/increment",
  "/hr/increment/staff",
  "/hr/increment/production",
  "/hr/bonus",
  "/hr/bonus/staff",
  "/hr/bonus/production",
  "/hr/id-cards",
  "/hr/payroll",
  // One payroll's details page (staff; the production one is covered by the Production Payroll entry below): it has a
  // Refresh of its own next to "last computed", and a refetch must not move the payroll under the reader's eyes.
  /^\/hr\/payroll\/details(\/|$)/,
  // Production Payroll is one page per pay cycle (and its details pages), and Production Employees sits under Employees
  /^\/hr\/production-payroll(\/|$)/,
  "/hr/employees/productionemployee",
  // Factory Employees (drivers, housekeeping...): a list with its own dialogs and sheets, like Production Employees
  "/hr/employees/factory-emp",
  // Contractor Employees (/hr/Contracters-emp, compared in lower case) puts the Refresh button in its title row
  "/hr/contracters-emp",
  // Investigation (employees away 15 / 30+ days) puts the Refresh button in its title row
  "/hr/employees/investigation",
  // Compensation is five pages (CTC Breakdown, OT Detection, Compensation Leave, History, Reports) with subtabs in the path
  /^\/hr\/compensation(\/|$)/,
  // Loan & Advance (the Settlement page until 2026-11-27): the Overview and its Salary Advance / Term Loan pages
  /^\/hr\/(settlement|loan(&|%26)advance)(\/|$)/,
  // Analytics puts the Refresh button in its title row, beside Export: its Staff and Production pages (2026-12-04)
  /^\/hr\/analytics(\/|$)/,
  // Salary Slip puts the Refresh button in its title row, beside the month
  "/hr/salary-slip",
  // Missed Payroll puts the Refresh button in its title row, beside the month
  "/hr/missed-payroll",
  // Forms (its tabs in the query, the builder and a submission's review in the path; /hr/forms redirects there): the
  // title row has the Refresh button, and a refetch must never replace a builder HR is typing in
  /^\/hr\/forms(-creation)?(\/|$)/,
  // Recruitment settings (letter / email templates, automation, email log) puts the Refresh button in its title row
  "/hr/recruitment/settings",
  // Staff Onboarding (its tabs and each candidate's page in the path) puts the Refresh button in its title row
  /^\/hr\/recruitment\/onboarding(\/|$)/,
  // Staff Offboarding (its tabs and one resignation's page in the path): its title row has the Refresh button
  /^\/hr\/resignation(\/|$)/,
  // Recruitment & Workforce (Phase 4): Hiring Requirements, Job Openings, Applicants and Interviews (tabs and records in
  // the path) have the Refresh button in their title row
  /^\/hr\/recruitment\/(requirements|openings|applicants)(\/|$)/,
  /^\/hr\/interviews(\/|$)/,
  // Company Vehicle (its tabs and each vehicle's profile in the path): its title row has the Refresh button
  /^\/hr\/vehicles(\/|$)/,
  "/hr/account-management",
  "/hr/user-management",
  "/hr/notifications",
  // Biometric Device Status and Device Control (with its Fetch / Push / Connectors tabs); the router ignores case here
  /^\/hr\/biometric-connectors\/(device-status|devicecontrol)(\/|$)/,
  // These put their own Refresh button in the title row (RefreshButton, or an older one of their own).
  "/hr/requests",
  "/hr/enquiries",
  "/hr/activity-logs",
  "/hr/login-devices",
  "/hr/mobile-app-login",
  "/hr/whatsapp-control",
  "/hr/gmail-control",
  // SMS Control (tabs and nested tabs in the path): its title row has the Refresh button
  /^\/hr\/sms-control(\/|$)/,
  // Phone Notify Control (tabs in the path, like SMS Control): its title row has the Refresh button
  /^\/hr\/phone-notify-control(\/|$)/,
  "/hr/recruitment/dashboard",
  "/hr/recruitment/new-joinees",
  "/hr/recruitment/resignations",
  "/hr/recruitment/required-roles",
  "/hr/casual-leave",
  "/hr/leave",
  "/hr/shifts",
  // Outpass, Visitors and Tea Break (Outpass and Tea Break with tabs and nested tabs in the path)
  /^\/hr\/outpass-visitors(\/|$)/,
  // Geo Attendance (a section per address: /hr/geo-attendance/live-map, /journeys/12 ...): its title row has the Refresh button
  /^\/hr\/geo-attendance(\/|$)/,
  "/hr/missing-punch",
];

export function pageHasRefresh(pathname: string): boolean {
  // the router matches paths without regard to case (/hr/Biometric-Connectors = /hr/biometric-connectors), so does this
  const path = (pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/").toLowerCase();
  return !PAGES_WITHOUT_REFRESH.some((p) => (typeof p === "string" ? p === path : p.test(path)));
}

type Refresher = () => unknown | Promise<unknown>;
const refreshers = new Set<Refresher>();

/**
 * For a page that loads its data by hand instead of through TanStack Query: `fn` is called when the
 * shared Refresh button is pressed (the latest version of `fn` is always the one used).
 * Query-based pages need nothing -the button refetches every query on screen.
 */
export function usePageRefresh(fn: Refresher): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const run: Refresher = () => latest.current();
    refreshers.add(run);
    return () => {
      refreshers.delete(run);
    };
  }, []);
}

/** Runs every registered page refresher; one failing never stops the others. */
export async function runPageRefreshers(): Promise<void> {
  // async wrapper: a loader that throws synchronously must become a rejection, not abort the loop
  await Promise.allSettled([...refreshers].map(async (run) => run()));
}
