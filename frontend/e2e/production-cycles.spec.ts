import { expect, test, type Page } from "@playwright/test";
import { HR_PASSWORD, HR_USERNAME, loginAsHr } from "./helpers";

// Production pay cycles: Weekly (7 days), BiWeekly (14 days) and Monthly (28 days, four weeks). Production employees
// are assigned to ONE cycle on Employees > Production Employees; each cycle has its own Production Payroll page that
// pays only the people assigned to it, can pay one employee at a time and never overwrites payroll that exists.
// Periods are fixed in February 2026 (every cycle starts Monday 2 Feb) so the dates never depend on today. Every
// employee made here has a code starting PC- and is removed again, so other specs see the seed data only.
//
// The page keeps its state in the address (?tab=employees&period=2026-02-02_2026-02-08&view=skipped ...), so a reload and
// Back from a payroll's details page land on the same screen. The Payroll tab lists the payslips as a TABLE, one department
// at a time, like Staff Payroll (2026-11-06); `layout=cards` lists each payslip as a card (an <article> named "Payroll of
// <employee>"). The views (Records, Skipped, Rules) sit above the list; the Issues view was taken off on 2026-11-24 (the
// issue badges on each record stay).

const WEEK1 = { periodStart: "2026-02-02", periodEnd: "2026-02-08" };
const FORTNIGHT1 = { periodStart: "2026-02-02", periodEnd: "2026-02-15" };
const WEEK1_PARAM = `${WEEK1.periodStart}_${WEEK1.periodEnd}`;

// A payroll entry is a card (an <article> named "Payroll of <employee>").
const card = (page: Page, name: string) => page.getByRole("article", { name: `Payroll of ${name}` });

/**
 * A tab of a cycle page. The tab row draws each label twice (its animation), so the role is the reliable handle. The
 * Excess tab was the Salary tab until 2026-11-20 (it keeps the address ?tab=salary).
 */
const pageTab = (page: Page, label: "Payroll" | "Employees" | "Excess" | "Payslip") =>
  page.getByRole("tab", { name: new RegExp(`^${label}\\b`) });

type Reply = { status: number; body: any };

// The token comes from the login API, not from the page: a page that is still navigating after the UI login would
// make page.evaluate fail with "Execution context was destroyed".
const tokens = new Map<string, string>();

async function tokenOf(page: Page, username: string, password: string): Promise<string> {
  const known = tokens.get(username);
  if (known) return known;
  const res = await page.request.post("/api/auth/hr-login", { data: { username, password } });
  const token = (await res.json()).token as string;
  tokens.set(username, token);
  return token;
}

async function api(page: Page, method: string, url: string, data?: unknown, bearer?: string): Promise<Reply> {
  const token = bearer ?? (await tokenOf(page, HR_USERNAME, HR_PASSWORD));
  const res = await page.request.fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, data });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

async function testEmployees(page: Page) {
  const list = (await api(page, "GET", "/api/employees?employmentType=production")).body as {
    id: number;
    employeeCode: string;
    productionPayCycle: string | null;
  }[];
  return list.filter((e) => e.employeeCode.startsWith("PC-"));
}

async function removeTestEmployees(page: Page) {
  for (const e of await testEmployees(page)) await api(page, "DELETE", `/api/employees/${e.id}`);
}

