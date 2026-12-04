import ExcelJS from "exceljs";
import { expect, test, type Download, type Page } from "@playwright/test";
import { HR_PASSWORD, HR_USERNAME, loginAsHr } from "./helpers";

// The Staff Payroll month workflow (owner 2026-11-10; This Month's stepper 2026-12-03), end to end on January 2026 (no
// other spec uses that month: a finalized month is locked for good):
//   Hold on the details page (until Unhold: the Hold page lists it) -> the bank file leaves the held salary (and the
//   parked new joiner) out -> Confirm (every record Cleared, the month frozen) -> Finalize (the owner's question, Yes) ->
//   the month is locked (generate / adjust / hold refused) -> Mark as Paid -> the employee's own app says Paid (Cleared
//   alone said "Not paid yet") and they got a "Salary Paid" notification. (Release & pay is gone: a held salary of a
//   finalized month is paid through Missed Payroll.)
// Three throwaway staff employees are made here and removed again (their payrolls go with them).

const FAKE_META = "http://127.0.0.1:8190";
const JAN = "/hr/payroll?month=1&year=2026";
const PERIOD = { month: 1, year: 2026 };
const MAIN_PASSWORD = "main-pass-2026";

type Reply = { status: number; body: any };

async function api(page: Page, method: string, url: string, data?: unknown, token?: string): Promise<Reply> {
  const bearer = token ?? (await page.evaluate(() => localStorage.getItem("uk_textile_token")));
  const res = await page.request.fetch(url, { method, headers: { Authorization: `Bearer ${bearer}` }, data });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text };
  }
  return { status: res.status(), body };
}

/** The employee codes in a downloaded bank file (column C, from row 3). */
async function bankFileCodes(download: Download): Promise<string[]> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile((await download.path())!);
  const sheet = book.worksheets[0];
  const codes: string[] = [];
  sheet.eachRow((row, n) => {
    if (n >= 3) codes.push(String(row.getCell(3).value ?? ""));
  });
  return codes;
}

/** Which of this spec's employees (and the seeded Asha / Ravi) a downloaded Salary Statement workbook lists. */
async function statementCodes(download: Download): Promise<string[]> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile((await download.path())!);
  const found = new Set<string>();
  const sheet = book.worksheets[0];
  sheet.eachRow((row) =>
    row.eachCell((cell) => {
      const value = String(cell.value ?? "");
      if (/^E2E(WF)?\d+$/.test(value)) found.add(value);
    }),
  );
  return [...found].sort();
}

/** An employee login for the throwaway employee (activated through the fake WhatsApp one-time code). */
async function employeeToken(page: Page, code: string): Promise<string> {
  await page.request.post(`${FAKE_META}/reset`);
  const ask = await page.request.post("/api/auth/otp/request", { data: { employeeCode: code, purpose: "activate" } });
  expect(ask.status(), await ask.text()).toBe(200);
  const sent = await (await page.request.get(`${FAKE_META}/messages`)).json();
  const otp = sent[sent.length - 1].message.match(/\b(\d{6})\b/)![1];
  const activate = await page.request.post("/api/auth/otp/activate", {
    data: { employeeCode: code, otp, password: MAIN_PASSWORD },
  });
  expect(activate.status(), await activate.text()).toBe(200);
  const login = await page.request.post("/api/auth/employee-login", {
    data: { identifier: code, password: MAIN_PASSWORD },
  });
  expect(login.status()).toBe(200);
  return (await login.json()).token as string;
}

async function januaryPayLabel(page: Page, token: string): Promise<string> {
  const insights = await api(page, "GET", "/api/my/salary-insights?year=2026", undefined, token);
  expect(insights.status).toBe(200);
  const period = insights.body.periods.find((p: any) => p.payroll && p.month === 1);
  return period.payroll.statusLabel as string;
}

