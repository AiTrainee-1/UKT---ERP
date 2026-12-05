import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client/custom-fetch";
import type {
  EmergencyLoan,
  EmergencyLoanEvent,
  EmergencyRepayment,
} from "@/lib/api-client/custom-hooks/emergency-loans";
import Settlement from "../../Settlement";

// Loan & Advance -> Emergency Term Loan (owner 2026-12-05) against a small fake server (customFetch is replaced): its own
// address whatever Settings' method is, this month's loans (issued in it) with the rules line, the counts and the money
// cards, the month / basis / status in the address, approve / reject with the server's words, the bulk forward to the
// MD / Auditor / Accounts, the detail sheet (schedule, history, Undo a forward, Record payment), delete only while
// waiting, New loan with the eligibility and the live EMI preview, and a view-only login.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  excel: vi.fn(),
  pdf: vi.fn(),
  bank: vi.fn(),
  user: null as unknown,
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: h.user }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("../export", () => ({
  downloadSettlementExcel: h.excel,
  downloadSettlementPdf: h.pdf,
  exportFileName: (t: { fileStem: string }, ext: string) => `${t.fileStem}.${ext}`,
}));
vi.mock("@/lib/bankFile", () => ({ downloadBankFile: h.bank }));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

const RULES = {
  maxTenureMonths: 12,
  absoluteMaxMonths: 12,
  minAmount: 0,
  firstDeduction: "next",
  emiRounding: "rupee",
  oneOpenAtATime: true,
  minServiceMonths: 0,
  staffOnly: true,
  summary:
    "any amount, 1 to 12 monthly EMIs, first EMI the month after the issue date, staff only, one open loan per employee",
};

