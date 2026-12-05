// Staff Offboarding's own rules on the HR side (Phase 3, 2026-11-28): the stage words, tones and owners, the Overview
// tiles, the notice figures, the clearance and settlement words, the settlement editor's sums, what may be done at each
// stage, the offline registration's checks and the separation checks. Pure, so they are tested without the pages.
import { isHrAutomationQuery, isOffboardingQuery } from "@/lib/api-client/custom-hooks";
import type {
  ClearanceStatus,
  ExitRatingKey,
  FinalSettlement,
  FinalSettlementItem,
  NoticeBasis,
  OffboardingActionKey,
  OffboardingCheck,
  OffboardingOverview,
  OffboardingSettings,
  OffboardingStage,
  OffboardingTileKey,
  ResignationDetail,
  ResignationRow,
  SettlementItemCode,
  SettlementStatus,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";

export { daysText, formatDate, rupees, todayIso } from "../onboarding/logic";

/** Every query the offboarding pages read (their own and the engine's emails, queue, letters and activity). */
export const isOffboardingPageQuery = (q: { queryKey: readonly unknown[] }) =>
  isOffboardingQuery(q) || isHrAutomationQuery(q);

// ── stages ──

export const STAGE_LABEL: Record<OffboardingStage, string> = {
  submitted: "Submitted",
  under_review: "Under review",
  md_review: "Management review",
  accepted: "Accepted",
  notice_period: "Serving notice",
  clearance: "Clearance pending",
  settlement: "Settlement pending",
  ready_for_separation: "Ready for separation",
  separated: "Separated",
  completed: "Offboarding completed",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  withdrawal_requested: "Withdrawal requested",
};

export const STAGE_ORDER = Object.keys(STAGE_LABEL) as OffboardingStage[];

export const STAGE_TONE: Record<OffboardingStage, Tone> = {
  submitted: "info",
  under_review: "warning",
  md_review: "accent",
  accepted: "info",
  notice_period: "info",
  clearance: "caution",
  settlement: "accent",
  ready_for_separation: "warning",
  separated: "success",
  completed: "success",
  rejected: "danger",
  withdrawn: "neutral",
  withdrawal_requested: "caution",
};

/** Who has to act at each stage. */
export const STAGE_OWNER: Record<OffboardingStage, string> = {
  submitted: "System",
  under_review: "Department Head / HR",
  md_review: "Management",
  accepted: "HR",
  notice_period: "Employee",
  clearance: "Departments",
  settlement: "HR / Accounts",
  ready_for_separation: "HR",
  separated: "HR",
  completed: "Completed",
  rejected: "Closed",
  withdrawn: "Closed",
  withdrawal_requested: "HR",
};

/** What is waiting at each stage, in a sentence (the header's "Pending" line). */
export const STAGE_NEXT: Record<OffboardingStage, string> = {
  submitted: "The acknowledgement and the review request are about to go out",
  under_review: "Review the resignation (Department Head, then HR)",
  md_review: "Waiting for management's decision",
  accepted: "Start the notice period: clearance, handover and reminders",
  notice_period: "The employee serves the notice and hands over the work",
  clearance: "Waiting for the departments' clearance",
  settlement: "Prepare and approve the full and final settlement",
  ready_for_separation: "Confirm the employee separation",
  separated: "Finish the settlement and the exit documents",
  completed: "Closed",
  rejected: "Closed",
  withdrawn: "Closed",
  withdrawal_requested: "Decide the employee's withdrawal request",
};

export const stageLabel = (stage: string | null | undefined): string =>
  stage ? (STAGE_LABEL[stage as OffboardingStage] ?? stage) : "—";

export const CLOSED: readonly OffboardingStage[] = ["completed", "rejected", "withdrawn"];
export const REVIEW: readonly OffboardingStage[] = ["submitted", "under_review", "md_review"];
export const NOTICE: readonly OffboardingStage[] = ["accepted", "notice_period", "clearance", "settlement"];
export const AFTER_ACCEPT: readonly OffboardingStage[] = [
  "accepted",
  "notice_period",
  "clearance",
  "settlement",
  "ready_for_separation",
  "separated",
  "completed",
];
export const HISTORY_STAGES: readonly OffboardingStage[] = ["separated", "completed", "rejected", "withdrawn"];

export const isClosed = (stage: string) => (CLOSED as readonly string[]).includes(stage);
export const isAccepted = (stage: string) => (AFTER_ACCEPT as readonly string[]).includes(stage);

/** The stage queues of the module's tabs (the server reads a comma list). */
export const REQUEST_QUEUE = [...REVIEW, "withdrawal_requested"].join(",");
export const NOTICE_QUEUE = NOTICE.join(",");
export const CLEARANCE_QUEUE = ["notice_period", "clearance", "settlement", "ready_for_separation"].join(",");
export const SETTLEMENT_QUEUE = ["clearance", "settlement", "ready_for_separation", "separated"].join(",");
export const DOCUMENT_QUEUE = AFTER_ACCEPT.join(",");
export const APPROVAL_QUEUE = "ready_for_separation";

// ── the Overview tiles (the owner's six) ──

/** The stages each figure counts (the server's constants.TILES; the settlement figure is the server's own count of
 *  unpaid settlements, this is only the fallback). */
export const TILE_STAGES: Record<OffboardingTileKey, readonly OffboardingStage[]> = {
  approvalPending: [...REVIEW, "withdrawal_requested"],
  noticePeriod: ["accepted", "notice_period"],
  clearancePending: ["clearance"],
  settlementPending: ["settlement"],
  readyForSeparation: ["ready_for_separation"],
  exited: ["separated", "completed"],
};

export type Tiles = Record<OffboardingTileKey | "total", number>;

/** The figures of the Overview: the server's tiles, else added up from the counts per stage. */
export function tilesOf(overview: OffboardingOverview | undefined): Tiles {
  const counts = overview?.counts ?? {};
  const sum = (stages: readonly string[]) => stages.reduce((n, s) => n + (Number(counts[s]) || 0), 0);
  const tile = (key: OffboardingTileKey) => overview?.tiles?.[key] ?? sum(TILE_STAGES[key]);
  return {
    total: overview?.tiles?.total ?? counts.total ?? sum(STAGE_ORDER),
    approvalPending: tile("approvalPending"),
    noticePeriod: tile("noticePeriod"),
    clearancePending: tile("clearancePending"),
    settlementPending: tile("settlementPending"),
    readyForSeparation: tile("readyForSeparation"),
    exited: tile("exited"),
  };
}

// ── the employee ──

export const employeeName = (row: Pick<ResignationRow, "employee" | "employeeName">): string =>
  row.employee?.name?.trim() || row.employeeName?.trim() || "—";

// ── notice ──

export type NoticeFigures = { days: number; served: number; left: number; percent: number; lwd: string | null };

const DAY = 86_400_000;
const dayOf = (iso: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : Number.NaN;
};

/** Whole calendar days from `from` to `to` (YYYY-MM-DD), or null. */
export function daysBetween(from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from || !to) return null;
  const a = dayOf(from);
  const b = dayOf(to);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / DAY);
}

