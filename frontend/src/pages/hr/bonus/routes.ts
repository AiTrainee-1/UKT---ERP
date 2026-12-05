// Bonus Management (owner 2026-12-04): the hub and one page per category. Tiny and free of imports on purpose: App.tsx
// (the old-address redirect) and the sidebar (its sub-items) read it without pulling the pages in.
//
//   /hr/bonus              Bonus management: the staff and production totals, links to each page and its settings
//   /hr/bonus/staff        Staff bonus: preview, generate, approve, paid, export (Settings -> Bonus -> Staff bonus settings)
//   /hr/bonus/production   Production bonus: the same for production workers (Production bonus settings)
//
// The single Bonus page lived at /hr/bonus. A link that names a category (/hr/bonus?category=staff, ?category=production)
// goes to that category's page; any other /hr/bonus address shows the hub.

export type BonusCategory = "staff" | "production";
export type BonusPage = "overview" | BonusCategory;

export const BONUS_BASE = "/hr/bonus";
export const BONUS_TITLE = "Bonus management";

export const BONUS_CATEGORIES: readonly BonusCategory[] = ["staff", "production"];

export const CATEGORY_LABEL: Record<BonusCategory, string> = { staff: "Staff", production: "Production" };

/** "Staff bonus", "Production bonus": each page's name (sentence case, as the rest of the HRMS). */
export const PAGE_TITLE: Record<BonusCategory, string> = { staff: "Staff bonus", production: "Production bonus" };

export const BONUS_PAGES: readonly { page: BonusPage; label: string; path: string }[] = [
  { page: "overview", label: "Overview", path: BONUS_BASE },
  { page: "staff", label: "Staff bonus", path: `${BONUS_BASE}/staff` },
  { page: "production", label: "Production bonus", path: `${BONUS_BASE}/production` },
];

export const bonusPath = (page: BonusPage): string => BONUS_PAGES.find((p) => p.page === page)!.path;

/** Each category's own section of Settings -> Bonus (the Settings page opens the sub-tab holding the setting named). */
export const SETTINGS_PATH: Record<BonusCategory, string> = {
  staff: "/hr/settings?tab=bonus#staff-bonus-percent",
  production: "/hr/settings?tab=bonus#production-bonus-percent",
};

/** The page an address is (compared without regard to case or a "/" at the end); null for any other address. */
export function bonusPageOf(pathname: string): BonusPage | null {
  const path = (pathname.split(/[?#]/)[0] ?? "").replace(/\/+$/, "").toLowerCase();
  if (path === BONUS_BASE) return "overview";
  return BONUS_PAGES.find((p) => p.page !== "overview" && p.path === path)?.page ?? null;
}

/** Where an address of the hub with ?category= goes: that category's page (the other query parameters are kept); null
 *  when it names no category. */
export function legacyBonusTarget(search: string): string | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const category = params.get("category");
  if (category !== "staff" && category !== "production") return null;
  params.delete("category");
  const qs = params.toString();
  return `${bonusPath(category)}${qs ? `?${qs}` : ""}`;
}