const base = (over: Partial<EmergencyLoan>): EmergencyLoan => ({
  id: 0,
  loanNumber: "ETL/2026/0000",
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

let loans: EmergencyLoan[] = [];
let repaymentsOf: Record<number, EmergencyRepayment[]> = {};
let historyOf: Record<number, EmergencyLoanEvent[]> = {};
/** Every GET of the list (its address), and every write: [url, body]. */
let listUrls: string[] = [];
let writes: [string, unknown][] = [];
let deletes: number[] = [];
let refuseNext: { status: number; body: Record<string, unknown> } | null = null;
let noticeNext: string | null = null;
let refuseBulk: Record<number, string> = {};

const refusal = (status: number, body: unknown, url: string) =>
  new ApiError(new Response(null, { status, statusText: "Refused" }), body, { method: "POST", url });

const detailOf = (l: EmergencyLoan) => ({ ...l, repayments: repaymentsOf[l.id] ?? [], history: historyOf[l.id] ?? [] });

function server(url: string, options?: { method?: string; body?: string }): Promise<unknown> {
  const method = options?.method ?? "GET";
  const body = options?.body ? (JSON.parse(options.body) as Record<string, unknown>) : {};
  if (method !== "GET") writes.push([url, body]);
  if (refuseNext && method !== "GET") {
    const r = refuseNext;
    refuseNext = null;
    throw refusal(r.status, r.body, url);
  }
  if (url.startsWith("/api/payroll-settings")) return Promise.resolve({ companyName: "UK Textiles" });
  if (url.startsWith("/api/settlement-automation")) return Promise.resolve({ method: "automation" });
  const asked = /^\/api\/emergency-loans\/eligibility\?employeeId=(\d+)/.exec(url);
  if (asked) {
    return Promise.resolve({
      employee: {
        id: Number(asked[1]),
        code: "S020",
        name: "Priya Nair",
        department: "Accounts",
        designation: "Executive",
        branch: "Tiruppur",
        type: "staff",
        status: "active",
        joinDate: "2024-01-10",
        serviceMonths: 34,
        monthlySalary: 26000,
        bankAccount: "999",
        bankIfsc: "SBIN0000002",
      },
      eligible: true,
      problems: [],
      defaultStart: { month: 1, year: 2027 },
      loans: [],
      rules: RULES,
    });
  }
  if (url === "/api/emergency-loans/forward-bulk") {
    const ids = body.ids as number[];
    const done: number[] = [];
    const refused: { id: number; loanNumber: string | null; error: string }[] = [];
    for (const id of ids) {
      const l = loans.find((x) => x.id === id)!;
      if (refuseBulk[id]) refused.push({ id, loanNumber: l.loanNumber, error: refuseBulk[id] });
      else {
        l.forwarding = { ...l.forwarding, [body.to as string]: { at: "2026-12-05T05:00:00Z", by: "HR One", note: "" } };
        done.push(id);
      }
    }
    return Promise.resolve({ done, refused });
  }
  if (url === "/api/emergency-loans" && method === "POST") {
    const created = base({ id: 9, loanNumber: "ETL/2026/0009", employeeId: 20, employeeCode: "S020", ...body });
    loans.push(created);
    return Promise.resolve(detailOf(created));
  }
  const act_ = /^\/api\/emergency-loans\/(\d+)\/(approve|reject|reopen|forward|payments)$/.exec(url);
  if (act_) {
    const l = loans.find((x) => x.id === Number(act_[1]))!;
    const what = act_[2];
    if (what === "approve") Object.assign(l, { status: "approved", decidedAt: "2026-12-05T05:00:00Z" });
    if (what === "reject") {
      if (String(body.remark ?? "").trim().length < 3)
        throw refusal(400, { error: "Write the reason.", code: "remark", field: "remark" }, url);
      Object.assign(l, { status: "rejected", decisionRemark: body.remark });
    }
    if (what === "reopen") Object.assign(l, { status: "pending" });
    if (what === "forward")
      l.forwarding = {
        ...l.forwarding,
        [body.to as string]: body.undo ? null : { at: "2026-12-05T05:00:00Z", by: "HR One", note: body.note },
      };
    if (what === "payments") Object.assign(l, { outstanding: l.outstanding - Number(body.amount) });
    const out = detailOf(l);
    if (what === "approve" && noticeNext) {
      const notice = noticeNext;
      noticeNext = null;
      return Promise.resolve({ ...out, notice });
    }
    return Promise.resolve(out);
  }
  const one = /^\/api\/emergency-loans\/(\d+)$/.exec(url);
  if (one && method === "DELETE") {
    deletes.push(Number(one[1]));
    loans = loans.filter((x) => x.id !== Number(one[1]));
    return Promise.resolve(undefined);
  }
  if (one) return Promise.resolve(detailOf(loans.find((x) => x.id === Number(one[1]))!));
  if (url.startsWith("/api/emergency-loans")) {
    listUrls.push(url);
    return Promise.resolve({ items: loans.map((l) => ({ ...l })), rules: RULES });
  }
  return Promise.resolve([]);
}

const EMPLOYEES = [
  { id: 20, employeeCode: "S020", firstName: "Priya", lastName: "Nair", employmentType: "staff", status: "active" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-05T10:00:00+05:30") });
  h.user = null;
  loans = [
    base({ id: 1, loanNumber: "ETL/2026/0001" }),
    base({
      id: 2,
      loanNumber: "ETL/2026/0002",
      employeeId: 10,
      employeeCode: "S010",
      employeeName: "Ravi Shankar",
      status: "approved",
      statusLabel: "Active",
      issuedOn: "2026-11-10",
      amount: 6000,
      emiAmount: 2000,
      repaymentStartMonth: 11,
      repaymentStartYear: 2026,
      firstEmi: "2026-11",
      lastEmi: "2027-01",
      totalRepaid: 2000,
      outstanding: 4000,
      scheduledEmis: 3,
      repaidEmis: 1,
      remainingEmis: 2,
      nextDue: { month: 12, year: 2026, amount: 2000 },
      monthDeduction: { month: 12, year: 2026, status: "due", amount: 2000 },
      scheduleMonths: ["2026-11", "2026-12", "2027-01"],
      forwarding: {
        md: { at: "2026-11-12T05:00:00Z", by: "HR One", note: "Report e-mailed" },
        auditor: null,
        accounts: null,
      },
      approvedBy: "HR One",
      decidedAt: "2026-11-10T06:00:00Z",
      createdAt: "2026-11-10T05:00:00Z",
    }),
    base({
      id: 3,
      loanNumber: "ETL/2026/0003",
      employeeId: 11,
      employeeCode: "S011",
      employeeName: "Meena R",
      status: "rejected",
      issuedOn: "2026-12-01",
      decisionRemark: "Not now",
      createdAt: "2026-12-01T05:00:00Z",
    }),
    base({
      id: 4,
      loanNumber: "ETL/2026/0004",
      employeeId: 12,
      employeeCode: "S012",
      employeeName: "Karthik V",
      status: "closed",
      issuedOn: "2026-10-01",
      amount: 3000,
      emiAmount: 1500,
      totalRepaid: 3000,
      outstanding: 0,
      remainingEmis: 0,
      scheduleMonths: ["2026-11", "2026-12"],
      monthDeduction: { month: 12, year: 2026, status: "deducted", amount: 1500 },
      bankAccount: "",
      createdAt: "2026-10-01T05:00:00Z",
    }),
  ];
  repaymentsOf = {
    2: [
      {
        id: 21,
        instalment: 1,
        month: 11,
        year: 2026,
        amount: 2000,
        paymentMethod: "payroll",
        paymentLabel: "Payroll",
        isProcessed: true,
        processedAt: "2026-11-30T05:00:00Z",
        paidOn: null,
        notes: "",
        by: "",
      },
      {
        id: 22,
        instalment: 2,
        month: 12,
        year: 2026,
        amount: 2000,
        paymentMethod: "payroll",
        paymentLabel: "Payroll",
        isProcessed: false,
        processedAt: null,
        paidOn: null,
        notes: "",
        by: "",
      },
    ],
  };
  historyOf = {
    2: [
      {
        id: 201,
        action: "created",
        remark: "",
        data: { amount: 6000, tenureMonths: 3, emi: 2000 },
        by: "HR One",
        at: "2026-11-10T05:00:00Z",
      },
      {
        id: 202,
        action: "approved",
        remark: "",
        data: { start: "2026-11", emi: 2000 },
        by: "HR One",
        at: "2026-11-10T06:00:00Z",
      },
    ],
  };
  listUrls = [];
  writes = [];
  deletes = [];
  refuseNext = null;
  noticeNext = null;
  refuseBulk = {};
  h.fetch.mockImplementation(server);
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

const PAGE = "/hr/Loan&Advance/emergency-termloan";

async function mount(search = "", path = PAGE) {
  window.history.replaceState(null, "", `${path}${search}`);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["/api/employees", "lite", { status: "active", employmentType: "staff" }], EMPLOYEES);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(Settlement))));
  await flush();
  return host;
}
async function remount(search: string) {
  act(() => root!.unmount());
  host!.remove();
  await mount(search);
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null) => {
  expect(el, "element to click").not.toBeNull();
  act(() => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
function type(el: Element | null, value: string) {
  expect(el, "field to type in").not.toBeNull();
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const flush = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
  });
const rowIds = () =>
  [...document.querySelectorAll('[data-testid^="etl-row-"]')].map((r) => r.getAttribute("data-testid"));
const count = (id: string) => Number(text(q(`etl-count-${id}-value`)));

describe("Loan & Advance -> Emergency Term Loan", () => {
  it("opens at its own address on this month's loans (issued in it), whatever Settings' method is", async () => {
    await mount();
    expect(window.location.pathname).toBe(PAGE);
    expect(window.location.search).toBe("");
    expect(text(q("loan-advance-title"))).toBe("Emergency Term Loan");
    const crumbs = [...q("loan-advance-breadcrumb")!.querySelectorAll("li")].map(text).filter(Boolean);
    expect(crumbs).toEqual(["Loan & Advance", "Emergency Term Loan"]);
    expect(q("settlement-method-badge")).toBeNull(); // the server says Automation: this page stays the Normal-style one
    expect(text(q("etl-rules-summary"))).toBe(RULES.summary);
    expect(listUrls).toEqual(["/api/emergency-loans"]); // this month needs no month parameter
    expect(rowIds()).toEqual(["etl-row-1", "etl-row-3"]);
    expect([count("received"), count("active"), count("completed"), count("rejected"), count("pending")]).toEqual([
      2, 0, 0, 1, 1,
    ]);
    // the EMI card counts every loan's EMI this month, whatever month it was issued in
    expect(text(q("etl-stat-emi"))).toContain("This month's EMI due");
    expect(text(q("etl-stat-emi-value"))).toBe("₹3,500");
    expect(text(q("etl-stat-emi"))).toContain("₹1,500 already deducted");
    expect(text(q("etl-month-heading"))).toBe("This month");
    // one row of pills: the status filter
    expect(document.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    // the rejected loan cannot be ticked (it is never forwarded)
    expect(q("etl-select-1")).not.toBeNull();
    expect(q("etl-select-3")).toBeNull();
  });

  it("All months, a count card, the EMI basis and another month (which asks for that month's deductions)", async () => {
    await mount("?month=all");
    expect(rowIds()).toEqual(["etl-row-1", "etl-row-3", "etl-row-2", "etl-row-4"]);
    expect([count("received"), count("active"), count("completed")]).toEqual([4, 1, 1]);
    expect(text(q("etl-stat-issued-value"))).toBe("₹9,000");
    expect(text(q("etl-stat-outstanding-value"))).toBe("₹4,000");
    click(q("etl-count-active"));
    expect(window.location.search).toContain("status=approved");
    expect(rowIds()).toEqual(["etl-row-2"]);
    click(q("etl-count-received"));
    expect(window.location.search).not.toContain("status=");
    expect(rowIds()).toHaveLength(4);

    await remount("?month=12&year=2026&basis=emi");
    expect(rowIds()).toEqual(["etl-row-2", "etl-row-4"]);
    expect(text(q("etl-figures-scope"))).toContain("Counts and amounts for December 2026 (an EMI or payment in it)");

    await remount("?month=11&year=2026");
    expect(listUrls).toContain("/api/emergency-loans?month=11&year=2026");
    expect(rowIds()).toEqual(["etl-row-2"]);
    expect(text(q("etl-month-heading"))).toBe("Nov 2026");
    expect(text(q("etl-stat-emi"))).toContain("EMI due in November 2026");
  });

  it("Approve as it is sends no first EMI month, and the server's notice comes in the toast", async () => {
    await mount();
    click(q("etl-approve-1"));
    expect(q("etl-decision-dialog")!.getAttribute("data-kind")).toBe("approve");
    expect(text(q("etl-approve-preview"))).toContain("3 EMIs of ₹3,334 from Jan 2027 to Mar 2027");
    noticeNext = "January 2027's payroll is already generated: generate it again to deduct the first EMI.";
    click(q("etl-decision-confirm"));
    await flush();
    expect(writes).toEqual([["/api/emergency-loans/1/approve", {}]]);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "ETL/2026/0001 approved",
        description: "January 2027's payroll is already generated: generate it again to deduct the first EMI.",
      }),
    );
    expect(q("etl-decision-dialog")).toBeNull();
  });

  it("Reject needs a reason, and the server's refusal stays in the dialog", async () => {
    await mount();
    click(q("etl-reject-1"));
    type(q("etl-decision-remark"), "no");
    click(q("etl-decision-confirm"));
    await flush();
    expect(q("etl-decision-remark-problem")).not.toBeNull();
    expect(writes).toEqual([]);
    type(q("etl-decision-remark"), "Not eligible this month");
    refuseNext = { status: 409, body: { error: "This loan is no longer waiting for approval.", code: "not_pending" } };
    click(q("etl-decision-confirm"));
    await flush();
    expect(text(q("etl-decision-error"))).toBe("This loan is no longer waiting for approval.");
    expect(q("etl-decision-dialog")).not.toBeNull();
    click(q("etl-decision-confirm"));
    await flush();
    expect(writes.at(-1)).toEqual(["/api/emergency-loans/1/reject", { remark: "Not eligible this month" }]);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "ETL/2026/0001 rejected" }));
  });

  it("forwards the ticked loans to the MD in one call and says what went through", async () => {
    await mount("?month=all");
    expect(text(q("etl-bulk-count"))).toBe("3 can be selected");
    click(q("etl-bulk-all"));
    expect(text(q("etl-bulk-count"))).toBe("3 of 3 selected");
    refuseBulk = { 4: "Not found." };
    click(q("etl-bulk-forward-md"));
    expect(q("etl-forward-dialog")!.getAttribute("data-to")).toBe("md");
    type(q("etl-forward-note"), "Report e-mailed");
    click(q("etl-forward-confirm"));
    await flush();
    expect(writes).toEqual([
      ["/api/emergency-loans/forward-bulk", { ids: [1, 2, 4], to: "md", note: "Report e-mailed" }],
    ]);
    expect(text(q("etl-bulk-result"))).toBe("2 forwarded to the MD; 1 could not be: ETL/2026/0004 (Not found.)");
    expect(text(q("etl-bulk-count"))).toBe("3 can be selected"); // the ticks are cleared
  });

  it("the detail sheet: the schedule and payments, the history, Undo a forward and Record payment", async () => {
    await mount("?month=all");
    click(q("etl-view-2"));
    await flush();
    expect(text(q("etl-detail-number"))).toBe("ETL/2026/0002");
    expect(text(q("etl-detail-status"))).toBe("Active");
    expect(text(q("etl-repayment-21"))).toContain("Deducted");
    expect(text(q("etl-repayment-22"))).toContain("Scheduled");
    expect(text(q("etl-history-202"))).toContain("First EMI Nov 2026, EMI ₹2,000");
    expect(text(q("etl-forward-md"))).toContain("Report e-mailed");

    click(q("etl-forward-undo-md"));
    await flush();
    expect(writes).toEqual([["/api/emergency-loans/2/forward", { to: "md", note: "", undo: true }]]);

    click(q("etl-payment-open"));
    type(q("etl-pay-amount"), "5000");
    click(q("etl-pay-save"));
    await flush();
    expect(text(q("etl-pay-problem"))).toBe("The payment cannot be more than the ₹4,000 outstanding.");
    expect(writes).toHaveLength(1);
    type(q("etl-pay-amount"), "1000");
    click(q("etl-pay-save"));
    await flush();
    expect(writes.at(-1)).toEqual([
      "/api/emergency-loans/2/payments",
      { amount: 1000, paymentMethod: "cash", paidOn: "2026-12-05", notes: "" },
    ]);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Payment recorded",
        description: "₹3,000 is still outstanding on ETL/2026/0002.",
      }),
    );
  });

  it("deletes only a waiting loan, and says so when it was decided meanwhile", async () => {
    await mount();
    click(q("etl-view-1"));
    await flush();
    refuseNext = {
      status: 409,
      body: { error: "Only a loan waiting for approval can be deleted.", code: "not_pending" },
    };
    click(q("etl-detail-delete"));
    click(q("etl-delete-confirm"));
    await flush();
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "This loan can no longer be deleted", variant: "destructive" }),
    );
    expect(deletes).toEqual([]);
    click(q("etl-view-1"));
    await flush();
    click(q("etl-detail-delete"));
    click(q("etl-delete-confirm"));
    await flush();
    expect(deletes).toEqual([1]);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "ETL/2026/0001 deleted" }));
    expect(rowIds()).toEqual(["etl-row-3"]);
  });

  it("New loan: the employee's eligibility, the live EMI preview, the body sent, then its details", async () => {
    await mount();
    click(q("etl-new"));
    expect(text(q("etl-loan-title"))).toBe("New Emergency Term Loan");
    click(q("etl-employee-select"));
    const pick = [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes("S020"));
    click(pick ?? null);
    await flush();
    expect(q("etl-eligible")).not.toBeNull();
    type(q("etl-amount"), "10000");
    click(q("etl-tenure"));
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => text(o) === "3 months");
    click(option ?? null);
    expect(text(q("etl-preview"))).toContain("3 EMIs of ₹3,334 from Jan 2027 to Mar 2027 (the last ₹3,332)");
    type(q("etl-purpose"), "Hospital");
    click(q("etl-loan-submit"));
    await flush();
    expect(writes).toEqual([
      [
        "/api/emergency-loans",
        { employeeId: 20, amount: 10000, tenureMonths: 3, issuedOn: "2026-12-05", purpose: "Hospital", notes: "" },
      ],
    ]);
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Emergency Term Loan recorded" }));
    expect(q("etl-loan-dialog")).toBeNull();
    expect(text(q("etl-detail-number"))).toBe("ETL/2026/0009");
  });

  it("a view-only login without the approval right sees the loans but no New loan, Approve, ticks or forwarding", async () => {
    h.user = {
      role: "hr",
      permissions: { settlement: "view" },
      approvalMode: "explicit",
      approvals: { advance_emergency: false },
    };
    await mount("?month=all");
    expect(rowIds()).toHaveLength(4);
    expect(q("etl-new")).toBeNull();
    expect(q("etl-approve-1")).toBeNull();
    expect(q("etl-select-all")).toBeNull();
    expect(q("etl-bulk")).toBeNull();
    expect(q("etl-more-1")).toBeNull(); // nothing to edit, forward, reopen or delete
    expect((q("etl-export") as HTMLButtonElement).disabled).toBe(false); // the report is read-only
    click(q("etl-view-2"));
    await flush();
    expect(q("etl-forward-undo-md")).toBeNull();
    expect(q("etl-payment-open")).toBeNull();
  });
});
