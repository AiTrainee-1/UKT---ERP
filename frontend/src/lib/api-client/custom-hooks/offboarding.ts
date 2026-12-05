// offboarding: Staff Resignation & Offboarding Automation (Phase 3, 2026-11-28), see ./index.ts.
//
// HR side: backend/api/offboarding/ under /api/offboarding/ (require_hr, branch-scoped by the employee's unit; permission
// node `recruitment.resignations` (its pages under /hr/resignation/*) and its parts .requests .notice .clearance
// .interview .settlement .documents .approval .email .history; approval rights `resignation` (the existing one),
// `separation_confirm`, `settlement_approve`, `exit_feedback_view`; the settings are `recruitment.settings`).
// Public sides, called WITHOUT the HR login (the phase 1 `portalFetch`: credentials "omit", no Authorization, the session
// from the OTP gate in X-Portal-Session): the employee's exit portal /api/portal/offboarding/<token>/..., a department's
// clearance /api/portal/exit-clearance/<token>/... and an outside settlement reviewer /api/portal/settlement-review/...
//
// Salary rule (owner): settlement amounts come only to a login that may see salaries; otherwise the server sends them as
// null with `salaryHidden` (or refuses with 403 `salary_hidden`) and the pages say "Hidden: needs salary access".
//
// The shapes are the server's (backend/api/offboarding/serializers.py, settlement.py, portal_service.py). Everything
// builds on the HR Automation engine (./hr-automation.ts): emails, queue jobs, issued letters and activity keep that
// file's types; nothing of it is copied here.
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ApprovalProgress } from "@/lib/approval-workflow";
import { ApiError, customFetch, getApiOrigin } from "../custom-fetch";
import {
  invalidateHrAutomation,
  portalFetch,
  type AutomationActivityEntry,
  type HrEmailRow,
  type HrQueueJob,
  type IssuedLetter,
} from "./hr-automation";

const BASE = "/api/offboarding";

// ── The vocabulary (backend/api/offboarding/constants.py) ─────────────────────

/** ResignationRequest.offboarding_stage. The old `status` (pending / dept_approved / approved / rejected) keeps its
 *  meaning for the mobile app and the Employee Web App. */
export type OffboardingStage =
  | "submitted"
  | "under_review"
  | "md_review"
  | "accepted"
  | "notice_period"
  | "clearance"
  | "settlement"
  | "ready_for_separation"
  | "separated"
  | "completed"
  | "rejected"
  | "withdrawn"
  | "withdrawal_requested";

export type ResignationLegacyStatus = "pending" | "dept_approved" | "approved" | "rejected";
export type ResignationSource = "employee" | "hr_offline";
export type NoticeBasis = "calendar" | "working";
export type ClearanceStatus = "pending" | "cleared" | "issue_found" | "not_applicable";
export type HandoverItemStatus = "pending" | "handed_over" | "not_applicable";
export type SettlementStatus =
  "draft" | "hr_prepared" | "accounts_verified" | "auditor_reviewed" | "management_approved" | "paid" | "closed";
export type SettlementItemKind = "earning" | "deduction";
export type SettlementItemCode =
  | "earned_salary"
  | "current_month"
  | "arrears"
  | "leave_encashment"
  | "overtime"
  | "incentives"
  | "reimbursement"
  | "gratuity"
  | "bonus"
  | "advance_recovery"
  | "loan_recovery"
  | "emergency_loan_recovery"
  | "pf"
  | "esi"
  | "professional_tax"
  | "tds"
  | "notice_recovery"
  | "asset_recovery"
  | "other";
export type PaymentMode = "bank_transfer" | "cheque" | "cash" | "upi" | "other";
export type OffboardingDecision = "approve" | "reject";
/** The settlement chain's moves: HR submits the draft, each step approves or sends back, a paid one is closed. */
export type SettlementMove = "submit" | "approve" | "reject" | "close";
export type ExitRatingKey = "overall" | "environment" | "manager" | "salary" | "growth" | "balance" | "support";

/** The keys every query of the module starts with, so one call refreshes them all after a change. */
export const isOffboardingQuery = (q: { queryKey: readonly unknown[] }) =>
  typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(BASE);

/** A change to a resignation moves its emails, queue, letters and activity too: both modules' lists are refreshed. */
export const invalidateOffboarding = (client: QueryClient) =>
  Promise.all([client.invalidateQueries({ predicate: isOffboardingQuery }), invalidateHrAutomation(client)]);

function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** The server's own sentence for a refusal ({error} / {detail}), else `fallback`. */
export function offboardingErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown } | null;
    if (data && typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (data && typeof data.detail === "string" && data.detail.trim()) return data.detail.trim();
    if (err.status === 403) return "Your role may not do this.";
    if (err.status === 423) return "This part is locked.";
  }
  return fallback;
}

/** The refusal's machine code ({code} on the body: salary_hidden, validation_failed, open_resignation ...), or null. */
export function offboardingErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { code?: unknown } | null;
  return data && typeof data.code === "string" ? data.code : null;
}

/** The server refused because this login may not see salary figures (403 `salary_hidden`). */
export const isSalaryHidden = (err: unknown): boolean => offboardingErrorCode(err) === "salary_hidden";

/** The reasons a refusal lists (a failed separation's checks): their sentences. */
export function offboardingErrorReasons(err: unknown): string[] {
  if (!(err instanceof ApiError)) return [];
  const data = (err.data ?? null) as Record<string, unknown> | null;
  if (!data) return [];
  const out: string[] = [];
  for (const key of ["checks", "reasons", "missing", "problems"]) {
    const list = data[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string" && item.trim()) out.push(item.trim());
      else if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        if (o.ok === true) continue;
        const label = typeof o.label === "string" ? o.label.trim() : "";
        const detail = typeof o.detail === "string" ? o.detail.trim() : "";
        const sentence = label && detail ? `${label}: ${detail}` : label || detail;
        if (sentence) out.push(sentence);
      }
    }
  }
  return out;
}

// ── The people and the figures a row shows ────────────────────────────────────

export type OffboardingRef = { id: number; name: string };

