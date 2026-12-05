import { describe, expect, it } from "vitest";
import type { EmergencyLoan, EmergencyLoanEvent } from "@/lib/api-client/custom-hooks/emergency-loans";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  DEFAULT_RULES,
  bankFileName,
  bankLines,
  bankRows,
  bankTotal,
  buildReport,
  bulkForwardText,
  canForward,
  canRecordPayment,
  canReopen,
  deductionHeading,
  defaultStart,
  describeSchedule,
  emiFor,
  emptyLoanForm,
  errorFieldOf,
  figuresOf,
  formPreview,
  historyLine,
  inPeriod,
  loanPayload,
  loanProblems,
  missingBank,
  monthEmis,
  pageStateOf,
  pageView,
  parseSort,
  paymentPayload,
  paymentProblems,
  refusalOf,
  rejectionProblem,
  reportSummary,
  rulesSummary,
  scheduleAmounts,
  schedulePreview,
  startChoices,
  startProblem,
  statusCounts,
  yearOptions,
  type LoanForm,
} from "./logic";

// The Emergency Term Loan page's rules (owner 2026-12-05), apart from the screens: the EMI and schedule twins of the
// server's service.emi_for / schedule_amounts, the New loan form's checks, the month / status / search of the list, the
// report and the bank file.

const NOW = new Date("2026-12-05T06:00:00Z"); // 11:30 in India, 5 Dec 2026

const loan = (over: Partial<EmergencyLoan>): EmergencyLoan => ({
  id: 1,
  loanNumber: "ETL/2026/0001",
  employeeId: 7,
  employeeCode: "S007",
  employeeName: "Asha Kumar",
  employeeDepartment: "Accounts",
  employeeDesignation: "Executive",
  employeeBranchId: 1,
  employeeBranch: "Tiruppur",
  employeeType: "staff",
  employeeStatus: "active",
  monthlySalary: 30000,
  amount: 10000,
  tenureMonths: 3,
  emiAmount: 3334,
  issuedOn: "2026-12-02",
  repaymentStartMonth: 1,
  repaymentStartYear: 2027,
  firstEmi: "2027-01",
  lastEmi: "2027-03",
  purpose: "Hospital bill",
  notes: "",
  status: "pending",
  statusLabel: "Pending approval",
  totalRepaid: 0,
  outstanding: 10000,
  scheduledEmis: 0,
  repaidEmis: 0,
  remainingEmis: 3,
  nextDue: null,
  monthDeduction: { month: 12, year: 2026, status: "none", amount: 0 },
  scheduleMonths: [],
  forwarding: { md: null, auditor: null, accounts: null },
  createdBy: "HR One",
  createdAt: "2026-12-02T05:00:00Z",
  approvedBy: "",
  approvedAt: null,
  decidedAt: null,
  decisionRemark: "",
  closedAt: null,
  bankAccount: "1234567890",
  bankIfsc: "SBIN0000001",
  bankName: "SBI",
  ...over,
});

describe("the EMI and its schedule (twins of service.emi_for / schedule_amounts)", () => {
  it("rounds the EMI up to the rupee and lets the last one take what is left", () => {
    expect(emiFor(10000, 3)).toBe(3334);
    expect(scheduleAmounts(10000, 3, 3334)).toEqual([3334, 3334, 3332]);
    expect(emiFor(12000, 12)).toBe(1000);
    expect(scheduleAmounts(12000, 12, 1000)).toHaveLength(12);
  });

  it("rounds to the paisa, half up, in paise mode", () => {
    expect(emiFor(10000, 3, "paise")).toBe(3333.33);
    expect(scheduleAmounts(10000, 3, 3333.33)).toEqual([3333.33, 3333.33, 3333.34]);
    expect(emiFor(100.05, 2, "paise")).toBe(50.03);
  });

  it("schedules fewer EMIs when whole-rupee EMIs repay it sooner, and never loses a paisa", () => {
    // 10 over 6 months: EMI 2 -> 2, 2, 2, 2, 2 (the 6th is not needed)
    expect(scheduleAmounts(10, 6, emiFor(10, 6))).toEqual([2, 2, 2, 2, 2]);
    const p = schedulePreview({ amount: 1000.5, months: 4, start: { month: 12, year: 2026 } })!;
    expect(p.total).toBe(1000.5);
    expect(p.lines.map((l) => [l.month, l.year])).toEqual([
      [12, 2026],
      [1, 2027],
      [2, 2027],
      [3, 2027],
    ]);
  });

  it("is nothing for a bad amount or tenure", () => {
    expect(emiFor(0, 3)).toBe(0);
    expect(emiFor(1000, 0)).toBe(0);
    expect(schedulePreview({ amount: 1000, months: 0, start: { month: 1, year: 2027 } })).toBeNull();
  });

  it("uses the loan's own EMI for an approval preview and describes it in words", () => {
    const p = schedulePreview({ amount: 10000, months: 3, start: { month: 1, year: 2027 }, emi: 3334 })!;
    expect(describeSchedule(p)).toBe("3 EMIs of ₹3,334 from Jan 2027 to Mar 2027 (the last ₹3,332)");
    const one = schedulePreview({ amount: 5000, months: 1, start: { month: 1, year: 2027 } })!;
    expect(describeSchedule(one)).toBe("1 EMI of ₹5,000 in Jan 2027");
  });
});

