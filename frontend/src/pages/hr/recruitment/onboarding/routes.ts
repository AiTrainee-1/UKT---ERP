// The addresses of Staff Onboarding (Phase 2, 2026-11-28). As the Compensation pages, a tab is a PATH segment (each tab
// has an address of its own) and the list filters stay in the query string:
//
//   /hr/recruitment/onboarding/<tab>                         the module's page: Overview | Candidates | ... | History
//   /hr/recruitment/onboarding/candidates/<id>/<tab>         one candidate: Timeline | Personal details | ... | Email logs
//
// Pure, so the sidebar, the in-app links and the redirects read from one place.

export const ONBOARDING_BASE = "/hr/recruitment/onboarding";

export const ONBOARDING_TABS = [
  "overview",
  "candidates",
  "verification",
  "letters",
  "approval",
  "email",
  "history",
] as const;
export type OnboardingTab = (typeof ONBOARDING_TABS)[number];

export const ONBOARDING_TAB_LABEL: Record<OnboardingTab, string> = {
  overview: "Overview",
  candidates: "Candidates",
  verification: "Verification",
  letters: "Company letters",
  approval: "Final approval",
  email: "Email automation",
  history: "History",
};

/** The permission key of each tab (`recruitment.onboarding` itself for the Overview); an unset part follows the page. */
export const ONBOARDING_TAB_KEY: Record<OnboardingTab, string> = {
  overview: "recruitment.onboarding",
  candidates: "recruitment.onboarding.candidates",
  verification: "recruitment.onboarding.verification",
  letters: "recruitment.onboarding.letters",
  approval: "recruitment.onboarding.approval",
  email: "recruitment.onboarding.email",
  history: "recruitment.onboarding.history",
};

export const tabPath = (tab: OnboardingTab): string => `${ONBOARDING_BASE}/${tab}`;

export const CANDIDATE_TABS = ["timeline", "personal", "documents", "letters", "employment", "emails"] as const;
export type CandidateTab = (typeof CANDIDATE_TABS)[number];

export const CANDIDATE_TAB_LABEL: Record<CandidateTab, string> = {
  timeline: "Timeline",
  personal: "Personal details",
  documents: "Documents",
  letters: "Letters",
  employment: "Employment",
  emails: "Email logs",
};

export const candidateBase = (id: number): string => `${ONBOARDING_BASE}/candidates/${id}`;
export const candidatePath = (id: number, tab: CandidateTab = "timeline"): string => `${candidateBase(id)}/${tab}`;

/** `/hr/recruitment/onboarding/candidates/12/documents` -> {id: 12, tab: "documents"}; null when it is not a candidate's
 *  address. `tab` is null when the address names none (or an unknown one): the page then opens the Timeline. */
export function candidateAddress(path: string): { id: number; tab: CandidateTab | null } | null {
  const where = path.toLowerCase().replace(/\/+$/, "");
  const prefix = `${ONBOARDING_BASE}/candidates/`;
  if (!where.startsWith(prefix)) return null;
  const [idPart, tabPart] = where.slice(prefix.length).split("/");
  if (!/^\d+$/.test(idPart ?? "")) return null;
  const id = Number(idPart);
  const tab = (CANDIDATE_TABS as readonly string[]).includes(tabPart ?? "") ? (tabPart as CandidateTab) : null;
  return { id, tab };
}

/** The module tab an address names, or null (missing / unknown: the page redirects to the first open tab). */
export function tabOf(path: string): OnboardingTab | null {
  const where = path.toLowerCase().replace(/\/+$/, "");
  if (!where.startsWith(`${ONBOARDING_BASE}/`)) return null;
  const segment = where.slice(ONBOARDING_BASE.length + 1).split("/")[0];
  return (ONBOARDING_TABS as readonly string[]).includes(segment) ? (segment as OnboardingTab) : null;
}