async function makeWorker(page: Page, code: string, first: string, perShift: number | null) {
  const branches = (await api(page, "GET", "/api/branches")).body as { id: number }[];
  const res = await api(page, "POST", "/api/employees", {
    employeeCode: code,
    firstName: first,
    lastName: "Worker",
    phone: "9000000077",
    employmentType: "production",
    branchId: branches[0].id,
    salaryType: "monthly",
    ...(perShift ? { salaryPerShift: perShift } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

async function setCycles(page: Page, monthlyStart: string | null) {
  const res = await api(page, "PUT", "/api/payroll-settings", {
    prodCycles: {
      weekly: { weekStart: "monday", anchorDate: null },
      biweekly: { weekStart: "monday", anchorDate: "2026-02-02" },
      monthly: { weekStart: "monday", anchorDate: monthlyStart },
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function cycleOf(page: Page, code: string) {
  return (await testEmployees(page)).find((e) => e.employeeCode === code)?.productionPayCycle ?? null;
}

async function payrollRows(page: Page, cycle: string, period = WEEK1) {
  // includeParked: a worker who moved here waits in New Joiners in their first period (2026-11-16), still a payroll row
  return (
    await api(
      page,
      "GET",
      `/api/payroll/production?cycle=${cycle}&periodStart=${period.periodStart}&periodEnd=${period.periodEnd}&includeParked=1`,
    )
  ).body as { id: number; employeeCode: string; status: string; payCycle: string }[];
}

/** Opens the period holding `date` on a cycle page, whichever tab is showing. */
async function openPeriodHolding(page: Page, date: string, label: RegExp) {
  await page.getByTestId("pcp-period-date").fill(date);
  await expect(page.getByTestId("pcp-period")).toContainText(label, { timeout: 15_000 });
}

/** A tab of the Production Employees page. The tab row draws each label twice (its animation), so the role is the reliable handle. */
const peTab = (page: Page, label: "All" | "Weekly" | "BiWeekly" | "Monthly" | "Unassigned") =>
  page.getByRole("tab", { name: new RegExp(`^${label}\\b`) });

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }, testInfo) => {
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  await removeTestEmployees(page);
  await setCycles(page, "2026-02-02");
  await makeWorker(page, "PC-W1", "Asha", 500);
  await makeWorker(page, "PC-W2", "Bala", 500);
  await makeWorker(page, "PC-B1", "Chitra", 500);
  await makeWorker(page, "PC-U1", "Deepa", 500);
  await makeWorker(page, "PC-N1", "Esha", null);
  await page.close();
});

test.afterAll(async ({ browser }, testInfo) => {
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL });
  await removeTestEmployees(page);
  // back to the shipped defaults: Monday weeks and no first-period dates
  await api(page, "PUT", "/api/payroll-settings", {
    prodCycles: {
      weekly: { weekStart: "monday", anchorDate: null },
      biweekly: { weekStart: "monday", anchorDate: null },
      monthly: { weekStart: "monday", anchorDate: null },
    },
  });
  await page.close();
});

test("the sidebar offers Production Payroll > Weekly, BiWeekly, Monthly and Employees > Production Employees", async ({
  page,
}) => {
  await loginAsHr(page);
  const nav = page.locator("nav");
  await nav.getByText("Production Payroll", { exact: true }).click();
  for (const name of ["Weekly", "BiWeekly", "Monthly"]) {
    await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  }
  await nav.getByText("Employees", { exact: true }).first().click();
  await expect(nav.getByRole("link", { name: "Production Employees" })).toBeVisible();

  await nav.getByRole("link", { name: "BiWeekly", exact: true }).click();
  await expect(page).toHaveURL(/\/hr\/production-payroll\/biweekly$/);
  await expect(page.getByTestId("production-payroll-biweekly")).toBeVisible();
  await expect(page.getByTestId("pcp-cycle-badge")).toHaveText("BiWeekly");
});

test("the old Production Payroll address opens Weekly", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll");
  await expect(page).toHaveURL(/\/hr\/production-payroll\/weekly$/);
  await expect(page.getByTestId("production-payroll-weekly")).toBeVisible();
});

test("each cycle page links to Production Employees and to the Settings of its own cycle", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/biweekly");
  const pageRoot = page.getByTestId("production-payroll-biweekly");
  await expect(pageRoot.getByTestId("pcp-cycle-badge")).toHaveText("BiWeekly");
  // the header's link (the page also links to it from its notices and its empty states)
  await expect(pageRoot.getByRole("link", { name: /^Production Employees \(/ })).toHaveAttribute(
    "href",
    "/hr/employees/productionEmployee",
  );
  const settings = pageRoot.getByRole("link", { name: "BiWeekly settings" });
  await expect(settings).toHaveAttribute("href", /\/hr\/settings\?tab=production_payroll#biweekly-first-period/);
  await settings.click();
  await expect(page).toHaveURL(/\/hr\/settings\?tab=production_payroll/);
});

test("Production Employees lists only production employees, and the new ones are unassigned", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await expect(page.getByTestId("production-employees-page")).toBeVisible();

  await peTab(page, "All").click();
  await page.getByTestId("pe-search").fill("PC-");
  for (const code of ["PC-W1", "PC-W2", "PC-B1", "PC-U1", "PC-N1"]) {
    await expect(page.getByTestId(`pe-row-${code}`)).toBeVisible();
  }
  // a staff employee is never listed
  await page.getByTestId("pe-search").fill("E2E001");
  await expect(page.getByTestId("pe-row-E2E001")).toHaveCount(0);

  await page.getByTestId("pe-search").fill("PC-");
  await peTab(page, "Unassigned").click();
  await expect(page.getByTestId("pe-row-PC-U1")).toBeVisible();
  await expect(page.getByTestId("pe-row-PC-U1")).toContainText(/not assigned/i);
  await expect(page.getByTestId("pe-stat-unassigned")).toBeVisible();
});

test("employees are assigned to a cycle one at a time and in bulk", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await peTab(page, "Unassigned").click();
  await page.getByTestId("pe-search").fill("PC-");

  // bulk: two people to Weekly
  await page.getByTestId("pe-select-PC-W1").check();
  await page.getByTestId("pe-select-PC-W2").check();
  await expect(page.getByTestId("pe-bulk-bar")).toBeVisible();
  await page.getByTestId("pe-bulk-weekly").click();
  await expect.poll(() => cycleOf(page, "PC-W1")).toBe("weekly");
  await expect.poll(() => cycleOf(page, "PC-W2")).toBe("weekly");

  // one at a time: from the row's own menu
  await page.getByTestId("pe-row-assign-PC-B1").click();
  await page.getByTestId("pe-row-assign-PC-B1-biweekly").click();
  await expect.poll(() => cycleOf(page, "PC-B1")).toBe("biweekly");

  // the blocked-by-rate employee goes to Weekly too, to show why payroll cannot be generated for them
  await page.getByTestId("pe-select-PC-N1").check();
  await page.getByTestId("pe-bulk-weekly").click();
  await expect.poll(() => cycleOf(page, "PC-N1")).toBe("weekly");

  // the tabs follow
  await peTab(page, "Weekly").click();
  await expect(page.getByTestId("pe-row-PC-W1")).toBeVisible();
  await expect(page.getByTestId("pe-row-PC-W2")).toBeVisible();
  await expect(page.getByTestId("pe-row-PC-B1")).toHaveCount(0);
  await peTab(page, "BiWeekly").click();
  await expect(page.getByTestId("pe-row-PC-B1")).toBeVisible();
  await peTab(page, "Unassigned").click();
  await expect(page.getByTestId("pe-row-PC-U1")).toBeVisible();
  await expect(page.getByTestId("pe-row-PC-W1")).toHaveCount(0);
});

test("moving someone to another cycle asks first and can be undone", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await peTab(page, "Weekly").click();
  await page.getByTestId("pe-search").fill("PC-W2");
  await page.getByTestId("pe-select-PC-W2").check();
  await page.getByTestId("pe-bulk-biweekly").click();
  await expect(page.getByRole("alertdialog")).toContainText(/Move 1 employee from Weekly to BiWeekly/i);
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: /cancel/i })
    .click();
  expect(await cycleOf(page, "PC-W2")).toBe("weekly");

  await page.getByTestId("pe-bulk-biweekly").click();
  await page.getByTestId("pe-confirm").click();
  await expect.poll(() => cycleOf(page, "PC-W2")).toBe("biweekly");

  // and back
  await peTab(page, "BiWeekly").click();
  await page.getByTestId("pe-select-PC-W2").check();
  await page.getByTestId("pe-bulk-weekly").click();
  await page.getByTestId("pe-confirm").click();
  await expect.poll(() => cycleOf(page, "PC-W2")).toBe("weekly");
});

test("the Weekly page shows only the people on the Weekly cycle", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);

  await expect(page.getByTestId("pcp-roster-row-PC-W1")).toBeVisible();
  await expect(page.getByTestId("pcp-roster-row-PC-W2")).toBeVisible();
  await expect(page.getByTestId("pcp-roster-row-PC-N1")).toBeVisible();
  for (const other of ["PC-B1", "PC-U1", "E2E001"]) {
    await expect(page.getByTestId(`pcp-roster-row-${other}`)).toHaveCount(0);
  }
  await expect(page.getByTestId("pcp-roster-counts")).toContainText("3 on the Weekly cycle");
  // an employee with no rate per shift is shown as blocked, with the reason
  await expect(page.getByTestId("pcp-roster-state-PC-N1")).toHaveText(/cannot be generated/i);
  await expect(page.getByTestId("pcp-roster-row-PC-N1")).toContainText("No Salary Per Shift");
});

test("one employee can be generated on their own, and only that one", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);

  await page.getByTestId("pcp-generate-PC-W1").click();
  await expect(page.getByTestId("pcp-roster-state-PC-W1")).toHaveText(/generated - pending/i, { timeout: 30_000 });
  await expect(page.getByTestId("pcp-roster-state-PC-W2")).toHaveText(/not generated/i);

  const rows = await payrollRows(page, "weekly");
  expect(rows.map((r) => r.employeeCode)).toEqual(["PC-W1"]);
  expect(rows[0].payCycle).toBe("weekly");
});

