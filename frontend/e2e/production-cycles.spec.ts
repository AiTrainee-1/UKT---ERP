import { expect, test, type Page } from "@playwright/test";
import { HR_PASSWORD, HR_USERNAME, loginAsHr } from "./helpers";

// Production pay cycles (Weekly source of truth, owner 2026-12-04). Production employees get ONE pay category on
// Employees > Production Employees (Weekly, BiWeekly or Monthly; or none). Payroll is GENERATED on the Weekly page only,
// week by week, for EVERY production worker whatever their category, and each row is stamped with the worker's category
// (payCategory). There is no Confirm step: Generate -> Finalize (Payroll Done) -> Mark as Paid. The Weekly page's Mark as
// Paid pays the Weekly-stamped rows only; a week cannot be finalized while a worker in it has no category. BiWeekly and
// Monthly generate nothing: their pages are windows of 2 / 4 Weekly weeks (counted from the "first week" in Settings)
// that are finalized and paid there once every week of the window is finalized on Weekly.
// Periods are fixed in February 2026 (every cycle starts Monday 2 Feb) so the dates never depend on today. Every
// employee made here has a code starting PC- and is removed again, so other specs see the seed data only.
//
// The page keeps its state in the address (?tab=employees&period=2026-02-02_2026-02-08&view=skipped ...), so a reload and
// Back from a payroll's details page land on the same screen. The Payroll tab lists the payslips as a TABLE, one department
// at a time, like Staff Payroll (2026-11-06); `layout=cards` lists each payslip as a card (an <article> named "Payroll of
// <employee>"). The views (Records, Skipped, Rules) sit above the list; the Issues view was taken off on 2026-11-24 (the
// issue badges on each record stay).

type Period = { periodStart: string; periodEnd: string };

const WEEK1 = { periodStart: "2026-02-02", periodEnd: "2026-02-08" };
const WEEK2 = { periodStart: "2026-02-09", periodEnd: "2026-02-15" };
const WEEK3 = { periodStart: "2026-02-16", periodEnd: "2026-02-22" };
const WEEK4 = { periodStart: "2026-02-23", periodEnd: "2026-03-01" };
// the first BiWeekly window (Weekly weeks 1 and 2) and the first Monthly window (weeks 1 to 4)
const FORTNIGHT1 = { periodStart: "2026-02-02", periodEnd: "2026-02-15" };
const MONTH1 = { periodStart: "2026-02-02", periodEnd: "2026-03-01" };
const param = (p: Period) => `${p.periodStart}_${p.periodEnd}`;
const WEEK1_PARAM = param(WEEK1);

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

/**
 * Monday weeks; the BiWeekly and Monthly windows counted from the week of their old first period start (no first week
 * saved, so it is derived: 2 Feb 2026). `monthlyStart` null leaves Monthly with no first week at all.
 */
