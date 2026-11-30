// Recruitment & Workforce's own rules on the HR side (Phase 4, 2026-11-30): the words and tones of every status, the
// headcount gap and its grouping, the tab queues, the forms' checks and the markdown-lite of a job description. Pure, so
// they are tested without the pages.
import { isHrAutomationQuery, isRecruitmentWorkforceQuery } from "@/lib/api-client/custom-hooks";
import type {
  ApplicantSource,
  ApplicantStage,
  HeadcountFigures,
  HeadcountRow,
  HeadcountStatus,
  InterviewMode,
  InterviewRecommendation,
  InterviewStatus,
  OpeningChannel,
  OpeningStatus,
  RequisitionAction,
  RequisitionPriority,
  RequisitionReason,
  RequisitionStatus,
  ScreeningRecommendation,
  WorkforceEmploymentType,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import type { OpeningTab, RequirementTab } from "./routes";

/** Every query these pages read (their own, the older recruitment lists, and the engine's emails and activity). */
export const isWorkforcePageQuery = (q: { queryKey: readonly unknown[] }) =>
  isRecruitmentWorkforceQuery(q) || isHrAutomationQuery(q);

export const HIDDEN_SALARY = "Hidden: needs salary access";

// ── words ──

export const EMPLOYMENT_TYPE_LABEL: Record<WorkforceEmploymentType, string> = {
  staff: "Staff",
  production: "Production",
};

export const HEADCOUNT_STATUS_LABEL: Record<HeadcountStatus, string> = {
  short: "Short",
  balanced: "Balanced",
  over: "Over",
};
export const HEADCOUNT_STATUS_TONE: Record<HeadcountStatus, Tone> = {
  short: "danger",
  balanced: "success",
  over: "warning",
};

export const REQUISITION_STATUS_LABEL: Record<RequisitionStatus, string> = {
  draft: "Draft",
  submitted: "Waiting HR approval",
  hr_approved: "HR approved",
  md_review: "Waiting MD approval",
  approved: "Approved",
  open: "Open",
  on_hold: "On hold",
  filled: "Filled",
  cancelled: "Cancelled",
  rejected: "Rejected",
};
export const REQUISITION_STATUS_TONE: Record<RequisitionStatus, Tone> = {
  draft: "neutral",
  submitted: "warning",
  hr_approved: "info",
  md_review: "warning",
  approved: "success",
  open: "info",
  on_hold: "caution",
  filled: "success",
  cancelled: "neutral",
  rejected: "danger",
};
export const REQUISITION_STATUSES = Object.keys(REQUISITION_STATUS_LABEL) as RequisitionStatus[];

/** The status queue of each Hiring Requirements tab (the server reads a comma list; "" = every status). */
export const REQUIREMENT_TAB_STATUSES: Record<RequirementTab, readonly RequisitionStatus[]> = {
  open: ["approved", "open", "on_hold"],
  waiting: ["draft", "submitted", "hr_approved", "md_review"],
  filled: ["filled"],
  all: [],
};

export const REASON_LABEL: Record<RequisitionReason, string> = {
  new_position: "New position",
  replacement: "Replacement",
  expansion: "Expansion",
  temporary: "Temporary",
};
export const REASONS = Object.keys(REASON_LABEL) as RequisitionReason[];

export const PRIORITY_LABEL: Record<RequisitionPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
};
export const PRIORITY_TONE: Record<RequisitionPriority, Tone> = {
  low: "neutral",
  normal: "info",
  high: "caution",
  urgent: "danger",
};
export const PRIORITIES = Object.keys(PRIORITY_LABEL) as RequisitionPriority[];

export const RAISED_ROLE_LABEL: Record<string, string> = {
  hr: "HR",
  hod: "Department Head",
  md: "MD",
  system: "Automatic",
};

