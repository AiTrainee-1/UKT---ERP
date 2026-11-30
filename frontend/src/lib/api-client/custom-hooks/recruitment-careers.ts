// recruitment-careers: Phase 4 (Recruitment & Workforce, 2026-11-30), part B, see ./index.ts.
//
// Four things, each with its own calls (backend: api/recruitment_plus/, migration 0202):
//   * the public careers pages (/careers, /careers/:slug): GET /api/careers, GET /api/careers/<slug> and
//     POST /api/careers/<slug>/apply, called WITHOUT the HR login (the phase 1 `portalFetch`: credentials "omit", no
//     Authorization header), so an HR session open in the same browser never rides along;
//   * Resume Screening's AI additions: the AI fields on a screened candidate and "Re-screen with AI";
//   * Recruitment settings -> Recruitment (the section 9 settings, `recruitment.settings`);
//   * the MD portal's list of hiring requirements waiting for the MD (Settings "require_md_requisition").
// Part A (Required Roles, Hiring Requirements, Job Openings, Applicants, Interviews, the dashboard) is in
// ./recruitment-workforce.ts; nothing of it is repeated here.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, customFetch, getApiOrigin } from "../custom-fetch";
import { portalFetch } from "./hr-automation";
import { mdQueryKey, mdUrl } from "./md";
import type { ScreeningCandidateItem } from "./recruitment";

// ── Shared ───────────────────────────────────────────────────────────────────

/** The server's own sentence for a refusal ({error} / {detail} / {message}), else `fallback`. */
export function careersErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown; message?: unknown } | null;
    for (const v of [data?.error, data?.detail, data?.message]) if (typeof v === "string" && v.trim()) return v.trim();
    if (err.status === 403) return "Your role may not do this.";
    if (err.status === 429) return "Too many tries in a short time. Please wait a few minutes and try again.";
  }
  return fallback;
}

/** The refusal's machine code ({code}: careers_disabled, closed, duplicate, ai_off, ...), or null. */
export function careersErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { code?: unknown } | null;
  return data && typeof data.code === "string" ? data.code : null;
}

// ── Public careers (no HR login) ─────────────────────────────────────────────

const CAREERS = "/api/careers";

export type CareersCompany = { name: string; logoUrl?: string | null; tagline?: string | null };

/** One published opening as the careers list shows it (salary only when the opening shows it). */
export type CareerOpening = {
  slug: string;
  title: string;
  department: string | null;
  location: string | null;
  /** staff | production */
  employmentType: string;
  employmentTypeLabel?: string | null;
  experienceMin: number | null;
  experienceMax: number | null;
  showSalary?: boolean;
  salaryMin?: number | null;
  salaryMax?: number | null;
  closingDate: string | null;
  publishedAt?: string | null;
  /** The short text of the card (the first lines of the description). */
  summary: string;
  openings?: number | null;
};

export type CareersListing = {
  /** Settings -> Recruitment "careers page": off = no opening is listed and nobody can apply online. */
  enabled: boolean;
  company: CareersCompany;
  /** Settings -> Recruitment: the careers intro and the company blurb. */
  intro: string;
  blurb: string;
  openings: CareerOpening[];
};

export type CareerOpeningDetail = CareerOpening & {
  /** May be simple HTML (the opening editor's rich text): shown through RichText, never as raw HTML. */
  description: string;
  /** The old job board's requirements text (an opening made there may only have this). */
  requirements: string;
  qualification: string;
  skills: string[];
  employmentTerms: string;
  /** False once it is closed, filled or past its closing date (the page still shows it). */
  acceptingApplications: boolean;
  company?: CareersCompany;
};

/** What the apply form sends (multipart; the resume is a pdf / docx of at most 5 MB). */
export type CareersApplyInput = {
  name: string;
  email: string;
  phone: string;
  city: string;
  experienceYears: string;
  currentCompany: string;
  expectedCtc: string;
  noticeDays: string;
  coverLetter: string;
  resume: File | null;
  consent: boolean;
  /** The honeypot: a person never sees or fills it; a bot that does is refused by the server. */
  website: string;
};