describe("the first EMI month", () => {
  it("defaults to the month after the issue date, or the issue month", () => {
    expect(defaultStart("2026-12-05", { firstDeduction: "next" })).toEqual({ month: 1, year: 2027 });
    expect(defaultStart("2026-12-05", { firstDeduction: "same" })).toEqual({ month: 12, year: 2026 });
  });

  it("may not be before the issue month or more than 12 months after it", () => {
    expect(startProblem({ month: 11, year: 2026 }, "2026-12-05")).toMatch(/before the loan is issued \(Dec 2026\)/);
    expect(startProblem({ month: 12, year: 2026 }, "2026-12-05")).toBeNull();
    expect(startProblem({ month: 12, year: 2027 }, "2026-12-05")).toBeNull();
    expect(startProblem({ month: 1, year: 2028 }, "2026-12-05")).toMatch(/within 12 months/);
  });

  it("offers the issue month to 12 months after it, keeping a saved month outside that range", () => {
    const choices = startChoices("2026-12-05");
    expect(choices).toHaveLength(13);
    expect(choices[0]).toEqual({ month: 12, year: 2026 });
    expect(choices[12]).toEqual({ month: 12, year: 2027 });
    expect(startChoices("2026-12-05", { month: 6, year: 2026 })[0]).toEqual({ month: 6, year: 2026 });
  });
});

describe("the New / Edit loan form", () => {
  const rules = { maxTenureMonths: 6, minAmount: 1000, firstDeduction: "next" as const };
  const filled = (over: Partial<LoanForm> = {}): LoanForm => ({
    ...emptyLoanForm(rules, NOW),
    employeeId: "7",
    amount: "10000",
    tenure: "3",
    ...over,
  });

  it("starts on today (India time) with the rules' first EMI month, not chosen", () => {
    const f = emptyLoanForm(rules, NOW);
    expect(f.issuedOn).toBe("2026-12-05");
    expect([f.startMonth, f.startYear, f.startTouched]).toEqual([1, 2027, false]);
  });

  it("asks for the employee, an amount, a tenure within the rules and a real issue date", () => {
    expect(loanProblems(filled(), rules, { now: NOW })).toEqual({});
    const p = loanProblems(filled({ employeeId: "", amount: "500", tenure: "7", issuedOn: "2027-02-01" }), rules, {
      now: NOW,
    });
    expect(p.employee).toBe("Choose the employee.");
    expect(p.amount).toMatch(/smallest Emergency Term Loan is ₹1,000/);
    expect(p.tenure).toBe("Choose an EMI tenure of 1 to 6 months.");
    expect(p.issuedOn).toBe("The issue date can be at most a month from today.");
    expect(loanProblems(filled({ amount: "12.345" }), rules, { now: NOW }).amount).toMatch(/2 decimal places/);
    expect(loanProblems(filled({ amount: "0" }), rules, { now: NOW }).amount).toMatch(/more than 0/);
  });

  it("has no maximum amount", () => {
    expect(loanProblems(filled({ amount: "5000000" }), rules, { now: NOW })).toEqual({});
  });

  it("checks a chosen first EMI month against the issue date", () => {
    const f = filled({ startTouched: true, startMonth: 11, startYear: 2026 });
    expect(loanProblems(f, rules, { now: NOW }).start).toMatch(/before the loan is issued/);
  });

  it("does not ask for the employee while editing", () => {
    expect(loanProblems(filled({ employeeId: "" }), rules, { editing: true, now: NOW }).employee).toBeUndefined();
  });

  it("sends the first EMI month only when HR chose it, and the employee only when creating", () => {
    expect(loanPayload(filled({ purpose: " Hospital ", notes: "" }))).toEqual({
      employeeId: 7,
      amount: 10000,
      tenureMonths: 3,
      issuedOn: "2026-12-05",
      purpose: "Hospital",
      notes: "",
    });
    const edited = loanPayload(filled({ startTouched: true, startMonth: 2, startYear: 2027 }), true);
    expect(edited).not.toHaveProperty("employeeId");
    expect(edited).toMatchObject({ repaymentStartMonth: 2, repaymentStartYear: 2027 });
  });

  it("previews the EMI and schedule live", () => {
    const p = formPreview(filled(), { emiRounding: "rupee", firstDeduction: "next" })!;
    expect(p.emi).toBe(3334);
    expect(p.first).toEqual({ month: 1, year: 2027 });
    expect(formPreview(filled({ amount: "" }), { emiRounding: "rupee", firstDeduction: "next" })).toBeNull();
  });

  it("maps a refusal's field to the form", () => {
    expect(errorFieldOf("tenureMonths")).toBe("tenure");
    expect(errorFieldOf("repaymentStartYear")).toBe("start");
    expect(errorFieldOf("other")).toBeNull();
    const err = new ApiError(
      new Response(null, { status: 400, statusText: "Bad Request" }),
      { error: "Too much.", code: "amount", field: "amount" },
      { method: "POST", url: "/api/emergency-loans" },
    );
    expect(refusalOf(err, "x")).toEqual({ text: "Too much.", code: "amount", field: "amount" });
    expect(refusalOf(new Error("Boom"), "x").text).toBe("Boom");
  });
});

