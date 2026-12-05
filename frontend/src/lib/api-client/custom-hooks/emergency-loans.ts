// emergency-loans: the Emergency Term Loan (owner 2026-12-05), a section of Loan & Advance HR alone runs, the Normal Method
// only (no Automation workflow, no employee app). Backend: api/emergency_loan/ (views.py loan_json / repayment_json /
// event_json, rules.py, service.py). HR records a loan for a staff employee (any amount, 1 to 12 monthly EMIs), approves
// or rejects it, forwards it to the MD / Auditor / Accounts by hand (marks with a note, undo allowed), records direct
// payments; the staff payroll deducts the EMIs as their own slip line. Its rules are Settings -> Loan & Advance ->
// Emergency Term Loan Rules (GET / PUT /api/emergency-loans/settings).
//
// Every write answers the loan's detail, which is put straight into its detail cache; the lists are read again.
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";

const BASE = "/api/emergency-loans";
const SETTINGS = `${BASE}/settings`;
const ELIGIBILITY = `${BASE}/eligibility`;

/** pending = waiting for approval, approved = Active (EMIs scheduled), rejected, closed = Completed (fully repaid). */
export type EmergencyLoanStatus = "pending" | "approved" | "rejected" | "closed";

/** What the staff payroll does with the loan in one month: deducted an EMI, has one due, it was paid directly (cash /
 *  GPay / bank recorded by HR), or nothing in that month. */
export type EmergencyDeductionStatus = "deducted" | "due" | "paid_directly" | "none";

export type EmergencyForwardTarget = "md" | "auditor" | "accounts";

/** One forwarding mark (the Normal Method's "sent to the MD / Auditor / Accounts", by hand). */
export type EmergencyForwardMark = { at: string; by: string; note: string };

export type EmergencyPaymentMethod = "payroll" | "cash" | "gpay" | "bank";

export type EmergencyLoanRules = {
  /** The longest tenure HR may choose (1 to absoluteMaxMonths). */
  maxTenureMonths: number;
  /** 12: the owner's cap, never a setting. */
  absoluteMaxMonths: number;
  /** The smallest amount; 0 = no minimum (there is never a maximum). */
  minAmount: number;
  /** The first EMI's month by default: the month after the issue date, or the issue date's month. */
  firstDeduction: "next" | "same";
  /** "rupee": amount / tenure rounded UP to whole rupees (the last EMI smaller); "paise": to the paisa (the last EMI
   *  takes the rounding difference). */
  emiRounding: "rupee" | "paise";
  /** One waiting or active Emergency Term Loan per employee at a time. */
  oneOpenAtATime: boolean;
  /** Completed months of service on the issue date (0 = none). */
  minServiceMonths: number;
  /** Always true: staff employees only. */
  staffOnly: boolean;
  /** One line for the page ("any amount, 1 to 12 monthly EMIs, first EMI the month after the issue date, staff only"). */
  summary: string;
};

export type EmergencyLoan = {
  id: number;
  /** "ETL/2026/0001". */
  loanNumber: string;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  employeeDepartment: string | null;
  employeeDesignation: string | null;
  employeeBranchId: number | null;
  employeeBranch: string | null;
  employeeType: string | null;
  employeeStatus: string | null;
  monthlySalary: number | null;
  amount: number;
  tenureMonths: number;
  emiAmount: number;
  /** "YYYY-MM-DD". */
  issuedOn: string | null;
  repaymentStartMonth: number;
  repaymentStartYear: number;
  /** "2026-12". */
  firstEmi: string;
  lastEmi: string;
  purpose: string;
  notes: string;
  status: EmergencyLoanStatus;
  statusLabel: string;
  totalRepaid: number;
  outstanding: number;
  scheduledEmis: number;
  repaidEmis: number;
  remainingEmis: number;
  nextDue: { month: number; year: number; amount: number } | null;
  /** The month asked about (?month=&year=, else this month). `amount` = the month's EMIs (deducted or due). */
  monthDeduction: { month: number; year: number; status: EmergencyDeductionStatus; amount: number };
  /** Every month with an EMI or a payment ("2026-12"). */
  scheduleMonths: string[];
  forwarding: Record<EmergencyForwardTarget, EmergencyForwardMark | null>;
  createdBy: string;
  createdAt: string | null;
  approvedBy: string;
  approvedAt: string | null;
  decidedAt: string | null;
  decisionRemark: string;
  closedAt: string | null;
  updatedAt?: string | null;
  bankAccount: string;
  bankIfsc: string;
  bankName: string;
};