/** The row's notice figures: the server's (records.notice_block), else worked out (calendar days) from the resignation
 *  date and the last working day. */
export function noticeOf(
  row: Pick<ResignationRow, "notice" | "lastWorkingDate" | "submittedOn">,
  today: string,
): NoticeFigures {
  const n: Partial<ResignationRow["notice"]> = row.notice ?? {};
  const lwd = n.effective ?? row.lastWorkingDate ?? n.confirmed ?? n.computed ?? n.requested ?? null;
  const start = n.submittedOn ?? row.submittedOn ?? null;
  const total = n.totalDays ?? daysBetween(start, lwd) ?? n.days ?? 0;
  const left = n.daysLeft ?? Math.max(0, daysBetween(today, lwd) ?? 0);
  const served = n.daysServed ?? Math.max(0, total - left);
  const percent =
    n.percent ?? (total > 0 ? Math.min(100, Math.max(0, Math.round((served / total) * 100))) : left === 0 ? 100 : 0);
  return { days: total, served, left, percent, lwd };
}

// ── handover / clearance ──

export const HANDOVER_LABEL: Record<string, string> = {
  not_started: "Pending",
  submitted: "Submitted",
  acknowledged: "Acknowledged",
};
export const HANDOVER_TONE: Record<string, Tone> = {
  not_started: "warning",
  submitted: "info",
  acknowledged: "success",
};