/** What may be done to a requirement now: the server's `allowed` when it sends one, else the status rule. */
export function requisitionMay(
  r: { status: RequisitionStatus; remaining?: number; count?: number; filledCount?: number },
  action: RequisitionAction,
  allowed?: Partial<Record<RequisitionAction, boolean>>,
): boolean {
  const server = allowed?.[action];
  if (server !== undefined) return server;
  const s = r.status;
  const remaining = r.remaining ?? Math.max(0, (r.count ?? 0) - (r.filledCount ?? 0));
  switch (action) {
    case "edit":
      return s === "draft" || s === "submitted";
    case "submit":
      return s === "draft";
    case "decide":
      return s === "submitted";
    case "hold":
      return ["submitted", "hr_approved", "md_review", "approved", "open"].includes(s);
    case "cancel":
      return !["filled", "cancelled", "rejected"].includes(s);
    case "reopen":
      return ["on_hold", "cancelled", "rejected", "filled"].includes(s);
    case "markFilled":
      return s === "approved" || s === "open" || s === "on_hold";
    case "createOpening":
      return (s === "approved" || s === "open") && remaining > 0;
    default:
      return false;
  }
}

export const OPENING_STATUS_LABEL: Record<OpeningStatus, string> = {
  draft: "Draft",
  published: "Published",
  paused: "Paused",
  closed: "Closed",
  filled: "Filled",
};
export const OPENING_STATUS_TONE: Record<OpeningStatus, Tone> = {
  draft: "neutral",
  published: "success",
  paused: "warning",
  closed: "neutral",
  filled: "accent",
};
/** The status queue of each Job Openings tab (the server's OPENING_TABS: a paused opening is not live, so it waits with
 *  the drafts). */
export const OPENING_TAB_STATUSES: Record<OpeningTab, readonly OpeningStatus[]> = {
  published: ["published"],
  drafts: ["draft", "paused"],
  closed: ["closed", "filled"],
};

/** The legacy "open" job reads as published. */
export const openingStatusOf = (status: string): OpeningStatus =>
  status === "open" ? "published" : ((status in OPENING_STATUS_LABEL ? status : "draft") as OpeningStatus);

export const CHANNEL_LABEL: Record<OpeningChannel, string> = {
  careers: "Careers page",
  naukri: "Naukri",
  indeed: "Indeed",
  linkedin: "LinkedIn",
  referral: "Referral",
  walk_in: "Walk-in",
};
export const CHANNELS = Object.keys(CHANNEL_LABEL) as OpeningChannel[];

export const STAGE_LABEL: Record<ApplicantStage, string> = {
  applied: "Applied",
  screening: "Screening",
  shortlisted: "Shortlisted",
  interview: "Interview",
  selected: "Selected",
  offered: "Offered",
  hired: "Hired",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  on_hold: "On hold",
};
export const STAGE_TONE: Record<ApplicantStage, Tone> = {
  applied: "neutral",
  screening: "info",
  shortlisted: "accent",
  interview: "info",
  selected: "success",
  offered: "caution",
  hired: "success",
  rejected: "danger",
  withdrawn: "neutral",
  on_hold: "warning",
};
/** The road of an application: the board's columns, in order. */
export const PIPELINE_STAGES: readonly ApplicantStage[] = [
  "applied",
  "screening",
  "shortlisted",
  "interview",
  "selected",
  "offered",
  "hired",
];
/** Off the road: listed, not columns of the board. */
export const CLOSED_STAGES: readonly ApplicantStage[] = ["rejected", "withdrawn", "on_hold"];
export const ALL_STAGES: readonly ApplicantStage[] = [...PIPELINE_STAGES, ...CLOSED_STAGES];

export const stageLabel = (s: string | null | undefined) => (s ? (STAGE_LABEL[s as ApplicantStage] ?? s) : "—");

export const SOURCE_LABEL: Record<ApplicantSource, string> = {
  careers: "Careers page",
  naukri: "Naukri",
  indeed: "Indeed",
  linkedin: "LinkedIn",
  referral: "Referral",
  walk_in: "Walk-in",
  consultant: "Consultant",
  other: "Other",
};
export const SOURCES = Object.keys(SOURCE_LABEL) as ApplicantSource[];
export const sourceLabel = (s: string | null | undefined) => (s ? (SOURCE_LABEL[s as ApplicantSource] ?? s) : "—");

export const RECOMMENDATION_LABEL: Record<ScreeningRecommendation, string> = {
  shortlist: "Shortlist",
  consider: "Consider",
  reject: "Not a match",
};
export const RECOMMENDATION_TONE: Record<ScreeningRecommendation, Tone> = {
  shortlist: "success",
  consider: "warning",
  reject: "danger",
};