/** The resigning employee (serializers.employee_json). */
export type OffboardingEmployee = {
  id: number;
  code: string;
  name: string;
  email: string | null;
  phone: string | null;
  /** "active" through the notice period; "inactive" once the separation is confirmed. */
  status: string;
  employmentType?: string;
  department: OffboardingRef | null;
  designation: { id: number; title: string } | null;
  branch: (OffboardingRef & { unit?: string | null }) | null;
  joinDate?: string | null;
};

/** The notice period's figures (records.notice_block): the row's and the detail's `notice`. */
export type OffboardingNotice = {
  days: number | null;
  basis: NoticeBasis;
  submittedOn: string | null;
  /** The date the employee asked for. */
  requested: string | null;
  /** The date the policy gives (resignation date + notice). */
  computed: string | null;
  /** The date HR confirmed (on approval, a change, an early release). */
  confirmed: string | null;
  /** The date that counts. */
  effective: string | null;
  totalDays: number | null;
  daysServed: number;
  daysLeft: number | null;
  /** 0-100. */
  percent: number;
  lwdReached: boolean;
  /** Shorter than the policy (a recovery may be suggested unless waived / released). */
  short: boolean;
  shortByDays: number;
  earlyRelease: boolean;
  earlyReleaseReason: string | null;
  earlyReleaseApprovedBy: string | null;
  noticeWaiver: boolean;
  noticeWaiverReason: string | null;
  noticeWaiverApprovedBy: string | null;
  /** Every change of the last working day. */
  history: OffboardingLwdChange[];
};

export type OffboardingLwdChange = {
  from: string | null;
  to: string | null;
  reason: string;
  kind?: string;
  by: string | null;
  at: string | null;
};

/** One department's clearance as a row shows it. */
export type OffboardingClearanceChip = {
  id: number;
  deptKey: string;
  label: string;
  status: ClearanceStatus;
  statusLabel?: string;
};

/** records.clearance_summary. */
export type OffboardingClearanceSummary = {
  total: number;
  cleared: number;
  notApplicable: number;
  issues: number;
  pending: number;
  decided: number;
  percent: number;
  requested: boolean;
  items: OffboardingClearanceChip[];
};

/** settlement.summary_json (a row's light block). */
export type OffboardingSettlementSummary = {
  exists: boolean;
  status: SettlementStatus | null;
  statusLabel: string;
  /** LWD + 2 working days (Code on Wages s.17(2)). */
  wagesDueDate: string | null;
  /** The wages' date has passed and the settlement is not paid. */
  wagesOverdue: boolean;
  gratuityDueDate?: string | null;
  /** Null when this login may not see salaries. */
  net: number | null;
  salaryHidden: boolean;
};

/** The next automatic email of a resignation, as the rows show it. */
export type OffboardingNextEmail = { id: number; emailType: string; label: string; dueAt: string | null } | null;

/** One resignation as the lists show it (serializers.request_row). */
export type ResignationRow = {
  id: number;
  /** "RES-2026-0012". */
  refNo: string;
  employee: OffboardingEmployee | null;
  employeeId: number;
  employeeName: string;
  employeeCode: string | null;
  reason: string;
  source: ResignationSource;
  /** The day it was handed in (YYYY-MM-DD). */
  submittedOn: string | null;
  createdAt: string | null;
  /** The old status the apps read. */
  status: ResignationLegacyStatus;
  stage: OffboardingStage;
  stageLabel: string;
  /** Who acts ("HOD / HR", "Departments" ...). */
  stageOwner: string;
  stageChangedAt: string | null;
  daysInStage: number;
  /** What is waiting, in a sentence. */
  pendingAction: string;
  mdStatus: "pending" | "approved" | "rejected" | null;
  /** The date that counts: confirmed, else computed, else requested. */
  lastWorkingDate: string | null;
  requestedLwd: string | null;
  computedLwd: string | null;
  confirmedLwd: string | null;
  lwdReached: boolean;
  notice: OffboardingNotice;
  earlyRelease: boolean;
  noticeWaiver: boolean;
  withdrawalRequested: boolean;
  handover: { submitted: boolean; submittedAt: string | null; hodAcknowledged: boolean };
  clearance: OffboardingClearanceSummary;
  interview: { submitted: boolean; submittedAt: string | null };
  settlement: OffboardingSettlementSummary;
  documentsIssued: number;
  acceptedAt: string | null;
  separatedAt: string | null;
  completedAt: string | null;
  nextEmail: OffboardingNextEmail;
  /** History rows only. */
  closedAt?: string | null;
};

export type ResignationList = {
  items: ResignationRow[];
  total: number;
  /** Resignations per stage, plus total / open (the filters' figures). */
  counts?: Record<string, number>;
  page?: number;
  pageSize?: number;
};

export type ResignationFilters = {
  /** One stage, several joined by commas, or a group: open | notice | review | exited. */
  stage?: string;
  q?: string;
  department?: number | null;
  branch?: number | null;
  source?: ResignationSource | "";
  /** "submitted" / "pending": the exit interview (the Exit interview tab). */
  interview?: "submitted" | "pending" | "";
  /** "pending": a department has not answered. */
  clearance?: "pending" | "";
  /** "pending": not paid yet · "prepared": a settlement exists. */
  settlement?: "pending" | "prepared" | "";
  /** Only resignations whose last working day has come. */
  lwdReached?: boolean;
  page: number;
  pageSize: number;
};

const filterQuery = (f: ResignationFilters) =>
  qs({
    stage: f.stage,
    q: f.q?.trim(),
    department: f.department,
    branch: f.branch,
    source: f.source,
    interview: f.interview,
    clearance: f.clearance,
    settlement: f.settlement,
    lwdReached: f.lwdReached ? "true" : undefined,
    page: f.page,
    pageSize: f.pageSize,
  });

export const resignationsKey = (filters: ResignationFilters) => [`${BASE}/requests`, filters] as const;

export const useResignations = (filters: ResignationFilters, enabled = true) =>
  useQuery<ResignationList>({
    queryKey: resignationsKey(filters),
    queryFn: () => customFetch<ResignationList>(`${BASE}/requests${filterQuery(filters)}`),
    enabled,
    placeholderData: (previous) => previous,
  });

export type OffboardingHistoryStatus = "separated" | "completed" | "rejected" | "withdrawn";