test("Hold, bank file, Confirm, Finalize, the lock, Mark as Paid and the employee's Paid", async ({ page }) => {
  test.setTimeout(180_000);
  await loginAsHr(page);
  const admin = (
    await (
      await page.request.post("/api/auth/hr-login", { data: { username: HR_USERNAME, password: HR_PASSWORD } })
    ).json()
  ).token as string;
  const branches = (await api(page, "GET", "/api/branches", undefined, admin)).body as { id: number }[];
  const made: number[] = [];
  const employee = async (code: string, first: string, joinDate: string, phone: string) => {
    const created = await api(
      page,
      "POST",
      "/api/employees",
      {
        employeeCode: code,
        firstName: first,
        lastName: "Workflow",
        phone,
        employmentType: "staff",
        branchId: branches[0].id,
        salaryType: "monthly",
        salaryAmount: 20000,
        joinDate,
        bankAccount: `ACC${code}`,
        bankIfsc: "HDFC0000001",
        bankName: "HDFC",
      },
      admin,
    );
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    made.push(created.body.id);
    return created.body.id as number;
  };

  try {
    await employee("E2EWF1", "Hari", "2025-01-01", "9000000071"); // held (until Unhold)
    await employee("E2EWF2", "Nila", "2026-01-15", "9000000072"); // joined in January: parked
    await employee("E2EWF3", "Mani", "2025-01-01", "9000000073"); // in the payroll: paid with the month
    expect((await api(page, "POST", "/api/payroll/generate", PERIOD, admin)).status).toBe(201);
    const skippedLists = (await api(page, "GET", "/api/payroll/month-skipped?month=1&year=2026", undefined, admin))
      .body;
    expect(skippedLists.newJoiners.map((r: any) => r.employeeCode)).toEqual(["E2EWF2"]);
    const listed = (await api(page, "GET", "/api/payroll?month=1&year=2026", undefined, admin)).body as any[];
    const hari = listed.find((r) => r.employeeCode === "E2EWF1");
    const mani = listed.find((r) => r.employeeCode === "E2EWF3");
    expect(listed.some((r) => r.employeeCode === "E2EWF2")).toBe(false);

    // ── Hold on the details page ─────────────────────────────────────────────────────────────────────────────────────
    await page.goto(`/hr/payroll/details/${hari.id}`);
    const hold = page.getByTestId("pd-hold");
    await expect(hold).toHaveText("Hold", { timeout: 30_000 });
    await expect(hold).toBeEnabled();
    await hold.click();
    await expect(page.getByTestId("pd-hold")).toHaveText("Unhold");
    await expect(page.getByTestId("pd-on-hold")).toHaveText("On hold");

    // ── the bank file leaves the held salary and the parked new joiner out ──────────────────────────────────────────
    await page.goto(JAN);
    await expect(page.getByTestId("staff-record-count")).toContainText("January 2026", { timeout: 30_000 });
    await expect(page.getByTestId("month-workflow")).toHaveAttribute("data-state", "open");
    await expect(page.getByTestId("month-next-action")).toHaveAttribute("data-action", "confirm");
    const [bank] = await Promise.all([page.waitForEvent("download"), page.getByTestId("staff-export-bank").click()]);
    const codes = await bankFileCodes(bank);
    expect(codes).toContain("E2EWF3");
    expect(codes).toContain("E2E001");
    expect(codes).not.toContain("E2EWF1");
    expect(codes).not.toContain("E2EWF2");

    // ── Hold and New Joiners: each its own sub-tab, each listing its people ────────────────────────────────────────
    await page.getByTestId("view-hold").click();
    await expect(page).toHaveURL(/view=hold/);
    await expect(page.getByTestId(`staff-hold-row-${hari.employeeId}`)).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("view-new_joiners").click();
    await expect(page).toHaveURL(/view=new_joiners/);
    await expect(page.getByTestId("staff-nj")).toContainText("E2EWF2", { timeout: 30_000 });

    // ... and This Month's statement is the regular payroll only: never the held salary, never the new joiner
    await page.goto(JAN);
    await page.getByTestId("staff-export").click();
    const [mainStatement] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("staff-export-statement-xlsx").click(),
    ]);
    const mainCodes = await statementCodes(mainStatement);
    expect(mainCodes).toEqual(expect.arrayContaining(["E2E001", "E2E002", "E2EWF3"]));
    expect(mainCodes).not.toContain("E2EWF1");
    expect(mainCodes).not.toContain("E2EWF2");

    // ── Cleared alone is NOT paid on the employee's side ────────────────────────────────────────────────────────────
    expect((await api(page, "PATCH", `/api/payroll/${mani.id}`, { status: "paid" }, admin)).status).toBe(200);
    const maniToken = await employeeToken(page, "E2EWF3");
    expect(await januaryPayLabel(page, maniToken)).toBe("Not paid yet");

    // ── Confirm: every record Cleared, the month frozen (Generate and Hold off) ──────────────────────────────────────
    await page.goto(JAN);
    await page.getByTestId("month-next-action").click();
    await expect(page.getByTestId("month-confirm-points")).toContainText("marked Cleared");
    await page.getByTestId("month-confirm-yes").click();
    await expect(page.getByTestId("month-workflow")).toHaveAttribute("data-state", "confirmed", { timeout: 15_000 });
    await expect(page.getByTestId("staff-generate-open")).toBeDisabled();
    await expect(page.locator('[data-testid^="payroll-record-hold-"]')).toHaveCount(0);

    // ── Finalize: the owner's question, Yes -> waiting for payment, Generate stays off ──────────────────────────────
    await expect(page.getByTestId("month-next-action")).toHaveAttribute("data-action", "finalize");
    await page.getByTestId("month-next-action").click();
    await expect(page.getByTestId("month-finalize-question")).toHaveText(
      "Are you sure you want to finalize this month's payroll? Once confirmed, payroll generation and recomputation will be permanently locked for this month.",
    );
    await expect(page.getByTestId("month-finalize-warnings")).toContainText("1 salary is on hold");
    await page.getByTestId("month-finalize-yes").click();
    await expect(page.getByTestId("month-workflow")).toHaveAttribute("data-state", "finalized", { timeout: 15_000 });
    await expect(page.getByTestId("month-step-paid")).toContainText("Waiting for payment");
    await expect(page.getByTestId("staff-generate-open")).toBeDisabled();
    await expect(page.getByTestId("staff-month-locked")).toBeVisible();

    // ── the lock, server side ───────────────────────────────────────────────────────────────────────────────────────
    const generated = await api(page, "POST", "/api/payroll/generate", PERIOD, admin);
    expect(generated.status).toBe(409);
    expect(generated.body.error).toContain("locked");
    expect((await api(page, "PATCH", `/api/payroll/${mani.id}`, { deductions: 500 }, admin)).status).toBe(409);
    // ... and no Excess / Detection can be added to the finalized month (a bonus is one since 2026-11-20)
    const excess = await api(
      page,
      "POST",
      "/api/payroll-excess/entries",
      { ...PERIOD, kind: "excess", amount: 500, remark: "After Payroll Done", employeeIds: [mani.employeeId] },
      admin,
    );
    expect(excess.status).toBe(409);
    expect(excess.body.error).toContain("locked");
    await page.goto(`${JAN}&tab=salary`);
    await expect(page.getByTestId("excess-locked-note")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("excess-add-open")).toBeDisabled();
    await page.goto(JAN);
    expect((await api(page, "POST", `/api/payroll/${mani.id}/hold`, { hold: true }, admin)).status).toBe(409);

    // ── Mark as Paid -> Paid, and the employee sees Paid + got the notification ─────────────────────────────────────
    await expect(page.getByTestId("month-next-action")).toHaveAttribute("data-action", "markPaid");
    await page.getByTestId("month-next-action").click();
    await expect(page.getByTestId("month-paid-question")).toContainText("marked Paid with today's date");
    await page.getByTestId("month-paid-yes").click();
    await expect(page.getByTestId("month-workflow")).toHaveAttribute("data-state", "paid", { timeout: 15_000 });
    await expect(page.getByTestId("month-step-paid")).toHaveAttribute("data-state", "done");
    await expect(page.getByTestId("month-step-paid")).toContainText("the same day as finalizing");
    await expect(page.getByTestId("month-next-action")).toHaveCount(0);

    expect(await januaryPayLabel(page, maniToken)).toBe("Paid");
    await expect
      .poll(async () => {
        const notes = await api(page, "GET", "/api/notifications", undefined, maniToken);
        const rows = Array.isArray(notes.body) ? notes.body : (notes.body?.results ?? []);
        return rows.filter((n: any) => n.title === "Salary Paid").map((n: any) => n.message);
      })
      .toEqual(["Your salary for January 2026 has been paid."]);
  } finally {
    for (const id of made) await api(page, "DELETE", `/api/employees/${id}`, undefined, admin);
  }
});
