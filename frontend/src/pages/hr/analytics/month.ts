import {
  MONTHS_LONG,
  addDays,
  dayMonth,
  fromSearch,
  isIso,
  isoOf,
  monthEnd,
  mondayOf,
  parseTab,
  type Filters,
} from "./logic";
import type { AnalyticsTab } from "./types";

// HR Analytics, month by month (owner 2026-12-04): Staff and Production are pages of their own, each picks a month (with a
// Mon-Sun week of it or a custom range as a second choice) and lists only the employees with records in it. The month is
// always in the address (?month=2026-11), so a reload or a shared link opens the same month. Pure: unit-tested.

export const ANALYTICS_BASE = "/hr/analytics";
export const analyticsPath = (tab: AnalyticsTab): string => `${ANALYTICS_BASE}/${tab}`;
export const PAGE_TITLE: Record<AnalyticsTab, string> = {
  staff: "Staff analytics",
  production: "Production analytics",
};

/** The month picker goes no further back (as the server's FIRST_YEAR). */
export const FIRST_YEAR = 2015;
/** The longest custom range the server answers (period.MAX_DAYS). */
export const MAX_DAYS = 366;

const pad2 = (n: number) => String(n).padStart(2, "0");
const minIso = (a: string, b: string) => (a <= b ? a : b);
const maxIso = (a: string, b: string) => (a >= b ? a : b);

// ── Months ("2026-11") ───────────────────────────────────────────────────────────────────────────────────────────────

export type MonthKey = string;

export const monthKey = (year: number, month: number): MonthKey => `${year}-${pad2(month)}`;
/** "2026-11-21" -> "2026-11". */
export const monthOfIso = (iso: string): MonthKey => iso.slice(0, 7);

/** "2026-11" -> { year: 2026, month: 11 }; anything else (or before FIRST_YEAR) -> null. */
export function parseMonthKey(value: string | null | undefined): { year: number; month: number } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(value ?? "");
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (year < FIRST_YEAR || month < 1 || month > 12) return null;
  return { year, month };
}

export function shiftMonthKey(key: MonthKey, delta: number): MonthKey {
  const { year, month } = parseMonthKey(key)!;
  const d = new Date(year, month - 1 + delta, 1);
  return monthKey(d.getFullYear(), d.getMonth() + 1);
}

/** "November 2026". */
export function monthKeyLabel(key: MonthKey): string {
  const p = parseMonthKey(key);
  return p ? `${MONTHS_LONG[p.month - 1]} ${p.year}` : "";
}

export const firstOfMonth = (key: MonthKey): string => `${key}-01`;
export function lastOfMonth(key: MonthKey): string {
  const { year, month } = parseMonthKey(key)!;
  return monthEnd(year, month);
}

/** The earliest month the picker offers, and whether a month can be stepped to (not after this month). */
export const FIRST_MONTH: MonthKey = monthKey(FIRST_YEAR, 1);
export const canPickMonth = (key: MonthKey, today: string): boolean =>
  !!parseMonthKey(key) && key >= FIRST_MONTH && key <= monthOfIso(today);

// ── The page's address ───────────────────────────────────────────────────────────────────────────────────────────────

export type PageUrl = {
  /** "2026-11": always written (the page puts this month in when it opens without one). */
  month: string;
  /** The Monday of a Mon-Sun week of the month (the week is cut to the month). */
  week: string;
  /** A custom range: both days, any months (up to MAX_DAYS). */
  from: string;
  to: string;
  dept: string;
  emp: string;
  q: string;
  /** The category drill-down that is open. */
  cat: string;
  /** The employee drill-down that is open. */
  person: string;
};

/** A module constant: useUrlParams leaves a default out of the address. */
export const PAGE_URL_DEFAULTS: PageUrl = {
  month: "",
  week: "",
  from: "",
  to: "",
  dept: "",
  emp: "",
  q: "",
  cat: "",
  person: "",
};

export type RangeKind = "month" | "week" | "custom";

/** The days the page asks the server for, and the month the picker shows. */
export type PagePeriod = { kind: RangeKind; month: MonthKey; from: string; to: string };

/**
 * The period of an address, as of `today`. A month that is not a real one, or after this month, is this month. A week is
 * the Mon-Sun week of its day, cut to the month and to today (a week outside the month is the whole month). A custom
 * range needs both days: it is put in order, ends today at the latest and is at most MAX_DAYS long. A month still running
 * ends today, like the server's own clamp.
 */
export function resolvePagePeriod(url: Pick<PageUrl, "month" | "week" | "from" | "to">, today: string): PagePeriod {
  const month = canPickMonth(url.month, today) ? url.month : monthOfIso(today);
  if (isIso(url.from) && isIso(url.to)) {
    let [from, to] = url.from <= url.to ? [url.from, url.to] : [url.to, url.from];
    to = minIso(to, today);
    from = minIso(maxIso(from, addDays(to, -(MAX_DAYS - 1))), to);
    return { kind: "custom", month: canPickMonth(url.month, today) ? url.month : monthOfIso(to), from, to };
  }
  const first = firstOfMonth(month);
  const last = minIso(lastOfMonth(month), today);
  if (isIso(url.week)) {
    const monday = mondayOf(url.week);
    const from = maxIso(monday, first);
    const to = minIso(addDays(monday, 6), last);
    if (from <= to) return { kind: "week", month, from, to };
  }
  return { kind: "month", month, from: first, to: last };
}

export type WeekChoice = { value: string; label: string; from: string; to: string };