export const INTERVIEW_MODE_LABEL: Record<InterviewMode, string> = {
  in_person: "In person",
  phone: "Phone",
  video: "Video call",
};
export const INTERVIEW_MODES = Object.keys(INTERVIEW_MODE_LABEL) as InterviewMode[];
export const INTERVIEW_STATUS_LABEL: Record<InterviewStatus, string> = {
  scheduled: "Scheduled",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "Did not attend",
};
export const INTERVIEW_STATUS_TONE: Record<InterviewStatus, Tone> = {
  scheduled: "info",
  completed: "success",
  cancelled: "neutral",
  no_show: "danger",
};
export const INTERVIEW_RECOMMENDATION_LABEL: Record<InterviewRecommendation, string> = {
  strong_yes: "Strong yes",
  yes: "Yes",
  maybe: "Maybe",
  no: "No",
};
export const INTERVIEW_RECOMMENDATIONS = Object.keys(INTERVIEW_RECOMMENDATION_LABEL) as InterviewRecommendation[];

// ── numbers, dates, money ──

/** "₹30,000". */
export function rupees(value: number | string | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : value;
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

/** "₹20,000 – ₹30,000", "From ₹20,000", "Up to ₹30,000", "—". */
export function salaryRange(min: number | null | undefined, max: number | null | undefined): string {
  if (min != null && max != null) return min === max ? rupees(min) : `${rupees(min)} – ${rupees(max)}`;
  if (min != null) return `From ${rupees(min)}`;
  if (max != null) return `Up to ${rupees(max)}`;
  return "—";
}

/** "2–5 years", "2+ years", "Up to 3 years", "Fresher welcome". */
export function experienceRange(min: number | null | undefined, max: number | null | undefined): string {
  const y = (n: number) => `${n} ${n === 1 ? "year" : "years"}`;
  if (min != null && max != null) return min === max ? y(min) : `${min}–${y(max)}`;
  if (min != null) return min === 0 ? "Fresher welcome" : `${min}+ years`;
  if (max != null) return `Up to ${y(max)}`;
  return "—";
}

/** "1 Dec 2026" (a YYYY-MM-DD read as that calendar day). */
export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const d = m && value.length <= 10 ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** "Mon 1 Dec, 10:30 am". */
export function formatSlot(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Today as YYYY-MM-DD in local time. */
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** The Applicants page's "Applied" choice ("7", "30", "month") as a from-date (YYYY-MM-DD). */
export function appliedFrom(choice: string, now = new Date()): string | undefined {
  if (choice === "7" || choice === "30") {
    const d = new Date(now);
    d.setDate(d.getDate() - Number(choice));
    return todayIso(d);
  }
  if (choice === "month") return todayIso(new Date(now.getFullYear(), now.getMonth(), 1));
  return undefined;
}

/** Is `date` (YYYY-MM-DD) before today: a requirement past its "required by". */
export const isPast = (date: string | null | undefined, now = new Date()) => !!date && date < todayIso(now);

/** A number field's value: null for empty, NaN for text that is not a number. */
export function numberOrNull(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : Number.NaN;
}

/** "a, b ,, c" -> ["a", "b", "c"] (each once, the first spelling kept). */
export function splitList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const v = part.trim();
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase());
      out.push(v);
    }
  }
  return out;
}

// ── headcount ──

export const sumFigures = (rows: readonly HeadcountFigures[]): HeadcountFigures =>
  rows.reduce(
    (t, r) => ({
      sanctioned: t.sanctioned + (r.sanctioned || 0),
      active: t.active + (r.active || 0),
      joining: t.joining + (r.joining || 0),
      leaving: t.leaving + (r.leaving || 0),
      open: t.open + (r.open || 0),
      gap: t.gap + (r.gap || 0),
    }),
    { sanctioned: 0, active: 0, joining: 0, leaving: 0, open: 0, gap: 0 },
  );

/** The server's formula: people still to find = sanctioned − active + leaving − joining − open. */
export const gapOf = (f: Omit<HeadcountFigures, "gap">) => f.sanctioned - f.active + f.leaving - f.joining - f.open;