export type CareersApplyResult = { ref: string; message?: string | null };

type RawRecord = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** An opening as the server sends it, tolerant of the older spelling of a few fields (type, shortText). */
export function normalizeCareerOpening(raw: RawRecord): CareerOpening {
  return {
    slug: str(raw.slug),
    title: str(raw.title),
    department: strOrNull(raw.department ?? raw.departmentName),
    location: strOrNull(raw.location),
    employmentType: str(raw.employmentType ?? raw.type) || "staff",
    employmentTypeLabel: strOrNull(raw.employmentTypeLabel ?? raw.typeLabel),
    experienceMin: numOrNull(raw.experienceMin),
    experienceMax: numOrNull(raw.experienceMax),
    showSalary: raw.showSalary === undefined ? raw.salaryMin != null || raw.salaryMax != null : !!raw.showSalary,
    salaryMin: numOrNull(raw.salaryMin),
    salaryMax: numOrNull(raw.salaryMax),
    closingDate: strOrNull(raw.closingDate),
    publishedAt: strOrNull(raw.publishedAt),
    summary: str(raw.summary ?? raw.shortText ?? raw.short),
    openings: numOrNull(raw.openings),
  };
}

function normalizeListing(raw: RawRecord | null): CareersListing {
  const r = raw ?? {};
  const company = (r.company ?? {}) as RawRecord;
  const list = Array.isArray(r.openings) ? r.openings : Array.isArray(r.items) ? r.items : [];
  return {
    enabled: r.enabled === undefined ? true : !!r.enabled,
    company: { name: str(company.name), logoUrl: strOrNull(company.logoUrl), tagline: strOrNull(company.tagline) },
    intro: str(r.intro ?? r.careersIntro),
    blurb: str(r.blurb ?? r.companyBlurb),
    openings: (list as RawRecord[]).map(normalizeCareerOpening),
  };
}

function normalizeDetail(raw: RawRecord): CareerOpeningDetail {
  const company = raw.company as RawRecord | undefined;
  return {
    ...normalizeCareerOpening(raw),
    description: str(raw.description),
    requirements: str(raw.requirements),
    qualification: str(raw.qualification),
    skills: Array.isArray(raw.skills) ? raw.skills.map(str).filter(Boolean) : [],
    employmentTerms: str(raw.employmentTerms),
    acceptingApplications: raw.acceptingApplications === undefined ? true : !!raw.acceptingApplications,
    company: company ? { name: str(company.name), logoUrl: strOrNull(company.logoUrl) } : undefined,
  };
}

export const careersQueryKey = () => ["careers"] as const;
export const careerOpeningQueryKey = (slug: string) => ["careers", slug] as const;

