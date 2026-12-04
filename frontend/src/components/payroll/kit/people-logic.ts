import { dateTime } from "@/components/payroll/kit/format";
import type { Tone } from "@/lib/statusTones";

// The pure side of the people lists the Payroll sub-pages share (Staff Payroll -> Hold / New Joiners / Skipped / Not
// Included, owner 2026-12-03; the Production Payroll cycle pages' same sub-pages): the filters kept in the address, the
// search and department filters, the Missed Payroll status words and how a bulk action's answer is told back. Moved here
// from Staff Payroll's pages/page-logic.ts (which re-exports them) so both payrolls read the same.

export const ALL = "all";
/** The department filter's value for people with no department. */
export const NO_DEPARTMENT = "none";

// ── The address ───────────────────────────────────────────────────────────────

/**
 * A page's filters from the address: the shell's values first (when its defaults list the key), else the address itself,
 * else the default. An empty value is the default.
 */
export function readFilters<K extends string>(
  defaults: Readonly<Record<K, string>>,
  url: Readonly<Record<string, string | undefined>>,
  search: string,
): Record<K, string> {
  const params = new URLSearchParams(search);
  const out = {} as Record<K, string>;
  for (const key of Object.keys(defaults) as K[]) {
    const raw = url[key] ?? params.get(key) ?? "";
    out[key] = raw === "" ? defaults[key] : raw;
  }
  return out;
}

/** The address patch of a filter change: a value equal to its default leaves the address (a clean URL). */
export function filterPatch<K extends string>(
  defaults: Readonly<Record<K, string>>,
  patch: Partial<Record<K, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch) as [K, string | undefined][]) {
    if (value === undefined) continue;
    out[key] = value === defaults[key] ? "" : value;
  }
  return out;
}

/** Every filter back to its default, in one patch. */
export const clearPatch = <K extends string>(defaults: Readonly<Record<K, string>>): Record<string, string> =>
  Object.fromEntries(Object.keys(defaults).map((k) => [k, ""]));

/** How many filters differ from their defaults. */
export const narrowedBy = <K extends string>(
  defaults: Readonly<Record<K, string>>,
  values: Record<K, string>,
): number => (Object.keys(defaults) as K[]).filter((k) => values[k] !== defaults[k]).length;

// ── Filtering ─────────────────────────────────────────────────────────────────

/** What every row of a people list carries (Staff and Production rows alike). */
export type PersonRow = {
  employeeId: number;
  code: string;
  name: string;
  department: string;
  designation: string;
  unit: string;
  /** "No bank account number" / "No IFSC code" / null. */
  bankIssue: string | null;
};

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Search by name, code, department, designation or unit. */
export function matchesQuery(row: PersonRow, q: string): boolean {
  const needle = norm(q);
  if (!needle) return true;
  return [row.name, row.code, row.department, row.designation, row.unit].some((v) => norm(v).includes(needle));
}

export function matchesDepartment(row: PersonRow, dept: string): boolean {
  if (!dept || dept === ALL) return true;
  if (dept === NO_DEPARTMENT) return !row.department;
  return row.department === dept;
}

export type Option = { value: string; label: string; count: number };

/** The departments on the page, A-Z, with how many people each (and "No department" last when someone has none). */
export function departmentOptions(rows: readonly PersonRow[]): Option[] {
  const counts = new Map<string, number>();
  let none = 0;
  for (const r of rows) {
    if (!r.department) none += 1;
    else counts.set(r.department, (counts.get(r.department) ?? 0) + 1);
  }
  const out = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, count]) => ({ value, label: value, count }));
  if (none > 0) out.push({ value: NO_DEPARTMENT, label: "No department", count: none });
  return out;
}

export function filterPeople<R extends PersonRow>(
  rows: readonly R[],
  f: { q: string; dept: string },
  extra?: (row: R) => boolean,
): R[] {
  return rows.filter((r) => matchesQuery(r, f.q) && matchesDepartment(r, f.dept) && (!extra || extra(r)));
}

// ── Missed Payroll ────────────────────────────────────────────────────────────

/** Where a person's Missed Payroll entry stands: "moved" = moved there, nothing worked out yet. */
export type MissedStatus = "moved" | "generated" | "cleared" | "done" | "paid";

/** A person's Missed Payroll entry, as both payrolls' lists send it. */
export type MissedLike = {
  status: MissedStatus;
  net: number | null;
  movedAt: string | null;
  movedBy: string | null;
};

export const MISSED_META: Record<MissedStatus, { label: string; tone: Tone; hint: string }> = {
  moved: { label: "Moved", tone: "info", hint: "On the Missed Payroll page: not worked out yet" },
  generated: { label: "Generated", tone: "accent", hint: "Worked out on the Missed Payroll page" },
  cleared: { label: "Cleared", tone: "accent", hint: "Checked and cleared on the Missed Payroll page" },
  done: { label: "Done", tone: "success", hint: "Added to the month's payroll from the Missed Payroll page" },
  paid: { label: "Paid", tone: "success", hint: "Paid from the Missed Payroll page" },
};

/** "Missed Payroll: Generated" (the export's column and the pill's words). */
export const missedText = (m: MissedLike | null | undefined): string =>
  m ? `Missed Payroll: ${MISSED_META[m.status]?.label ?? m.status}` : "";

/** The pill's hover line: what the status means, then who moved them and when. */
export function missedTitle(m: MissedLike): string {
  const meta = MISSED_META[m.status];
  const moved = m.movedAt ? `Moved ${dateTime(m.movedAt)}${m.movedBy ? ` by ${m.movedBy}` : ""}` : "";
  return [meta?.hint ?? m.status, moved].filter(Boolean).join(". ");
}

// ── Addresses ─────────────────────────────────────────────────────────────────

/** The Employee Profile (/hr/employees/:id); `tab` opens one of its tabs (salary, bank). */
export const profilePath = (employeeId: number, tab?: "salary" | "bank"): string =>
  `/hr/employees/${employeeId}${tab ? `?tab=${tab}` : ""}`;

// ── Bulk actions ──────────────────────────────────────────────────────────────

/** What a bulk action may do with the people ticked: their ids, or why none (null: it may). */
export type Block = { ids: number[]; reason: string | null };

/** "Asha, Ravi and 3 more". */
export function names(list: readonly { name: string }[], max = 4): string {
  const shown = list.slice(0, max).map((p) => p.name);
  const more = list.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}`;
}

export type ResultTone = "success" | "warning" | "danger";
export type ActionResult = { title: string; lines: string[]; tone: ResultTone };