/** short (gap above 0), over (below 0), balanced. */
export const statusOfGap = (gap: number): HeadcountStatus => (gap > 0 ? "short" : gap < 0 ? "over" : "balanced");

/** "Short by 3", "Over by 1", "Balanced". */
export function gapText(gap: number): string {
  if (gap > 0) return `Short by ${gap}`;
  if (gap < 0) return `Over by ${-gap}`;
  return "Balanced";
}

/** A row nobody has set a sanctioned figure for (shown as "Not set", never as over-staffed): the server's `planned`,
 *  else no saved position and no figure. */
export const notConfigured = (row: Pick<HeadcountRow, "positionId" | "sanctioned" | "planned">) =>
  row.planned !== undefined ? !row.planned : row.positionId == null && !row.sanctioned;

/** The key a row is edited under (department, designation, unit, employment type). */
export const rowKey = (r: Pick<HeadcountRow, "departmentId" | "designationId" | "branchId" | "employmentType">) =>
  `${r.departmentId}:${r.designationId ?? "-"}:${r.branchId ?? "-"}:${r.employmentType}`;

export type HeadcountGroup = { department: HeadcountRow; designations: HeadcountRow[] };

/** The department rows, each with its designation rows (by title); a department the server left out is built from its
 *  designations' figures. Short departments first (biggest gap first), then the planned ones, then the unplanned. */
export function groupHeadcount(departments: readonly HeadcountRow[], rows: readonly HeadcountRow[]): HeadcountGroup[] {
  const byDept = new Map<string, HeadcountRow[]>();
  const deptKey = (r: HeadcountRow) => `${r.departmentId}:${r.branchId ?? "-"}:${r.employmentType}`;
  for (const r of rows) {
    const k = deptKey(r);
    byDept.set(k, [...(byDept.get(k) ?? []), r]);
  }
  const groups: HeadcountGroup[] = departments.map((d) => ({
    department: d,
    // the server nests a department's designations in it; the flat rows are matched by department, unit and type
    designations: [...(d.designations ?? byDept.get(deptKey(d)) ?? [])].sort((a, b) =>
      (a.designationTitle ?? "").localeCompare(b.designationTitle ?? ""),
    ),
  }));
  const nested = new Set(departments.filter((d) => d.designations).map((d) => d.departmentId));
  const known = new Set(departments.map(deptKey));
  for (const [k, list] of byDept) {
    if (known.has(k) || nested.has(list[0].departmentId)) continue;
    const first = list[0];
    const figures = sumFigures(list);
    groups.push({
      department: {
        ...first,
        ...figures,
        positionId: null,
        designationId: null,
        designationTitle: null,
        status: statusOfGap(figures.gap),
        notes: "",
        effectiveFrom: null,
        updatedBy: null,
        updatedAt: null,
      },
      designations: [...list].sort((a, b) => (a.designationTitle ?? "").localeCompare(b.designationTitle ?? "")),
    });
  }
  // short ones first (the biggest gap first), then the planned ones, then those nobody planned; by name within each
  const rank = (d: HeadcountRow) => (notConfigured(d) ? 2 : d.gap > 0 ? 0 : 1);
  return groups.sort(
    (a, b) =>
      rank(a.department) - rank(b.department) ||
      (rank(a.department) === 0 ? b.department.gap - a.department.gap : 0) ||
      a.department.departmentName.localeCompare(b.department.departmentName),
  );
}

// ── forms ──

export type RequirementForm = {
  departmentId: string;
  designationId: string;
  branchId: string;
  employmentType: WorkforceEmploymentType;
  count: string;
  reason: RequisitionReason;
  replacementForId: string;
  priority: RequisitionPriority;
  requiredBy: string;
  salaryMin: string;
  salaryMax: string;
  experienceMin: string;
  experienceMax: string;
  qualification: string;
  skills: string;
  jobDescription: string;
  notes: string;
};

export const EMPTY_REQUIREMENT: RequirementForm = {
  departmentId: "",
  designationId: "",
  branchId: "",
  employmentType: "staff",
  count: "1",
  reason: "new_position",
  replacementForId: "",
  priority: "normal",
  requiredBy: "",
  salaryMin: "",
  salaryMax: "",
  experienceMin: "",
  experienceMax: "",
  qualification: "",
  skills: "",
  jobDescription: "",
  notes: "",
};