describe("decisions, payments and forwarding", () => {
  it("reopens a rejected loan, or an approved one with nothing repaid", () => {
    expect(canReopen(loan({ status: "rejected" }))).toBe(true);
    expect(canReopen(loan({ status: "approved" }))).toBe(true);
    expect(canReopen(loan({ status: "approved", totalRepaid: 3334, repaidEmis: 1 }))).toBe(false);
    expect(canReopen(loan({ status: "closed" }))).toBe(false);
    expect(canReopen(loan({ status: "pending" }))).toBe(false);
  });

  it("never forwards a rejected loan; records payments only on an active one with something outstanding", () => {
    expect(canForward(loan({ status: "rejected" }))).toBe(false);
    expect(canForward(loan({ status: "pending" }))).toBe(true);
    expect(canRecordPayment(loan({ status: "approved" }))).toBe(true);
    expect(canRecordPayment(loan({ status: "approved", outstanding: 0 }))).toBe(false);
    expect(canRecordPayment(loan({ status: "pending" }))).toBe(false);
  });

  it("asks for a reason of at least 3 characters to reject", () => {
    expect(rejectionProblem("  no ")).toMatch(/at least 3/);
    expect(rejectionProblem("Not eligible")).toBeNull();
  });

  it("checks a payment against the outstanding and the dates", () => {
    const l = loan({ status: "approved", outstanding: 6666, issuedOn: "2026-12-02" });
    const ok = { amount: "3334", method: "cash" as const, paidOn: "2026-12-04", notes: " receipt 12 " };
    expect(paymentProblems(ok, l, NOW)).toEqual({});
    expect(paymentProblems({ ...ok, amount: "7000" }, l, NOW).amount).toMatch(/more than the ₹6,666 outstanding/);
    expect(paymentProblems({ ...ok, paidOn: "2026-12-06" }, l, NOW).paidOn).toMatch(/future/);
    expect(paymentProblems({ ...ok, paidOn: "2026-12-01" }, l, NOW).paidOn).toMatch(/before the loan was issued/);
    expect(paymentPayload(ok)).toEqual({
      amount: 3334,
      paymentMethod: "cash",
      paidOn: "2026-12-04",
      notes: "receipt 12",
    });
  });

  it("says what a bulk forward did", () => {
    expect(bulkForwardText({ to: "md", done: 3, refused: [] })).toBe("3 forwarded to the MD.");
    expect(
      bulkForwardText({
        to: "auditor",
        done: 1,
        refused: [{ id: 2, loanNumber: "ETL/2026/0002", error: "A rejected loan is not forwarded." }],
      }),
    ).toBe("1 forwarded to the Auditor; 1 could not be: ETL/2026/0002 (A rejected loan is not forwarded.)");
  });
});