export const CLEARANCE_LABEL: Record<ClearanceStatus, string> = {
  pending: "Pending",
  cleared: "Cleared",
  issue_found: "Issue found",
  not_applicable: "Not applicable",
};
export const CLEARANCE_TONE: Record<ClearanceStatus, Tone> = {
  pending: "warning",
  cleared: "success",
  issue_found: "danger",
  not_applicable: "neutral",
};
export const CLEARANCE_STATUSES = Object.keys(CLEARANCE_LABEL) as ClearanceStatus[];

/** "Done" for the x / y figure: cleared or not applicable. */
export const clearanceDone = (status: ClearanceStatus) => status === "cleared" || status === "not_applicable";

export function clearanceCount(tasks: readonly { status: ClearanceStatus }[]): { done: number; total: number } {
  return { done: tasks.filter((t) => clearanceDone(t.status)).length, total: tasks.length };
}

/** A row's clearance figure ("done" = cleared or not applicable); null before any task exists. */
export function rowClearance(
  row: Pick<ResignationRow, "clearance">,
): { done: number; total: number; issues: number } | null {
  const c = row.clearance;
  if (!c || !c.total) return null;
  return { done: (c.cleared ?? 0) + (c.notApplicable ?? 0), total: c.total, issues: c.issues ?? 0 };
}

/** The departments' chips of a row. */
export const rowChips = (row: Pick<ResignationRow, "clearance">) => row.clearance?.items ?? [];

/** The departments seen across the rows (the Clearance board's "Department" dropdown), in first-seen order. */
export function clearanceDepartments(rows: readonly ResignationRow[]): { key: string; label: string }[] {
  const out = new Map<string, string>();
  for (const r of rows) for (const t of rowChips(r)) if (!out.has(t.deptKey)) out.set(t.deptKey, t.label);
  return [...out.entries()].map(([key, label]) => ({ key, label }));
}

// ── settlement ──

export const SETTLEMENT_LABEL: Record<SettlementStatus, string> = {
  draft: "Draft",
  hr_prepared: "Prepared by HR",
  accounts_verified: "Verified by Accounts",
  auditor_reviewed: "Reviewed by the auditor",
  management_approved: "Approved by management",
  paid: "Paid",
  closed: "Closed",
};
export const SETTLEMENT_TONE: Record<SettlementStatus, Tone> = {
  draft: "neutral",
  hr_prepared: "info",
  accounts_verified: "info",
  auditor_reviewed: "accent",
  management_approved: "accent",
  paid: "success",
  closed: "success",
};
export const SETTLEMENT_STATUSES = Object.keys(SETTLEMENT_LABEL) as SettlementStatus[];
export const settlementLabel = (s: string | null | undefined) =>
  s ? (SETTLEMENT_LABEL[s as SettlementStatus] ?? s) : "Not prepared";

export const ITEM_LABEL: Record<SettlementItemCode, string> = {
  earned_salary: "Pending earned salary",
  current_month: "Current month earned salary",
  arrears: "Previous salary arrears",
  leave_encashment: "Leave encashment",
  overtime: "Approved overtime",
  incentives: "Pending incentives",
  reimbursement: "Approved reimbursements",
  gratuity: "Gratuity",
  bonus: "Pending bonus",
  advance_recovery: "Outstanding salary advance",
  loan_recovery: "Term loan recovery",
  emergency_loan_recovery: "Emergency term loan recovery",
  pf: "PF",
  esi: "ESI",
  professional_tax: "Professional tax",
  tds: "TDS",
  notice_recovery: "Notice period recovery",
  asset_recovery: "Asset recovery",
  other: "Other",
};
export const EARNING_CODES: readonly SettlementItemCode[] = [
  "earned_salary",
  "current_month",
  "arrears",
  "leave_encashment",
  "overtime",
  "incentives",
  "reimbursement",
  "gratuity",
  "bonus",
  "other",
];
export const DEDUCTION_CODES: readonly SettlementItemCode[] = [
  "advance_recovery",
  "loan_recovery",
  "emergency_loan_recovery",
  "pf",
  "esi",
  "professional_tax",
  "tds",
  "notice_recovery",
  "asset_recovery",
  "other",
];

export type Totals = { earnings: number; deductions: number; net: number };