async function setCycles(page: Page, monthlyStart: string | null) {
  const res = await api(page, "PUT", "/api/payroll-settings", {
    prodCycles: {
      weekly: { weekStart: "monday", anchorDate: null },
      biweekly: { weekStart: "monday", anchorDate: "2026-02-02", firstWeek: null },
      monthly: { weekStart: "monday", anchorDate: monthlyStart, firstWeek: null },
    },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function cycleOf(page: Page, code: string) {
  return (await testEmployees(page)).find((e) => e.employeeCode === code)?.productionPayCycle ?? null;
}

type PayrollRow = {
  id: number;
  employeeCode: string;
  status: string;
  payCycle: string;
  // the worker's pay category the row was generated with (2026-12-04): weekly | biweekly | monthly | unassigned
  payCategory: string | null;
  paymentStatus: string;
};

async function payrollRows(page: Page, cycle: string, period: Period = WEEK1) {
  // includeParked: a worker who joined during the week waits in New Joiners, still a payroll row
  return (
    await api(
      page,
      "GET",
      `/api/payroll/production?cycle=${cycle}&periodStart=${period.periodStart}&periodEnd=${period.periodEnd}&includeParked=1`,
    )
  ).body as PayrollRow[];
}

/** One worker's row of a Weekly week. */
async function weeklyRow(page: Page, period: Period, code: string): Promise<PayrollRow> {
  const row = (await payrollRows(page, "weekly", period)).find((r) => r.employeeCode === code);
  expect(row, `${code} has a weekly payroll for ${period.periodStart}`).toBeTruthy();
  return row!;
}

/** The pay categories of a week's rows, by employee code. */
async function categoriesOf(page: Page, period: Period = WEEK1) {
  return Object.fromEntries((await payrollRows(page, "weekly", period)).map((r) => [r.employeeCode, r.payCategory]));
}

type WindowWorker = {
  code: string;
  name: string;
  weeks: { periodStart: string; status: string; otherCategory?: string }[];
  totals: { weeks: number };
};

/** A BiWeekly / Monthly window's workers, each with their weeks (the window page's table). */
async function windowWorkers(page: Page, cycle: "biweekly" | "monthly", window: Period) {
  const res = await api(
    page,
    "GET",
    `/api/payroll/production/consolidated/rows?cycle=${cycle}&periodStart=${window.periodStart}&periodEnd=${window.periodEnd}`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.workers as WindowWorker[];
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
  // back to the shipped defaults: Monday weeks, no first-period dates and no first weeks
  await api(page, "PUT", "/api/payroll-settings", {
    prodCycles: {
      weekly: { weekStart: "monday", anchorDate: null },
      biweekly: { weekStart: "monday", anchorDate: null, firstWeek: null },
      monthly: { weekStart: "monday", anchorDate: null, firstWeek: null },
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

test("the Weekly page lists every production worker, each with their pay category", async ({ page }) => {
  await loginAsHr(page);
  await page.goto("/hr/production-payroll/weekly");
  await pageTab(page, "Employees").click();
  await openPeriodHolding(page, "2026-02-04", /2 Feb - 8 Feb 2026/);

  // the Weekly page generates EVERY production worker (2026-12-04): BiWeekly and unassigned ones included; never staff
  for (const code of ["PC-W1", "PC-W2", "PC-B1", "PC-U1", "PC-N1"]) {
    await expect(page.getByTestId(`pcp-roster-row-${code}`)).toBeVisible();
  }
  await expect(page.getByTestId("pcp-roster-row-E2E001")).toHaveCount(0);
  await expect(page.getByTestId("pcp-roster-counts")).toHaveText(
    "5 production workers · 0 generated · 4 ready · 1 cannot be generated",
  );
  // the category each row will be stamped with, and so the page that pays it
  await expect(page.getByTestId("pcp-roster-category-PC-W1")).toHaveAttribute("data-category", "weekly");
  await expect(page.getByTestId("pcp-roster-category-PC-B1")).toHaveAttribute("data-category", "biweekly");
  await expect(page.getByTestId("pcp-roster-category-PC-U1")).toHaveText("No pay category");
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
  expect([rows[0].payCycle, rows[0].payCategory]).toEqual(["weekly", "weekly"]);
});

test("Generate Payroll works out every other production worker, stamps each row with their category, and leaves existing payroll alone", async ({
  page,
}) => {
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
  // Bala, Chitra (BiWeekly) and Deepa (no category): everyone is generated here, whatever their category
  await expect(page.getByTestId("pcp-generate-ready")).toHaveText("3 production workers");
  await expect(page.getByTestId("pcp-generate-categories")).toHaveText(
    "By pay category: 3 Weekly · 1 BiWeekly · 1 with no pay category (Finalize stays off until they have one)",
  );
  // a change of category parks nobody any more (Bala went to BiWeekly and back in the test above): no New Joiners step
  await expect(page.getByTestId("pcp-generate-moved")).toHaveCount(0);
  const asha = (await payrollRows(page, "weekly")).find((r) => r.employeeCode === "PC-W1")!;
  await page.getByTestId("pcp-generate-confirm").click();

  await expect
    .poll(async () => (await payrollRows(page, "weekly")).map((r) => r.employeeCode).sort())
    .toEqual(["PC-B1", "PC-U1", "PC-W1", "PC-W2"]);
  // Asha's payslip was left alone
  const ashaNow = (await payrollRows(page, "weekly")).find((r) => r.employeeCode === "PC-W1")!;
  expect(ashaNow.id).toBe(asha.id);
  // every row is a Weekly-grid row, stamped with the worker's category (the page that pays it)
  expect(await categoriesOf(page)).toEqual({
    "PC-W1": "weekly",
    "PC-W2": "weekly",
    "PC-B1": "biweekly",
    "PC-U1": "unassigned",
  });
  expect(new Set((await payrollRows(page, "weekly")).map((r) => r.payCycle))).toEqual(new Set(["weekly"]));

  await expect(page.getByTestId("pcp-records")).toContainText("Bala Worker", { timeout: 30_000 });
  for (const name of ["Asha Worker", "Chitra Worker", "Deepa Worker"]) {
    await expect(page.getByTestId("pcp-records")).toContainText(name);
  }
  // the period it was started for is kept in the address
  await expect(page).toHaveURL(new RegExp(`period=${WEEK1_PARAM}`));
  await expect(page.getByTestId("pcp-record-count")).toHaveText("2 Feb - 8 Feb 2026 · 4 records");
  // This Period by pay category; Deepa has none, so the week says so by name
  const status = (
    await api(
      page,
      "GET",
      `/api/payroll/production/period-workflow?cycle=weekly&periodStart=${WEEK1.periodStart}&periodEnd=${WEEK1.periodEnd}`,
    )
  ).body;
  expect(
    Object.fromEntries(
      Object.entries(status.categories as Record<string, { inPayroll: number }>).map(([k, v]) => [k, v.inPayroll]),
    ),
  ).toEqual({ weekly: 2, biweekly: 1, monthly: 0, unassigned: 1 });
  await expect(page.getByTestId("pcp-unassigned-warning")).toContainText("1 worker in This Period has no pay category");
  await expect(page.getByTestId("pcp-unassigned-people")).toContainText("Deepa Worker");

  // nothing is generated per BiWeekly period any more: there are no BiWeekly-cycle rows
  expect(await payrollRows(page, "biweekly")).toEqual([]);
  expect((await payrollRows(page, "biweekly", FORTNIGHT1)).map((r) => r.employeeCode)).toEqual([]);
});

test("the records can be shown for one pay category", async ({ page }) => {
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}&pcat=biweekly`);
  await expect(page.getByTestId("pcp-category-filter")).toHaveValue("biweekly", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-category-shown")).toHaveText("Showing BiWeekly workers only");
  await expect(page.getByTestId("pcp-records")).toContainText("Chitra Worker", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-records")).not.toContainText("Asha Worker");
  await page.getByTestId("pcp-category-filter").selectOption("all");
  await expect(page.getByTestId("pcp-records")).toContainText("Asha Worker");
});

test("the sub-pages of the period count the payslips and the employee who was skipped", async ({ page }) => {
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}&layout=cards`);
  // four payslips of the five production workers; Esha has no rate per shift, so she is the one skipped
  await expect(page.getByTestId("view-this_period-count")).toHaveText("4", { timeout: 30_000 });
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
  // the BiWeekly worker's week is on this page too (generated here, paid with her window on the BiWeekly page)
  await expect(card(page, "Chitra Worker")).toBeVisible();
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
  expect(await payrollRows(page, "weekly")).toHaveLength(4);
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

test("the API generates on the Weekly page only, for production workers only, and has no Confirm step", async ({
  page,
}) => {
  await loginAsHr(page);
  const w1 = (await testEmployees(page)).find((e) => e.employeeCode === "PC-W1")!;
  const b1 = (await testEmployees(page)).find((e) => e.employeeCode === "PC-B1")!;
  const staff = ((await api(page, "GET", "/api/employees")).body as { id: number; employeeCode: string }[]).find(
    (e) => e.employeeCode === "E2E001",
  )!;

  const noCycle = await api(page, "POST", "/api/payroll/production/generate", { ...WEEK1 });
  expect(noCycle.status).toBe(400);

  // BiWeekly and Monthly generate nothing: their payroll is the weekly payroll (2026-12-04)
  for (const [cycle, period] of [
    ["biweekly", FORTNIGHT1],
    ["monthly", MONTH1],
  ] as const) {
    const refused = await api(page, "POST", "/api/payroll/production/generate", { cycle, ...period });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.code).toBe("consolidated");
    expect(refused.body.error).toContain("Payroll is generated on the Weekly page");
  }

  // a BiWeekly worker is on the Weekly roster (here: she already has this week, so she is left alone) ...
  const biweekly = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...WEEK1,
    employeeIds: [b1.id],
  });
  expect([biweekly.body.generated, biweekly.body.alreadyGenerated, biweekly.body.skipped]).toEqual([0, 1, 0]);
  // ... a staff employee never is
  const outsider = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...WEEK1,
    employeeIds: [staff.id],
  });
  expect(outsider.body.generated).toBe(0);
  expect(outsider.body.skippedDetails[0].reason).toContain("Not a production employee in your scope");

  const notEnded = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    employeeIds: [w1.id],
    periodStart: "2099-01-05",
    periodEnd: "2099-01-11",
  });
  expect(notEnded.status).toBe(400);

  // no Confirm step any more: Generate -> Finalize -> Mark as Paid
  for (const step of ["period-confirm", "period-unconfirm"]) {
    const gone = await api(page, "POST", `/api/payroll/production/${step}`, {
      cycle: "weekly",
      ...WEEK1,
      reason: "E2E",
    });
    expect(gone.status, step).toBe(410);
    expect(gone.body.code).toBe("confirm_retired");
  }
  // and a BiWeekly window is never finalized as a per-cycle period (its own page finalizes it)
  const perCycle = await api(page, "POST", "/api/payroll/production/period-finalize", {
    cycle: "biweekly",
    ...FORTNIGHT1,
  });
  expect(perCycle.status, JSON.stringify(perCycle.body)).toBe(409);
});

test("BiWeekly generates nothing: its window lists the BiWeekly workers' weekly rows and waits for its weeks on Weekly", async ({
  page,
}) => {
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/biweekly?window=${param(FORTNIGHT1)}`);
  await expect(page.getByTestId("pcp-cycle-badge")).toHaveText("BiWeekly");
  await expect(page.getByTestId("pcw-select")).toHaveValue(param(FORTNIGHT1), { timeout: 30_000 });
  await expect(page.getByTestId("pcp-generate-open")).toHaveCount(0);

  // its two weeks as the Weekly page has them: the first generated (not finalized), the second not generated
  await expect(page.getByTestId("pcw-week-0")).toContainText(/2 Feb\s*[–-]\s*8 Feb 2026/, { timeout: 30_000 });
  await expect(page.getByTestId("pcw-week-0")).toHaveAttribute("data-state", "generated");
  await expect(page.getByTestId("pcw-week-1")).toHaveAttribute("data-state", "not_generated");
  await expect(page.getByTestId("pcw-week-1")).toContainText("Not generated yet");
  // Finalize waits for both weeks to be finalized on the Weekly page
  const next = page.getByTestId("pcw-next-action");
  await expect(next).toHaveAttribute("data-action", "finalize");
  await expect(next).toBeDisabled();
  await expect(page.getByTestId("pcw-workflow-blocked")).toContainText("Finalize every week");

  // the window's workers: the rows stamped BiWeekly only
  const list = page.getByTestId("pcw-list");
  await expect(list).toContainText("Chitra Worker", { timeout: 30_000 });
  for (const other of ["Asha Worker", "Deepa Worker"]) await expect(list).not.toContainText(other);
  expect((await windowWorkers(page, "biweekly", FORTNIGHT1)).map((w) => w.code)).toEqual(["PC-B1"]);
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
  // every production worker's week is listed (any pay category)
  await expect(page.getByTestId("pcp-dept-summary")).toContainText("4 employees");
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

  // the same report answers for this week with the payslips the Weekly page pays: the Weekly-stamped ones (2026-12-04)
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

test("Excess is the week's Excess & Detection for its workers, and Payslip shows the week's slips", async ({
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

  // an amount can be added for every worker with a payslip of this week, whatever their pay category (they are all
  // generated here); a worker who cannot be paid is listed with the reason
  const people = Object.fromEntries((await testEmployees(page)).map((e) => [e.employeeCode, e.id]));
  await page.getByTestId("excess-add-open").click();
  const dialog = page.getByTestId("excess-add-dialog");
  await dialog.getByTestId("excess-picker-search").fill("PC-");
  for (const code of ["PC-W1", "PC-W2", "PC-B1", "PC-U1"])
    await expect(dialog.getByTestId(`excess-option-${people[code]}`)).toBeEnabled();
  await expect(dialog.getByTestId(`excess-option-${people["PC-N1"]}`)).toBeDisabled();
  await expect(dialog.getByTestId(`excess-option-${people["PC-N1"]}`)).toContainText(
    "No salary per shift on the profile",
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Payslip: the slips of the week the page shows, every pay category
  await pageTab(page, "Payslip").click();
  const slips = page.getByTestId("pcp-payslip-tab");
  await expect(page.getByTestId("ps-heading")).toContainText("4 payslips", { timeout: 30_000 });
  for (const name of ["Asha Worker", "Bala Worker", "Chitra Worker", "Deepa Worker"]) {
    await expect(slips).toContainText(name);
  }
  await expect(slips).not.toContainText("Esha Worker");

  // BiWeekly has no Excess or Payslip tab of its own: its workers' weeks are worked out (and their slips made) on Weekly
  await page.goto("/hr/production-payroll/biweekly");
  await expect(page.getByTestId("production-payroll-biweekly")).toBeVisible();
  await expect(page.getByRole("tab", { name: /^This Window\b/ })).toBeVisible({ timeout: 30_000 });
  await expect(pageTab(page, "Payslip")).toHaveCount(0);
  await expect(pageTab(page, "Excess")).toHaveCount(0);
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

test("a window cycle with no first week asks for it instead of guessing", async ({ page }) => {
  await loginAsHr(page);
  await setCycles(page, null);
  await page.goto("/hr/production-payroll/monthly");
  await expect(page.getByTestId("pcp-setup-needed")).toContainText("Set the first week of Monthly", {
    timeout: 30_000,
  });
  await expect(
    page.getByTestId("pcp-setup-needed").getByRole("link", { name: /open monthly settings/i }),
  ).toBeVisible();
  await setCycles(page, "2026-02-02");
  await page.reload();
  await expect(page.getByTestId("pcw-picker")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("pcp-setup-needed")).toHaveCount(0);
});

test("Settings -> Production Payroll sets the Monthly first week, refuses a day that does not start a week, and the Monthly page counts its windows from it", async ({
  page,
}) => {
  await loginAsHr(page);
  await setCycles(page, null);
  try {
    await page.goto("/hr/settings?tab=production_payroll#monthly-first-period");
    const date = page.locator("#monthly-first-week-input");
    await expect(date).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("monthly-first-start")).toContainText("Not set");

    // a Wednesday is not the first day of a (Monday) Weekly week: the server's check says so and nothing can be saved
    const save = page.getByRole("button", { name: "Save Monthly first week" });
    await date.fill("2026-02-04");
    await expect(page.getByTestId("monthly-first-week-problem")).toContainText(
      "is not the first day of a weekly period",
      { timeout: 15_000 },
    );
    await expect(save).toBeDisabled();

    // the Monday that starts the first Weekly week of February: the windows are counted from it
    await date.fill("2026-02-02");
    await expect(page.getByTestId("monthly-first-week-problem")).toHaveCount(0, { timeout: 15_000 });
    await expect(save).toBeEnabled();
    await save.click();
    await page.getByTestId("confirm-settings-save").click();
    await expect(page.getByText("Monthly first week saved").first()).toBeVisible();
    const saved = (await api(page, "GET", "/api/payroll-settings")).body.prodCycles.monthly;
    expect(saved.firstWeek).toBe("2026-02-02");

    // the Monthly page opens up: its window holding February is 4 Weekly weeks from 2 Feb
    await page.goto(`/hr/production-payroll/monthly?window=${param(MONTH1)}`);
    await expect(page.getByTestId("pcw-select")).toHaveValue(param(MONTH1), { timeout: 30_000 });
    await expect(page.getByTestId("pcp-setup-needed")).toHaveCount(0);
    await expect(page.getByTestId("pcw-week-0")).toContainText(/2 Feb\s*[–-]\s*8 Feb 2026/, { timeout: 30_000 });
    await expect(page.getByTestId("pcw-week-3")).toContainText(/23 Feb\s*[–-]\s*1 Mar 2026/);
    await expect(page.getByTestId("pcw-week-4")).toHaveCount(0);
  } finally {
    await setCycles(page, "2026-02-02"); // no saved first week again: derived from the old first period start (2 Feb)
  }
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
    // (11 Feb, not 4 Feb: the Monday week 2-8 Feb already has payroll, and a period generated under an earlier rule stays
    // listed and is the one a day it holds opens)
    await page.goto("/hr/production-payroll/weekly");
    await openPeriodHolding(page, "2026-02-11", /11 Feb - 17 Feb 2026/);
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

// ── Finalize and pay (2026-12-04): the week on Weekly, then the BiWeekly / Monthly window on its own page ──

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

/** Generates one worker's Weekly week (the only page that generates since 2026-12-04). */
async function generateWeek(page: Page, period: Period, code: string) {
  const res = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...period,
    employeeIds: [await idOf(page, code)],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { generated: number; skippedDetails: { reason: string }[] };
}

test("a week cannot be finalized while a worker in it has no pay category; once assigned and generated again, the row takes the category", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}`);
  // Deepa has no category: nobody would pay her, so Finalize stays off and the page says why, by name
  await expect(page.getByTestId("pcp-unassigned-people")).toContainText("Deepa Worker", { timeout: 30_000 });
  const next = page.getByTestId("pcp-next-action");
  await expect(next).toHaveAttribute("data-action", "finalize");
  await expect(next).toBeDisabled();
  await expect(page.getByTestId("pcp-workflow-blocked")).toContainText("have no pay category");
  const refused = await api(page, "POST", "/api/payroll/production/period-finalize", { cycle: "weekly", ...WEEK1 });
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain("have no pay category");

  // she gets a category: her row keeps the one it was generated with until the week is generated again
  await assignTo(page, "PC-U1", "weekly");
  await page.reload();
  await expect(page.getByTestId("pcp-stamp-changes")).toContainText("Deepa Worker", { timeout: 30_000 });
  // (the server's label of the old stamp is "No pay category", the same words as the chips)
  await expect(page.getByTestId("pcp-stamp-changes")).toContainText("row marked No pay category, now Weekly");
  await expect(page.getByTestId("pcp-stamp-changes")).toContainText("Press Generate Payroll again");
  expect((await weeklyRow(page, WEEK1, "PC-U1")).payCategory).toBe("unassigned");

  // Generate again: the draft row is stamped Weekly, and nothing keeps the week from being finalized
  await pageTab(page, "Employees").click();
  await page.getByTestId("pcp-regenerate-PC-U1").click({ timeout: 30_000 });
  await page.getByTestId("pcp-regenerate-confirm").click();
  await expect.poll(async () => (await weeklyRow(page, WEEK1, "PC-U1")).payCategory).toBe("weekly");
  await pageTab(page, "Payroll").click();
  await expect(page.getByTestId("pcp-next-action")).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByTestId("pcp-unassigned-warning")).toHaveCount(0);
  await expect(page.getByTestId("pcp-stamp-changes")).toHaveCount(0);
});