test("Generate Payroll pays the rest of the cycle and leaves existing payroll alone", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);

  await page.getByTestId("pcp-generate-open").click();
  const dialog = page.getByTestId("pcp-generate-dialog");
  await expect(dialog).toContainText("Weekly");
  await expect(dialog).toContainText("2 Feb - 8 Feb 2026");
  // the payslip already made (Asha's) can be worked out again (2026-11-16); unticked, it is left alone
  await expect(page.getByTestId("pcp-generate-again-count")).toHaveText("1 payslip");
  await page.getByTestId("pcp-generate-again").uncheck();
  await expect(dialog).toContainText(/cannot be generated/);
  await expect(page.getByTestId("pcp-generate-ready")).toHaveText("1 employee");
  // Bala went to BiWeekly and back (the test above): a worker moved in waits in New Joiners until HR adds them
  await expect(page.getByTestId("pcp-generate-moved-PC-W2")).toContainText("BiWeekly → Weekly");
  const asha = (await payrollRows(page, "weekly")).find((r) => r.employeeCode === "PC-W1")!;
  await page.getByTestId("pcp-generate-confirm").click();

  await expect
    .poll(async () => (await payrollRows(page, "weekly")).map((r) => r.employeeCode).sort())
    .toEqual(["PC-W1", "PC-W2"]);
  // Asha's payslip was left alone
  const ashaNow = (await payrollRows(page, "weekly")).find((r) => r.employeeCode === "PC-W1")!;
  expect(ashaNow.id).toBe(asha.id);
  // New Joiners is a sub-page of its own (2026-12-03): Add to Payroll there, then back to This Period
  await page.getByTestId("view-new_joiners").click();
  const bala = page.locator('[data-testid^="pcp-nj-row-"]', { hasText: "Bala Worker" });
  await bala.getByRole("button", { name: "Add Bala Worker to the payroll" }).click({ timeout: 30_000 });
  await page.getByTestId("pcp-nj-confirm-add-confirm").click();
  await expect(page.getByTestId("pcp-nj-result-title")).toHaveText("1 worker added to the payroll", {
    timeout: 30_000,
  });
  await page.getByTestId("view-this_period").click();
  await expect(page.getByTestId("pcp-records")).toContainText("Bala Worker", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-records")).toContainText("Asha Worker");
  // the period it was started for is kept in the address
  await expect(page).toHaveURL(new RegExp(`period=${WEEK1_PARAM}`));
  await expect(page.getByTestId("pcp-record-count")).toHaveText("2 Feb - 8 Feb 2026 · 2 records");

  // another cycle's page shows none of it
  expect(await payrollRows(page, "biweekly")).toEqual([]);
  expect((await payrollRows(page, "biweekly", FORTNIGHT1)).map((r) => r.employeeCode)).toEqual([]);
});

test("the sub-pages of the period count the payslips and the employee who was skipped", async ({ page }) => {
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}&layout=cards`);
  // two payslips of the three people on the cycle; Esha has no rate per shift, so she is the one skipped
  await expect(page.getByTestId("view-this_period-count")).toHaveText("2", { timeout: 30_000 });
  await expect(page.getByTestId("view-skipped-count")).toHaveText("1");
  // there is no Issues view any more (owner 2026-11-24)
  await expect(page.getByTestId("view-issues")).toHaveCount(0);
  // no dashboard of tiles and charts on the cycle pages (owner 2026-11-16)
  await expect(page.getByTestId("pcp-dash-root")).toHaveCount(0);
  // each payslip is a card with its figures, the issues payroll found and the rules the employee is paid under
  const asha = card(page, "Asha Worker");
  await expect(asha).toBeVisible();
  await expect(asha).toContainText("PC-W1");
  await expect(asha).toContainText("Weekly");
  await expect(card(page, "Bala Worker")).toBeVisible();
  await expect(card(page, "Esha Worker")).toHaveCount(0);
});

test("a payroll's Details open on their own page, and Back returns to the same period and tab", async ({ page }) => {
  test.setTimeout(120_000); // three trips to the details page and back
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly?layout=cards");
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);
  const payrollList = new RegExp(`/hr/production-payroll/weekly\\?.*period=${WEEK1_PARAM}`);
  await expect(page).toHaveURL(payrollList);

  // from a card on the Payroll tab
  await card(page, "Asha Worker")
    .getByRole("button", { name: /^details/i })
    .click();
  await expect(page).toHaveURL(/\/hr\/production-payroll\/details\/\d+/);
  await expect(page.getByTestId("payroll-details-page")).toHaveAttribute("data-kind", "production");
  await expect(page.getByTestId("pd-employee-name")).toHaveText("Asha Worker");
  await page.getByTestId("pd-back").click();
  await expect(page).toHaveURL(payrollList);
  await expect(pageTab(page, "Payroll")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("pcp-period")).toContainText("2 Feb - 8 Feb 2026");
  await expect(card(page, "Asha Worker")).toBeVisible();

  // from a payslip on the Payslip tab (the on-screen Salary Statement it used to be reached from is gone, 2026-11-20)
  await pageTab(page, "Payslip").click();
  await page.getByTestId("pcp-payslip-tab").getByRole("button", { name: "Asha Worker", exact: true }).click();
  await expect(page.getByTestId("ps-sheet")).toContainText("Asha Worker");
  await page.getByTestId("ps-sheet-open-payroll").click();
  await expect(page.getByTestId("pd-employee-name")).toHaveText("Asha Worker");
  await page.getByTestId("pd-back").click();
  await expect(page).toHaveURL(/tab=payslip/);
  await expect(pageTab(page, "Payslip")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("pcp-period")).toContainText("2 Feb - 8 Feb 2026");
  await expect(page.getByTestId("ps-list")).toContainText("PC-W1");

  // from the Employees tab
  await pageTab(page, "Employees").click();
  await page.getByTestId("pcp-roster-details-PC-W1").click();
  await expect(page.getByTestId("pd-employee-name")).toHaveText("Asha Worker");
  await page.getByTestId("pd-back").click();
  await expect(page).toHaveURL(/tab=employees/);
  await expect(page.getByTestId("pcp-roster-row-PC-W1")).toBeVisible();
  await expect(page.getByTestId("pcp-period")).toContainText("2 Feb - 8 Feb 2026");
});

test("the tab and the pay period live in the address, so a reload lands on the same screen", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);
  await expect(page).toHaveURL(/tab=employees/);
  await expect(page).toHaveURL(new RegExp(`period=${WEEK1_PARAM}`));

  await page.reload();
  await expect(pageTab(page, "Employees")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("pcp-period")).toContainText("2 Feb - 8 Feb 2026", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-roster-row-PC-W1")).toBeVisible();

  // a link carries the same screen: another tab of the same period (?tab=salary is the Excess tab since 2026-11-20)
  await page.goto(`/hr/production-payroll/weekly?tab=salary&period=${WEEK1_PARAM}`);
  await expect(pageTab(page, "Excess")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("pcp-period")).toContainText("2 Feb - 8 Feb 2026", { timeout: 30_000 });
  await expect(page.getByTestId("excess-title")).toContainText(/Weekly .*2 Feb.*8 Feb 2026/);
});

test("an old Issues address opens This Period: the Issues view was taken off the page", async ({ page }) => {
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}&view=issues`);
  await expect(page.getByTestId("view-this_period")).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(page.getByTestId("view-issues")).toHaveCount(0);
  await expect(page.getByTestId("issues-panel")).toHaveCount(0);
});