describe("the history", () => {
  const event = (over: Partial<EmergencyLoanEvent>): EmergencyLoanEvent => ({
    id: 1,
    action: "created",
    remark: "",
    data: {},
    by: "HR One",
    at: "2026-12-02T05:00:00Z",
    ...over,
  });

  it("puts each step in words with its figures", () => {
    expect(historyLine(event({ data: { amount: 10000, tenureMonths: 3, emi: 3334, start: "2027-01" } }))).toEqual({
      title: "Recorded",
      detail: "₹10,000, over 3 months, EMI ₹3,334, from Jan 2027",
    });
    expect(
      historyLine(event({ action: "edited", data: { changed: { amount: [1, 2], tenure_months: [3, 4] } } })),
    ).toEqual({ title: "Edited", detail: "Changed: amount, tenure" });
    expect(historyLine(event({ action: "forwarded", data: { to: "accounts" } })).title).toBe("Forwarded to Accounts");
    expect(historyLine(event({ action: "unforwarded", data: { to: "md" } })).title).toBe("Forward to MD undone");
    expect(historyLine(event({ action: "approved", data: { start: "2027-02", emi: 3334 } })).detail).toBe(
      "First EMI Feb 2027, EMI ₹3,334",
    );
    expect(
      historyLine(event({ action: "payment", data: { amount: 500, method: "gpay", paidOn: "2026-12-04" } })),
    ).toEqual({ title: "Payment of ₹500 recorded", detail: "GPay, paid on 4 Dec 2026" });
    expect(historyLine(event({ action: "completed" })).title).toBe("Fully repaid: completed");
    expect(historyLine(event({ action: "reopened" })).title).toBe("Sent back to pending");
  });
});