/** The Mon-Sun weeks of a month (cut to the month and to today), as the range select lists them. */
export function weekChoices(month: MonthKey, today: string): WeekChoice[] {
  const first = firstOfMonth(month);
  const last = minIso(lastOfMonth(month), today);
  const out: WeekChoice[] = [];
  for (let monday = mondayOf(first), n = 1; monday <= last; monday = addDays(monday, 7), n += 1) {
    const from = maxIso(monday, first);
    const to = minIso(addDays(monday, 6), last);
    out.push({
      value: monday,
      label: `Week ${n}: ${from === to ? dayMonth(from) : `${dayMonth(from)} - ${dayMonth(to)}`}`,
      from,
      to,
    });
  }
  return out;
}

/** The range select's value: "month", a week's Monday, or "custom". */
export function rangeValue(p: PagePeriod): string {
  if (p.kind === "week") return mondayOf(p.from);
  return p.kind;
}

/** What the range select's choice writes to the address. "custom" starts from the days shown, so nothing jumps. */
export function rangePatch(value: string, p: PagePeriod): Partial<PageUrl> {
  if (value === "custom") return { week: "", from: p.from, to: p.to };
  if (isIso(value)) return { week: value, from: "", to: "" };
  return { week: "", from: "", to: "" };
}

/** A month picked (the picker, its arrows): the whole month, every other filter kept. */
export const monthPatch = (month: MonthKey): Partial<PageUrl> => ({ month, week: "", from: "", to: "" });

export type PageState = {
  period: PagePeriod;
  dept: number | null;
  emp: number | null;
  q: string;
  cat: string | null;
  person: number | null;
};

const positiveId = (v: string | null | undefined): number | null => {
  const n = Number(v);
  return v && Number.isInteger(n) && n > 0 ? n : null;
};

export function pageStateFromUrl(url: Partial<PageUrl>, today: string): PageState {
  return {
    period: resolvePagePeriod(
      { month: url.month ?? "", week: url.week ?? "", from: url.from ?? "", to: url.to ?? "" },
      today,
    ),
    dept: positiveId(url.dept),
    emp: positiveId(url.emp),
    q: (url.q ?? "").slice(0, 100),
    cat: url.cat ? url.cat : null,
    person: positiveId(url.person),
  };
}

/** The page's filters in the shape the summary / category / employee calls and the exports read (logic.serverParams). */
export function pageFilters(tab: AnalyticsTab, s: PageState): Filters {
  return {
    tab,
    period: { preset: s.period.kind, from: s.period.from, to: s.period.to },
    dept: s.dept,
    emp: s.emp,
    q: s.q,
  };
}

/** Narrowed beyond "the whole month, everyone": Clear shows (it keeps the month). */
export const pageNarrowed = (s: PageState): boolean =>
  s.dept !== null || s.emp !== null || s.q.trim() !== "" || s.period.kind !== "month";

/** What Clear writes: every filter back, the month kept. */
export const CLEAR_PATCH: Partial<PageUrl> = { week: "", from: "", to: "", dept: "", emp: "", q: "" };

// ── The old single page's links (/hr/analytics?tab=production&period=last_month ...) ────────────────────────────────

/** A day range as the new address: a whole month (to today while it runs), one week of a month, else a custom range. */
export function periodToPageUrl(from: string, to: string, today: string): Partial<PageUrl> {
  const month = monthOfIso(from);
  if (monthOfIso(to) === month && from === firstOfMonth(month) && to === minIso(lastOfMonth(month), today)) {
    return { month };
  }
  const monday = mondayOf(from);
  const week = resolvePagePeriod({ month, week: monday, from: "", to: "" }, today);
  if (week.kind === "week" && week.from === from && week.to === to) return { month, week: monday };
  return { month: monthOfIso(to), from, to };
}

/**
 * Where an old Analytics address goes now: ?tab=production to the Production page, anything else to Staff (or to the
 * page the role can see when it cannot see that one). The old period becomes a month / week / range; the department,
 * employee, search and an open drill-down come along. New-style month links (?month=2026-10) are kept as they are.
 */
export function legacyAnalyticsTarget(search: string, today: string, canSee: (tab: AnalyticsTab) => boolean): string {
  const params = new URLSearchParams(search);
  const wanted = parseTab(params.get("tab"));
  const other: AnalyticsTab = wanted === "staff" ? "production" : "staff";
  const tab = canSee(wanted) || !canSee(other) ? wanted : other;
  const next: Partial<PageUrl> = {};
  const isNew = ["month", "week"].some((k) => params.has(k)) || (params.has("from") && !params.has("period"));
  if (isNew) {
    for (const key of ["month", "week", "from", "to"] as const) next[key] = params.get(key) ?? "";
  } else if (params.has("period") || params.has("from")) {
    const old = fromSearch(search, today).period;
    Object.assign(next, periodToPageUrl(old.from, old.to, today));
  }
  const old = fromSearch(search, today);
  if (old.dept) next.dept = String(old.dept);
  if (old.emp) next.emp = String(old.emp);
  if (old.q.trim()) next.q = old.q.trim();
  // a drill-down belongs to its page: it comes along only to the page it was opened on
  if (tab === wanted && old.cat) next.cat = old.cat;
  if (tab === wanted && old.person) next.person = String(old.person);
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(next)) if (value) out.set(key, value);
  const qs = out.toString();
  return `${analyticsPath(tab)}${qs ? `?${qs}` : ""}`;
}

/** Today in the browser's calendar (the factory is in India, as the browser is). */
export const todayIso = (): string => isoOf(new Date());
