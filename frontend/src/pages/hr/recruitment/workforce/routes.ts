// The addresses of Recruitment & Workforce (Phase 4, 2026-11-30). As Staff Onboarding, a tab is a PATH segment (each tab
// has an address of its own) and the list filters stay in the query string:
//
//   /hr/recruitment/required-roles                          headcount planning (one page, the old address)
//   /hr/recruitment/requirements/<tab>                      Open | Waiting approval | Filled | All
//   /hr/recruitment/requirements/<id>/<tab>                 one requirement: Details | Approval | Openings | Activity | Emails
//   /hr/recruitment/openings/<tab>                          Published | Drafts | Closed
//   /hr/recruitment/openings/new  /openings/<id>/edit       the opening editor (?requirement=<id> starts from one)
//   /hr/recruitment/applicants/<view>                       Board | List
//   /hr/recruitment/applicants/<id>/<tab>                   one applicant: Profile | Resume | ... | Activity
//   /hr/interviews/<tab>                                    Schedule | Job postings (the old page)
//
// Pure, so the sidebar, the in-app links and the redirects read from one place.

export const REQUIRED_ROLES_PATH = "/hr/recruitment/required-roles";

const clean = (path: string) => path.toLowerCase().replace(/\/+$/, "");

/** The first segment after `base` (`/hr/x/open?..` -> "open"), "" when none. */
function segmentsAfter(path: string, base: string): string[] {
  const where = clean(path);
  if (!where.startsWith(`${base}/`)) return [];
  return where.slice(base.length + 1).split("/");
}

function tabIn<T extends string>(path: string, base: string, tabs: readonly T[]): T | null {
  const [first] = segmentsAfter(path, base);
  return (tabs as readonly string[]).includes(first ?? "") ? (first as T) : null;
}

/** `<base>/12/<tab>` -> {id: 12, tab}; null when it is not a record's address. `tab` is null when missing / unknown. */
function recordIn<T extends string>(
  path: string,
  base: string,
  tabs: readonly T[],
): { id: number; tab: T | null } | null {
  const [idPart, tabPart] = segmentsAfter(path, base);
  if (!/^\d+$/.test(idPart ?? "")) return null;
  const tab = (tabs as readonly string[]).includes(tabPart ?? "") ? (tabPart as T) : null;
  return { id: Number(idPart), tab };
}

// ── Hiring requirements ──

export const REQUIREMENTS_BASE = "/hr/recruitment/requirements";
export const REQUIREMENT_TABS = ["open", "waiting", "filled", "all"] as const;
export type RequirementTab = (typeof REQUIREMENT_TABS)[number];
export const REQUIREMENT_TAB_LABEL: Record<RequirementTab, string> = {
  open: "Open",
  waiting: "Waiting approval",
  filled: "Filled",
  all: "All",
};
export const requirementsTabPath = (tab: RequirementTab) => `${REQUIREMENTS_BASE}/${tab}`;
export const requirementTabOf = (path: string) => tabIn(path, REQUIREMENTS_BASE, REQUIREMENT_TABS);

export const REQUIREMENT_PAGE_TABS = ["details", "approval", "openings", "activity", "emails"] as const;
export type RequirementPageTab = (typeof REQUIREMENT_PAGE_TABS)[number];
export const REQUIREMENT_PAGE_TAB_LABEL: Record<RequirementPageTab, string> = {
  details: "Details",
  approval: "Approval trail",
  openings: "Job openings",
  activity: "Activity",
  emails: "Emails",
};
export const requirementBase = (id: number) => `${REQUIREMENTS_BASE}/${id}`;
export const requirementPath = (id: number, tab: RequirementPageTab = "details") => `${requirementBase(id)}/${tab}`;
export const requirementAddress = (path: string) => recordIn(path, REQUIREMENTS_BASE, REQUIREMENT_PAGE_TABS);

/** What "Raise requirement" (a short headcount row, a suggestion, an accepted resignation) fills the form with. */
export type RequirementPrefill = {
  departmentId?: number | null;
  designationId?: number | null;
  branchId?: number | null;
  employmentType?: string | null;
  count?: number | null;
  reason?: string | null;
  replacementForId?: number | null;
  /** A resignation's last working day (a suggestion's prefill only; not carried in the address). */
  requiredBy?: string | null;
};

const PREFILL_KEYS: Record<Exclude<keyof RequirementPrefill, "requiredBy">, string> = {
  departmentId: "rdept",
  designationId: "rdes",
  branchId: "rbranch",
  employmentType: "rtype",
  count: "rcount",
  reason: "rreason",
  replacementForId: "rres",
};