export const useOffboardingHistory = (
  filters: { stage?: OffboardingHistoryStatus | ""; q?: string; page: number; pageSize: number },
  enabled = true,
) =>
  useQuery<ResignationList>({
    queryKey: [`${BASE}/history`, filters],
    queryFn: () =>
      customFetch<ResignationList>(
        `${BASE}/history${qs({ stage: filters.stage, q: filters.q?.trim(), page: filters.page, pageSize: filters.pageSize })}`,
      ),
    enabled,
    placeholderData: (previous) => previous,
  });

// ── Overview ──────────────────────────────────────────────────────────────────

export type OffboardingTileKey =
  "approvalPending" | "noticePeriod" | "clearancePending" | "settlementPending" | "readyForSeparation" | "exited";

export type OffboardingPendingAction = {
  resignationId: number;
  refNo: string;
  employeeName: string;
  employeeCode: string;
  stage: OffboardingStage;
  stageLabel: string;
  /** What is waiting ("Approve or reject (HOD / HR)"). */
  action: string;
  since: string | null;
  daysInStage: number;
};

type WithRequest = { refNo?: string; employeeName?: string; employeeCode?: string };

export type OffboardingOverview = {
  /** Resignations per stage, plus total / open. */
  counts: Record<string, number>;
  /** The owner's figures: total, approvalPending, noticePeriod, clearancePending, settlementPending,
   *  readyForSeparation, exited. */
  tiles?: Partial<Record<OffboardingTileKey | "total", number>>;
  pendingActions: OffboardingPendingAction[];
  /** Last working day within 14 days. */
  leavingSoon?: {
    resignationId: number;
    refNo: string;
    employeeName: string;
    employeeCode: string;
    lastWorkingDate: string | null;
    stage: OffboardingStage;
  }[];
  /** Settlements whose wages' date has passed. */
  wagesOverdue?: { resignationId: number; refNo: string; employeeName: string; wagesDueDate: string | null }[];
  upcomingEmails?: (HrQueueJob & WithRequest)[];
  recentActivity?: (AutomationActivityEntry & WithRequest)[];
};

export const useOffboardingOverview = (enabled = true) =>
  useQuery<OffboardingOverview>({
    queryKey: [`${BASE}/overview`],
    queryFn: () => customFetch<OffboardingOverview>(`${BASE}/overview`),
    enabled,
  });

export type OffboardingAnalytics = {
  total: number;
  byStage: Record<string, number>;
  exited: number;
  byMonth: { month: string; count: number }[];
  byDepartment: { departmentId: number | null; name: string; resignations: number; exits: number }[];
  interviews: {
    responses: number;
    /** False without the right to read answers while fewer than `minimumResponses` came in (no one singled out). */
    shown: boolean;
    minimumResponses: number;
    ratings: Partial<Record<ExitRatingKey, { label: string; average: number | null; responses: number }>>;
    primaryReasons: { reason: string; label: string; count: number }[];
    wouldRejoin: { yes: number; no: number; unanswered: number } | null;
    wouldRecommend: { yes: number; no: number; unanswered: number } | null;
  };
  averageDaysToSeparation: number | null;
};

export const useOffboardingAnalytics = (enabled = true) =>
  useQuery<OffboardingAnalytics>({
    queryKey: [`${BASE}/analytics`],
    queryFn: () => customFetch<OffboardingAnalytics>(`${BASE}/analytics`),
    enabled,
  });

// ── Registration by HR (an offline resignation) ──────────────────────────────

export type OfflineResignationInput = {
  employeeId: number;
  reason: string;
  remarks: string;
  /** The day the resignation was handed in (YYYY-MM-DD). */
  submittedOn: string;
  requestedLwd: string | null;
  /** The written resignation (a PDF or photo). */
  evidence: File | null;
};

/** multipart/form-data: the fields as text, the evidence as its own "evidence" part. */
export function offlineResignationForm(input: OfflineResignationInput): FormData {
  const form = new FormData();
  form.append("employeeId", String(input.employeeId));
  form.append("reason", input.reason);
  form.append("remarks", input.remarks);
  form.append("submittedOn", input.submittedOn);
  if (input.requestedLwd) form.append("requestedLwd", input.requestedLwd);
  if (input.evidence) form.append("evidence", input.evidence, input.evidence.name);
  return form;
}

/** 201: the new resignation's details; 409 `open_resignation` when the employee already has one in progress. */
export const useRegisterOfflineResignation = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: OfflineResignationInput) =>
      customFetch<ResignationDetail>(`${BASE}/requests`, { method: "POST", body: offlineResignationForm(input) }),
    onSuccess: () => invalidateOffboarding(client),
  });
};

// ── One resignation ───────────────────────────────────────────────────────────

export type OffboardingFileInfo = { name: string; url?: string | null };

export type OffboardingHandoverItem = { item: string; handedTo: string; status: HandoverItemStatus };

/** serializers.handover_json. */
export type OffboardingHandover = {
  summary: string;
  items: OffboardingHandoverItem[];
  handedTo: { id: number; code: string; name: string } | null;
  submittedAt: string | null;
  submittedBy: string | null;
  /** "portal" (the employee) or "hr". */
  submittedVia: string | null;
  hodAcknowledgedBy: string | null;
  hodAcknowledgedAt: string | null;
};

/** serializers.clearance_task_json. */
export type OffboardingClearanceTask = {
  id: number;
  deptKey: string;
  label: string;
  instructions: string;
  assigneeName: string | null;
  assigneeEmail: string | null;
  required: boolean;
  custom: boolean;
  status: ClearanceStatus;
  statusLabel: string;
  remarks: string;
  file: OffboardingFileInfo | null;
  decidedBy: string | null;
  decidedVia: string | null;
  decidedAt: string | null;
  /** The department's secure link went out. */
  requestedAt: string | null;
  reminderCount: number;
};

export type ExitInterviewAnswers = {
  ratings: Partial<Record<ExitRatingKey, number>>;
  primaryReason: string;
  primaryReasonLabel: string;
  reasons: string[];
  suggestions: string;
  wouldRejoin: boolean | null;
  wouldRecommend: boolean | null;
  submittedVia?: string;
};

/** serializers.interview_json. Confidential: `answers` only for a login with the right to read them (`canRead`). */
export type ExitInterview = {
  enabled: boolean;
  submitted: boolean;
  submittedAt: string | null;
  confidential: boolean;
  canRead: boolean;
  answers: ExitInterviewAnswers | null;
};