test("Skipped explains who cannot be paid, and how to fix it, and writes nothing", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);
  // a sub-page of its own since 2026-12-03, with the server's check of each worker
  await page.getByTestId("view-skipped").click();
  await expect(page).toHaveURL(/view=skipped/);
  const panel = page.getByTestId("pcp-skipped-page");
  await expect(panel).toContainText("Esha Worker", { timeout: 30_000 });
  await expect(panel).toContainText(/No salary per shift/i);
  await expect(page.getByTestId("pcp-skipped-count")).toHaveText("1");
  await expect(page.getByTestId("view-skipped-count")).toHaveText("1");
  expect(await payrollRows(page, "weekly")).toHaveLength(2);
});

test("the Rules view shows the rules of the cycle and the rules each employee is paid under", async ({ page }) => {
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}&view=rules`);
  const panel = page.getByTestId("rules-panel");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("rules-settings")).toBeVisible();
  await expect(page.getByTestId("rules-row-PC-W1")).toContainText("Asha Worker");
  await expect(page.getByTestId("rules-row-PC-W2")).toContainText("Bala Worker");
});

test("a pending payslip is recomputed only when asked, and a cleared one stays Cleared when generated again", async ({
  page,
}) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly?layout=cards");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);

  // pending: "Generate again" asks first
  await page.getByTestId("pcp-regenerate-PC-W2").click();
  await expect(page.getByTestId("pcp-regenerate-dialog")).toContainText(/recomputes the payslip/i);
  await page.getByTestId("pcp-regenerate-confirm").click();
  await expect(page.getByTestId("pcp-roster-state-PC-W2")).toHaveText(/generated - pending/i);

  // mark one paid on the Payroll tab
  await pageTab(page, "Payroll").click();
  await card(page, "Bala Worker")
    .getByRole("button", { name: /mark as cleared/i })
    .click();
  await expect
    .poll(async () => (await payrollRows(page, "weekly")).find((r) => r.employeeCode === "PC-W2")?.status)
    .toBe("paid");
  await expect(card(page, "Bala Worker")).toHaveAttribute("data-status", "paid");

  // Cleared: a plain run leaves it alone; Generate again recomputes it and it STAYS Cleared (owner 2026-11-06)
  const employee = (await testEmployees(page)).find((e) => e.employeeCode === "PC-W2")!;
  const plain = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...WEEK1,
    employeeIds: [employee.id],
  });
  expect(plain.status).toBe(201);
  expect([plain.body.generated, plain.body.alreadyGenerated]).toEqual([0, 1]);
  await pageTab(page, "Employees").click();
  await expect(page.getByTestId("pcp-roster-state-PC-W2")).toHaveText("Cleared");
  await page.getByTestId("pcp-regenerate-PC-W2").click();
  await expect(page.getByTestId("pcp-regenerate-cleared")).toHaveText(
    "This payslip is marked Cleared and stays Cleared: only its figures are worked out again.",
  );
  await page.getByTestId("pcp-regenerate-confirm").click();
  await expect
    .poll(async () => (await payrollRows(page, "weekly")).find((r) => r.employeeCode === "PC-W2")?.status)
    .toBe("paid");
  await expect(page.getByTestId("pcp-roster-state-PC-W2")).toHaveText("Cleared");
});

test("the API only ever pays the people on the requested cycle", async ({ page }) => {
  await loginAsHr(page);
  const w1 = (await testEmployees(page)).find((e) => e.employeeCode === "PC-W1")!;
  const b1 = (await testEmployees(page)).find((e) => e.employeeCode === "PC-B1")!;

  const noCycle = await api(page, "POST", "/api/payroll/production/generate", { ...WEEK1 });
  expect(noCycle.status).toBe(400);

  const wrongPeriod = await api(page, "POST", "/api/payroll/production/generate", { cycle: "biweekly", ...WEEK1 });
  expect(wrongPeriod.status).toBe(400);
  expect(wrongPeriod.body.error).toContain("is not a BiWeekly period");

  const outsider = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...WEEK1,
    employeeIds: [b1.id],
  });
  expect(outsider.body.generated).toBe(0);
  expect(outsider.body.skippedDetails[0].reason).toContain("Not assigned to the Weekly cycle");

  const notEnded = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    employeeIds: [w1.id],
    periodStart: "2099-01-05",
    periodEnd: "2099-01-11",
  });
  expect(notEnded.status).toBe(400);
});

test("BiWeekly pays its own people for a two-week period, separately from Weekly", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/biweekly");
  await expect(page.getByTestId("pcp-cycle-badge")).toHaveText("BiWeekly");
  await openPeriodHolding(page, "2026-02-10", /2 Feb - 15 Feb 2026/);

  await page.getByTestId("pcp-generate-open").click();
  await expect(page.getByTestId("pcp-generate-ready")).toHaveText("1 employee");
  await page.getByTestId("pcp-generate-confirm").click();
  await expect
    .poll(async () => (await payrollRows(page, "biweekly", FORTNIGHT1)).map((r) => r.employeeCode))
    .toEqual(["PC-B1"]);
  await expect(page.getByTestId("pcp-records")).toContainText("Chitra Worker", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-records")).not.toContainText("Asha Worker");
});

test("the Payroll tab is a table, one department at a time, and exports the Production Salary Statement and the bank file", async ({
  page,
}) => {
  test.setTimeout(120_000); // two report files and the bank file
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}`);
  const records = page.getByTestId("pcp-records");
  await expect(records).toContainText("Asha Worker", { timeout: 30_000 });
  // a table by default, like Staff Payroll; the workers made here have no department, so one tab says so
  await expect(records).toHaveAttribute("data-layout", "table");
  await expect(page.getByTestId("pcp-dept-tabs")).toContainText("No department");
  await expect(page.getByTestId("pcp-dept-summary")).toContainText("2 employees");
  await expect(page.getByTestId("pcp-pf-dept")).toHaveCount(0); // the tabs pick the department, not a filter

  // Export: the printed Production Salary Statement (the Report Center's file), Excel and PDF; the register and CSV are gone
  await page.getByTestId("pcp-export").click();
  await expect(page.getByTestId("pcp-export-statement-xlsx")).toContainText("Production Salary Statement (Excel)");
  await expect(page.getByTestId("pcp-export-register-xlsx")).toHaveCount(0);
  await expect(page.getByTestId("pcp-export-register-csv")).toHaveCount(0);
  const [excel] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    page.getByTestId("pcp-export-statement-xlsx").click(),
  ]);
  expect(excel.suggestedFilename()).toMatch(/\.xlsx$/i);
  await expect(page.getByTestId("pcp-export-statement-xlsx")).toHaveCount(0); // the menu closes once the file is saved
  await page.getByTestId("pcp-export").click();
  const [pdf] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    page.getByTestId("pcp-export-statement-pdf").click(),
  ]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/i);
  const chunks: Buffer[] = [];
  for await (const chunk of await pdf.createReadStream()) chunks.push(chunk as Buffer);
  const bytes = Buffer.concat(chunks);
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  expect(bytes.length).toBeGreaterThan(2000);

  // the same report answers for this cycle and period with these two payslips
  const report = await api(
    page,
    "GET",
    `/api/reports/run/hr-production-salary-statement?cycle=weekly&dateFrom=${WEEK1.periodStart}&dateTo=${WEEK1.periodEnd}`,
  );
  expect(report.status).toBe(200);
  const codes = (report.body.rows as { code: string | null; _kind?: string }[])
    .filter((r) => !r._kind)
    .map((r) => r.code);
  expect(codes.sort()).toEqual(["PC-W1", "PC-W2"]);

  // the bank file is made per payment batch once the period is paid (2026-12-03): never on This Period itself
  await expect(page.getByTestId("pcp-export-bank")).toHaveCount(0);
});

