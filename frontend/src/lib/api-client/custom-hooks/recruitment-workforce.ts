// recruitment-workforce: Phase 4, Recruitment & Workforce (2026-11-30), see ./index.ts.
//
// HR side of backend/api/recruitment_plus/ (views.py; require_hr, branch-scoped; permission node `recruitment` and its
// parts .headcount (the Required Roles page) .requisitions .openings .applicants (applicants and interviews); approving a
// hiring requirement needs the approval right `requisition_approve`, marking an applicant selected / rejected needs
// `interview_result`). Refusals are {error, code, field?, errors?} with the status. The public careers calls (/api/careers/...) are NOT here: the careers
// pages call them without the HR login.
//
// Salary rule (owner): requirement salary ranges, opening salary ranges and an applicant's current / expected CTC come
// only to a login that may see salaries. Otherwise the server sends them as null with `salaryHidden` (and
// `salaryVisible: false` on lists and details), and the pages say "Hidden: needs salary access". A login without it never
// sends those fields.
//
// Emails, queue jobs and activity are the HR Automation engine's (./hr-automation.ts, module "recruitment"): their types
// are not copied here.
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError, customFetch } from "../custom-fetch";
import { invalidateHrAutomation, type AutomationActivityEntry } from "./hr-automation";
import { isOnboardingQuery } from "./onboarding";

const BASE = "/api/recruitment";
const HEADCOUNT = `${BASE}/workforce/headcount`;
const REQUISITIONS = `${BASE}/requisitions`;
const OPENINGS = `${BASE}/openings`;
const APPLICANTS = `${BASE}/applicants`;
const INTERVIEWS = `${BASE}/interviews`;

// ── The vocabulary (backend/api/recruitment_plus) ─────────────────────────────

export type WorkforceEmploymentType = "staff" | "production";
export type HeadcountStatus = "short" | "balanced" | "over";

export type RequisitionStatus =
  | "draft"
  | "submitted"
  | "hr_approved"
  | "md_review"
  | "approved"
  | "open"
  | "on_hold"
  | "filled"
  | "cancelled"
  | "rejected";
export type RequisitionReason = "new_position" | "replacement" | "expansion" | "temporary";
export type RequisitionPriority = "low" | "normal" | "high" | "urgent";
export type RequisitionRaisedRole = "hr" | "hod" | "md" | "system";

export type OpeningStatus = "draft" | "published" | "paused" | "closed" | "filled";
export type OpeningChannel = "careers" | "naukri" | "indeed" | "linkedin" | "referral" | "walk_in";

export type ApplicantStage =
  | "applied"
  | "screening"
  | "shortlisted"
  | "interview"
  | "selected"
  | "offered"
  | "hired"
  | "rejected"
  | "withdrawn"
  | "on_hold";
export type ApplicantSource =
  "careers" | "naukri" | "indeed" | "linkedin" | "referral" | "walk_in" | "consultant" | "other";

export type ScreeningRecommendation = "shortlist" | "consider" | "reject";
export type ScreeningEngine = "gemini" | "local";

export type InterviewMode = "in_person" | "phone" | "video";
export type InterviewStatus = "scheduled" | "completed" | "cancelled" | "no_show";
export type InterviewRecommendation = "strong_yes" | "yes" | "maybe" | "no";

export type WfRef = { id: number; name: string };
export type WfDesignationRef = { id: number; title: string };

// ── shared helpers ────────────────────────────────────────────────────────────

/** Every query of these pages (and the older recruitment lists they change: dashboard, Required Roles, /api/jobs). */
export const isRecruitmentWorkforceQuery = (q: { queryKey: readonly unknown[] }) => {
  const head = q.queryKey[0];
  if (typeof head !== "string") return false;
  return (
    head.startsWith(`${BASE}/workforce`) ||
    head.startsWith(REQUISITIONS) ||
    head.startsWith(OPENINGS) ||
    head.startsWith(APPLICANTS) ||
    head.startsWith(INTERVIEWS) ||
    head.startsWith(`${BASE}/dashboard`) ||
    head.startsWith(`${BASE}/department-headcount`) ||
    head.startsWith("/api/jobs") ||
    head.startsWith("/api/applicants")
  );
};

/** A change moves the lists, the dashboard figures, the record's emails and activity: all of them are read again. */
export const invalidateRecruitmentWorkforce = (client: QueryClient) =>
  Promise.all([client.invalidateQueries({ predicate: isRecruitmentWorkforceQuery }), invalidateHrAutomation(client)]);