/** settlement.item_json. `amount` and `basis` are null for a login that may not see salaries. */
export type FinalSettlementItem = {
  id?: number;
  kind: SettlementItemKind;
  code: SettlementItemCode | string;
  label: string;
  amount: number | null;
  source: "auto" | "manual";
  /** How it was worked out ("CL balance 4 days × ₹1,000 daily rate"). */
  basis: string | null;
  editable: boolean;
  /** False for a suggested recovery HR still has to confirm (an outstanding advance / loan). */
  confirmed: boolean;
  note: string;
  sort: number;
};

/** settlement.settlement_json: `exists` false before Prepare (the due dates are already known once accepted). */
export type FinalSettlement = {
  exists: boolean;
  id?: number;
  status: SettlementStatus | null;
  statusLabel?: string;
  /** Every status the chain from Settings passes, in order. */
  pipeline?: { status: SettlementStatus; label: string }[];
  /** The chain step waiting now (external: an outside address reached by a secure link). */
  nextStep?: { key: string; label: string; external: boolean } | null;
  /** Every enabled step is done (ready to pay). */
  approved?: boolean;
  lwd?: string | null;
  wagesDueDate: string | null;
  wagesOverdue?: boolean;
  gratuityEligible?: boolean;
  gratuityDueDate: string | null;
  /** Null when this login may not see salaries. */
  totals?: { earnings: number; deductions: number; net: number } | null;
  items?: FinalSettlementItem[];
  /** Suggested recoveries still to confirm (the draft cannot be submitted until 0). */
  unconfirmedCount?: number;
  paymentMode?: string | null;
  paymentRef?: string | null;
  paidAt?: string | null;
  paidRecordedBy?: string | null;
  history?: { stage: string; by: string | null; at: string | null; comment: string }[];
  preparedBy?: string | null;
  preparedAt?: string | null;
  notes?: string;
  salaryHidden: boolean;
};

export type OffboardingTask = {
  id: number;
  key: string;
  label: string;
  status: "open" | "done";
  doneBy?: string | null;
  doneAt?: string | null;
  notes: string;
};

/** One of the separation checks (the owner's "Final Employee Separation" list; records.validation). */
export type OffboardingCheck = {
  key: string;
  label: string;
  ok: boolean;
  detail?: string | null;
  /** May go ahead with a reason instead (the personal email). */
  waivable?: boolean;
  /** Needs a recorded reason to pass (pending clearance). */
  needsNote?: boolean;
};

export type OffboardingStageDuration = {
  stage: OffboardingStage | string;
  label: string;
  from: string | null;
  to: string | null;
  by: string;
  days: number;
  current: boolean;
};

/** What the server allows on this resignation now (serializers.allowed_actions). */
export type OffboardingActionKey =
  | "compose"
  | "approve"
  | "reject"
  | "mdDecision"
  | "changeLwd"
  | "earlyRelease"
  | "noticeWaiver"
  | "requestWithdrawal"
  | "decideWithdrawal"
  | "withdraw"
  | "handover"
  | "clearance"
  | "resendClearance"
  | "prepareSettlement"
  | "editSettlement"
  | "submitSettlement"
  | "advanceSettlement"
  | "markPaid"
  | "closeSettlement"
  | "issueLetters"
  | "sendPortalLink"
  | "confirmSeparation"
  | "canConfirmSeparation"
  | "complete"
  | "readInterview"
  | "salaryVisible";

export type ResignationDetail = {
  request: ResignationRow & {
    hrRemarks: string;
    registeredBy: string | null;
    evidence: OffboardingFileInfo | null;
    surveyAnswers: string[];
    personalEmail: string | null;
    personalPhone: string | null;
    personalEmailVerified: boolean;
    stageHistory: { stage: string; at: string | null; by: string | null }[];
    md: { status: string | null; by: string | null; at: string | null; comment: string | null; required: boolean };
    withdrawal: {
      requestedAt: string | null;
      reason: string | null;
      requestedBy: string | null;
      comment: string | null;
      withdrawnAt: string | null;
      withdrawnBy: string | null;
    };
    acceptedBy: string | null;
    separatedBy: string | null;
    separationEffectiveDate: string | null;
    completedBy: string | null;
    hrComment?: string | null;
    deptHeadComment?: string | null;
  };
  employee: OffboardingEmployee & {
    hod: { employeeId: number; name: string } | null;
    reportingManager: string | null;
    /** What the employee heads (the separation asks HR to reassign it, or "reassign later"). */
    headOf: { kind: string; id: number | null; name: string }[];
  };
  approval: ApprovalProgress | null;
  notice: OffboardingNotice;
  handover: OffboardingHandover | null;
  clearance: OffboardingClearanceTask[];
  clearanceSummary: OffboardingClearanceSummary;
  interview: ExitInterview;
  settlement: FinalSettlement;
  letters: IssuedLetter[];
  /** Exit documents issued / expected from Settings (letters on accept + on separation). */
  documents: { issued: number; expected: number; expectedKeys: string[] };
  tasks: OffboardingTask[];
  portal: {
    linkActive: boolean;
    linkExpiresAt: string | null;
    firstOpenedAt: string | null;
    lastOpenedAt: string | null;
    openCount: number;
    verifiedAt: string | null;
    email: string | null;
  } | null;
  timeline: AutomationActivityEntry[];
  emails: HrEmailRow[];
  queue: HrQueueJob[];
  nextEmail: HrQueueJob | null;
  daysInStage: number;
  stageDurations: OffboardingStageDuration[];
  /** The separation checks (empty before the acceptance). */
  validation: OffboardingCheck[];
  separationChecks?: Record<string, unknown>;
  allowedActions: Partial<Record<OffboardingActionKey, boolean>>;
};

export const resignationKey = (id: number | null) => [`${BASE}/requests/detail`, id] as const;

export const useResignation = (id: number | null) =>
  useQuery<ResignationDetail>({
    queryKey: resignationKey(id),
    queryFn: () => customFetch<ResignationDetail>(`${BASE}/requests/${id}`),
    enabled: id != null && id > 0,
  });