export type EmergencyRepayment = {
  id: number;
  /** The EMI's number (1, 2 ...); null for a payment HR recorded. */
  instalment: number | null;
  month: number;
  year: number;
  amount: number;
  paymentMethod: EmergencyPaymentMethod;
  paymentLabel: string;
  isProcessed: boolean;
  processedAt: string | null;
  paidOn: string | null;
  notes: string;
  by: string;
};

export type EmergencyLoanEventAction =
  "created" | "edited" | "forwarded" | "unforwarded" | "approved" | "rejected" | "reopened" | "payment" | "completed";

export type EmergencyLoanEvent = {
  id: number;
  action: EmergencyLoanEventAction;
  remark: string;
  data: Record<string, unknown>;
  by: string;
  at: string | null;
};

export type EmergencyLoanDetail = EmergencyLoan & {
  repayments: EmergencyRepayment[];
  history: EmergencyLoanEvent[];
  /** Approve only: the first EMI's month already has a payroll, which must be generated again to deduct it. */
  notice?: string;
};

export type EmergencyLoanList = { items: EmergencyLoan[]; rules: EmergencyLoanRules };

export type EmergencyEligibility = {
  employee: {
    id: number;
    code: string;
    name: string;
    department: string | null;
    designation: string | null;
    branch: string | null;
    type: string | null;
    status: string | null;
    joinDate: string | null;
    serviceMonths: number | null;
    monthlySalary: number | null;
    bankAccount: string;
    bankIfsc: string;
  };
  eligible: boolean;
  problems: { code: string; message: string }[];
  defaultStart: { month: number; year: number };
  loans: EmergencyLoan[];
  rules: EmergencyLoanRules;
};

/** What New loan / Edit sends (amount in rupees; the first EMI month is left out to take the rules' default). */
export type EmergencyLoanInput = {
  employeeId?: number;
  amount: number;
  tenureMonths: number;
  issuedOn: string;
  repaymentStartMonth?: number;
  repaymentStartYear?: number;
  purpose?: string;
  notes?: string;
};

export type EmergencyLoanSettingsInput = Partial<
  Pick<
    EmergencyLoanRules,
    "maxTenureMonths" | "minAmount" | "firstDeduction" | "emiRounding" | "oneOpenAtATime" | "minServiceMonths"
  >
>;

/** The list's month: its `monthDeduction` is for this month (absent = the current month). */
export type EmergencyMonthParams = { month: number; year: number } | null;

export const getEmergencyLoansQueryKey = (month?: EmergencyMonthParams) =>
  month ? ([BASE, { month: month.month, year: month.year }] as const) : ([BASE] as const);
export const getEmergencyLoanQueryKey = (id: number | null) => [BASE, "detail", id] as const;
export const getEmergencyEligibilityQueryKey = (employeeId: number | null) => [ELIGIBILITY, employeeId] as const;
export const getEmergencyLoanSettingsQueryKey = () => [SETTINGS] as const;

/** Every Emergency Term Loan this login may see (a branch login: its branch), newest first, with the rules in force.
 *  Another month keeps the list on screen while its deductions are read (only `monthDeduction` differs). */
export const useEmergencyLoans = (month?: EmergencyMonthParams, options?: { enabled?: boolean }) =>
  useQuery<EmergencyLoanList>({
    queryKey: getEmergencyLoansQueryKey(month),
    queryFn: () => customFetch<EmergencyLoanList>(month ? `${BASE}?month=${month.month}&year=${month.year}` : BASE),
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
  });

/** One loan with its EMI schedule / payments and its history. */
export const useEmergencyLoan = (id: number | null) =>
  useQuery<EmergencyLoanDetail>({
    queryKey: getEmergencyLoanQueryKey(id),
    queryFn: () => customFetch<EmergencyLoanDetail>(`${BASE}/${id}`),
    enabled: id != null,
  });

/** The New loan dialog's employee card: who they are, the rules' checks, the default first EMI and earlier loans. */
export const useEmergencyEligibility = (employeeId: number | null) =>
  useQuery<EmergencyEligibility>({
    queryKey: getEmergencyEligibilityQueryKey(employeeId),
    queryFn: () => customFetch<EmergencyEligibility>(`${ELIGIBILITY}?employeeId=${employeeId}`),
    enabled: employeeId != null,
  });

/** Settings -> Loan & Advance -> Emergency Term Loan Rules. */
export const useEmergencyLoanSettings = (options?: { enabled?: boolean }) =>
  useQuery<EmergencyLoanRules>({
    queryKey: getEmergencyLoanSettingsQueryKey(),
    queryFn: () => customFetch<EmergencyLoanRules>(SETTINGS),
    enabled: options?.enabled ?? true,
  });

