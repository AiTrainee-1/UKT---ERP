// The addresses of the Forms page (owner 2026-12-01: the exact path /hr/Forms-creation; /hr/forms redirects here).
// No imports, so App.tsx and the sidebar can use it without pulling the page in.
//
//   /hr/Forms-creation                     the page: ?tab=forms | submissions | not-responded (+ ?form=<id> & filters)
//   /hr/Forms-creation/new                 the builder, a new form
//   /hr/Forms-creation/<id>/edit           the builder, a saved form
//   /hr/Forms-creation/submissions/<sid>   one submission's review

export const FORMS_BASE = "/hr/Forms-creation";
export const FORMS_TITLE = "Forms";
/** The short address that redirects to FORMS_BASE. */
export const FORMS_ALIAS = "/hr/forms";

export const FORMS_TABS = ["forms", "submissions", "not-responded"] as const;
export type FormsTab = (typeof FORMS_TABS)[number];
export const FORMS_TAB_LABEL: Record<FormsTab, string> = {
  forms: "Forms",
  submissions: "Submissions",
  "not-responded": "Not responded",
};

export const parseFormsTab = (v: string | null | undefined): FormsTab =>
  (FORMS_TABS as readonly string[]).includes(v ?? "") ? (v as FormsTab) : "forms";

export type FormsScreen =
  | { kind: "home" }
  | { kind: "builder"; id: number | null }
  | { kind: "review"; submissionId: number }
  | { kind: "unknown" };

/** Which screen an address is (compared without regard to case, as the router matches). */
export function formsScreen(path: string): FormsScreen {
  const base = FORMS_BASE.toLowerCase();
  const where = path.split(/[?#]/)[0].replace(/\/+$/, "");
  const lower = where.toLowerCase();
  if (lower === base) return { kind: "home" };
  if (!lower.startsWith(`${base}/`)) return { kind: "unknown" };
  const parts = where.slice(base.length + 1).split("/");
  if (parts.length === 1 && parts[0].toLowerCase() === "new") return { kind: "builder", id: null };
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && parts[1].toLowerCase() === "edit") {
    return { kind: "builder", id: Number(parts[0]) };
  }
  if (parts.length === 2 && parts[0].toLowerCase() === "submissions" && /^\d+$/.test(parts[1])) {
    return { kind: "review", submissionId: Number(parts[1]) };
  }
  return { kind: "unknown" };
}

export const newFormPath = () => `${FORMS_BASE}/new`;
export const editFormPath = (id: number) => `${FORMS_BASE}/${id}/edit`;
export const reviewPath = (sid: number) => `${FORMS_BASE}/submissions/${sid}`;
export const tabPath = (tab: FormsTab, query: Record<string, string | number | null | undefined> = {}) => {
  const params = new URLSearchParams();
  if (tab !== "forms") params.set("tab", tab);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const s = params.toString();
  return `${FORMS_BASE}${s ? `?${s}` : ""}`;
};

/** The employee's link for a form: this site's /f/<token> (the portal the employee opens is the one HR is on: on a split
 *  frontend / backend hosting the server cannot know it), else the server's own link when no token came. */
export function publicFormUrl(form: { token: string; publicUrl: string | null }, origin: string): string {
  if (form.token) return `${origin}/f/${encodeURIComponent(form.token)}`;
  if (form.publicUrl) return /^https?:\/\//i.test(form.publicUrl) ? form.publicUrl : `${origin}${form.publicUrl}`;
  return "";
}