/** A change answers the resignation's new details (most endpoints); the page reads the detail again either way. */
function requestMutation<TInput, TResult = ResignationDetail>(
  build: (input: TInput) => { path: string; method?: string; body?: unknown },
) {
  return () => {
    const client = useQueryClient();
    return useMutation({
      mutationFn: (input: TInput) => {
        const { path, method = "POST", body } = build(input);
        return customFetch<TResult>(`${BASE}${path}`, {
          method,
          body: body instanceof FormData ? body : body === undefined ? "{}" : JSON.stringify(body),
        });
      },
      onSettled: () => invalidateOffboarding(client),
    });
  };
}

/** HR's step of the existing resignation workflow (a rejection needs its reason); an approval may confirm the last
 *  working day. */
export const useDecideResignation = requestMutation(
  ({
    id,
    decision,
    comment,
    lastWorkingDate,
  }: {
    id: number;
    decision: OffboardingDecision;
    comment: string;
    lastWorkingDate?: string | null;
  }) => ({
    path: `/requests/${id}/decision`,
    body: { decision, comment, ...(lastWorkingDate ? { lastWorkingDate } : {}) },
  }),
);

/** Management's decision recorded by HR (only while it waits for management, Settings require_md_approval). */
export const useMdDecideResignation = requestMutation(
  ({
    id,
    decision,
    comment,
    lastWorkingDate,
  }: {
    id: number;
    decision: OffboardingDecision;
    comment: string;
    lastWorkingDate?: string | null;
  }) => ({
    path: `/requests/${id}/md-decision`,
    body: { decision, comment, ...(lastWorkingDate ? { lastWorkingDate } : {}) },
  }),
);

/** A new last working date with its reason: every scheduled email is planned again. */
export const useChangeResignationLwd = requestMutation(
  ({ id, date, reason }: { id: number; date: string; reason: string }) => ({
    path: `/requests/${id}/lwd`,
    body: { date, reason },
  }),
);

/** An authorised shorter notice: the earlier last working date, no notice recovery. */
export const useEarlyRelease = requestMutation(
  ({ id, date, reason }: { id: number; date: string; reason: string }) => ({
    path: `/requests/${id}/early-release`,
    body: { date, reason },
  }),
);

/** An authorised waiver of the notice (or `waive: false` to withdraw it): no notice recovery in the settlement. */
export const useNoticeWaiver = requestMutation(
  ({ id, reason, waive = true }: { id: number; reason: string; waive?: boolean }) => ({
    path: `/requests/${id}/notice-waiver`,
    body: { reason, waive },
  }),
);

/** request: HR records the employee's wish to withdraw · approve: withdrawn (every exit task and email cancelled, the
 *  employee stays) · reject: the exit goes on. A reason is needed except to approve a waiting request. */
export const useWithdrawal = requestMutation(
  ({ id, action, reason }: { id: number; action: "request" | "approve" | "reject"; reason: string }) => ({
    path: `/requests/${id}/withdrawal`,
    body: { action, reason },
  }),
);

export type HandoverInput = {
  summary: string;
  items: OffboardingHandoverItem[];
  handedToId?: number | null;
  /** The Department Head's acknowledgement, recorded by HR (locks it for the employee). */
  acknowledge?: boolean;
};

/** Answers {handover, validation}; the page reads the detail again. */
export const useSaveHandover = requestMutation<HandoverInput & { id: number }, unknown>(({ id, ...body }) => ({
  path: `/requests/${id}/handover`,
  method: "PUT",
  body,
}));

/** generate: make the department tasks from Settings · regenerate: make them again · send: every pending department its
 *  request now · add: one more department for this employee. Answers {tasks, summary, stage}. */
export const useClearanceAction = requestMutation<
  {
    id: number;
    action: "generate" | "regenerate" | "send" | "add";
    label?: string;
    email?: string;
    assigneeName?: string;
    instructions?: string;
  },
  unknown
>(({ id, ...body }) => ({ path: `/requests/${id}/clearance`, body }));

/** HR records a department's answer on its behalf (answers the task). */
export const useDecideClearanceTask = requestMutation<
  { id: number; taskId: number; status: ClearanceStatus; remarks: string },
  OffboardingClearanceTask
>(({ id, taskId, status, remarks }) => ({ path: `/requests/${id}/clearance/${taskId}`, body: { status, remarks } }));

/** A new secure link to the department (optionally to another address); the one sent before stops working. */
export const useResendClearanceTask = requestMutation<
  { id: number; taskId: number; email?: string },
  OffboardingClearanceTask
>(({ id, taskId, email }) => ({ path: `/requests/${id}/clearance/${taskId}/resend`, body: email ? { email } : {} }));

export const settlementKey = (id: number | null) => [`${BASE}/requests/settlement`, id] as const;

/** The settlement with amounts (403 salary_hidden for a login that may not see salaries). */
export const useFinalSettlement = (id: number | null, enabled = true) =>
  useQuery<FinalSettlement>({
    queryKey: settlementKey(id),
    queryFn: () => customFetch<FinalSettlement>(`${BASE}/requests/${id}/settlement`),
    enabled: enabled && id != null && id > 0,
    retry: false,
  });

/** Works the settlement out from the existing modules (nothing is written to payroll); again while a draft = start over. */
export const usePrepareSettlement = requestMutation<{ id: number }, FinalSettlement>(({ id }) => ({
  path: `/requests/${id}/settlement/prepare`,
}));

/** The draft's edits: [{id?, kind, code, label, amount, confirmed?, note?, remove?}] and why. */
export type SettlementItemChange = {
  id?: number;
  kind: SettlementItemKind;
  code: string;
  label: string;
  amount: number | null;
  basis?: string;
  confirmed?: boolean;
  note?: string;
  remove?: boolean;
};

export const useSaveSettlementItems = requestMutation<
  { id: number; items: SettlementItemChange[]; note: string },
  FinalSettlement
>(({ id, items, note }) => ({ path: `/requests/${id}/settlement/items`, method: "PUT", body: { items, note } }));

/** submit (HR, a draft) · approve / reject (a chain step: the approval right settlement_approve) · close (a paid one). */
export const useAdvanceSettlement = requestMutation<
  { id: number; decision: SettlementMove; comment: string },
  FinalSettlement