test("Excess is the period's Excess & Detection for the cycle's workers, and Payslip shows only the period's slips of the cycle", async ({
  page,
}) => {
  // (the on-screen Production Salary Statement this tab used to be is gone since 2026-11-20: the Payroll tab's Export menu
  // downloads it, see the test above; the Excess tab keeps the address ?tab=salary)
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Excess").click();
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);
  await expect(page).toHaveURL(/tab=salary/);

  // the period's own Excess & Detection: nothing added yet, and the payroll is generated
  await expect(page.getByTestId("excess-tab")).toHaveAttribute("data-kind", "production");
  await expect(page.getByTestId("excess-title")).toContainText(/Weekly .*2 Feb.*8 Feb 2026/, { timeout: 30_000 });
  await expect(page.getByTestId("excess-empty")).toBeVisible();
  await expect(page.getByTestId("excess-not-generated-note")).toHaveCount(0);

  // an amount can be added for the workers of this cycle only: everyone else is listed with the reason
  const people = Object.fromEntries((await testEmployees(page)).map((e) => [e.employeeCode, e.id]));
  await page.getByTestId("excess-add-open").click();
  const dialog = page.getByTestId("excess-add-dialog");
  await dialog.getByTestId("excess-picker-search").fill("PC-");
  for (const code of ["PC-W1", "PC-W2"])
    await expect(dialog.getByTestId(`excess-option-${people[code]}`)).toBeEnabled();
  for (const [code, reason] of [
    ["PC-B1", "On the BiWeekly cycle"],
    ["PC-U1", "Not assigned to a pay cycle"],
    ["PC-N1", "No salary per shift on the profile"],
  ]) {
    await expect(dialog.getByTestId(`excess-option-${people[code]}`)).toBeDisabled();
    await expect(dialog.getByTestId(`excess-option-${people[code]}`)).toContainText(reason);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Payslip: the slips of this cycle's payroll for the period the page shows
  await pageTab(page, "Payslip").click();
  const slips = page.getByTestId("pcp-payslip-tab");
  await expect(page.getByTestId("ps-heading")).toContainText("2 payslips", { timeout: 30_000 });
  await expect(slips).toContainText("Asha Worker");
  await expect(slips).toContainText("Bala Worker");
  await expect(slips).not.toContainText("Chitra Worker");
  await expect(slips).not.toContainText("Esha Worker");

  await page.goto("/hr/production-payroll/biweekly");
  await pageTab(page, "Payslip").click();
  await openPeriodHolding(page, "2026-02-10", /2 Feb - 15 Feb 2026/);
  await expect(page.getByTestId("pcp-payslip-tab")).toContainText("Chitra Worker", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-payslip-tab")).not.toContainText("Asha Worker");
});

test("a period that has not ended cannot be generated yet", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Employees").click();
  // next week: the period picker only offers dates up to a few months ahead (2026-11-16), and a week that starts after
  // today can never have ended, whatever the time zone (Weekly weeks run Monday to Sunday)
  const day = new Date();
  day.setDate(day.getDate() + 8);
  const sunday = new Date(day);
  sunday.setDate(day.getDate() + ((7 - day.getDay()) % 7));
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][sunday.getMonth()];
  await openPeriodHolding(page, iso(day), new RegExp(`- ${sunday.getDate()} ${month} ${sunday.getFullYear()}`));
  await expect(page.getByTestId("pcp-not-ended")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("pcp-generate-PC-W1")).toBeDisabled();

  // the dialog says so and cannot be confirmed
  await pageTab(page, "Payroll").click();
  await page.getByTestId("pcp-generate-open").click();
  await expect(page.getByTestId("pcp-generate-dialog")).toContainText("has not ended yet");
  await expect(page.getByTestId("pcp-generate-confirm")).toBeDisabled();
});

test("a cycle with no first period start asks for it instead of guessing", async ({ page }) => {
  await loginAsHr(page);
  await setCycles(page, null);
  await page.goto("/hr/production-payroll/monthly");
  await expect(page.getByTestId("pcp-setup-needed")).toContainText("Set the first period start date for Monthly");
  await expect(
    page.getByTestId("pcp-setup-needed").getByRole("link", { name: /open monthly settings/i }),
  ).toBeVisible();
  await setCycles(page, "2026-02-02");
  await page.reload();
  await expect(page.getByTestId("pcp-setup-needed")).toHaveCount(0);
  await expect(page.getByTestId("pcp-period")).toBeVisible();
});