describe("the page: month, status, search and figures", () => {
  const rows = [
    loan({ id: 1, status: "pending", issuedOn: "2026-12-02" }),
    loan({
      id: 2,
      loanNumber: "ETL/2026/0002",
      employeeName: "Ravi Shankar",
      employeeCode: "S010",
      status: "approved",
      issuedOn: "2026-11-10",
      amount: 6000,
      emiAmount: 2000,
      totalRepaid: 2000,
      outstanding: 4000,
      repaidEmis: 1,
      remainingEmis: 2,
      scheduleMonths: ["2026-12", "2027-01", "2027-02"],
      monthDeduction: { month: 12, year: 2026, status: "due", amount: 2000 },
    }),
    loan({ id: 3, loanNumber: "ETL/2026/0003", status: "rejected", issuedOn: "2026-12-01", decisionRemark: "Not now" }),
    loan({
      id: 4,
      loanNumber: "ETL/2026/0004",
      employeeName: "Meena R",
      status: "closed",
      issuedOn: "2026-10-01",
      amount: 3000,
      totalRepaid: 3000,
      outstanding: 0,
      remainingEmis: 0,
      scheduleMonths: ["2026-11", "2026-12"],
      monthDeduction: { month: 12, year: 2026, status: "deducted", amount: 1500 },
      bankAccount: "",
    }),
  ];
  const state = (over: Record<string, string> = {}) =>
    pageStateOf({ month: "", year: "", basis: "issued", status: "all", q: "", sort: "issued:desc", ...over }, NOW);

  it("opens on this month, the loans issued in it, every status", () => {
    const v = pageView(rows, state());
    expect(v.shown.map((l) => l.id)).toEqual([1, 3]);
    expect(v.counts).toMatchObject({ all: 2, pending: 1, rejected: 1, approved: 0 });
  });

  it("puts a loan in a month by its EMIs or payments on the EMI basis, or either", () => {
    expect(pageView(rows, state({ basis: "emi" })).shown.map((l) => l.id)).toEqual([2, 4]);
    expect(
      pageView(rows, state({ basis: "any" }))
        .shown.map((l) => l.id)
        .sort(),
    ).toEqual([1, 2, 3, 4]);
    expect(inPeriod(rows[1], null, "issued")).toBe(true);
  });

  it("filters by status and search on All months, and sorts", () => {
    expect(pageView(rows, state({ month: "all", status: "approved_all" })).shown.map((l) => l.id)).toEqual([2, 4]);
    expect(pageView(rows, state({ month: "all", q: "ravi" })).shown.map((l) => l.id)).toEqual([2]);
    expect(pageView(rows, state({ month: "all", q: "not now" })).shown.map((l) => l.id)).toEqual([3]);
    expect(pageView(rows, state({ month: "all", sort: "amount:asc" })).shown.map((l) => l.amount)).toEqual([
      3000, 6000, 10000, 10000,
    ]);
    expect(parseSort("nonsense")).toEqual({ key: "issued", dir: "desc" });
  });

  it("counts the statuses and sums the money cards", () => {
    expect(statusCounts(rows)).toEqual({ all: 4, pending: 1, approved: 1, rejected: 1, closed: 1, approved_all: 2 });
    expect(figuresOf(rows)).toEqual({
      issued: 9000,
      issuedCount: 2,
      pendingAmount: 10000,
      outstanding: 4000,
      activeCount: 1,
      repaid: 5000,
    });
    expect(monthEmis(rows)).toEqual({ due: 2000, deducted: 1500, total: 3500, dueCount: 1, deductedCount: 1 });
  });

  it("names the deduction month's column and offers the years in use", () => {
    expect(deductionHeading({ month: 12, year: 2026 }, NOW)).toBe("This month");
    expect(deductionHeading(null, NOW)).toBe("This month");
    expect(deductionHeading({ month: 11, year: 2026 }, NOW)).toBe("Nov 2026");
    expect(yearOptions(rows, null, NOW)).toEqual([2027, 2026, 2025]);
  });

  it("summarises the rules like the server's line", () => {
    expect(rulesSummary(DEFAULT_RULES)).toBe(DEFAULT_RULES.summary);
    expect(
      rulesSummary({
        ...DEFAULT_RULES,
        minAmount: 5000,
        maxTenureMonths: 1,
        firstDeduction: "same",
        minServiceMonths: 6,
      }),
    ).toBe(
      "from ₹5,000, 1 monthly EMI, first EMI the issue date's month, staff only, one open loan per employee, after 6 months of service",
    );
  });

  it("builds the report with the totals, the Final Summary and the title", () => {
    const s = state({ month: "all" });
    const table = buildReport(rows, s, rows.length);
    expect(table.title).toBe("Loan & Advance – Emergency Term Loan – All statuses – All months");
    expect(table.columns.map((c) => c.header)).toEqual([
      "S.No",
      "Loan No.",
      "Employee Code",
      "Employee",
      "Department",
      "Issued",
      "Amount",
      "Tenure (months)",
      "EMI",
      "Repaid",
      "Outstanding",
      "Remaining EMIs",
      "Status",
      "Remarks",
    ]);
    expect(table.rows[0].slice(0, 4)).toEqual([1, "ETL/2026/0001", "S007", "Asha Kumar"]);
    // a waiting loan has nothing repaid or outstanding yet; a rejected one shows HR's reason
    expect(table.rows[0][9]).toBe("");
    expect(table.rows[2][13]).toBe("Purpose: Hospital bill; Rejected: Not now");
    expect(table.totals![3]).toBe("Total (4 loans)");
    expect(table.totals![6]).toBe(29000);
    expect(table.totals![10]).toBe(4000);
    expect(reportSummary(rows).map((c) => [c.label, c.value])).toEqual([
      ["Total Employees", 1],
      ["Total Loan Amount", 29000],
      ["Total Monthly EMI", 2000],
      ["Total Repaid", 5000],
      ["Total Outstanding", 4000],
    ]);
  });

  it("pays the approved loans issued in the month in the bank file, rounded up to the rupee", () => {
    const paid = bankRows(rows, null, "");
    expect(paid.map((l) => l.id)).toEqual([2, 4]);
    expect(bankRows(rows, { month: 11, year: 2026 }, "").map((l) => l.id)).toEqual([2]);
    expect(bankRows(rows, { month: 12, year: 2026 }, "")).toEqual([]);
    const odd = [loan({ status: "approved", amount: 1000.4 })];
    expect(bankLines(odd)[0]).toMatchObject({ employeeCode: "S007", amount: 1001, bankIfsc: "SBIN0000001" });
    expect(bankTotal(paid)).toBe(9000);
    expect(missingBank(paid).map((l) => l.id)).toEqual([4]);
    expect(bankFileName({ month: 12, year: 2026 })).toBe(
      "Loan_Advance_Bank_File_Emergency_Term_Loan_December_2026.xlsx",
    );
  });
});