>(({ id, decision, comment }) => ({ path: `/requests/${id}/settlement/advance`, body: { decision, comment } }));

export const useMarkSettlementPaid = requestMutation<
  { id: number; mode: PaymentMode; ref: string; date: string; comment?: string },
  FinalSettlement
>(({ id, ...body }) => ({ path: `/requests/${id}/settlement/paid`, body }));

/** The F&F bank file (an .xlsx in the Salary Slip page's bank format), as a Blob. */
export const fetchSettlementBankFile = (id: number) =>
  customFetch<Blob>(`${BASE}/requests/${id}/settlement/bank-file`, { responseType: "blob" });

/** Issues exit letters from templates (salary letters need salary access) and, with `send`, emails them. Answers the
 *  issued letters. */
export const useIssueOffboardingLetters = requestMutation<
  { id: number; templateKeys: string[]; send: boolean },
  IssuedLetter[]
>(({ id, templateKeys, send }) => ({ path: `/requests/${id}/letters`, body: { templateKeys, send } }));

/** An issued letter's PDF through the module (salary letters: 403 salary_hidden without salary access). */
export const fetchOffboardingLetterPdf = (id: number, letterId: number) =>
  customFetch<Blob>(`${BASE}/requests/${id}/letters/${letterId}/pdf`, { responseType: "blob" });

/** A new exit portal link (to `email`, else the verified personal email, else the employee's); the old one stops. */
export const useSendExitPortalLink = requestMutation(({ id, email }: { id: number; email?: string }) => ({
  path: `/requests/${id}/portal-link`,
  body: email ? { email } : {},
}));

/** separation_validation_view. */
export type SeparationValidation = {
  checks: OffboardingCheck[];
  /** Every check passes (the server decides again on confirm). */
  ok: boolean;
  stage: OffboardingStage;
  employee: { status: string; newStatus: string };
  effectiveDate: string | null;
  /** The HR attendance page of this employee (to review the final attendance). */
  attendanceLink: string;
  separated: boolean;
  /** This login holds the approval right separation_confirm. */
  canConfirm: boolean;
};

/** The checks as they would read with a clearance note / reassign later (the query), so the dialog shows them live. */
export const useSeparationValidation = (
  id: number | null,
  opts: { clearanceNote?: string; reassignLater?: boolean } = {},
  enabled = true,
) =>
  useQuery<SeparationValidation>({
    queryKey: [`${BASE}/requests/separation`, id, opts.clearanceNote?.trim() ?? "", !!opts.reassignLater],
    queryFn: () =>
      customFetch<SeparationValidation>(
        `${BASE}/requests/${id}/separation/validation${qs({
          clearanceNote: opts.clearanceNote?.trim() || undefined,
          reassignLater: opts.reassignLater ? "true" : undefined,
        })}`,
      ),
    enabled: enabled && id != null && id > 0,
    placeholderData: (previous) => previous,
  });

/** Ticks (or clears) a check HR confirms by hand: the final attendance review. */
export const useRecordSeparationCheck = requestMutation<
  { id: number; check: "attendance_reviewed"; done: boolean },
  SeparationValidation
>(({ id, check, done }) => ({ path: `/requests/${id}/separation/validation`, body: { check, done } }));

export type SeparationInput = {
  id: number;
  /** Why clearance items are still pending (owner: a dispute must not block a lawful exit). */
  clearanceNote?: string;
  /** Confirm although the employee still heads a department (a task is made to reassign it). */
  reassignLater?: boolean;
  attendanceReviewed?: boolean;
  /** A check passed with a reason instead (only personal_email_verified). */
  waivers?: { personal_email_verified?: string };
};

/** "Confirm Employee Separation" (approval right separation_confirm): one transaction, safe to repeat. 409
 *  validation_failed with the failing `checks`. */
export const useConfirmSeparation = requestMutation<
  SeparationInput,
  ResignationDetail & { alreadySeparated?: boolean }
>(({ id, ...body }) => ({ path: `/requests/${id}/separation`, body }));

/** Closes the offboarding (the farewell email); a reason is needed while the settlement is not paid. */
export const useCompleteOffboarding = requestMutation(({ id, reason }: { id: number; reason?: string }) => ({
  path: `/requests/${id}/complete`,
  body: reason ? { reason } : {},
}));

export const useUpdateOffboardingTask = requestMutation<
  { id: number; taskId: number; status: "open" | "done"; notes?: string },
  OffboardingTask
>(({ id, taskId, status, notes }) => ({
  path: `/requests/${id}/tasks/${taskId}`,
  body: { status, ...(notes !== undefined ? { notes } : {}) },
}));

/** The written resignation an offline registration came with, as a Blob (served only to a signed-in HR login). */
export const fetchResignationEvidence = (id: number) =>
  customFetch<Blob>(`${BASE}/requests/${id}/evidence`, { responseType: "blob" });

/** A department's uploaded proof, as a Blob. */
export const fetchClearanceFile = (id: number, taskId: number) =>
  customFetch<Blob>(`${BASE}/requests/${id}/clearance/${taskId}/file`, { responseType: "blob" });

// ── Settings ──────────────────────────────────────────────────────────────────

export type ClearanceDepartment = {
  key: string;
  label: string;
  email: string;
  /** The reporting Department Head: the address comes from User Management, not from here. */
  auto: boolean;
  /** Must clear before the separation (a pending one then needs a recorded reason). */
  required: boolean;
  instructions: string;
  /** Who is asked (shown in the request email). */
  contactName?: string;
};

export type NoticeByDesignation = { designationId: number; days: number; designationTitle?: string | null };

export type OffboardingReminderOffsets = {
  handover: number;
  clearance: number;
  exitInterview: number;
  pendingClearance: number;
  finalDay: number;
};

/** One step after HR's: Accounts, the auditor, management (each on / off; an email = an outside reviewer's link). */
export type SettlementChainStep = {
  key: "accounts" | "auditor" | "management" | string;
  label: string;
  enabled: boolean;
  email: string;
};