function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** The server's own sentence for a refusal ({error} / {detail}), else `fallback`. */
export function workforceErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown } | null;
    if (data && typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (data && typeof data.detail === "string" && data.detail.trim()) return data.detail.trim();
    if (err.status === 403) return "Your role may not do this.";
    if (err.status === 404) return "This record does not exist (or is not in your unit).";
  }
  return fallback;
}

/** The refusal's machine code ({code}: duplicate, code_taken, salary_hidden, not_staff ...), or null. */
export function workforceErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { code?: unknown } | null;
  return data && typeof data.code === "string" ? data.code : null;
}

/** The field problems of a 400 ({errors: {field: sentence}} or {fields: {...}}), by field. */
export function workforceFieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError)) return {};
  const data = (err.data ?? null) as Record<string, unknown> | null;
  const box = (data?.errors ?? data?.fields) as Record<string, unknown> | undefined;
  if (!box || typeof box !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(box)) {
    if (typeof v === "string") out[k] = v;
    else if (Array.isArray(v) && typeof v[0] === "string") out[k] = v[0];
  }
  return out;
}

function mutationWith<TInput, TResult>(build: (input: TInput) => { path: string; method?: string; body?: unknown }) {
  return () => {
    const client = useQueryClient();
    return useMutation({
      mutationFn: (input: TInput) => {
        const { path, method = "POST", body } = build(input);
        return customFetch<TResult>(path, {
          method,
          ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
        });
      },
      onSuccess: () => invalidateRecruitmentWorkforce(client),
    });
  };
}

// ── Headcount (Required Roles) ────────────────────────────────────────────────

/** The figures of a row (and of the totals). gap = sanctioned − active + leaving − joining − open. */
export type HeadcountFigures = {
  sanctioned: number;
  active: number;
  joining: number;
  leaving: number;
  open: number;
  gap: number;
};

/** One position: a department total (designationId null) or one designation of it. */
export type HeadcountRow = HeadcountFigures & {
  /** "<departmentId>:<designationId or 0>". */
  key?: string;
  /** The saved HeadcountPosition, null when nothing is set for this row yet. */
  positionId: number | null;
  departmentId: number;
  departmentName: string;
  designationId: number | null;
  designationTitle: string | null;
  branchId: number | null;
  branchName: string | null;
  employmentType: WorkforceEmploymentType;
  status: HeadcountStatus;
  /** A sanctioned figure exists (its own, its designations', or the old Required Roles figure). */
  planned?: boolean;
  notes: string;
  effectiveFrom: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  /** Department rows: the sum of their designations' sanctioned figures. */
  allocated?: number;
  /** Department rows: their designation rows. */
  designations?: HeadcountRow[];
};

export type HeadcountTotals = HeadcountFigures & {
  /** Departments whose gap is above 0. */
  departmentsShort?: number;
  departmentsBalanced?: number;
  departmentsOver?: number;
  /** Departments without a sanctioned figure. */
  departmentsNotSet?: number;
  /** Active employees of every department in view (planned or not). */
  activeAll?: number;
  status?: HeadcountStatus;
};

export type HeadcountResponse = {
  /** The designation rows (each with its departmentId). */
  rows: HeadcountRow[];
  totals: HeadcountTotals;
  /** The department rows (designationId null): their figures are the department's total. */
  departments: HeadcountRow[];
  /** May the login change sanctioned figures (the server's own answer). */
  canEdit?: boolean;
  departmentOptions?: { id: number; name: string; branchId: number | null; category: string | null }[];
  /** PUT only: how many rows changed. */
  saved?: number;
};

export type HeadcountFilters = {
  branch?: number | null;
  employmentType?: WorkforceEmploymentType | "" | null;
  department?: number | null;
};

export const headcountKey = (filters: HeadcountFilters) => [HEADCOUNT, filters] as const;

export const useHeadcount = (filters: HeadcountFilters, enabled = true) =>
  useQuery<HeadcountResponse>({
    queryKey: headcountKey(filters),
    queryFn: () =>
      customFetch<HeadcountResponse>(
        `${HEADCOUNT}${qs({
          branch: filters.branch,
          employmentType: filters.employmentType || undefined,
          department: filters.department,
        })}`,
      ),
    enabled,
  });

/** One position to save (upsert by department + designation + unit + employment type). */
export type HeadcountPositionInput = {
  departmentId: number;
  designationId: number | null;
  branchId: number | null;
  employmentType: WorkforceEmploymentType;
  sanctioned: number;
  notes?: string;
  effectiveFrom?: string | null;
};