/** The published openings (one read; a candidate rarely needs it refreshed while reading). */
export const useCareers = () =>
  useQuery<CareersListing>({
    queryKey: careersQueryKey(),
    queryFn: async () => normalizeListing(await portalFetch<RawRecord>(CAREERS)),
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

/** One opening by its public address. A 404 / 410 means it is not (or no longer) published. */
export const useCareerOpening = (slug: string) =>
  useQuery<CareerOpeningDetail>({
    queryKey: careerOpeningQueryKey(slug),
    queryFn: async () => normalizeDetail(await portalFetch<RawRecord>(`${CAREERS}/${encodeURIComponent(slug)}`)),
    enabled: slug.length > 0,
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

/** The multipart body of an application (the field names of the API contract). */
export function careersApplyForm(input: CareersApplyInput): FormData {
  const form = new FormData();
  form.append("name", input.name.trim());
  form.append("email", input.email.trim());
  form.append("phone", input.phone.trim());
  form.append("city", input.city.trim());
  form.append("experience_years", input.experienceYears.trim());
  form.append("current_company", input.currentCompany.trim());
  form.append("expected_ctc", input.expectedCtc.trim());
  form.append("notice_days", input.noticeDays.trim());
  form.append("cover_letter", input.coverLetter.trim());
  form.append("consent", input.consent ? "true" : "false");
  form.append("website", input.website);
  if (input.resume) form.append("resume", input.resume, input.resume.name);
  return form;
}

/** Sends an application. Never retried: a second POST would be a second application. */
export const useCareersApply = (slug: string) =>
  useMutation({
    mutationFn: (input: CareersApplyInput) =>
      portalFetch<CareersApplyResult>(`${CAREERS}/${encodeURIComponent(slug)}/apply`, {
        method: "POST",
        body: careersApplyForm(input),
      }),
  });

/** The server's per-field problems of a refused application ({errors: {email: "..."}} or {fields: {...}}), keyed by
 *  the form's own names. */
export function careersFieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError)) return {};
  const data = (err.data ?? null) as RawRecord | null;
  // the server refuses one field at a time ({error, code, field}); a bag of them ({errors: {...}}) is read too
  const single =
    typeof data?.field === "string" && typeof data?.error === "string" ? { [data.field]: data.error } : null;
  const bag = (data?.errors ?? data?.fields ?? single) as Record<string, unknown> | null;
  if (!bag || typeof bag !== "object") return {};
  const out: Record<string, string> = {};
  const toForm: Record<string, string> = {
    experience_years: "experienceYears",
    current_company: "currentCompany",
    expected_ctc: "expectedCtc",
    notice_days: "noticeDays",
    cover_letter: "coverLetter",
  };
  for (const [key, value] of Object.entries(bag)) {
    const message = Array.isArray(value) ? value.map(str).find(Boolean) : str(value);
    if (message) out[toForm[key] ?? key] = message;
  }
  return out;
}

/** The public address of an opening (for "Copy careers link" and the old /apply/job/:id redirect). */
export function careersOpeningUrl(slug: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}${base}/careers/${encodeURIComponent(slug)}`;
}

/** A logo the server gives as an /api path is fetched from the API's origin (split frontend / backend hosting). */
export const careersLogoSrc = (url: string | null | undefined): string | null =>
  url ? (url.startsWith("/") ? `${getApiOrigin()}${url}` : url) : null;

// ── Resume Screening: the AI additions ───────────────────────────────────────

export type ScreeningAiEngine = "gemini" | "local";
export type ScreeningAiRecommendation = "shortlist" | "consider" | "reject";

/** What the smarter screening adds to a screened candidate (ScreeningCandidate's additive fields). The contact fields
 *  stay the local parser's: Gemini never sees them (the resume text is redacted before it is sent). */
export type ScreeningAiFields = {
  /** Gemini's own score (0-100) before the blend; null when Gemini was not used. */
  aiScore: number | null;
  aiSummary: string | null;
  aiStrengths: string[];
  aiGaps: string[];
  aiRecommendation: ScreeningAiRecommendation | null;
  /** Which engine made the final score: "gemini" (blended with the local score) or "local" only. */
  engine: ScreeningAiEngine | null;
  model: string | null;
  screenedWithAiAt: string | null;
  /** The server's sentence when the AI was not used ("AI screening is switched off ...", "Gemini took too long to
   *  answer, so the local score was used."); null for a Gemini result. */
  aiFallbackReason?: string | null;
  /** The local scorer's own score (before the blend). */
  localScore?: number | null;
  /** The resume text was redacted before it went to Google. */
  redacted?: boolean | null;
};

/** A screened candidate as the page reads it now: the AI fields are optional until every server sends them. */
export type ScreeningCandidateWithAi = ScreeningCandidateItem & Partial<ScreeningAiFields>;

const isScreeningCandidatesQuery = (q: { queryKey: readonly unknown[] }) =>
  typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/recruitment/resume-screening/candidates");

/** "Re-screen with AI": runs the smarter screening again on one candidate's stored resume and answers the candidate. */
export function useRescreenCandidate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: number) =>
      customFetch<ScreeningCandidateWithAi>(`/api/recruitment/resume-screening/candidates/${id}/rescreen`, {
        method: "POST",
      }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ predicate: isScreeningCandidatesQuery }),
        client.invalidateQueries({ queryKey: SCREENING_AI_STATUS_KEY }),
      ]),
  });
}

/** Whether AI screening is on and can run, for Resume Screening's note (GET .../resume-screening/ai-status, readable
 *  with Resume Screening itself). When it cannot be read the answer is `undefined`, and the page then only explains a
 *  candidate's own engine. */
export type ScreeningAiStatus = {
  enabled: boolean;
  /** The Gemini key is set on the server. */
  configured: boolean;
  model: string;
  weight: number;
  dailyLimit: number;
  usedToday: number | null;
};

export const SCREENING_AI_STATUS_KEY = ["/api/recruitment/resume-screening/ai-status"] as const;

export function useScreeningAiStatus(): ScreeningAiStatus | undefined {
  const { data } = useQuery<ScreeningAiStatus>({
    queryKey: SCREENING_AI_STATUS_KEY,
    queryFn: () => customFetch<ScreeningAiStatus>(SCREENING_AI_STATUS_KEY[0]),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  return data;
}

// ── Recruitment settings -> Recruitment (section 9) ──────────────────────────

const SETTINGS = "/api/recruitment/settings";

export type HiringSettings = {
  /** Hiring requirements go to the MD after HR's approval. */
  requireMdRequisition: boolean;
  /** The public careers page lists the published openings and takes applications. */
  careersEnabled: boolean;
  careersIntro: string;
  companyBlurb: string;
  /** The "application received" email (catalog type recruitment_application_received). */
  ackEmailEnabled: boolean;
  /** Screen an application on its own when the opening has a rule set. */
  autoScreenOnApply: boolean;
  aiEnabled: boolean;
  /** "" = the MD assistant's model (and its fallbacks). */
  aiModel: string;
  /** The AI's share of the final score, 0 to 1 (final = weight x AI + (1 - weight) x local). */
  aiWeight: number;
  dailyAiLimit: number;
  /** Always true: phone, email, Aadhaar, PAN and address lines are removed before a resume goes to Google. */
  redactPii: boolean;
  /** The language of the AI's summaries ("en" | "ta"). */
  summaryLanguage: string;
  /** An accepted resignation raises a draft replacement requirement on its own. */
  autoReplacementDraft: boolean;
  defaultInterviewMinutes: number;
  /** Hours before an interview that the reminder goes to the interviewers and the candidate; 0 = no reminder. */
  interviewReminderHours: number;
  /** The same email / phone on another application within these days is flagged as a duplicate. */
  duplicateWindowDays: number;
  /** Resumes of rejected applicants are removed after these days. */
  applicantRetentionDays: number;
  // read only
  /** The model actually used (the MD assistant's when aiModel is ""). */
  aiModelInUse?: string | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
  /** The Gemini key is set on the server (GEMINI_API_KEY). */
  aiConfigured?: boolean;
  /** AI screenings used today (against the daily limit). */
  aiUsedToday?: number | null;
  /** The models the server offers (the MD assistant's model first). */
  aiModels?: { value: string; label: string }[];
  summaryLanguages?: { value: string; label: string }[];
  /** The public address of the careers page. */
  careersUrl?: string | null;
  limits?: Record<string, { min: number; max: number }>;
  /** This login may change them (Edit on recruitment.settings). */
  canChange?: boolean;
};

export type HiringSettingsInput = Omit<
  HiringSettings,
  | "aiModelInUse"
  | "updatedAt"
  | "updatedBy"
  | "aiConfigured"
  | "aiUsedToday"
  | "aiModels"
  | "summaryLanguages"
  | "careersUrl"
  | "limits"
  | "canChange"
>;

export const HIRING_SETTINGS_KEY = [SETTINGS] as const;

/** `quiet`: for a page that only peeks at the settings (Resume Screening's AI note): no retry. */
export const useHiringSettings = (options: { enabled?: boolean; quiet?: boolean } = {}) =>
  useQuery<HiringSettings>({
    queryKey: HIRING_SETTINGS_KEY,
    queryFn: () => customFetch<HiringSettings>(SETTINGS),
    enabled: options.enabled ?? true,
    staleTime: 60_000,
    ...(options.quiet ? { retry: false, refetchOnWindowFocus: false } : {}),
  });

export const useSaveHiringSettings = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<HiringSettingsInput>) =>
      customFetch<HiringSettings>(SETTINGS, { method: "PUT", body: JSON.stringify(data) }),
    onSuccess: (data) => client.setQueryData(HIRING_SETTINGS_KEY, data),
  });
};

// ── MD portal: hiring requirements waiting for the MD ────────────────────────

export type MdRequisitionTrailEntry = {
  /** raised | submitted | hr | md | hold | ... */
  step?: string;
  /** "HR", "Managing Director", "Raised" (the server's words). */
  label?: string | null;
  role?: string | null;
  decision?: string | null;
  by?: string | null;
  at?: string | null;
  comment?: string | null;
};

export type MdRequisition = {
  id: number;
  /** "REQ-2026-0001" */
  ref: string;
  /** The requirement's own title (the designation's, else "<department> position"). */
  title: string;
  department: string | null;
  designation: string | null;
  branch: string | null;
  /** staff | production */
  employmentType: string;
  count: number;
  /** new_position | replacement | expansion | temporary */
  reason: string;
  reasonLabel?: string | null;
  /** The resignation a replacement is for. */
  replacementFor?: { name: string; code?: string | null } | null;
  /** low | normal | high | urgent */
  priority: string;
  requiredBy: string | null;
  /** Only for a login that may see salaries (null otherwise). */
  salaryMin?: number | null;
  salaryMax?: number | null;
  experienceMin?: number | null;
  experienceMax?: number | null;
  qualification?: string | null;
  skills?: string[];
  jobDescription?: string | null;
  notes?: string | null;
  status: string;
  statusLabel?: string | null;
  raisedBy: string | null;
  /** hr | hod | md | system */
  raisedRole?: string | null;
  createdAt: string | null;
  approvalTrail: MdRequisitionTrailEntry[];
  /** pending while it waits for the MD. */
  mdStatus: "pending" | "approved" | "rejected" | null;
  /** The department's figures today (sanctioned, active, gap), when the server sends them. */
  headcount?: { sanctioned: number; active: number; gap: number } | null;
};

export type MdRequisitionsResponse = { requireMdRequisition: boolean; items: MdRequisition[] };
export type MdRequisitionDecision = "approve" | "reject";

/** The MD portal's address of the list. */
export const MD_REQUISITIONS_PATH = "/md/approvals/requisitions";

/** A name from either a plain string or the HR side's {id, name} / {id, title} object. */
const nameOf = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() || null;
  if (v && typeof v === "object") {
    const o = v as RawRecord;
    return strOrNull(o.name ?? o.title);
  }
  return null;
};

/** One requirement as the MD list shows it, from the server's row (the HR row's shape: department / designation /
 *  branch as objects, the resignation as {employeeName, employeeCode}, the trail as `trail` or `approvalTrail`). */
export function normalizeMdRequisition(raw: RawRecord): MdRequisition {
  const rep = raw.replacementFor as RawRecord | null | undefined;
  const trailRaw = Array.isArray(raw.approvalTrail) ? raw.approvalTrail : Array.isArray(raw.trail) ? raw.trail : [];
  const head = raw.headcount as RawRecord | null | undefined;
  const md = str(raw.mdStatus);
  return {
    id: Number(raw.id),
    ref: str(raw.ref ?? raw.refNo),
    title: str(raw.title),
    department: nameOf(raw.department),
    designation: nameOf(raw.designation),
    branch: nameOf(raw.branch),
    employmentType: str(raw.employmentType) || "staff",
    count: Number(raw.count ?? 1) || 1,
    reason: str(raw.reason),
    reasonLabel: strOrNull(raw.reasonLabel),
    replacementFor: rep
      ? { name: str(rep.employeeName ?? rep.name), code: strOrNull(rep.employeeCode ?? rep.code) }
      : null,
    priority: str(raw.priority) || "normal",
    requiredBy: strOrNull(raw.requiredBy),
    salaryMin: numOrNull(raw.salaryMin),
    salaryMax: numOrNull(raw.salaryMax),
    experienceMin: numOrNull(raw.experienceMin),
    experienceMax: numOrNull(raw.experienceMax),
    qualification: strOrNull(raw.qualification),
    skills: Array.isArray(raw.skills) ? raw.skills.map(str).filter(Boolean) : [],
    jobDescription: strOrNull(raw.jobDescription),
    notes: strOrNull(raw.notes),
    status: str(raw.status),
    statusLabel: strOrNull(raw.statusLabel),
    raisedBy: strOrNull(raw.raisedBy),
    raisedRole: strOrNull(raw.raisedRole),
    createdAt: strOrNull(raw.createdAt ?? raw.submittedAt),
    approvalTrail: trailRaw as MdRequisitionTrailEntry[],
    mdStatus: md === "pending" || md === "approved" || md === "rejected" ? md : null,
    headcount:
      head && head.sanctioned != null
        ? { sanctioned: Number(head.sanctioned), active: Number(head.active ?? 0), gap: Number(head.gap ?? 0) }
        : null,
  };
}

export function normalizeMdRequisitions(raw: RawRecord | null): MdRequisitionsResponse {
  const r = raw ?? {};
  const list = (Array.isArray(r.items) ? r.items : Array.isArray(r.requisitions) ? r.requisitions : []) as RawRecord[];
  return {
    requireMdRequisition: !!(r.requireMdRequisition ?? r.requireMd),
    items: list.map(normalizeMdRequisition),
  };
}

const MD_REQUISITIONS = "recruitment/requisitions";

/** The requirements in the MD's review (refreshed every minute, like the heads' lists). A 4xx is not retried. */
export const useMdRequisitions = (options: { enabled?: boolean } = {}) =>
  useQuery<MdRequisitionsResponse>({
    queryKey: mdQueryKey(MD_REQUISITIONS),
    queryFn: async ({ signal }) =>
      normalizeMdRequisitions(await customFetch<RawRecord>(mdUrl(MD_REQUISITIONS), { signal })),
    retry: (failures, error) => !(error instanceof ApiError && error.status < 500) && failures < 1,
    staleTime: 30_000,
    refetchInterval: 60_000,
    enabled: options.enabled ?? true,
  });

const isMdRequisitionsKey = (key: readonly unknown[]) =>
  key[0] === "/api/md" && typeof key[1] === "string" && key[1].startsWith("recruitment/");

/** The MD's decision: approve (HR can open it as a job opening) or reject (the reason is required). */
export function useMdDecideRequisition() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision, comment }: { id: number; decision: MdRequisitionDecision; comment?: string }) =>
      customFetch<unknown>(`/api/md/recruitment/requisitions/${id}/decide`, {
        method: "POST",
        body: JSON.stringify({ decision, ...(comment ? { comment } : {}) }),
      }),
    onSettled: () => client.invalidateQueries({ predicate: (q) => isMdRequisitionsKey(q.queryKey) }),
  });
}

const ROLE_WORD: Record<string, string> = {
  hr: "HR",
  hod: "Department Head",
  md: "Managing Director",
  system: "The system",
};

/** A trail step's own words (recruitment_plus/requisitions.py _STEP_LABEL), for a row that sends no label. */
const STEP_WORD: Record<string, string> = {
  raised: "Raised",
  submitted: "Sent for approval",
  hr: "HR",
  md: "Managing Director",
  hold: "Put on hold",
  cancel: "Cancelled",
  reopen: "Reopened",
  opened: "Job opening published",
  filled: "Filled",
  edited: "Edited",
};

/** "HR approved by Asha", "Raised by Ravi" (the house words: "Department Head", never "HOD"). */
export function requisitionTrailText(e: MdRequisitionTrailEntry): string {
  const label = e.label?.trim() || (e.step && STEP_WORD[e.step]) || (e.role ? (ROLE_WORD[e.role] ?? e.role) : "");
  const who = label.replace(/\bHOD\b/g, "Department Head");
  const what = e.decision === "approved" ? "approved" : e.decision === "rejected" ? "rejected" : (e.decision ?? "");
  return [who, what].filter(Boolean).join(" ") + (e.by ? ` by ${e.by}` : "");
}