export type OffboardingSettings = {
  enabled: boolean;
  staffOnly: boolean;
  defaultNoticeDays: number;
  noticeByDesignation: NoticeByDesignation[];
  noticeBasis: NoticeBasis;
  requireMdApproval: boolean;
  /** The approval kinds that may approve an early release / a notice waiver ("" = the resignation right). */
  earlyReleaseRight: string;
  waiverRight: string;
  clearanceDepartments: ClearanceDepartment[];
  exitInterviewEnabled: boolean;
  reminderOffsets: OffboardingReminderOffsets;
  approvalReminderHours: number;
  settlementChain: SettlementChainStep[];
  leaveEncashmentEnabled: boolean;
  compEncashmentEnabled: boolean;
  gratuityMinYears: number;
  /** "six_months": a part year of 6 months or more counts · "completed": completed years only. */
  gratuityRounding: string;
  wagesDueWorkingDays: number;
  gratuityDueDays: number;
  exitPortalDays: number;
  separationReminder: boolean;
  lettersOnSubmit: string[];
  lettersOnAccept: string[];
  lettersOnSeparation: string[];
  updatedBy?: string | null;
  updatedAt?: string | null;
  /** The offboarding letter templates the pickers offer. */
  letterTemplates?: { key: string; name: string; salaryRelated: boolean; isActive: boolean }[];
  /** The approval kinds the early release / waiver pickers offer. */
  approvalKinds?: { key: string; label: string }[];
  noticeBases?: string[];
  reminderKeys?: string[];
  chainSteps?: { key: string; label: string }[];
  gratuityRoundings?: string[];
  /** Each number's allowed range. */
  limits?: Record<string, { min: number; max: number }>;
  approvalRights?: { kind: string; label: string; managedIn: string }[];
  /** This login may change them (Edit on recruitment.settings, not a branch login). */
  canChange?: boolean;
};

export type OffboardingSettingsInput = Omit<
  OffboardingSettings,
  | "staffOnly"
  | "updatedBy"
  | "updatedAt"
  | "letterTemplates"
  | "approvalKinds"
  | "noticeBases"
  | "reminderKeys"
  | "chainSteps"
  | "gratuityRoundings"
  | "limits"
  | "approvalRights"
  | "canChange"
>;

export const OFFBOARDING_SETTINGS_KEY = [`${BASE}/settings`] as const;

export const useOffboardingSettings = (enabled = true) =>
  useQuery<OffboardingSettings>({
    queryKey: OFFBOARDING_SETTINGS_KEY,
    queryFn: () => customFetch<OffboardingSettings>(`${BASE}/settings`),
    enabled,
    staleTime: 60_000,
  });

export const useUpdateOffboardingSettings = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<OffboardingSettingsInput>) =>
      customFetch<OffboardingSettings>(`${BASE}/settings`, { method: "PUT", body: JSON.stringify(data) }),
    onSuccess: (data) => client.setQueryData(OFFBOARDING_SETTINGS_KEY, data),
  });
};

// ── The employee's exit portal (no HR login) ─────────────────────────────────

const exitPortalPath = (token: string) => `/api/portal/offboarding/${encodeURIComponent(token)}`;

export type ExitPortalDocument = { id: number; title: string; refNo: string; issuedAt: string | null };

/** The exit portal's whole state (portal_service.state); every change answers it again. */
export type ExitPortalState = {
  employee: {
    name: string;
    firstName: string;
    code: string;
    designation: string | null;
    department: string | null;
    unit: string | null;
  };
  resignation: {
    refNo: string;
    submittedOn: string | null;
    reason: string;
    status: string;
    stage: OffboardingStage;
    stageLabel: string;
    /** The approval steps ("Department Head", "HR", "Management") with how each went. */
    approvals: { label: string; state: string | null; at: string | null }[];
    accepted: boolean;
    acceptedAt: string | null;
    requestedLwd: string | null;
    lastWorkingDate: string | null;
    lwdConfirmed: boolean;
    noticeDays: number | null;
    separated: boolean;
    separatedAt: string | null;
    withdrawalRequested: boolean;
    canRequestWithdrawal: boolean;
  };
  handover: {
    summary: string;
    items: OffboardingHandoverItem[];
    submittedAt: string | null;
    hodAcknowledged: boolean;
    hodAcknowledgedAt: string | null;
    editable: boolean;
    itemStatuses: HandoverItemStatus[];
  };
  /** Statuses only: the departments' remarks stay with HR. */
  clearance: {
    total: number;
    cleared: number;
    pending: number;
    percent: number;
    items: { label: string; status: ClearanceStatus; statusLabel: string }[];
  };
  interview: {
    enabled: boolean;
    /** Open to fill in now. */
    available: boolean;
    submitted: boolean;
    submittedAt: string | null;
    ratings: { key: ExitRatingKey; label: string }[];
    reasons: { key: string; label: string }[];
    confidentialNote: string;
  };
  contact: {
    personalEmail: string;
    personalPhone: string;
    verified: boolean;
    verifiedAt: string | null;
    /** A new address waiting for its code (partly hidden). */
    pendingEmail: string | null;
  };
  /** Only the employee's own figures, once management approved them (a draft is never shown). */
  settlement: {
    status: SettlementStatus | null;
    statusLabel: string;
    visible: boolean;
    wagesDueDate?: string | null;
    paidAt?: string | null;
    paymentMode?: string | null;
    paymentRef?: string | null;
    items?: { kind: SettlementItemKind; label: string; amount: number }[];
    totals?: { earnings: number; deductions: number; net: number };
  };
  documents: ExitPortalDocument[];
  queries: { subject: string; sentAt: string | null }[];
  /** "Asha, 90000 00000, hr@example.com" (Settings -> HR Contact) or "". */
  hrContact: string;
};

export type ExitContactResult = {
  verified?: boolean;
  phoneSaved?: boolean;
  codeSent?: boolean;
  email?: string;
  expiresInMinutes?: number;
};

export const exitPortalKey = (token: string, session: string) => ["portal-offboarding", token, session] as const;