test("Settings -> Production Payroll sets a cycle's first period start, and that cycle's page opens up", async ({
  page,
}) => {
  await loginAsHr(page);
  await setCycles(page, null);
  await page.goto("/hr/settings?tab=production_payroll#monthly-first-period");
  const date = page.locator("#monthly-first-period-input");
  await expect(date).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not set: Monthly payroll cannot be generated until you choose it.")).toBeVisible();

  // a Wednesday: since 2026-12-03 a first period start is moved FORWARD to the start weekday (never earlier than chosen),
  // so the weeks are counted from the next Monday, 2 Feb
  await date.fill("2026-01-28");
  await page.getByRole("button", { name: "Save Monthly settings" }).click();
  await expect(page.getByText("Monthly settings saved").first()).toBeVisible();
  const saved = (await api(page, "GET", "/api/payroll-settings")).body.prodCycles.monthly;
  expect(saved.anchorDate).toBe("2026-02-02");

  await page.goto("/hr/production-payroll/monthly");
  await expect(page.getByTestId("pcp-setup-needed")).toHaveCount(0);
  await openPeriodHolding(page, "2026-02-10", /2 Feb - 1 Mar 2026/);
});

test("Settings -> Production Payroll offers every weekday as the week start, and the Weekly page follows the one saved", async ({
  page,
}) => {
  await loginAsHr(page);
  try {
    await page.goto("/hr/settings?tab=production_payroll#weekly-week-start");
    const select = page.locator("#weekly-week-start-input");
    await expect(select).toBeVisible({ timeout: 30_000 });
    await expect(select.locator("option")).toHaveText([
      "Monday (weeks run Monday to Sunday)",
      "Tuesday (weeks run Tuesday to Monday)",
      "Wednesday (weeks run Wednesday to Tuesday)",
      "Thursday (weeks run Thursday to Wednesday)",
      "Friday (weeks run Friday to Thursday)",
      "Saturday (weeks run Saturday to Friday)",
      "Sunday (weeks run Sunday to Saturday)",
    ]);

    await select.selectOption("wednesday");
    // the panel says how the weeks would run (its old "today" preview line became this line and the cycle card, 2026-11-16)
    await expect(page.getByTestId("weekly-week-runs-line")).toHaveText("Week runs Wednesday → Tuesday");
    await page.getByRole("button", { name: "Save Weekly settings" }).click();
    // asked only when payroll was already generated for days the new weeks would cover
    await page
      .getByTestId("confirm-settings-save")
      .click({ timeout: 3_000 })
      .catch(() => undefined);
    await expect(page.getByText("Weekly settings saved").first()).toBeVisible();
    expect((await api(page, "GET", "/api/payroll-settings")).body.prodCycles.weekly.weekStart).toBe("wednesday");

    // the Weekly page now offers Wednesday-to-Tuesday weeks, and says so when generating
    await page.goto("/hr/production-payroll/weekly");
    await openPeriodHolding(page, "2026-02-04", /4 Feb - 10 Feb 2026/);
    await page.getByTestId("pcp-generate-open").click();
    await expect(page.getByTestId("pcp-generate-dialog")).toContainText("weeks run Wednesday to Tuesday");
    await page.keyboard.press("Escape");

    // a Monday week is no longer one of the Weekly periods
    const monday = await api(page, "POST", "/api/payroll/production/generate", { cycle: "weekly", ...WEEK1 });
    expect(monday.status).toBe(400);
    expect(monday.body.error).toContain("is not a Weekly period");
  } finally {
    await setCycles(page, "2026-02-02"); // Monday weeks again for the tests after this one
  }
});