const money = (n: number) => Math.round(n * 100) / 100;

/** The editor's sums (what the server will also add up): confirmed items only (a suggested recovery counts once HR
 *  confirms it). Items without an amount (hidden) count as 0. */
export function totalsOf(
  items: readonly (Pick<FinalSettlementItem, "kind" | "amount"> & { confirmed?: boolean })[],
): Totals {
  let earnings = 0;
  let deductions = 0;
  for (const i of items) {
    if (i.confirmed === false) continue;
    const a = Number(i.amount) || 0;
    if (i.kind === "earning") earnings += a;
    else deductions += a;
  }
  return { earnings: money(earnings), deductions: money(deductions), net: money(earnings - deductions) };
}

/** The settlement hides its amounts from this login. */
export const amountsHidden = (s: Pick<FinalSettlement, "salaryHidden"> | null | undefined): boolean =>
  !!s?.salaryHidden;

export const HIDDEN_SALARY = "Hidden: needs salary access";

/** The editor's checks: item -> sentence (a label, an amount of 0 or more), plus `note` when something changed. */
export function settlementProblems(
  items: readonly Pick<FinalSettlementItem, "label" | "amount">[],
  opts: { changed: boolean; note: string },
): Record<string, string> {
  const out: Record<string, string> = {};
  items.forEach((i, idx) => {
    if (!i.label.trim()) out[`label.${idx}`] = "Name the item.";
    const a = Number(i.amount);
    if (i.amount === null || !Number.isFinite(a) || a < 0) out[`amount.${idx}`] = "An amount of 0 or more.";
  });
  if (opts.changed && opts.note.trim().length < 3)
    out.note = "Say why the settlement changed (it is kept in its history).";
  return out;
}

/** The wages' date (LWD + 2 working days) has passed and the settlement is not paid yet. */
export function wagesOverdue(
  s: { wagesDueDate: string | null; status: SettlementStatus | null; wagesOverdue?: boolean } | null | undefined,
  today: string,
): boolean {
  if (!s) return false;
  if (typeof s.wagesOverdue === "boolean") return s.wagesOverdue;
  if (!s.wagesDueDate || s.status === "paid" || s.status === "closed") return false;
  return s.wagesDueDate < today;
}

// ── exit interview ──

export const RATING_LABEL: Record<ExitRatingKey, string> = {
  overall: "Overall experience",
  environment: "Work environment",
  manager: "Relationship with reporting manager",
  salary: "Salary and benefits",
  growth: "Career growth opportunities",
  balance: "Work-life balance",
  support: "HR and management support",
};
export const RATING_KEYS = Object.keys(RATING_LABEL) as ExitRatingKey[];

/** "4.2" or "—". */
export const ratingText = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(1));

// ── what may be done now ──

/** The server's allowed actions (allowedActions), else the stage's own rules (an older server, a rolling deploy). */
export function allowed(detail: ResignationDetail, action: OffboardingActionKey): boolean {
  const a = detail.allowedActions;
  if (a && typeof a[action] === "boolean") return a[action] as boolean;
  const r = detail.request;
  const stage = r.stage;
  const closed = isClosed(stage);
  const separated = !!r.separatedAt;
  switch (action) {
    case "compose":
      return true;
    case "approve":
    case "reject":
      return stage === "submitted" || stage === "under_review";
    case "mdDecision":
      return stage === "md_review";
    case "decideWithdrawal":
      return !!r.withdrawal?.requestedAt && !closed;
    case "requestWithdrawal":
      return !closed && !separated && !r.withdrawal?.requestedAt;
    case "changeLwd":
    case "noticeWaiver":
      return !closed && !separated;
    case "earlyRelease":
    case "handover":
    case "clearance":
    case "resendClearance":
      return !!r.acceptedAt && !closed && !separated;
    case "issueLetters":
    case "sendPortalLink":
      return stage !== "rejected" && stage !== "withdrawn";
    case "confirmSeparation":
      return stage === "ready_for_separation" && !separated;
    case "complete":
      return separated && !r.completedAt;
    default:
      return false;
  }
}

/** Every check passes (the server decides again on confirm). */
export const separationReady = (checks: readonly OffboardingCheck[] | undefined): boolean =>
  !!checks && checks.length > 0 && checks.every((c) => c.ok);