/** A pair of number fields (min / max): each a number of 0 or more, min not above max. */
function rangeProblems(
  minText: string,
  maxText: string,
  minKey: string,
  maxKey: string,
  out: Record<string, string>,
  what: string,
) {
  const min = numberOrNull(minText);
  const max = numberOrNull(maxText);
  if (min != null && (Number.isNaN(min) || min < 0)) out[minKey] = `Write the lowest ${what} as a number.`;
  if (max != null && (Number.isNaN(max) || max < 0)) out[maxKey] = `Write the highest ${what} as a number.`;
  if (min != null && max != null && !Number.isNaN(min) && !Number.isNaN(max) && min > max)
    out[maxKey] = `The highest ${what} is below the lowest.`;
}

/** What still has to be fixed before the requirement can be saved (field -> sentence). */
export function requirementProblems(form: RequirementForm, salaryVisible: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  if (!form.departmentId) out.departmentId = "Choose the department.";
  const count = Number(form.count);
  if (!Number.isInteger(count) || count < 1) out.count = "How many people: a whole number of 1 or more.";
  if (form.reason === "replacement" && !form.replacementForId)
    out.replacementForId = "Choose whose resignation this replaces.";
  if (salaryVisible) rangeProblems(form.salaryMin, form.salaryMax, "salaryMin", "salaryMax", out, "salary");
  rangeProblems(form.experienceMin, form.experienceMax, "experienceMin", "experienceMax", out, "experience");
  return out;
}

const idOrNull = (text: string) => (text ? Number(text) : null);
const num = (text: string) => {
  const n = numberOrNull(text);
  return n == null || Number.isNaN(n) ? null : n;
};

/** The body the server takes; the salary fields only from a login that may see them. */
export function requirementBody(form: RequirementForm, salaryVisible: boolean) {
  return {
    departmentId: idOrNull(form.departmentId),
    designationId: idOrNull(form.designationId),
    branchId: idOrNull(form.branchId),
    employmentType: form.employmentType,
    count: Number(form.count),
    reason: form.reason,
    replacementForId: form.reason === "replacement" ? idOrNull(form.replacementForId) : null,
    priority: form.priority,
    requiredBy: form.requiredBy || null,
    ...(salaryVisible ? { salaryMin: num(form.salaryMin), salaryMax: num(form.salaryMax) } : {}),
    experienceMin: num(form.experienceMin),
    experienceMax: num(form.experienceMax),
    qualification: form.qualification.trim(),
    skills: splitList(form.skills),
    jobDescription: form.jobDescription.trim(),
    notes: form.notes.trim(),
  };
}

export type OpeningForm = {
  title: string;
  requisitionId: string;
  departmentId: string;
  designationId: string;
  branchId: string;
  employmentType: WorkforceEmploymentType;
  openings: string;
  location: string;
  experienceMin: string;
  experienceMax: string;
  salaryMin: string;
  salaryMax: string;
  showSalary: boolean;
  skills: string;
  qualification: string;
  employmentTerms: string;
  closingDate: string;
  channels: OpeningChannel[];
  ruleSetId: string;
  description: string;
};

export const EMPTY_OPENING: OpeningForm = {
  title: "",
  requisitionId: "",
  departmentId: "",
  designationId: "",
  branchId: "",
  employmentType: "staff",
  openings: "1",
  location: "",
  experienceMin: "",
  experienceMax: "",
  salaryMin: "",
  salaryMax: "",
  showSalary: false,
  skills: "",
  qualification: "",
  employmentTerms: "Full time",
  closingDate: "",
  channels: ["careers"],
  ruleSetId: "",
  description: "",
};