/** All or nothing; answers the table again with `saved`. */
export const useSaveHeadcount = mutationWith<
  { positions: HeadcountPositionInput[]; reason?: string },
  HeadcountResponse
>((input) => ({
  path: HEADCOUNT,
  method: "PUT",
  body: input,
}));

export type HeadcountChange = {
  id: number;
  departmentName: string;
  designationTitle: string | null;
  branchName: string | null;
  employmentType: WorkforceEmploymentType;
  before: number | null;
  after: number;
  removed?: boolean;
  notes: string;
  source?: string;
  changedBy: string | null;
  changedAt: string | null;
};

export const useHeadcountHistory = (
  filters: { department?: number | null; page: number; pageSize: number },
  enabled = true,
) =>
  useQuery<{ items: HeadcountChange[]; total: number }>({
    queryKey: [`${HEADCOUNT}/history`, filters],
    queryFn: () =>
      customFetch<{ items: HeadcountChange[]; total: number }>(
        `${HEADCOUNT}/history${qs({ department: filters.department, page: filters.page, pageSize: filters.pageSize })}`,
      ),
    enabled,
  });

// ── Hiring requirements (requisitions) ────────────────────────────────────────

export type RequisitionResignationRef = {
  id: number;
  refNo?: string | null;
  employeeName: string;
  employeeCode: string;
  lastWorkingDate: string | null;
  /** Its offboarding stage. */
  stage?: string;
};

export type RequisitionRow = {
  id: number;
  /** REQ-2026-0001 */
  ref: string;
  /** The designation's title (or what the requirement is called when it has none). */
  title: string;
  department: WfRef | null;
  designation: WfDesignationRef | null;
  branch: WfRef | null;
  employmentType: WorkforceEmploymentType;
  count: number;
  filledCount: number;
  /** count − filledCount (never below 0). */
  remaining: number;
  reason: RequisitionReason;
  replacementFor: RequisitionResignationRef | null;
  priority: RequisitionPriority;
  requiredBy: string | null;
  /** null with `salaryHidden` for a login without salary access. */
  salaryMin: number | null;
  salaryMax: number | null;
  salaryHidden?: boolean;
  experienceMin: number | null;
  experienceMax: number | null;
  qualification: string;
  skills: string[];
  jobDescription: string;
  notes: string;
  status: RequisitionStatus;
  statusLabel?: string;
  statusChangedAt?: string | null;
  /** The MD's step: pending while it waits for the MD. */
  mdStatus?: "pending" | "approved" | "rejected" | null;
  raisedBy: string | null;
  raisedRole: RequisitionRaisedRole;
  reasonLabel?: string;
  submittedAt?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  holdReason?: string | null;
  cancelReason?: string | null;
  rejectReason?: string | null;
  filledAt?: string | null;
  /** Raised by itself from an accepted resignation (Settings auto_replacement_draft). */
  autoCreated?: boolean;
  createdBy?: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  openingsCount?: number;
  applicantsCount?: number;
};

export type RequisitionList = {
  items: RequisitionRow[];
  total: number;
  /** Requirements per status, plus open / waiting / filled / all (the tabs' figures). */
  counts?: Record<string, number>;
  page?: number;
  pageSize?: number;
  salaryVisible?: boolean;
  /** Settings -> Recruitment: an MD step after HR's approval. */
  requireMd?: boolean;
};

export type RequisitionFilters = {
  /** One status or several joined by commas. */
  status?: string;
  q?: string;
  department?: number | null;
  branch?: number | null;
  priority?: string;
  page: number;
  pageSize: number;
};

export const requisitionsKey = (filters: RequisitionFilters) => [REQUISITIONS, filters] as const;