test("a read-only login can look but not generate or assign", async ({ page }) => {
  const role = await api(page, "POST", "/api/roles", {
    name: "PC Viewer",
    permissions: { production_payroll: "view", employees: "view" },
  });
  expect(role.status, JSON.stringify(role.body)).toBeLessThan(300);
  const user = await api(page, "POST", "/api/hr-users", {
    username: "pc_viewer",
    password: "Pc-Viewer-Passw0rd!",
    fullName: "PC Viewer",
    roleId: role.body.id,
  });
  expect(user.status, JSON.stringify(user.body)).toBeLessThan(300);
  try {
    await page.goto("/hr-login");
    await page.getByTestId("input-username").fill("pc_viewer");
    await page.getByTestId("input-password").fill("Pc-Viewer-Passw0rd!");
    await page.getByTestId("button-submit").click();
    await expect(page).toHaveURL(/\/hr\//);

    await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}&layout=cards`);
    await expect(card(page, "Asha Worker")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("pcp-generate-open")).toBeDisabled();
    // looking is not locked: the views, the export menu and the details of a payroll ...
    await expect(page.getByTestId("view-skipped")).toBeEnabled();
    await expect(page.getByTestId("pcp-export")).toBeEnabled();
    await expect(card(page, "Asha Worker").getByRole("button", { name: /^details/i })).toBeEnabled();
    // ... writing is: Mark as Cleared (an approval of its own: a login without it gets no button at all)
    await expect(card(page, "Asha Worker").getByRole("button", { name: /mark as cleared/i })).toHaveCount(0);
    // the Excess tab: the period's figures are there to read, but nothing can be added
    await page.goto(`/hr/production-payroll/weekly?tab=salary&period=${WEEK1_PARAM}`);
    await expect(page.getByTestId("excess-summary")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("excess-add-open")).toHaveCount(0);
    await page.getByTestId("excess-view-history").click();
    await expect(page.getByTestId("excess-history")).toBeVisible();
    await page.goto("/hr/employees/productionEmployee");
    await peTab(page, "Weekly").click();
    await expect(page.getByTestId("pe-row-assign-PC-W1")).toBeDisabled();

    const viewer = await tokenOf(page, "pc_viewer", "Pc-Viewer-Passw0rd!");
    const blocked = await api(
      page,
      "POST",
      "/api/employees/production/assign",
      { employeeIds: [1], cycle: "weekly" },
      viewer,
    );
    expect(blocked.status).toBe(403);
    const generating = await api(
      page,
      "POST",
      "/api/payroll/production/generate",
      { cycle: "weekly", ...WEEK1 },
      viewer,
    );
    expect(generating.status).toBe(403);
    const adding = await api(
      page,
      "POST",
      "/api/production-payroll-excess/entries",
      { cycle: "weekly", ...WEEK1, kind: "excess", amount: 100, remark: "not allowed", employeeIds: [1] },
      viewer,
    );
    expect(adding.status).toBe(403);
  } finally {
    await api(page, "DELETE", `/api/hr-users/${user.body.id}`);
    await api(page, "DELETE", `/api/roles/${role.body.id}`);
  }
});

test("a login scoped to one branch sees, assigns and generates only that branch's production employees", async ({
  page,
}) => {
  const branches = (await api(page, "GET", "/api/branches")).body as { id: number }[];
  const home = branches[0].id; // where makeWorker puts the PC-W / PC-B / PC-U employees
  const other = await api(page, "POST", "/api/branches", {
    name: "PC Other Unit",
    code: "PCOU",
    location: "Elsewhere",
  });
  expect(other.status, JSON.stringify(other.body)).toBeLessThan(300);
  const outsider = await api(page, "POST", "/api/employees", {
    employeeCode: "PC-X1",
    firstName: "Xavier",
    lastName: "Worker",
    phone: "9000000078",
    employmentType: "production",
    branchId: other.body.id,
    salaryType: "monthly",
    salaryPerShift: 500,
  });
  expect(outsider.status, JSON.stringify(outsider.body)).toBe(201);
  const role = await api(page, "POST", "/api/roles", {
    name: "PC Branch Clerk",
    permissions: { production_payroll: "edit", employees: "edit" },
  });
  expect(role.status, JSON.stringify(role.body)).toBeLessThan(300);
  const user = await api(page, "POST", "/api/hr-users", {
    username: "pc_branch",
    password: "Pc-Branch-Passw0rd!",
    fullName: "PC Branch",
    roleId: role.body.id,
    branchId: home,
  });
  expect(user.status, JSON.stringify(user.body)).toBeLessThan(300);
  try {
    const clerk = await tokenOf(page, "pc_branch", "Pc-Branch-Passw0rd!");
    const list = await api(page, "GET", "/api/employees/production?cycle=all&status=all", undefined, clerk);
    const codes = (list.body.employees as { employeeCode: string }[]).map((e) => e.employeeCode);
    expect(codes).toContain("PC-W1");
    expect(codes).not.toContain("PC-X1");

    // the other branch's employee cannot be assigned or paid from here
    const assign = await api(
      page,
      "POST",
      "/api/employees/production/assign",
      { employeeIds: [outsider.body.id], cycle: "weekly" },
      clerk,
    );
    expect(assign.body.updated).toBe(0);
    expect(assign.body.skipped[0].reason).toMatch(/not a production employee in your scope/i);
    const generate = await api(
      page,
      "POST",
      "/api/payroll/production/generate",
      { cycle: "weekly", ...WEEK1, employeeIds: [outsider.body.id] },
      clerk,
    );
    expect(generate.body.generated).toBe(0);
    expect(await cycleOf(page, "PC-X1")).toBeNull();

    // and the page says the same
    await page.goto("/hr-login");
    await page.getByTestId("input-username").fill("pc_branch");
    await page.getByTestId("input-password").fill("Pc-Branch-Passw0rd!");
    await page.getByTestId("button-submit").click();
    await expect(page).toHaveURL(/\/hr\//);
    await page.goto("/hr/employees/productionEmployee");
    await peTab(page, "All").click();
    await expect(page.getByTestId("pe-row-PC-W1")).toBeVisible();
    await expect(page.getByTestId("pe-row-PC-X1")).toHaveCount(0);
  } finally {
    await api(page, "DELETE", `/api/hr-users/${user.body.id}`);
    await api(page, "DELETE", `/api/roles/${role.body.id}`);
    await api(page, "DELETE", `/api/employees/${outsider.body.id}`);
    await api(page, "DELETE", `/api/branches/${other.body.id}`);
  }
});

// ── Moving between cycles never pays a working day twice (owner 2026-11-06, backend production_coverage.py) ──

async function idOf(page: Page, code: string): Promise<number> {
  const found = (await testEmployees(page)).find((e) => e.employeeCode === code);
  expect(found, `${code} exists`).toBeTruthy();
  return found!.id;
}

async function assignTo(page: Page, code: string, cycle: string | null) {
  // a worker who already has payroll moves only with confirm + a reason (2026-11-16); harmless for anyone else
  const res = await api(page, "POST", "/api/employees/production/assign", {
    employeeIds: [await idOf(page, code)],
    cycle,
    confirm: true,
    reason: "E2E move",
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function generateFor(
  page: Page,
  cycle: string,
  period: { periodStart: string; periodEnd: string },
  code: string,
) {
  const res = await api(page, "POST", "/api/payroll/production/generate", {
    cycle,
    ...period,
    employeeIds: [await idOf(page, code)],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { generated: number; skippedDetails: { reason: string }[] };
}

type CoverageRow = {
  employeeCode: string;
  paidRanges: { from: string; to: string }[] | null;
  totalWorkingDays: number;
  status: string;
};

async function coverageRow(
  page: Page,
  cycle: string,
  period: { periodStart: string; periodEnd: string },
  code: string,
) {
  const rows = (await payrollRows(page, cycle, period)) as unknown as CoverageRow[];
  const row = rows.find((r) => r.employeeCode === code);
  expect(row, `${code} has a ${cycle} payroll for ${period.periodStart}`).toBeTruthy();
  return row!;
}

const MONTH_BEFORE = { periodStart: "2026-01-05", periodEnd: "2026-02-01" };
const MONTH1 = { periodStart: "2026-02-02", periodEnd: "2026-03-01" };
const WEEK2 = { periodStart: "2026-02-09", periodEnd: "2026-02-15" };

test("Weekly -> Monthly: the move warns with the real dates, and Monthly pays only the days Weekly did not", async ({
  page,
}) => {
  await setCycles(page, "2026-02-02");
  await makeWorker(page, "PC-WM", "Ganga", 500);
  await makeWorker(page, "PC-MX", "Hema", 500);
  await assignTo(page, "PC-WM", "weekly");
  await assignTo(page, "PC-MX", "monthly");
  expect((await generateFor(page, "weekly", WEEK1, "PC-WM")).generated).toBe(1);
  // finalized (Payroll Done): only a FINAL payroll is already paid; a draft would be replaced by Monthly (2026-11-16)
  const weekDone = await api(page, "POST", "/api/payroll/production/period-finalize", { cycle: "weekly", ...WEEK1 });
  expect(weekDone.status, JSON.stringify(weekDone.body)).toBe(201);
  // Hema's month, finalized (Payroll Done), fixes Monthly's next period at 2 Feb - 1 Mar 2026, whatever today is
  expect((await generateFor(page, "monthly", MONTH_BEFORE, "PC-MX")).generated).toBe(1);
  const done = await api(page, "POST", "/api/payroll/production/period-finalize", {
    cycle: "monthly",
    ...MONTH_BEFORE,
  });
  expect(done.status, JSON.stringify(done.body)).toBe(201);

  // somebody never paid is not warned
  const fresh = await api(
    page,
    "GET",
    `/api/employees/production/cycle-change-preview?ids=${await idOf(page, "PC-U1")}&cycle=monthly`,
  );
  expect(fresh.body.employees[0].warn).toBe(false);

  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await peTab(page, "Weekly").click();
  await page.getByTestId("pe-search").fill("PC-WM");
  await page.getByTestId("pe-select-PC-WM").check();
  await page.getByTestId("pe-bulk-monthly").click();
  await expect(page.getByRole("alertdialog")).toContainText("Move 1 employee from Weekly to Monthly?");
  // the owner's warning (2026-11-16): up to which day, how many periods, how much, and from when Monthly pays
  const warned = page.getByTestId("pe-preview-warning-PC-WM");
  await expect(warned).toContainText("has already received salary under Weekly up to 8 Feb 2026: 1 pay period", {
    timeout: 15_000,
  });
  await expect(warned).toContainText("the salary already paid for that time will not be paid again");
  await expect(warned).toContainText("First Monthly period: 2 Feb – 1 Mar 2026, paying 21 days (9 Feb – 1 Mar 2026)");
  // the move needs a reason
  await expect(page.getByTestId("pe-confirm")).toBeDisabled();
  await page.getByTestId("pe-reason").fill("Moved to the monthly line");
  await page.getByTestId("pe-confirm").click();
  await expect.poll(() => cycleOf(page, "PC-WM")).toBe("monthly");

  // the Monthly roster says which days she is paid, and generating pays exactly those
  await page.goto("/hr/production-payroll/monthly");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-10", /2 Feb - 1 Mar 2026/);
  await expect(page.getByTestId("pcp-roster-coverage-PC-WM")).toHaveText(
    "Pays 9 Feb – 1 Mar only · 2–8 Feb already paid on Weekly",
  );
  await page.getByTestId("pcp-generate-PC-WM").click();
  await expect(page.getByTestId("pcp-roster-state-PC-WM")).toHaveText(/generated - pending/i, { timeout: 30_000 });
  const month = await coverageRow(page, "monthly", MONTH1, "PC-WM");
  expect(month.paidRanges).toEqual([{ from: "2026-02-09", to: "2026-03-01" }]);
  expect(month.totalWorkingDays).toBe(21);
  // the week Weekly paid is untouched
  const week = await coverageRow(page, "weekly", WEEK1, "PC-WM");
  expect([week.paidRanges, week.totalWorkingDays]).toEqual([null, 7]);

  // the payroll's own page says the same
  await page.getByTestId("pcp-roster-details-PC-WM").click();
  await expect(page.getByTestId("pd-coverage")).toContainText(
    "Pays 9 Feb – 1 Mar only · 2–8 Feb already paid on Weekly",
    {
      timeout: 30_000,
    },
  );

  // the two periods finalized here are unlocked again (nothing in them is paid), so the test after this one can generate
  // and finalize them itself
  for (const [cycle, period] of [
    ["weekly", WEEK1],
    ["monthly", MONTH_BEFORE],
  ] as const) {
    const unlocked = await api(page, "POST", "/api/payroll/production/period-unlock", {
      cycle,
      ...period,
      reason: "E2E: open again for the next test",
    });
    expect(unlocked.status, JSON.stringify(unlocked.body)).toBe(200);
  }
});

test("Monthly -> Weekly: the days neither cycle paid are added to the first Weekly payroll as catch-up days", async ({
  page,
}) => {
  await setCycles(page, "2026-02-02");
  await makeWorker(page, "PC-MW", "Indra", 500);
  await makeWorker(page, "PC-WX", "Jaya", 500);
  await assignTo(page, "PC-MW", "monthly");
  await assignTo(page, "PC-WX", "weekly");
  expect((await generateFor(page, "monthly", MONTH_BEFORE, "PC-MW")).generated).toBe(1);
  // finalized (Payroll Done): only a FINAL payroll is already paid (2026-11-16)
  const monthDone = await api(page, "POST", "/api/payroll/production/period-finalize", {
    cycle: "monthly",
    ...MONTH_BEFORE,
  });
  expect(monthDone.status, JSON.stringify(monthDone.body)).toBe(201);
  // Weekly has paid 2-8 Feb (Jaya; the others too in a full run). The week stays due until its Payroll Done (2026-11-16);
  // once finalized, Weekly's next period is 9-15 Feb, and 2-8 Feb would be paid by neither cycle for Indra
  await generateFor(page, "weekly", WEEK1, "PC-WX");
  let next = await api(page, "GET", "/api/payroll/production/next-period?cycle=weekly");
  expect([next.body.periodStart, next.body.periodEnd]).toEqual([WEEK1.periodStart, WEEK1.periodEnd]);
  const done = await api(page, "POST", "/api/payroll/production/period-finalize", { cycle: "weekly", ...WEEK1 });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  next = await api(page, "GET", "/api/payroll/production/next-period?cycle=weekly");
  expect([next.body.periodStart, next.body.periodEnd]).toEqual([WEEK2.periodStart, WEEK2.periodEnd]);

  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await peTab(page, "Monthly").click();
  await page.getByTestId("pe-search").fill("PC-MW");
  await page.getByTestId("pe-row-assign-PC-MW").click();
  await page.getByTestId("pe-row-assign-PC-MW-weekly").click();
  await expect(page.getByRole("alertdialog")).toContainText("Move 1 employee from Monthly to Weekly?");
  const warning = page.getByTestId("pe-preview-warning-PC-MW");
  await expect(warning).toContainText("has already received salary under Monthly up to 1 Feb 2026: 1 pay period", {
    timeout: 15_000,
  });
  await expect(warning).toContainText(
    "First Weekly period: 9 Feb – 15 Feb 2026, paying 14 days (2 Feb – 15 Feb 2026). 2 Feb – 8 Feb 2026 were not " +
      "paid by any payroll, so they are added to that first Weekly payroll as catch-up days.",
  );
  await page.getByTestId("pe-reason").fill("Moved to the weekly line");
  await page.getByTestId("pe-confirm").click();
  await expect.poll(() => cycleOf(page, "PC-MW")).toBe("weekly");

  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-10", /9 Feb - 15 Feb 2026/);
  await expect(page.getByTestId("pcp-roster-coverage-PC-MW")).toHaveText("+ catch-up 2–8 Feb from Monthly");
  await page.getByTestId("pcp-generate-PC-MW").click();
  await expect(page.getByTestId("pcp-roster-state-PC-MW")).toHaveText(/generated - pending/i, { timeout: 30_000 });
  const row = await coverageRow(page, "weekly", WEEK2, "PC-MW");
  expect(row.paidRanges).toEqual([{ from: "2026-02-02", to: "2026-02-15" }]);
  expect(row.totalWorkingDays).toBe(14);

  // the caught-up week can never be paid again on its own: it is finalized, and its days are paid in 9-15 Feb
  const again = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...WEEK1,
    employeeIds: [await idOf(page, "PC-MW")],
  });
  expect(again.status).toBe(409);
  expect(JSON.stringify(again.body)).toContain("finalized");
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);
  await expect(page.getByTestId("pcp-roster-state-PC-MW")).toHaveText(/cannot be generated/i);
  // (the week is finalized: nothing more is generated in it)
  await expect(page.getByTestId("pcp-roster-row-PC-MW")).toContainText("is finalized (Payroll Done)");
});