export const useExitPortalState = (token: string, session: string) =>
  useQuery<ExitPortalState>({
    queryKey: exitPortalKey(token, session),
    queryFn: () => portalFetch<ExitPortalState>(`${exitPortalPath(token)}/state`, { session }),
    enabled: token.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

export const saveExitHandover = (
  token: string,
  session: string,
  body: { summary: string; items: OffboardingHandoverItem[] },
) =>
  portalFetch<ExitPortalState>(`${exitPortalPath(token)}/handover`, {
    method: "PUT",
    body: JSON.stringify(body),
    session,
  });

export type ExitInterviewInput = {
  ratings: Record<ExitRatingKey, number>;
  primaryReason: string;
  reasons: string[];
  suggestions: string;
  wouldRejoin: boolean | null;
  wouldRecommend: boolean | null;
};

/** 400 `ratings` with `errors` {key: sentence} when a question is not rated. */
export const submitExitInterview = (token: string, session: string, body: ExitInterviewInput) =>
  portalFetch<ExitPortalState>(`${exitPortalPath(token)}/interview`, {
    method: "POST",
    body: JSON.stringify(body),
    session,
  });

/** {personalEmail, personalPhone}: the phone is saved, a new email gets a code there (`contactResult.codeSent`);
 *  {code}: verifies the waiting email. */
export const saveExitContact = (
  token: string,
  session: string,
  body: { personalEmail?: string; personalPhone?: string } | { code: string },
) =>
  portalFetch<ExitPortalState & { contactResult?: ExitContactResult }>(`${exitPortalPath(token)}/contact`, {
    method: "PUT",
    body: JSON.stringify(body),
    session,
  });

export const raiseExitQuery = (token: string, session: string, body: { subject: string; message: string }) =>
  portalFetch<ExitPortalState & { queryResult?: { sent: boolean } }>(`${exitPortalPath(token)}/query`, {
    method: "POST",
    body: JSON.stringify(body),
    session,
  });

/** The employee asks to withdraw the resignation (HR decides). */
export const requestExitWithdrawal = (token: string, session: string, reason: string) =>
  portalFetch<ExitPortalState>(`${exitPortalPath(token)}/withdrawal`, {
    method: "POST",
    body: JSON.stringify({ reason }),
    session,
  });

/** The portal's file fetch (a document's PDF): no HR login, no cookies. */
async function portalBlob(path: string, session: string): Promise<Blob> {
  const url = `${getApiOrigin()}${path}`;
  const response = await fetch(url, {
    headers: session ? { "X-Portal-Session": session } : {},
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok) {
    let data: unknown = null;
    try {
      data = JSON.parse(await response.text());
    } catch {
      data = null;
    }
    throw new ApiError(response, data, { method: "GET", url });
  }
  return response.blob();
}

export const fetchExitDocumentPdf = (token: string, session: string, documentId: number) =>
  portalBlob(`${exitPortalPath(token)}/documents/${documentId}/pdf`, session);

// ── A department's clearance portal (no HR login) ────────────────────────────

/** The gate (link / code / verify) is the phase 1 engine's, under the PURPOSE "exit_clearance"; the portal's own calls
 *  are /api/portal/exit-clearance/<token>/... (the server answers both spellings). */
export const EXIT_CLEARANCE_PURPOSE = "exit_clearance";
const clearancePortalPath = (token: string) => `/api/portal/exit-clearance/${encodeURIComponent(token)}`;

export type ClearancePortalTask = {
  id: number;
  deptKey: string;
  label: string;
  instructions: string;
  status: ClearanceStatus;
  statusLabel: string;
  remarks: string;
  decidedBy: string | null;
  decidedAt: string | null;
  file: { name: string } | null;
};

/** portal_service.clearance_state. */
export type ClearancePortalState = {
  employee: {
    name: string;
    firstName: string;
    code: string;
    designation: string | null;
    department: string | null;
    unit: string | null;
    lastWorkingDate: string | null;
    refNo: string;
    separated: boolean;
  };
  department: { key: string; label: string; contact: string | null };
  tasks: ClearancePortalTask[];
  statuses: { key: ClearanceStatus; label: string }[];
  canDecide: boolean;
};

export const clearancePortalKey = (token: string, session: string) =>
  ["portal-exit-clearance", token, session] as const;

export const useClearancePortalState = (token: string, session: string) =>
  useQuery<ClearancePortalState>({
    queryKey: clearancePortalKey(token, session),
    queryFn: () => portalFetch<ClearancePortalState>(`${clearancePortalPath(token)}/state`, { session }),
    enabled: token.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

/** One task's answer (with the representative's name); multipart when a file goes with it (the field "file"). */
export function decideClearancePortalTask(
  token: string,
  session: string,
  input: { taskId: number; status: ClearanceStatus; remarks: string; name: string; file: File | null },
) {
  let body: BodyInit;
  if (input.file) {
    const form = new FormData();
    form.append("taskId", String(input.taskId));
    form.append("status", input.status);
    form.append("remarks", input.remarks);
    form.append("name", input.name);
    form.append("file", input.file, input.file.name);
    body = form;
  } else {
    body = JSON.stringify({ taskId: input.taskId, status: input.status, remarks: input.remarks, name: input.name });
  }
  return portalFetch<ClearancePortalState>(`${clearancePortalPath(token)}/decide`, { method: "POST", body, session });
}

// ── An outside settlement reviewer's portal (no HR login) ────────────────────

/** The gate uses the PURPOSE "settlement_review"; the portal's calls are /api/portal/settlement-review/<token>/... */
export const SETTLEMENT_REVIEW_PURPOSE = "settlement_review";
const reviewPortalPath = (token: string) => `/api/portal/settlement-review/${encodeURIComponent(token)}`;

/** portal_service.review_state: the settlement with its amounts (the reviewer is sent it to check them). */
export type SettlementReviewState = {
  employee: Omit<ClearancePortalState["employee"], "separated">;
  settlement: FinalSettlement;
  step: { key: string; label: string } | null;
  canDecide: boolean;
};

export const settlementReviewKey = (token: string, session: string) =>
  ["portal-settlement-review", token, session] as const;

export const useSettlementReviewState = (token: string, session: string) =>
  useQuery<SettlementReviewState>({
    queryKey: settlementReviewKey(token, session),
    queryFn: () => portalFetch<SettlementReviewState>(`${reviewPortalPath(token)}/state`, { session }),
    enabled: token.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

export const decideSettlementReview = (
  token: string,
  session: string,
  body: { decision: OffboardingDecision; comment: string },
) =>
  portalFetch<SettlementReviewState>(`${reviewPortalPath(token)}/decide`, {
    method: "POST",
    body: JSON.stringify(body),
    session,
  });