export const useRequisitions = (filters: RequisitionFilters, enabled = true) =>
  useQuery<RequisitionList>({
    queryKey: requisitionsKey(filters),
    queryFn: () =>
      customFetch<RequisitionList>(
        `${REQUISITIONS}${qs({
          status: filters.status,
          q: filters.q?.trim(),
          department: filters.department,
          branch: filters.branch,
          priority: filters.priority,
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
  });

/** One step of the approval trail (raised, HR, MD, holds and reopenings). */
export type RequisitionTrailStep = {
  step: string;
  label: string;
  decision: string | null;
  by: string | null;
  role: string | null;
  comment: string | null;
  at: string | null;
};

export type RequisitionAction =
  "edit" | "submit" | "decide" | "hold" | "cancel" | "reopen" | "markFilled" | "createOpening";

export type RequisitionDetail = {
  requisition: RequisitionRow;
  trail: RequisitionTrailStep[];
  openings: OpeningRow[];
  /** Applicants of its openings per stage. */
  pipeline: Partial<Record<ApplicantStage, number>>;
  activity: AutomationActivityEntry[];
  /** What may be done now (the server's rule; a missing key reads as not allowed). */
  allowed?: Partial<Record<RequisitionAction, boolean>>;
  salaryVisible?: boolean;
  requireMd?: boolean;
};

export const requisitionKey = (id: number | null) => [`${REQUISITIONS}/${id}`] as const;

export const useRequisition = (id: number | null) =>
  useQuery<RequisitionDetail>({
    queryKey: requisitionKey(id),
    queryFn: () => customFetch<RequisitionDetail>(`${REQUISITIONS}/${id}`),
    enabled: id != null && id > 0,
  });

export type RequisitionInput = {
  departmentId: number | null;
  designationId: number | null;
  branchId: number | null;
  employmentType: WorkforceEmploymentType;
  count: number;
  reason: RequisitionReason;
  replacementForId: number | null;
  priority: RequisitionPriority;
  requiredBy: string | null;
  /** Left out entirely by a login without salary access. */
  salaryMin?: number | null;
  salaryMax?: number | null;
  experienceMin: number | null;
  experienceMax: number | null;
  qualification: string;
  skills: string[];
  jobDescription: string;
  notes: string;
};

/** 201 with the new requirement's details. `submit` sends it for approval at once (else it stays a draft). */
export const useCreateRequisition = mutationWith<RequisitionInput & { submit?: boolean }, RequisitionDetail>(
  (input) => ({ path: REQUISITIONS, body: input }),
);

/** While draft / submitted. */
export const useUpdateRequisition = mutationWith<{ id: number; data: Partial<RequisitionInput> }, RequisitionDetail>(
  ({ id, data }) => ({ path: `${REQUISITIONS}/${id}`, method: "PATCH", body: data }),
);

export const useSubmitRequisition = mutationWith<{ id: number }, RequisitionDetail>(({ id }) => ({
  path: `${REQUISITIONS}/${id}/submit`,
}));

/** HR's decision (approval right `requisition_approve`); a rejection needs the comment. */
export const useDecideRequisition = mutationWith<
  { id: number; decision: "approve" | "reject"; comment: string },
  RequisitionDetail
>(({ id, decision, comment }) => ({ path: `${REQUISITIONS}/${id}/decision`, body: { decision, comment } }));

export const useHoldRequisition = mutationWith<{ id: number; reason: string }, RequisitionDetail>(({ id, reason }) => ({
  path: `${REQUISITIONS}/${id}/hold`,
  body: { reason },
}));

export const useCancelRequisition = mutationWith<{ id: number; reason: string }, RequisitionDetail>(
  ({ id, reason }) => ({ path: `${REQUISITIONS}/${id}/cancel`, body: { reason } }),
);

export const useReopenRequisition = mutationWith<{ id: number; reason?: string }, RequisitionDetail>(
  ({ id, reason }) => ({ path: `${REQUISITIONS}/${id}/reopen`, body: { reason: reason ?? "" } }),
);

export const useMarkRequisitionFilled = mutationWith<{ id: number; comment?: string }, RequisitionDetail>(
  ({ id, comment }) => ({ path: `${REQUISITIONS}/${id}/mark-filled`, body: { comment: comment ?? "" } }),
);

/** A department short of people, or an accepted resignation nobody replaces yet: "Raise requirement" prefills from it. */
export type RequisitionSuggestion = {
  key: string;
  kind: "gap" | "resignation";
  title: string;
  detail: string;
  departmentId: number | null;
  departmentName: string | null;
  designationId: number | null;
  designationTitle: string | null;
  branchId: number | null;
  branchName: string | null;
  employmentType: WorkforceEmploymentType;
  /** How many to ask for (the gap, or 1 for a resignation). */
  count: number;
  resignation: RequisitionResignationRef | null;
  /** The New requirement form's values (a resignation's also carries its last working day as requiredBy). */
  prefill?: {
    departmentId: number | null;
    designationId: number | null;
    branchId: number | null;
    employmentType: WorkforceEmploymentType;
    count: number;
    reason: RequisitionReason;
    replacementForId?: number | null;
    requiredBy?: string | null;
  };
};

export const useRequisitionSuggestions = (enabled = true) =>
  useQuery<{ items: RequisitionSuggestion[] }>({
    queryKey: [`${REQUISITIONS}/suggestions`],
    queryFn: () => customFetch<{ items: RequisitionSuggestion[] }>(`${REQUISITIONS}/suggestions`),
    enabled,
  });

// ── Job openings ──────────────────────────────────────────────────────────────

export type OpeningRow = {
  id: number;
  ref: string;
  title: string;
  /** The careers page address part (/careers/<slug>). */
  slug: string | null;
  status: OpeningStatus;
  statusLabel?: string;
  requisition: { id: number; ref: string; status?: RequisitionStatus } | null;
  department: WfRef | null;
  designation: WfDesignationRef | null;
  branch: WfRef | null;
  employmentType: WorkforceEmploymentType;
  openings: number;
  location: string;
  experienceMin: number | null;
  experienceMax: number | null;
  salaryMin: number | null;
  salaryMax: number | null;
  showSalary: boolean;
  salaryHidden?: boolean;
  skills: string[];
  qualification: string;
  employmentTerms: string;
  closingDate: string | null;
  publishedAt: string | null;
  channels: OpeningChannel[];
  ruleSet: { id: number; name: string } | null;
  views: number;
  applicantsCount: number;
  /** Applicants per stage. */
  stageCounts: Partial<Record<ApplicantStage, number>>;
  hiredCount?: number;
  /** Published, before its closing date, careers on. */
  acceptingApplications?: boolean;
  closedAt?: string | null;
  /** The full public address (null while not published or careers is off). */
  careersUrl: string | null;
  /** Markdown-lite: "# " heading, "- " bullet, "**bold**" (as the letter templates). */
  description: string;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type OpeningList = {
  items: OpeningRow[];
  total: number;
  counts?: Record<string, number>;
  page?: number;
  pageSize?: number;
  salaryVisible?: boolean;
  /** Settings -> Recruitment: the public careers page is on. */
  careersEnabled?: boolean;
};

export type OpeningFilters = {
  status?: string;
  q?: string;
  department?: number | null;
  branch?: number | null;
  page: number;
  pageSize: number;
};

export const openingsKey = (filters: OpeningFilters) => [OPENINGS, filters] as const;

export const useOpenings = (filters: OpeningFilters, enabled = true) =>
  useQuery<OpeningList>({
    queryKey: openingsKey(filters),
    queryFn: () =>
      customFetch<OpeningList>(
        `${OPENINGS}${qs({
          status: filters.status,
          q: filters.q?.trim(),
          department: filters.department,
          branch: filters.branch,
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
  });

export type OpeningAction = "edit" | "publish" | "pause" | "close" | "duplicate";

export type OpeningDetail = OpeningRow & {
  salaryVisible?: boolean;
  careersEnabled?: boolean;
  allowed?: Partial<Record<OpeningAction, boolean>>;
  activity?: AutomationActivityEntry[];
};

export const openingKey = (id: number | null) => [`${OPENINGS}/${id}`] as const;

export const useOpening = (id: number | null) =>
  useQuery<OpeningDetail>({
    queryKey: openingKey(id),
    queryFn: () => customFetch<OpeningDetail>(`${OPENINGS}/${id}`),
    enabled: id != null && id > 0,
  });

export type OpeningInput = {
  title: string;
  requisitionId: number | null;
  departmentId: number | null;
  designationId: number | null;
  branchId: number | null;
  employmentType: WorkforceEmploymentType;
  openings: number;
  location: string;
  experienceMin: number | null;
  experienceMax: number | null;
  /** Left out entirely by a login without salary access. */
  salaryMin?: number | null;
  salaryMax?: number | null;
  showSalary?: boolean;
  skills: string[];
  qualification: string;
  employmentTerms: string;
  closingDate: string | null;
  channels: OpeningChannel[];
  ruleSetId: number | null;
  description: string;
};

/** 201 with the new opening. `publish` publishes it at once (else it stays a draft). */
export const useCreateOpening = mutationWith<OpeningInput & { publish?: boolean }, OpeningDetail>((input) => ({
  path: OPENINGS,
  body: input,
}));

export const useUpdateOpening = mutationWith<{ id: number; data: Partial<OpeningInput> }, OpeningDetail>(
  ({ id, data }) => ({ path: `${OPENINGS}/${id}`, method: "PATCH", body: data }),
);

export type OpeningStatusAction = "publish" | "pause" | "close" | "duplicate";

/** publish / pause / close answer the opening; duplicate answers the new draft copy. */
export const useOpeningAction = mutationWith<{ id: number; action: OpeningStatusAction }, OpeningDetail>(
  ({ id, action }) => ({ path: `${OPENINGS}/${id}/${action}` }),
);

// ── Applicants ────────────────────────────────────────────────────────────────

export type ApplicantOpeningRef = {
  id: number;
  title: string;
  ref?: string | null;
  employmentType?: WorkforceEmploymentType | null;
  status?: OpeningStatus;
  departmentName?: string | null;
};

export type ApplicantRow = {
  id: number;
  ref?: string | null;
  name: string;
  email: string;
  phone: string;
  city: string;
  opening: ApplicantOpeningRef | null;
  source: ApplicantSource | string;
  referredBy: string;
  currentCompany: string;
  currentDesignation: string;
  experienceYears: number | null;
  /** null with `salaryHidden` for a login without salary access. */
  currentCtc: number | null;
  expectedCtc: number | null;
  salaryHidden?: boolean;
  noticeDays: number | null;
  stage: ApplicantStage;
  stageLabel?: string;
  stageChangedAt: string | null;
  rating: number | null;
  tags: string[];
  /** The final (blended) score; `geminiScore` is the AI's own part. */
  aiScore: number | null;
  geminiScore?: number | null;
  aiRecommendation: ScreeningRecommendation | null;
  engine: ScreeningEngine | null;
  /** Another open application with the same email or phone. */
  duplicateOf: { id: number; name: string; ref?: string | null; openingTitle?: string | null } | null;
  owner: string;
  hasResume: boolean;
  onboardingCandidateId: number | null;
  onboarding?: { id: number; refNo: string; status: string } | null;
  rejectedReason: string;
  sourceLabel?: string;
  interviewsCount?: number | null;
  createdAt: string | null;
  updatedAt?: string | null;
};

export type ApplicantList = {
  items: ApplicantRow[];
  total: number;
  /** Applicants per stage for the same filters (the board's column figures). */
  counts?: Partial<Record<ApplicantStage | "total", number>>;
  page?: number;
  pageSize?: number;
  salaryVisible?: boolean;
};

export type ApplicantFilters = {
  opening?: number | null;
  /** One stage or several joined by commas. */
  stage?: string;
  source?: string;
  scoreMin?: number | null;
  scoreMax?: number | null;
  /** Applied on or after / before (YYYY-MM-DD). */
  from?: string;
  to?: string;
  q?: string;
  page: number;
  pageSize: number;
};

export const applicantsKey = (filters: ApplicantFilters) => [APPLICANTS, filters] as const;

export const useApplicants = (filters: ApplicantFilters, enabled = true) =>
  useQuery<ApplicantList>({
    queryKey: applicantsKey(filters),
    queryFn: () =>
      customFetch<ApplicantList>(
        `${APPLICANTS}${qs({
          opening: filters.opening,
          stage: filters.stage,
          source: filters.source,
          scoreMin: filters.scoreMin,
          scoreMax: filters.scoreMax,
          from: filters.from,
          to: filters.to,
          q: filters.q?.trim(),
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
  });

/** What the screening found (Gemini blended with the local score, or the local score alone). */
export type ApplicantScreening = {
  score: number | null;
  breakdown: Record<string, unknown> | null;
  summary: string;
  strengths: string[];
  gaps: string[];
  recommendation: ScreeningRecommendation | null;
  engine: ScreeningEngine;
  model: string | null;
  /** Contact lines were removed before the text went to Google. */
  redacted: boolean;
  screenedAt: string | null;
  screenedWithAiAt?: string | null;
  localScore?: number | null;
  geminiScore?: number | null;
  /** Why the local engine scored it alone (AI off, daily limit, Gemini failed ...). */
  note?: string | null;
  extracted?: Record<string, unknown>;
};

export type Interviewer = { name: string; employeeId?: number | null; email?: string | null };

export type InterviewRow = {
  id: number;
  applicantId: number;
  /** On the schedule list: who and for what. */
  applicant?: { id: number; name: string; email?: string | null } | null;
  opening?: { id: number; title: string } | null;
  round: number;
  title: string;
  scheduledAt: string | null;
  durationMin: number;
  mode: InterviewMode;
  locationOrLink: string;
  interviewers: Interviewer[];
  status: InterviewStatus;
  feedback: string;
  rating: number | null;
  recommendation: InterviewRecommendation | null;
  decidedBy: string | null;
  decidedAt?: string | null;
  cancelReason?: string | null;
  inviteSentAt?: string | null;
  endsAt?: string | null;
  createdBy: string | null;
  createdAt: string | null;
};

export type ApplicantStageChange = { stage: ApplicantStage; at: string | null; by: string | null; reason?: string };

export type ApplicantAction = "edit" | "move" | "reject" | "schedule" | "screen" | "startOnboarding" | "decide";

export type ApplicantDetail = {
  applicant: ApplicantRow & {
    coverLetter?: string;
    notes?: string;
    consentAt?: string | null;
    resumeText?: string;
  };
  resume: { filename: string; contentType: string; size: number | null; url?: string } | null;
  /** The resume was removed after the retention days (a rejected applicant). */
  resumePurgedAt?: string | null;
  /** Other open applications with the same email or phone. */
  duplicates?: { id: number; ref?: string | null; name: string; stage: ApplicantStage; openingTitle: string | null }[];
  screening: ApplicantScreening | null;
  interviews: InterviewRow[];
  stageHistory: ApplicantStageChange[];
  activity: AutomationActivityEntry[];
  allowed?: Partial<Record<ApplicantAction, boolean>>;
  salaryVisible?: boolean;
  /** The onboarding this applicant started (staff only), when there is one. */
  onboarding?: { id: number; refNo: string; status: string } | null;
};

export const applicantKey = (id: number | null) => [`${APPLICANTS}/${id}`] as const;

export const useApplicant = (id: number | null) =>
  useQuery<ApplicantDetail>({
    queryKey: applicantKey(id),
    queryFn: () => customFetch<ApplicantDetail>(`${APPLICANTS}/${id}`),
    enabled: id != null && id > 0,
  });

/** The resume file (served only to the HR login), as a Blob for the viewer / download. */
export const useApplicantResume = (id: number | null, enabled = true) =>
  useQuery<Blob>({
    queryKey: [`${APPLICANTS}/${id}/resume`],
    queryFn: () => customFetch<Blob>(`${APPLICANTS}/${id}/resume`, { responseType: "blob" }),
    enabled: enabled && id != null && id > 0,
    staleTime: 5 * 60_000,
  });

export type NewApplicantInput = {
  name: string;
  email: string;
  phone: string;
  openingId: number | null;
  source: ApplicantSource;
  referredBy: string;
  city: string;
  currentCompany: string;
  currentDesignation: string;
  experienceYears: number | null;
  /** Left out entirely by a login without salary access. */
  currentCtc?: number | null;
  expectedCtc?: number | null;
  noticeDays: number | null;
  notes: string;
  resume: File | null;
};

/** The form as the server reads it (multipart: the resume goes with the fields). */
export function applicantFormData(input: NewApplicantInput): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(input)) {
    if (key === "resume") continue;
    if (value === undefined || value === null || value === "") continue;
    form.append(key, String(value));
  }
  if (input.resume) form.append("resume", input.resume);
  return form;
}

/** 201 with the new applicant's details; `duplicateOf` on the row when the same email / phone applied already. */
export const useCreateApplicant = mutationWith<NewApplicantInput, ApplicantDetail>((input) => ({
  path: APPLICANTS,
  body: applicantFormData(input),
}));

export type ApplicantPatch = Partial<
  Pick<
    ApplicantRow,
    | "name"
    | "email"
    | "phone"
    | "city"
    | "source"
    | "referredBy"
    | "currentCompany"
    | "currentDesignation"
    | "experienceYears"
    | "currentCtc"
    | "expectedCtc"
    | "noticeDays"
    | "rating"
    | "tags"
    | "owner"
  >
> & { notes?: string; openingId?: number | null };

export const useUpdateApplicant = mutationWith<{ id: number; data: ApplicantPatch }, ApplicantDetail>(
  ({ id, data }) => ({ path: `${APPLICANTS}/${id}`, method: "PATCH", body: data }),
);

/** Moves the applicant. A rejection needs the reason; `sendEmail` sends the regret email with it. */
export const useMoveApplicantStage = mutationWith<
  { id: number; stage: ApplicantStage; reason?: string; sendEmail?: boolean },
  ApplicantDetail
>(({ id, stage, reason, sendEmail }) => ({
  path: `${APPLICANTS}/${id}/stage`,
  body: { stage, reason: reason ?? "", ...(sendEmail === undefined ? {} : { sendEmail }) },
}));

export const useScreenApplicant = mutationWith<{ id: number }, ApplicantDetail>(({ id }) => ({
  path: `${APPLICANTS}/${id}/screen`,
}));

export type ScheduleInterviewInput = {
  round: number;
  title: string;
  /** Local date-time "YYYY-MM-DDTHH:mm" (the server's time zone, Asia/Kolkata). */
  scheduledAt: string;
  durationMin: number;
  mode: InterviewMode;
  locationOrLink: string;
  interviewers: Interviewer[];
  /** The interview invitation email to the applicant (with the calendar file). */
  sendInvite: boolean;
};

export const useScheduleInterview = mutationWith<{ id: number; data: ScheduleInterviewInput }, InterviewRow>(
  ({ id, data }) => ({ path: `${APPLICANTS}/${id}/interviews`, body: data }),
);

export type InterviewPatch = Partial<
  Pick<InterviewRow, "status" | "feedback" | "rating" | "recommendation" | "scheduledAt" | "durationMin">
> & { reason?: string; sendInvite?: boolean };

export const useUpdateInterview = mutationWith<{ id: number; data: InterviewPatch }, InterviewRow>(({ id, data }) => ({
  path: `${INTERVIEWS}/${id}`,
  method: "PATCH",
  body: data,
}));

/** Sends a scheduled round's invitation (with the calendar file) to the applicant again. */
export const useResendInterviewInvite = mutationWith<
  { id: number },
  InterviewRow & { invite?: { status: string; logId?: number | null; error?: string | null } | null }
>(({ id }) => ({ path: `${INTERVIEWS}/${id}/send-invite` }));

export type StartOnboardingInput = {
  proposedEmployeeCode: string;
  expectedJoiningDate: string;
  notes?: string;
};

/** Staff only: creates the Staff Onboarding candidate prefilled from the applicant and the opening. */
export const useStartOnboarding = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: StartOnboardingInput }) =>
      customFetch<{ onboardingCandidateId: number; refNo: string; status?: string }>(
        `${APPLICANTS}/${id}/start-onboarding`,
        {
          method: "POST",
          body: JSON.stringify(data),
        },
      ),
    onSuccess: () =>
      Promise.all([invalidateRecruitmentWorkforce(client), client.invalidateQueries({ predicate: isOnboardingQuery })]),
  });
};

export type ApplicantBulkAction = "stage" | "reject" | "screen";

export const useApplicantsBulk = mutationWith<
  { ids: number[]; action: ApplicantBulkAction; stage?: ApplicantStage; reason?: string; sendEmail?: boolean },
  { done: number; skipped?: { id: number | null; reason: string }[]; emails?: { sent: number; failed: number } }
>((input) => ({ path: `${APPLICANTS}/bulk`, body: input }));

// ── Interviews schedule ───────────────────────────────────────────────────────

export type InterviewRange = "today" | "week" | "upcoming" | "past" | "all";

export type InterviewScheduleFilters = { range: InterviewRange; status?: string };

export const useInterviewSchedule = (filters: InterviewScheduleFilters, enabled = true) =>
  useQuery<{ items: InterviewRow[] }>({
    queryKey: [INTERVIEWS, filters],
    queryFn: () =>
      customFetch<{ items: InterviewRow[] }>(`${INTERVIEWS}${qs({ range: filters.range, status: filters.status })}`),
    enabled,
  });

// ── Dashboard additions (GET /api/recruitment/dashboard, additive keys) ───────

export type UpcomingJoiner = {
  id: number;
  refNo: string;
  name: string;
  department: string | null;
  designation: string | null;
  expectedJoiningDate: string | null;
  status?: string;
};

export type RecruitmentDashboardWorkforce = {
  workforce?: HeadcountFigures & { departmentsShort?: number; departmentsNotSet?: number };
  /** submitted + md_review */
  requisitionsWaiting?: number;
  requisitionsByStatus?: Partial<Record<RequisitionStatus, number>>;
  openingsPublished?: number;
  /** Applicants per stage (the funnel). */
  pipeline?: Partial<Record<ApplicantStage, number>>;
  /** Applicants received this month per source. */
  applicantsBySource?: Partial<Record<ApplicantSource | string, number>>;
  applicantsThisMonth?: number;
  /** Median days from applied to hired, null without hires. */
  timeToHireDays?: number | null;
  interviewsThisWeek?: number;
  upcomingJoiners?: UpcomingJoiner[];
  suggestions?: { departmentsShort: number; resignationsWithoutReplacement: number };
};