/** The owner's words for a check ("Department Head", never "HOD"). */
export const checkLabel = (check: { label: string }): string => check.label.replace(/\bHODs?\b/g, "Department Head");

/** Clearance items still pending (the confirm then asks for the reason). */
export const pendingClearance = (detail: ResignationDetail) =>
  (detail.clearance ?? []).filter((t) => t.status === "pending");

/** The house words for a handover item's status. */
export const HANDOVER_ITEM_LABEL: Record<string, string> = {
  pending: "Pending",
  handed_over: "Handed over",
  not_applicable: "Not applicable",
};

// ── the offline registration form ──

export type OfflineForm = {
  employeeId: string;
  reason: string;
  remarks: string;
  submittedOn: string;
  requestedLwd: string;
  evidence: File | null;
};

export const EMPTY_OFFLINE: OfflineForm = {
  employeeId: "",
  reason: "",
  remarks: "",
  submittedOn: "",
  requestedLwd: "",
  evidence: null,
};

export const REASONS = [
  "Career growth",
  "Higher studies",
  "Better salary",
  "Relocation",
  "Health reasons",
  "Family reasons",
  "Personal reasons",
  "Other",
] as const;

export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_TYPES = ["pdf", "jpg", "jpeg", "png"] as const;

export function offlineProblems(form: OfflineForm, today: string): Partial<Record<keyof OfflineForm, string>> {
  const out: Partial<Record<keyof OfflineForm, string>> = {};
  if (!form.employeeId) out.employeeId = "Choose the employee who resigned.";
  if (form.reason.trim().length < 3) out.reason = "Write the reason for the resignation.";
  if (!form.submittedOn) out.submittedOn = "Choose the day the resignation was handed in.";
  else if (form.submittedOn > today) out.submittedOn = "The day cannot be in the future.";
  if (form.requestedLwd && form.submittedOn && form.requestedLwd < form.submittedOn)
    out.requestedLwd = "The last working date is before the resignation date.";
  if (!form.evidence) out.evidence = "Attach the written resignation (a scan or photo).";
  else {
    const ext = form.evidence.name.split(".").pop()?.toLowerCase() ?? "";
    if (!(EVIDENCE_TYPES as readonly string[]).includes(ext)) out.evidence = "A PDF, JPG or PNG file.";
    else if (form.evidence.size > EVIDENCE_MAX_BYTES) out.evidence = "The file is larger than 10 MB.";
  }
  return out;
}

// ── small words ──

export const sourceText = (source: string | null | undefined) =>
  source === "hr_offline" ? "Registered by HR" : "Submitted by the employee";

export const yesNo = (v: boolean | null | undefined) => (v == null ? "—" : v ? "Yes" : "No");

/** A row's handover in one word (the pill): not started, submitted, acknowledged by the Department Head. */
export const handoverStatusOf = (
  row: Pick<ResignationRow, "handover">,
): "not_started" | "submitted" | "acknowledged" =>
  row.handover?.hodAcknowledged ? "acknowledged" : row.handover?.submitted ? "submitted" : "not_started";

/** The notice the policy gives an employee (Settings: the designation's own days, else the default) and, for a
 *  calendar-day notice, the last working date it makes. A working-day notice is left to the server (it skips Sundays
 *  and holidays). Null without Settings. */
export function noticePreview(
  settings: Pick<OffboardingSettings, "defaultNoticeDays" | "noticeByDesignation" | "noticeBasis"> | undefined,
  designationId: number | null,
  submittedOn: string,
): { days: number; basis: NoticeBasis; computed: string | null; source: string } | null {
  if (!settings) return null;
  const own =
    designationId != null ? settings.noticeByDesignation?.find((r) => r.designationId === designationId) : null;
  const days = own?.days ?? settings.defaultNoticeDays;
  const source = own ? `designation: ${own.designationTitle ?? "its own notice"}` : "company default";
  let computed: string | null = null;
  if (settings.noticeBasis === "calendar" && /^\d{4}-\d{2}-\d{2}$/.test(submittedOn)) {
    const [y, m, d] = submittedOn.split("-").map(Number);
    const end = new Date(Date.UTC(y, m - 1, d + days));
    computed = end.toISOString().slice(0, 10);
  }
  return { days, basis: settings.noticeBasis, computed, source };
}
