import type { TableColumn } from "@/components/payroll/kit/export-table";
import type { TiffinRow, TiffinState } from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";

// The Tiffin Allowance tab (owner 2026-12-05): pure helpers for the list, its filters and its exports. The rows come from
// GET /api/payroll/production/tiffin (api/production_tiffin_views.py); nothing here works out an amount of its own.

export const STATE_META: Record<TiffinState, { label: string; tone: Tone; hint: string }> = {
  included: { label: "Included", tone: "success", hint: "The payroll holds the allowance the rule gives." },
  none: { label: "No eligible day", tone: "neutral", hint: "No day reached the minimum shifts." },
  regenerate: {
    label: "Generate again",
    tone: "warning",
    hint: "The draft holds a different amount than the rule saved now gives: generate the week again.",
  },
  locked: {
    label: "Locked",
    tone: "info",
    hint: "A finalized or paid week keeps the allowance it paid under the rule of that time.",
  },
  not_applicable: { label: "Not covered", tone: "neutral", hint: "The rule does not cover this pay category." },
  off: { label: "Off", tone: "neutral", hint: "The Tiffin Allowance is switched off in Settings." },
};

export const STATE_ORDER: TiffinState[] = ["included", "regenerate", "locked", "none", "not_applicable", "off"];

export const CATEGORY_LABEL: Record<string, string> = {
  weekly: "Weekly",
  biweekly: "BiWeekly",
  monthly: "Monthly",
  unassigned: "Unassigned",
};

export const TIFFIN_URL_DEFAULTS = { tq: "", tdept: "", tunit: "", tstate: "" } as const;

export type TiffinFilters = { query: string; department: string; unit: string; state: string };

export function filterTiffinRows(rows: readonly TiffinRow[], f: TiffinFilters): TiffinRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!q || r.name.toLowerCase().includes(q) || (r.code ?? "").toLowerCase().includes(q)) &&
      (!f.department || r.department === f.department) &&
      (!f.unit || unitKey(r) === f.unit) &&
      (!f.state || (f.state === "eligible" ? r.eligibleDays > 0 : r.state === f.state)),
  );
}

export const unitKey = (r: TiffinRow): string => r.unit.code || r.unit.name || "none";
export const unitLabel = (r: TiffinRow): string =>
  r.unit.code ? `${r.unit.code}${r.unit.name ? ` - ${r.unit.name}` : ""}` : r.unit.name || "No unit";

export function distinct<T>(rows: readonly TiffinRow[], pick: (r: TiffinRow) => T, label: (r: TiffinRow) => string) {
  const out = new Map<T, string>();
  for (const r of rows) if (!out.has(pick(r))) out.set(pick(r), label(r));
  return [...out.entries()].sort((a, b) => a[1].localeCompare(b[1]));
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-02-03" -> { day: 3, weekday: "Tue", month: "Feb" } (a calendar day, no time zone involved). */
export function dayParts(iso: string): { day: number; weekday: string; month: string } {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const weekday = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return { day: d, weekday, month: MONTH[m - 1] };
}

/** Every day from start to end (ISO dates). */
export function periodDays(start: string, end: string): string[] {
  const out: string[] = [];
  const [y, m, d] = start.split("-").map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d));
  for (let i = 0; i < 62; i++) {
    const iso = cursor.toISOString().slice(0, 10);
    if (iso > end) break;
    out.push(iso);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

/** "3, 4, 5 Feb" / "28 Feb, 1 Mar": the eligible dates on one short line. */
export function shortDates(dates: readonly string[]): string {
  if (dates.length === 0) return "";
  const parts = dates.map(dayParts);
  const out: string[] = [];
  parts.forEach((p, i) => {
    const next = parts[i + 1];
    out.push(next && next.month === p.month ? String(p.day) : `${p.day} ${p.month}`);
  });
  return out.join(", ");
}

export const shiftsText = (n: number): string => n.toFixed(2);

export const rupees = (n: number | null | undefined): string =>
  n === null || n === undefined
    ? ""
    : `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const periodText = (r: TiffinRow): string => {
  if (!r.periodStart || !r.periodEnd) return "";
  const a = dayParts(r.periodStart);
  const b = dayParts(r.periodEnd);
  return `${a.day} ${a.month} - ${b.day} ${b.month}`;
};

/** The Excel / CSV columns: one per day of the period with the shifts that day earned. */
export function tiffinExportColumns(days: readonly string[]): TableColumn<TiffinRow & { sno: number }>[] {
  return [
    { key: "sno", label: "S.No", width: 6, type: "int" },
    { key: "code", label: "Code", width: 10 },
    { key: "name", label: "Name", width: 24 },
    { key: "department", label: "Department", width: 18 },
    { key: "unit", label: "Unit", width: 16, value: (r) => unitLabel(r) },
    { key: "category", label: "Pay category", width: 12, value: (r) => CATEGORY_LABEL[r.category ?? ""] ?? "" },
    { key: "period", label: "Payroll period", width: 18, value: (r) => periodText(r) },
    ...days.map((iso) => {
      const p = dayParts(iso);
      return {
        key: `d_${iso}`,
        label: `${p.day} ${p.weekday}`,
        width: 8,
        type: "number" as const,
        value: (r: TiffinRow) => r.days.find((d) => d.date === iso)?.shifts ?? null,
      };
    }),
    { key: "totalShifts", label: "Total shifts", width: 10, type: "number" },
    { key: "eligibleDays", label: "Eligible days", width: 10, type: "int" },
    { key: "eligibleDates", label: "Eligible dates", width: 22, value: (r) => shortDates(r.eligibleDates) },
    { key: "amountPerDay", label: "Amount per day", width: 12, type: "money" },
    { key: "earned", label: "Tiffin earned", width: 12, type: "money" },
    { key: "included", label: "Included in payroll", width: 14, type: "money" },
    { key: "state", label: "Status", width: 16, value: (r) => STATE_META[r.state].label },
  ];
}

export const tiffinFileStem = (cycle: string, start: string, end: string): string =>
  `tiffin_allowance_${cycle}_${start}_${end}`;