/** After a write: the loan's detail as the server answered it, every list (each month's) and the eligibility read again. */
function afterWrite(queryClient: QueryClient, detail?: EmergencyLoanDetail | null) {
  if (detail?.id) queryClient.setQueryData(getEmergencyLoanQueryKey(detail.id), detail);
  void queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[0] === BASE && q.queryKey[1] !== "detail",
  });
  void queryClient.invalidateQueries({ queryKey: [ELIGIBILITY] });
}

const post = <T>(url: string, body: unknown) =>
  customFetch<T>(url, { method: "POST", body: JSON.stringify(body ?? {}) });

export const useCreateEmergencyLoan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: EmergencyLoanInput) => post<EmergencyLoanDetail>(BASE, input),
    onSuccess: (detail) => afterWrite(queryClient, detail),
  });
};

/** Edit a loan still waiting for approval (409 not_pending once it is decided). */
export const useUpdateEmergencyLoan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: Omit<EmergencyLoanInput, "employeeId"> }) =>
      customFetch<EmergencyLoanDetail>(`${BASE}/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    onSuccess: (detail) => afterWrite(queryClient, detail),
  });
};

/** Delete a loan still waiting for approval (409 not_pending once it is decided). */
export const useDeleteEmergencyLoan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => customFetch<void>(`${BASE}/${id}`, { method: "DELETE" }),
    onSuccess: (_void, id) => {
      queryClient.removeQueries({ queryKey: getEmergencyLoanQueryKey(id) });
      afterWrite(queryClient);
    },
  });
};

export type EmergencyDecisionInput =
  | {
      id: number;
      action: "approve";
      data: { repaymentStartMonth?: number; repaymentStartYear?: number; remark?: string };
    }
  | { id: number; action: "reject"; data: { remark: string } }
  | { id: number; action: "reopen"; data: { remark?: string } };

/** Approve (the EMIs are scheduled; the answer may carry a `notice`), reject (a remark of 3+ characters) or reopen (until
 *  anything is repaid: 409 code "repaid"). The approval right "advance_emergency". */
export const useDecideEmergencyLoan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, data }: EmergencyDecisionInput) =>
      post<EmergencyLoanDetail>(`${BASE}/${id}/${action}`, data),
    onSuccess: (detail) => afterWrite(queryClient, detail),
  });
};

/** Mark (or, with undo, unmark) the loan as forwarded to the MD / Auditor / Accounts. */
export const useForwardEmergencyLoan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, note, undo }: { id: number; to: EmergencyForwardTarget; note?: string; undo?: boolean }) =>
      post<EmergencyLoanDetail>(`${BASE}/${id}/forward`, { to, note: note ?? "", ...(undo ? { undo: true } : {}) }),
    onSuccess: (detail) => afterWrite(queryClient, detail),
  });
};

export type EmergencyBulkForwardResult = {
  done: number[];
  refused: { id: number; loanNumber: string | null; error: string }[];
};

/** Forward the ticked loans in one call: which went through and which were refused (a rejected loan, not found). */
export const useForwardEmergencyLoans = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: number[]; to: EmergencyForwardTarget; note?: string }) =>
      post<EmergencyBulkForwardResult>(`${BASE}/forward-bulk`, input),
    onSuccess: (_result, input) => {
      for (const id of input.ids) void queryClient.invalidateQueries({ queryKey: getEmergencyLoanQueryKey(id) });
      afterWrite(queryClient);
    },
  });
};

/** A payment HR records on an active loan (cash / GPay / bank): the outstanding goes down, the remaining EMIs shorten,
 *  and the loan is completed at 0. */
export const useRecordEmergencyPayment = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      data,
    }: {
      id: number;
      data: {
        amount: number;
        paymentMethod: Exclude<EmergencyPaymentMethod, "payroll">;
        paidOn: string;
        notes?: string;
      };
    }) => post<EmergencyLoanDetail>(`${BASE}/${id}/payments`, data),
    onSuccess: (detail) => afterWrite(queryClient, detail),
  });
};

export const useUpdateEmergencyLoanSettings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: EmergencyLoanSettingsInput) =>
      customFetch<EmergencyLoanRules>(SETTINGS, { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(getEmergencyLoanSettingsQueryKey(), saved);
      // the page's summary line and the dialog's limits come with the list / the eligibility
      afterWrite(queryClient);
    },
  });
};
