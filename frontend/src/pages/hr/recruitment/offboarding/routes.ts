// The addresses of Staff Offboarding (Phase 3, 2026-11-28; the owner's route table). As Staff Onboarding, a tab is a PATH
// segment (each tab has an address of its own) and the list filters stay in the query string:
//
//   /hr/resignation/<tab>                          the module's page: Overview | Requests | ... | History
//   /hr/resignation/requests/<id>/<tab>            one resignation: Timeline | Approval | ... | Email logs
//   /hr/resignation/settings                       -> Recruitment settings, the Offboarding tab
//   /hr/recruitment/resignations                   (the old page) -> /hr/resignation/requests
//
// Pure, so the sidebar, the in-app links and the redirects read from one place.

export const OFFBOARDING_BASE = "/hr/resignation";
export const OFFBOARDING_SETTINGS_PATH = "/hr/recruitment/settings?tab=offboarding";
/** The old Recruitment -> Resignations address (bookmarks, the dashboard's links): it opens the Requests tab. */
export const LEGACY_RESIGNATIONS_PATH = "/hr/recruitment/resignations";

export const OFFBOARDING_TABS = [
  "overview",
  "requests",
  "notice-period",
  "clearance",
  "exit-interview",
  "settlement",
  "documents",
  "approvals",
  "email-automation",
  "history",
] as const;
export type OffboardingTab = (typeof OFFBOARDING_TABS)[number];

export const OFFBOARDING_TAB_LABEL: Record<OffboardingTab, string> = {
  overview: "Overview",
  requests: "Requests",
  "notice-period": "Notice period",
  clearance: "Clearance",
  "exit-interview": "Exit interview",
  settlement: "Settlement",
  documents: "Exit documents",
  approvals: "Final approval",
  "email-automation": "Email automation",
  history: "History",
};

/** The permission key of each tab (`recruitment.resignations` itself for the Overview); an unset part follows the page. */
export const OFFBOARDING_TAB_KEY: Record<OffboardingTab, string> = {
  overview: "recruitment.resignations",
  requests: "recruitment.resignations.requests",
  "notice-period": "recruitment.resignations.notice",
  clearance: "recruitment.resignations.clearance",
  "exit-interview": "recruitment.resignations.interview",
  settlement: "recruitment.resignations.settlement",
  documents: "recruitment.resignations.documents",
  approvals: "recruitment.resignations.approval",
  "email-automation": "recruitment.resignations.email",
  history: "recruitment.resignations.history",
};

export const tabPath = (tab: OffboardingTab): string => `${OFFBOARDING_BASE}/${tab}`;

export const REQUEST_TABS = [
  "timeline",
  "approval",
  "notice",
  "clearance",
  "interview",
  "settlement",
  "documents",
  "emails",
] as const;
export type RequestTab = (typeof REQUEST_TABS)[number];

export const REQUEST_TAB_LABEL: Record<RequestTab, string> = {
  timeline: "Timeline",
  approval: "Approval",
  notice: "Notice & handover",
  clearance: "Clearance",
  interview: "Exit interview",
  settlement: "Settlement",
  documents: "Documents",
  emails: "Email logs",
};

/** The module tab whose permission key a request tab follows. */
export const REQUEST_TAB_KEY: Record<RequestTab, string> = {
  timeline: OFFBOARDING_TAB_KEY.requests,
  approval: OFFBOARDING_TAB_KEY.requests,
  notice: OFFBOARDING_TAB_KEY["notice-period"],
  clearance: OFFBOARDING_TAB_KEY.clearance,
  interview: OFFBOARDING_TAB_KEY["exit-interview"],
  settlement: OFFBOARDING_TAB_KEY.settlement,
  documents: OFFBOARDING_TAB_KEY.documents,
  emails: OFFBOARDING_TAB_KEY["email-automation"],
};

export const requestBase = (id: number): string => `${OFFBOARDING_BASE}/requests/${id}`;
export const requestPath = (id: number, tab: RequestTab = "timeline"): string => `${requestBase(id)}/${tab}`;

/** `/hr/resignation/requests/12/settlement` -> {id: 12, tab: "settlement"}; null when it is not a resignation's address.
 *  `tab` is null when the address names none (or an unknown one): the page then opens the Timeline. */
export function requestAddress(path: string): { id: number; tab: RequestTab | null } | null {
  const where = path.toLowerCase().replace(/\/+$/, "");
  const prefix = `${OFFBOARDING_BASE}/requests/`;
  if (!where.startsWith(prefix)) return null;
  const [idPart, tabPart] = where.slice(prefix.length).split("/");
  if (!/^\d+$/.test(idPart ?? "")) return null;
  const tab = (REQUEST_TABS as readonly string[]).includes(tabPart ?? "") ? (tabPart as RequestTab) : null;
  return { id: Number(idPart), tab };
}

/** The module tab an address names, or null (missing / unknown: the page redirects to the first open tab). */
export function tabOf(path: string): OffboardingTab | null {
  const where = path.toLowerCase().replace(/\/+$/, "");
  if (!where.startsWith(`${OFFBOARDING_BASE}/`)) return null;
  const segment = where.slice(OFFBOARDING_BASE.length + 1).split("/")[0];
  return (OFFBOARDING_TABS as readonly string[]).includes(segment) ? (segment as OffboardingTab) : null;
}

/** /hr/resignation/settings (the owner's route table): the settings live on Recruitment settings. */
export const isSettingsAddress = (path: string): boolean =>
  path.toLowerCase().replace(/\/+$/, "") === `${OFFBOARDING_BASE}/settings`;

/** Where the old Resignations address goes (its query kept: ?id=12 opens that resignation). */
export function legacyTarget(search: string): string {
  const params = new URLSearchParams(search);
  const id = params.get("id");
  if (id && /^\d+$/.test(id)) return requestPath(Number(id));
  return `${tabPath("requests")}${search ? `?${search.replace(/^\?/, "")}` : ""}`;
}