/** What still has to be fixed before the opening is saved; publishing also needs a description. */
export function openingProblems(
  form: OpeningForm,
  salaryVisible: boolean,
  opts: { publish?: boolean; now?: Date } = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  if (form.title.trim().length < 3) out.title = "Write the job title.";
  if (!form.departmentId) out.departmentId = "Choose the department.";
  const n = Number(form.openings);
  if (!Number.isInteger(n) || n < 1) out.openings = "How many openings: a whole number of 1 or more.";
  if (salaryVisible) rangeProblems(form.salaryMin, form.salaryMax, "salaryMin", "salaryMax", out, "salary");
  rangeProblems(form.experienceMin, form.experienceMax, "experienceMin", "experienceMax", out, "experience");
  if (form.closingDate && isPast(form.closingDate, opts.now)) out.closingDate = "The closing date is already past.";
  if (opts.publish) {
    if (form.description.trim().length < 20) out.description = "Describe the job (a few lines) before publishing.";
    if (form.channels.length === 0) out.channels = "Choose at least one place to publish.";
  }
  return out;
}

export function openingBody(form: OpeningForm, salaryVisible: boolean) {
  return {
    title: form.title.trim(),
    requisitionId: idOrNull(form.requisitionId),
    departmentId: idOrNull(form.departmentId),
    designationId: idOrNull(form.designationId),
    branchId: idOrNull(form.branchId),
    employmentType: form.employmentType,
    openings: Number(form.openings),
    location: form.location.trim(),
    experienceMin: num(form.experienceMin),
    experienceMax: num(form.experienceMax),
    ...(salaryVisible
      ? { salaryMin: num(form.salaryMin), salaryMax: num(form.salaryMax), showSalary: form.showSalary }
      : {}),
    skills: splitList(form.skills),
    qualification: form.qualification.trim(),
    employmentTerms: form.employmentTerms.trim(),
    closingDate: form.closingDate || null,
    channels: form.channels,
    ruleSetId: idOrNull(form.ruleSetId),
    description: form.description.trim(),
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 10 digits after removing spaces, dashes and a +91 / 91 / 0 in front. */
export function normalisePhone(text: string): string {
  const digits = text.replace(/[^\d]/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

export const MAX_RESUME_BYTES = 5 * 1024 * 1024;
export const RESUME_TYPES = [".pdf", ".docx"] as const;

/** A resume the server takes: a PDF or Word (.docx) of at most 5 MB; null when fine. */
export function resumeProblem(file: File | null): string | null {
  if (!file) return null;
  const name = file.name.toLowerCase();
  if (!RESUME_TYPES.some((t) => name.endsWith(t))) return "Upload a PDF or Word (.docx) file.";
  if (file.size > MAX_RESUME_BYTES) return "The file is larger than 5 MB.";
  return null;
}

export type ApplicantForm = {
  name: string;
  email: string;
  phone: string;
  openingId: string;
  source: ApplicantSource;
  referredBy: string;
  city: string;
  currentCompany: string;
  currentDesignation: string;
  experienceYears: string;
  currentCtc: string;
  expectedCtc: string;
  noticeDays: string;
  notes: string;
};

export const EMPTY_APPLICANT: ApplicantForm = {
  name: "",
  email: "",
  phone: "",
  openingId: "",
  source: "walk_in",
  referredBy: "",
  city: "",
  currentCompany: "",
  currentDesignation: "",
  experienceYears: "",
  currentCtc: "",
  expectedCtc: "",
  noticeDays: "",
  notes: "",
};

export function applicantProblems(
  form: ApplicantForm,
  resume: File | null,
  salaryVisible: boolean,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (form.name.trim().length < 2) out.name = "Write the applicant's name.";
  // the server needs both (the careers form asks for both too)
  if (!form.email.trim()) out.email = "Write the email address.";
  else if (!EMAIL_RE.test(form.email.trim())) out.email = "This is not an email address.";
  if (!form.phone.trim()) out.phone = "Write the mobile number.";
  else if (normalisePhone(form.phone).length !== 10) out.phone = "A 10-digit mobile number.";
  // notice period: 0 to 365 days (the server's limit)
  const days = numberOrNull(form.noticeDays);
  if (days != null && days > 365) out.noticeDays = "Notice period: 0 to 365 days.";
  if (!form.openingId) out.openingId = "Choose the job opening.";
  if (form.source === "referral" && !form.referredBy.trim()) out.referredBy = "Who referred the applicant?";
  const exp = numberOrNull(form.experienceYears);
  if (exp != null && (Number.isNaN(exp) || exp < 0 || exp > 60)) out.experienceYears = "Years of experience: 0 to 60.";
  const notice = numberOrNull(form.noticeDays);
  if (notice != null && (Number.isNaN(notice) || notice < 0 || !Number.isInteger(notice)))
    out.noticeDays = "Notice period in whole days.";
  if (salaryVisible) {
    for (const key of ["currentCtc", "expectedCtc"] as const) {
      const v = numberOrNull(form[key]);
      if (v != null && (Number.isNaN(v) || v < 0)) out[key] = "Write the amount as a number.";
    }
  }
  const file = resumeProblem(resume);
  if (file) out.resume = file;
  return out;
}

export function applicantBody(form: ApplicantForm, resume: File | null, salaryVisible: boolean) {
  return {
    name: form.name.trim(),
    email: form.email.trim(),
    phone: form.phone.trim() ? normalisePhone(form.phone) : "",
    openingId: idOrNull(form.openingId),
    source: form.source,
    referredBy: form.source === "referral" ? form.referredBy.trim() : "",
    city: form.city.trim(),
    currentCompany: form.currentCompany.trim(),
    currentDesignation: form.currentDesignation.trim(),
    experienceYears: num(form.experienceYears),
    ...(salaryVisible ? { currentCtc: num(form.currentCtc), expectedCtc: num(form.expectedCtc) } : {}),
    noticeDays: num(form.noticeDays),
    notes: form.notes.trim(),
    resume,
  };
}

/** The applicant's name split for Staff Onboarding (first word, the rest). */
export function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] ?? "", lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

/** May the applicant be handed to Staff Onboarding (staff openings, selected or offered, not started yet). */
export function canStartOnboarding(a: {
  stage: ApplicantStage;
  onboardingCandidateId: number | null;
  opening: { employmentType?: string | null } | null;
}): boolean {
  if (a.onboardingCandidateId) return false;
  if ((a.opening?.employmentType ?? "staff") !== "staff") return false;
  return a.stage === "selected" || a.stage === "offered";
}

// ── the AI score ──

export type ScoreBand = "high" | "medium" | "low";
export const scoreBand = (score: number): ScoreBand => (score >= 70 ? "high" : score >= 45 ? "medium" : "low");
export const SCORE_BAND_CLASS: Record<ScoreBand, string> = {
  high: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  medium: "bg-amber-50 text-amber-700 ring-amber-200",
  low: "bg-red-50 text-red-700 ring-red-200",
};

/** The AI score filter's choices ("70-100" ...): min / max for the server. */
export const SCORE_RANGES: { value: string; label: string; min: number | null; max: number | null }[] = [
  { value: "70-100", label: "Score 70 and above", min: 70, max: 100 },
  { value: "45-69", label: "Score 45 to 69", min: 45, max: 69 },
  { value: "0-44", label: "Score below 45", min: 0, max: 44 },
];

// ── markdown-lite (a job description, as the letter templates write) ──

export type RichBlock =
  { kind: "heading"; text: string } | { kind: "list"; items: string[] } | { kind: "paragraph"; text: string };

/** "# Heading", "- bullet" lines and paragraphs (a blank line between). Bold stays in the text as **...**. */
export function parseRichText(text: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ kind: "paragraph", text: para.join(" ") });
    para = [];
  };
  const flushList = () => {
    if (list.length) blocks.push({ kind: "list", items: list });
    list = [];
  };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      flushPara();
      flushList();
    } else if (/^#{1,3}\s+/.test(line)) {
      flushPara();
      flushList();
      blocks.push({ kind: "heading", text: line.replace(/^#{1,3}\s+/, "") });
    } else if (/^[-*]\s+/.test(line)) {
      flushPara();
      list.push(line.replace(/^[-*]\s+/, ""));
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return blocks;
}

/** "a **b** c" -> [{text: "a ", bold: false}, {text: "b", bold: true}, {text: " c", bold: false}]. */
export function boldRuns(text: string): { text: string; bold: boolean }[] {
  const out: { text: string; bold: boolean }[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > at) out.push({ text: text.slice(at, m.index), bold: false });
    out.push({ text: m[1], bold: true });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), bold: false });
  return out;
}

/** A text the screen shows on one line ("Asha · 2 days ago"): the parts that exist, joined. */
export const joinParts = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");