/** The Open tab with the New requirement form opened and filled (`raise=1` plus the r* keys). */
export function raiseRequirementPath(prefill: RequirementPrefill = {}): string {
  const params = new URLSearchParams({ raise: "1" });
  for (const [key, param] of Object.entries(PREFILL_KEYS) as [
    Exclude<keyof RequirementPrefill, "requiredBy">,
    string,
  ][]) {
    const value = prefill[key];
    if (value !== null && value !== undefined && value !== "") params.set(param, String(value));
  }
  return `${requirementsTabPath("open")}?${params.toString()}`;
}

/** The prefill an address carries (null without `raise=1`). */
export function prefillOf(search: string): RequirementPrefill | null {
  const params = new URLSearchParams(search);
  if (params.get("raise") !== "1") return null;
  const n = (key: string) => {
    const v = params.get(key);
    return v && /^\d+$/.test(v) ? Number(v) : null;
  };
  return {
    departmentId: n("rdept"),
    designationId: n("rdes"),
    branchId: n("rbranch"),
    employmentType: params.get("rtype"),
    count: n("rcount"),
    reason: params.get("rreason"),
    replacementForId: n("rres"),
  };
}

/** The address without the raise / prefill keys (the form was closed). */
export function withoutPrefill(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("raise");
  for (const key of Object.values(PREFILL_KEYS)) params.delete(key);
  return params.toString();
}

// ── Job openings ──

export const OPENINGS_BASE = "/hr/recruitment/openings";
export const OPENING_TABS = ["published", "drafts", "closed"] as const;
export type OpeningTab = (typeof OPENING_TABS)[number];
export const OPENING_TAB_LABEL: Record<OpeningTab, string> = {
  published: "Published",
  drafts: "Drafts",
  closed: "Closed",
};
export const openingsTabPath = (tab: OpeningTab) => `${OPENINGS_BASE}/${tab}`;
export const openingTabOf = (path: string) => tabIn(path, OPENINGS_BASE, OPENING_TABS);
export const newOpeningPath = (requirementId?: number | null) =>
  `${OPENINGS_BASE}/new${requirementId ? `?requirement=${requirementId}` : ""}`;
export const openingEditPath = (id: number) => `${OPENINGS_BASE}/${id}/edit`;

/** The editor's address: {id: null} for a new opening, {id} for an existing one; null when it is not the editor. */
export function openingEditorAddress(path: string): { id: number | null } | null {
  const [first, second] = segmentsAfter(path, OPENINGS_BASE);
  if (first === "new") return { id: null };
  if (/^\d+$/.test(first ?? "") && (second === undefined || second === "edit" || second === "")) {
    return { id: Number(first) };
  }
  return null;
}

// ── Applicants ──

export const APPLICANTS_BASE = "/hr/recruitment/applicants";
export const APPLICANT_VIEWS = ["board", "list"] as const;
export type ApplicantView = (typeof APPLICANT_VIEWS)[number];
export const APPLICANT_VIEW_LABEL: Record<ApplicantView, string> = { board: "Board", list: "List" };
export const applicantsViewPath = (view: ApplicantView) => `${APPLICANTS_BASE}/${view}`;
export const applicantViewOf = (path: string) => tabIn(path, APPLICANTS_BASE, APPLICANT_VIEWS);

export const APPLICANT_TABS = ["profile", "resume", "screening", "interviews", "emails", "activity"] as const;
export type ApplicantTab = (typeof APPLICANT_TABS)[number];
export const APPLICANT_TAB_LABEL: Record<ApplicantTab, string> = {
  profile: "Profile",
  resume: "Resume",
  screening: "Screening",
  interviews: "Interviews",
  emails: "Emails",
  activity: "Activity",
};
export const applicantBase = (id: number) => `${APPLICANTS_BASE}/${id}`;
export const applicantPath = (id: number, tab: ApplicantTab = "profile") => `${applicantBase(id)}/${tab}`;
export const applicantAddress = (path: string) => recordIn(path, APPLICANTS_BASE, APPLICANT_TABS);

// ── Interviews ──

export const INTERVIEWS_BASE = "/hr/interviews";
export const INTERVIEW_TABS = ["schedule", "postings"] as const;
export type InterviewTab = (typeof INTERVIEW_TABS)[number];
export const INTERVIEW_TAB_LABEL: Record<InterviewTab, string> = { schedule: "Schedule", postings: "Job postings" };
export const interviewsTabPath = (tab: InterviewTab) => `${INTERVIEWS_BASE}/${tab}`;
export const interviewTabOf = (path: string) => tabIn(path, INTERVIEWS_BASE, INTERVIEW_TABS);