test("Weekly Finalize locks the week for every category, and its Mark as Paid pays only the Weekly workers", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/weekly?period=${WEEK1_PARAM}`);
  const workflow = page.getByTestId("pcp-workflow");
  const next = page.getByTestId("pcp-next-action");

  // Finalize (Payroll Done): no Confirm step before it
  await expect(next).toHaveAttribute("data-action", "finalize", { timeout: 30_000 });
  await next.click();
  await expect(page.getByTestId("pcp-finalize-dialog")).toBeVisible();
  await page.getByTestId("pcp-finalize-yes").click();
  await expect(workflow).toHaveAttribute("data-state", "finalized", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-period-locked")).toBeVisible();
  // locked for every category: nothing in the week can be generated again
  const again = await api(page, "POST", "/api/payroll/production/generate", { cycle: "weekly", ...WEEK1 });
  expect(again.status).toBe(409);

  // Mark as Paid: Asha, Bala (Cleared) and Deepa; Chitra is paid with her window on the BiWeekly page
  await expect(next).toHaveAttribute("data-action", "markPaid");
  await next.click();
  await expect(page.getByTestId("pcp-paid-count")).toHaveText(
    "3 Weekly workers will be marked Paid, in one new payment batch.",
  );
  await expect(page.getByTestId("pcp-paid-other-pages")).toHaveText(
    "Not paid here: 1 BiWeekly worker (paid with their window on the BiWeekly page).",
  );
  await page.getByTestId("pcp-paid-yes").click();
  await expect(workflow).toHaveAttribute("data-state", "paid", { timeout: 30_000 });
  await expect(page.getByTestId("pcp-workflow-paid")).toBeVisible();

  const paid = Object.fromEntries(
    (await payrollRows(page, "weekly", WEEK1)).map((r) => [r.employeeCode, r.paymentStatus]),
  );
  expect(paid).toEqual({ "PC-W1": "paid", "PC-W2": "paid", "PC-U1": "paid", "PC-B1": "not_paid" });
  // paid: locked for good
  const unlock = await api(page, "POST", "/api/payroll/production/period-unlock", {
    cycle: "weekly",
    ...WEEK1,
    reason: "E2E: try to open it again",
  });
  expect(unlock.status).toBe(409);
  expect(unlock.body.error).toContain("locked for good");
});

test("BiWeekly finalizes and pays a window once both its weeks are finalized on Weekly, and pays only its BiWeekly workers", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginAsHr(page);
  await page.goto(`/hr/production-payroll/biweekly?window=${param(FORTNIGHT1)}`);
  await expect(page.getByTestId("pcw-week-0")).toHaveAttribute("data-state", "paid", { timeout: 30_000 });
  await expect(page.getByTestId("pcw-week-1")).toHaveAttribute("data-state", "not_generated");
  const next = page.getByTestId("pcw-next-action");
  await expect(next).toHaveAttribute("data-action", "finalize");
  await expect(next).toBeDisabled();
  await expect(page.getByTestId("pcw-workflow-blocked")).toContainText(/9 Feb\s*[–-]\s*15 Feb 2026/);
  // the API refuses it too, naming the week still open on the Weekly page
  const early = await api(page, "POST", "/api/payroll/production/consolidated/finalize", {
    cycle: "biweekly",
    ...FORTNIGHT1,
  });
  expect(early.status).toBe(409);
  expect((early.body.missingWeeks as Period[]).map((w) => w.periodStart)).toEqual([WEEK2.periodStart]);

  // the second week on the Weekly page: generated for every production worker, finalized, its Weekly workers paid
  const ids = await Promise.all(["PC-W1", "PC-W2", "PC-B1", "PC-U1", "PC-N1"].map((code) => idOf(page, code)));
  const generated = await api(page, "POST", "/api/payroll/production/generate", {
    cycle: "weekly",
    ...WEEK2,
    employeeIds: ids,
  });
  expect(generated.status, JSON.stringify(generated.body)).toBe(201);
  expect([generated.body.generated, generated.body.skipped]).toEqual([4, 1]);
  const done = await api(page, "POST", "/api/payroll/production/period-finalize", { cycle: "weekly", ...WEEK2 });
  expect(done.status, JSON.stringify(done.body)).toBe(201);
  const weekPaid = await api(page, "POST", "/api/payroll/production/period-paid", {
    cycle: "weekly",
    ...WEEK2,
    paidOn: "2026-02-16",
  });
  expect(weekPaid.status, JSON.stringify(weekPaid.body)).toBe(200);
  expect(weekPaid.body.workersPaid).toBe(3);
  expect((await weeklyRow(page, WEEK2, "PC-B1")).paymentStatus).toBe("not_paid");

  // the window: both weeks finalized, Chitra's two weeks added up; Finalize, then Mark as Paid
  await page.reload();
  await expect(page.getByTestId("pcw-week-1")).toHaveAttribute("data-state", "paid", { timeout: 30_000 });
  await expect(page.getByTestId("pcw-list")).toContainText("Chitra Worker", { timeout: 30_000 });
  await expect(page.getByTestId("pcw-list")).not.toContainText("Asha Worker");
  await expect(next).toHaveAttribute("data-action", "finalize");
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByTestId("pcw-finalize-summary")).toContainText("1 worker in the payroll (2 weekly rows)");
  await page.getByTestId("pcw-finalize-yes").click();
  await expect(page.getByTestId("pcw-workflow")).toHaveAttribute("data-state", "finalized", { timeout: 30_000 });
  await expect(next).toHaveAttribute("data-action", "markPaid");
  await next.click();
  await expect(page.getByTestId("pcw-paid-count")).toContainText("1 worker will be marked Paid");
  await page.getByTestId("pcw-paid-yes").click();
  await expect(page.getByTestId("pcw-workflow")).toHaveAttribute("data-state", "paid", { timeout: 30_000 });
  await expect(page.getByTestId("pcw-workflow-paid")).toBeVisible();

  // Chitra's weekly rows are paid by the window, never by the Weekly page; nobody else's row is touched by it
  for (const week of [WEEK1, WEEK2]) expect((await weeklyRow(page, week, "PC-B1")).paymentStatus).toBe("paid");
  // paid: locked for good
  const unlock = await api(page, "POST", "/api/payroll/production/consolidated/unlock", {
    cycle: "biweekly",
    ...FORTNIGHT1,
    reason: "E2E: try to open it again",
  });
  expect(unlock.status).toBe(409);
  expect(unlock.body.error).toContain("locked for good");
});

// ── Moving between categories never pays a working day twice (owner 2026-11-06; 2026-12-04: a move changes the
// category the next generated weeks are stamped with; a finalized week keeps its stamp) ──

test("Weekly -> Monthly: the move warns with the real dates; the finalized week keeps its Weekly stamp and the next week is stamped Monthly", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await makeWorker(page, "PC-WM", "Ganga", 500);
  await assignTo(page, "PC-WM", "weekly");
  expect((await generateWeek(page, WEEK3, "PC-WM")).generated).toBe(1);
  // finalized (Payroll Done): a FINAL week is paid for good and keeps its stamp; the next week to generate is 23 Feb
  const weekDone = await api(page, "POST", "/api/payroll/production/period-finalize", { cycle: "weekly", ...WEEK3 });
  expect(weekDone.status, JSON.stringify(weekDone.body)).toBe(201);
  const nextWeek = await api(page, "GET", "/api/payroll/production/next-period?cycle=weekly");
  expect([nextWeek.body.periodStart, nextWeek.body.periodEnd]).toEqual([WEEK4.periodStart, WEEK4.periodEnd]);

  // somebody never paid is not warned
  const fresh = await api(
    page,
    "GET",
    `/api/employees/production/cycle-change-preview?ids=${await idOf(page, "PC-N1")}&cycle=monthly`,
  );
  expect(fresh.body.employees[0].warn).toBe(false);

  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await peTab(page, "Weekly").click();
  await page.getByTestId("pe-search").fill("PC-WM");
  await page.getByTestId("pe-select-PC-WM").check();
  await page.getByTestId("pe-bulk-monthly").click();
  await expect(page.getByRole("alertdialog")).toContainText("Move 1 employee from Weekly to Monthly?");
  // the owner's warning (2026-11-16): up to which day and how many periods; and which week is stamped Monthly next
  const warned = page.getByTestId("pe-preview-warning-PC-WM");
  await expect(warned).toContainText("has already received salary under Weekly up to 22 Feb 2026: 1 pay period", {
    timeout: 15_000,
  });
  await expect(warned).toContainText("the salary already paid for that time will not be paid again");
  await expect(warned).toContainText(
    "Next week to generate: 23 Feb – 1 Mar 2026, paying 7 days (23 Feb – 1 Mar 2026); it is stamped Monthly and paid " +
      "on the Monthly page.",
  );
  // the move needs a reason
  await expect(page.getByTestId("pe-confirm")).toBeDisabled();
  await page.getByTestId("pe-reason").fill("Moved to the monthly line");
  await page.getByTestId("pe-confirm").click();
  await expect.poll(() => cycleOf(page, "PC-WM")).toBe("monthly");

  // the Weekly page still generates her: the next week is stamped Monthly
  await page.goto(`/hr/production-payroll/weekly?tab=employees&period=${param(WEEK4)}`);
  await expect(page.getByTestId("pcp-roster-category-PC-WM")).toHaveAttribute("data-category", "monthly", {
    timeout: 30_000,
  });
  await page.getByTestId("pcp-generate-PC-WM").click();
  await expect(page.getByTestId("pcp-roster-state-PC-WM")).toHaveText(/generated - pending/i, { timeout: 30_000 });
  const week4 = await weeklyRow(page, WEEK4, "PC-WM");
  expect([week4.payCycle, week4.payCategory]).toEqual(["weekly", "monthly"]);
  // the week finalized before the move is untouched and stays Weekly (the Weekly page paid it)
  expect((await weeklyRow(page, WEEK3, "PC-WM")).payCategory).toBe("weekly");

  // the Monthly window adds up her Monthly week only: the Weekly one is listed as paid on another page
  const ganga = (await windowWorkers(page, "monthly", MONTH1)).find((w) => w.code === "PC-WM")!;
  expect(ganga, "Ganga is a worker of the first Monthly window").toBeTruthy();
  const byWeek = Object.fromEntries(ganga.weeks.map((w) => [w.periodStart, w]));
  expect(byWeek[WEEK3.periodStart]).toMatchObject({ status: "other_category", otherCategory: "weekly" });
  expect(byWeek[WEEK4.periodStart].status).toBe("in_payroll");
  expect(ganga.totals.weeks).toBe(1);
  await page.goto(`/hr/production-payroll/monthly?window=${param(MONTH1)}`);
  await expect(page.getByTestId("pcw-list")).toContainText("Ganga Worker", { timeout: 30_000 });
  await expect(page.getByTestId("pcw-list")).toContainText("A week paid on another page");
});

test("Monthly -> Weekly: the move names the draft week, and that draft generated again is stamped Weekly", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await makeWorker(page, "PC-MW", "Indra", 500);
  await assignTo(page, "PC-MW", "monthly");
  // her week is generated on the Weekly page, stamped Monthly (a draft: not finalized)
  expect((await generateWeek(page, WEEK4, "PC-MW")).generated).toBe(1);
  expect((await weeklyRow(page, WEEK4, "PC-MW")).payCategory).toBe("monthly");
  expect((await windowWorkers(page, "monthly", MONTH1)).map((w) => w.code)).toContain("PC-MW");

  await loginAsHr(page);
  await page.goto("/hr/employees/productionEmployee");
  await peTab(page, "Monthly").click();
  await page.getByTestId("pe-search").fill("PC-MW");
  await page.getByTestId("pe-row-assign-PC-MW").click();
  await page.getByTestId("pe-row-assign-PC-MW-weekly").click();
  await expect(page.getByRole("alertdialog")).toContainText("Move 1 employee from Monthly to Weekly?");
  const warning = page.getByTestId("pe-preview-warning-PC-MW");
  await expect(warning).toContainText("Indra Worker has 1 draft payslip under Monthly", { timeout: 15_000 });
  await expect(warning).toContainText(
    "A draft week is stamped Weekly when it is generated again; until then the Monthly page would pay it. A finalized " +
      "week keeps its category.",
  );
  await page.getByTestId("pe-reason").fill("Moved to the weekly line");
  await page.getByTestId("pe-confirm").click();
  await expect.poll(() => cycleOf(page, "PC-MW")).toBe("weekly");

  // the Weekly page names the row whose stamp is out of date, until the week is generated again
  await page.goto(`/hr/production-payroll/weekly?period=${param(WEEK4)}`);
  const changes = page.getByTestId("pcp-stamp-changes");
  await expect(changes).toContainText("Indra Worker", { timeout: 30_000 });
  await expect(changes).toContainText("row marked Monthly, now Weekly");
  await expect(changes).not.toContainText("Ganga Worker");
  await pageTab(page, "Employees").click();
  await page.getByTestId("pcp-regenerate-PC-MW").click({ timeout: 30_000 });
  await page.getByTestId("pcp-regenerate-confirm").click();
  await expect.poll(async () => (await weeklyRow(page, WEEK4, "PC-MW")).payCategory).toBe("weekly");
  // the same days, paid once: one row of the week, now paid by the Weekly page and no longer by the Monthly window
  const rows = (await payrollRows(page, "weekly", WEEK4)).filter((r) => r.employeeCode === "PC-MW");
  expect(rows).toHaveLength(1);
  expect((await windowWorkers(page, "monthly", MONTH1)).map((w) => w.code)).not.toContain("PC-MW");
  await pageTab(page, "Payroll").click();
  await expect(page.getByTestId("pcp-stamp-changes")).toHaveCount(0, { timeout: 30_000 });
});
