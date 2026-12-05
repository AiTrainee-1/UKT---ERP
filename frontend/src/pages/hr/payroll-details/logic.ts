import {
  PAY_CYCLE_INFO,
  type DayMark,
  type IssueCode,
  type IssueSeverity,
  type OffDay,
  type PayrollDay,
  type PayrollDetails,
  type PayrollIssue,
  type PayrollKind,
  type PayrollLoanCard,
  type RuleGroup,
  type RuleItem,
} from "@/lib/api-client/custom-hooks";
import { inr2, parseIso, plural } from "@/components/payroll/kit/format";
import { isInProgress } from "@/lib/day-progress";

// The pure logic behind the payroll details page: what the sections are, how the calendar is laid out, which rules
// changed, and the small formatting rules. Nothing here touches React or the network, so every rule can be tested on
// its own (logic.test.ts).

// ── Sections ──────────────────────────────────────────────────────────────────

/** The sections of the page, in the order they are shown: the days first, then the money. (The Issues section was taken
 *  off the page, owner 2026-11-24: a day's own notes still show in its day panel.) */
export const SECTIONS = [
  { id: "attendance", label: "Attendance" },
  { id: "pay", label: "Pay & deductions" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

export const SECTION_IDS: SectionId[] = SECTIONS.map((s) => s.id);

/** The anchor id of a section on the page (prefixed so it can never collide with another element of the app). */
export const sectionDomId = (id: string): string => `pd-${id}`;

// A link to a section the page no longer has (overview, rules, employee, history) simply opens the page at its top.
const SECTION_ALIASES: Record<string, SectionId> = {
  issues: "attendance", // the Issues section is gone (2026-11-24): an old link opens the attendance
  days: "attendance",
  calendar: "attendance",
  deductions: "pay",
  advances: "pay",
};

/** `?section=issues` (or an alias such as `days`) -> the section it names; null for anything else. */
export function parseSectionParam(value: string | null | undefined): SectionId | null {
  const key = (value ?? "").trim().toLowerCase();
  if (!key) return null;
  if ((SECTION_IDS as string[]).includes(key)) return key as SectionId;
  return SECTION_ALIASES[key] ?? null;
}

/**
 * Scroll spy: which section is being read. `line` is the y position (in the same coordinates as the tops) just under
 * the sticky bar: the active section is the last one whose top has passed it. At the very bottom of the page the last
 * section wins (a short last section could otherwise never reach the line).
 */
export function pickActiveSection(
  sections: { id: string; top: number }[],
  line: number,
  atBottom: boolean,
): string | null {
  if (sections.length === 0) return null;
  if (atBottom) return sections[sections.length - 1].id;
  let active = sections[0].id;
  for (const section of sections) {
    if (section.top <= line) active = section.id;
    else break;
  }
  return active;
}

/** "Back to Payroll · October 2026" / "Back to Production Payroll · Weekly"; plain while the payroll is still loading. */
export function backLabelFor(kind: PayrollKind, details: Pick<PayrollDetails, "period" | "context"> | null): string {
  if (kind === "production") {
    const cycle =
      details?.period.cycleLabel ?? (details?.context.cycle ? PAY_CYCLE_INFO[details.context.cycle]?.label : null);
    return cycle ? `Back to Production Payroll · ${cycle}` : "Back to Production Payroll";
  }
  return details?.period.label ? `Back to Payroll · ${details.period.label}` : "Back to Payroll";
}

/** Where Back goes when there is no payroll to take the address from (the bare list page of the kind). */
export const fallbackListPath = (kind: PayrollKind): string =>
  kind === "production" ? "/hr/production-payroll" : "/hr/payroll";

/** The route's `:id` as a payroll id; null when it is not a positive whole number. */
export function parsePayrollId(value: string | null | undefined): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// ── Dates ─────────────────────────────────────────────────────────────────────

function toUtc(iso: string | null | undefined): Date | null {
  const p = parseIso(iso);
  return p ? new Date(Date.UTC(p.year, p.month - 1, p.day)) : null;
}

const isoOf = (d: Date): string => d.toISOString().slice(0, 10);

/** The day `n` days after `iso` (before it for a negative `n`). */
export function addDaysIso(iso: string, n: number): string {
  const d = toUtc(iso);
  if (!d) return iso;
  d.setUTCDate(d.getUTCDate() + n);
  return isoOf(d);
}

/** Position of a day in a Monday-first week: Monday 0 ... Sunday 6; -1 for something that is not a date. */
export function weekdayOffset(iso: string | null | undefined): number {
  const d = toUtc(iso);
  return d ? (d.getUTCDay() + 6) % 7 : -1;
}

/** Every day from `from` to `to`, inclusive (at most `limit`, so a bad range can never run away). */
export function eachDay(from: string, to: string, limit = 400): string[] {
  const out: string[] = [];
  if (!toUtc(from) || !toUtc(to)) return out;
  for (let day = from; day <= to && out.length < limit; day = addDaysIso(day, 1)) out.push(day);
  return out;
}

// ── Issues and facts, in words ────────────────────────────────────────────────

export function humanizeKey(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

export function factValue(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
  return value;
}

export function severityCounts(issues: PayrollIssue[]): Record<IssueSeverity, number> {
  const counts: Record<IssueSeverity, number> = { critical: 0, warning: 0, info: 0 };
  for (const issue of issues) if (issue.severity in counts) counts[issue.severity] += 1;
  return counts;
}

/** "0.5 days", "₹567.31": the cost of one issue in words. */
export function impactParts(impact: PayrollIssue["impact"] | undefined): string[] {
  if (!impact) return [];
  const parts: string[] = [];
  if (impact.days) parts.push(plural(impact.days, "day"));
  if (impact.shifts) parts.push(plural(impact.shifts, "shift"));
  if (impact.amount) parts.push(inr2(impact.amount));
  if (impact.label) parts.push(impact.label);
  return parts;
}

// ── The days: calendar and table ──────────────────────────────────────────────

export type DayKind =
  | "inprogress"
  | "present"
  | "late"
  | "early"
  | "half"
  | "three_quarter"
  | "quarter"
  | "absent"
  | "unpaid"
  | "leave"
  | "onleave"
  | "casual"
  | "onduty"
  | "onduty_pending"
  | "comp"
  | "sunday_comp"
  | "ot_comp"
  | "holiday"
  | "weekoff"
  | "holiday_worked"
  | "sunday_worked"
  | "other";

/** The order of the legend: what was worked, then what was not, then the paid extras, then the days off. */
export const DAY_KINDS: DayKind[] = [
  "inprogress",
  "present",
  "late",
  "early",
  "half",
  "three_quarter",
  "quarter",
  "casual",
  "unpaid",
  "leave",
  "onleave",
  "onduty",
  "onduty_pending",
  "comp",
  "sunday_comp",
  "ot_comp",
  "absent",
  "holiday",
  "weekoff",
  "holiday_worked",
  "sunday_worked",
  "other",
];

type KindLook = {
  label: string;
  /** A short code on the cell, so colour is never the only signal. */
  short: string;
  /** What the kind means, for the legend's tooltip. */
  hint: string;
  /** The fill, border and text of a day's cell. */
  cell: string;
  /** The solid dot of the legend. */
  swatch: string;
  /** The solid left edge of a cell. */
  bar: string;
  /** The calendar card (owner 2026-12-02): a soft colour of its own and black text; Late In / Early Out a green (worked)
   *  card with the status colour on its border and a soft fade of it from the bottom-left corner, where the tag sits. */
  tile: string;
  /** The filled part of the card's shift meter. */
  meter: string;
};

/**
 * One look per kind of day, every one in a colour of its own: Present green, Absent red, Half day split half red / half
 * green (owner 2026-11-04: it was orange, too close to Late In's amber), Casual Leave sky blue, other leave purple,
 * On-Duty teal, the three compensations lime / pink / indigo, Late In amber and Early Out magenta. A holiday is always a
 * pink-to-green gradient (with its name); a Sunday nobody worked is a plain blank cell, and one somebody worked is
 * orange-to-green.
 */
export const DAY_KIND_META: Record<DayKind, KindLook> = {
  // TODAY while the shift is still running (owner 2026-11-26): no verdict and no shift count yet; neutral, like a day to come
  inprogress: {
    label: "In progress",
    short: "…",
    hint: "Today, while the shift is still running: the day is counted after the shift ends.",
    cell: "border-dashed border-slate-300 bg-slate-50 text-slate-700",
    swatch: "bg-slate-400",
    bar: "border-l-slate-400",
    tile: "border-dashed border-slate-300 border-b-slate-400 bg-slate-100 text-slate-950",
    meter: "bg-slate-500",
  },
  present: {
    label: "Present",
    short: "P",
    hint: "A full day worked.",
    cell: "border-emerald-200 bg-emerald-50 text-emerald-900",
    swatch: "bg-emerald-500",
    bar: "border-l-emerald-500",
    tile: "border-emerald-300 border-b-emerald-500 bg-emerald-200 text-slate-950",
    meter: "bg-emerald-600",
  },
  late: {
    label: "Late In",
    short: "LI",
    hint: "Worked, but arrived after the shift start and its grace time.",
    cell: "border-amber-300 bg-amber-100 text-amber-950",
    swatch: "bg-amber-500",
    bar: "border-l-amber-500",
    tile: "border-4 border-amber-500 bg-emerald-200 bg-[radial-gradient(150%_110%_at_0%_100%,var(--color-amber-400)_0%,transparent_60%)] text-slate-950",
    meter: "bg-emerald-600",
  },
  early: {
    label: "Early Out",
    short: "EO",
    hint: "Worked, but left before the shift end (a Penalty Early Out also loses part of the day).",
    cell: "border-fuchsia-300 bg-fuchsia-100 text-fuchsia-950",
    swatch: "bg-fuchsia-500",
    bar: "border-l-fuchsia-500",
    tile: "border-4 border-fuchsia-500 bg-emerald-200 bg-[radial-gradient(150%_110%_at_0%_100%,var(--color-fuchsia-400)_0%,transparent_60%)] text-slate-950",
    meter: "bg-emerald-600",
  },
  half: {
    label: "Half day",
    short: "½",
    hint: "Half a shift was earned.",
    // half red (not worked), half green (worked): a sharp diagonal split, so it never reads as a holiday's soft blend
    cell: "border-red-300 bg-gradient-to-br from-red-300 from-50% to-emerald-300 to-50% text-slate-950",
    swatch: "bg-gradient-to-br from-red-500 from-50% to-emerald-500 to-50%",
    bar: "border-l-red-500",
    tile: "border-red-300 border-b-red-400 bg-gradient-to-br from-red-200 from-50% to-emerald-200 to-50% text-slate-950",
    meter: "bg-red-500",
  },
  // 0.75 and 0.25 of a shift (owner 2026-12-02: colours of their own): soft yellow for most of a shift, orange for a quarter
  three_quarter: {
    label: "0.75 shift",
    short: "¾",
    hint: "Three quarters of a shift was earned (a quarter was cut).",
    cell: "border-yellow-300 bg-yellow-100 text-yellow-950",
    swatch: "bg-yellow-400",
    bar: "border-l-yellow-500",
    tile: "border-yellow-300 border-b-yellow-500 bg-yellow-200 text-slate-950",
    meter: "bg-yellow-600",
  },
  quarter: {
    label: "0.25 shift",
    short: "¼",
    hint: "Only a quarter of a shift was earned.",
    cell: "border-orange-300 bg-orange-100 text-orange-950",
    swatch: "bg-orange-500",
    bar: "border-l-orange-500",
    tile: "border-orange-300 border-b-orange-500 bg-orange-200 text-slate-950",
    meter: "bg-orange-600",
  },
  absent: {
    label: "Absent",
    short: "A",
    hint: "No attendance on a working day: counted as loss of pay.",
    cell: "border-red-300 bg-red-100 text-red-950",
    swatch: "bg-red-500",
    bar: "border-l-red-500",
    tile: "border-red-300 border-b-red-500 bg-red-200 text-slate-950",
    meter: "bg-red-500",
  },
  unpaid: {
    label: "Unpaid leave",
    short: "UL",
    hint: "A declared leave that is not paid.",
    cell: "border-purple-300 bg-purple-100 text-purple-950",
    swatch: "bg-purple-500",
    bar: "border-l-purple-500",
    tile: "border-purple-300 border-b-purple-500 bg-purple-200 text-slate-950",
    meter: "bg-purple-600",
  },
  leave: {
    label: "Paid leave",
    short: "PL",
    hint: "A leave that is paid.",
    cell: "border-purple-300 bg-purple-100 text-purple-950",
    swatch: "bg-purple-500",
    bar: "border-l-purple-500",
    tile: "border-purple-300 border-b-purple-500 bg-purple-200 text-slate-950",
    meter: "bg-purple-600",
  },
  onleave: {
    label: "Other leave",
    short: "LV",
    hint: "An approved leave other than Casual Leave.",
    cell: "border-purple-300 bg-purple-100 text-purple-950",
    swatch: "bg-purple-500",
    bar: "border-l-purple-500",
    tile: "border-purple-300 border-b-purple-500 bg-purple-200 text-slate-950",
    meter: "bg-purple-600",
  },
  casual: {
    label: "Casual Leave",
    short: "CL",
    hint: "An approved Casual Leave day (paid).",
    cell: "border-sky-300 bg-sky-100 text-sky-950",
    swatch: "bg-sky-500",
    bar: "border-l-sky-500",
    tile: "border-sky-300 border-b-sky-500 bg-sky-200 text-slate-950",
    meter: "bg-sky-600",
  },
  onduty: {
    label: "On-Duty",
    short: "OD",
    hint: "Off-site work: the request was approved by HR and the punches are in.",
    cell: "border-teal-300 bg-teal-100 text-teal-950",
    swatch: "bg-teal-600",
    bar: "border-l-teal-600",
    tile: "border-teal-400 border-b-teal-600 bg-teal-300 text-slate-950",
    meter: "bg-teal-700",
  },
  onduty_pending: {
    label: "On-Duty not verified",
    short: "OD?",
    hint: "An On-Duty request is waiting for approval, or approved but the punches are missing: the day is not counted as worked.",
    cell: "border-dashed border-teal-400 bg-white text-teal-900",
    swatch: "bg-white ring-2 ring-teal-500",
    bar: "border-l-teal-400",
    tile: "border-2 border-dashed border-teal-400 border-b-teal-500 bg-white text-slate-950",
    meter: "bg-teal-500",
  },
  comp: {
    label: "Compensation",
    short: "C",
    hint: "A paid day given in return for extra work.",
    cell: "border-lime-400 bg-lime-100 text-lime-950",
    swatch: "bg-lime-500",
    bar: "border-l-lime-600",
    tile: "border-lime-300 border-b-lime-500 bg-lime-200 text-slate-950",
    meter: "bg-lime-600",
  },
  sunday_comp: {
    label: "Sunday Compensation",
    short: "SC",
    hint: "A paid day given for working a Sunday or a holiday.",
    cell: "border-pink-300 bg-pink-100 text-pink-950",
    swatch: "bg-pink-500",
    bar: "border-l-pink-500",
    tile: "border-pink-300 border-b-pink-500 bg-pink-200 text-slate-950",
    meter: "bg-pink-600",
  },
  ot_comp: {
    label: "OT Compensation",
    short: "OT",
    hint: "A paid day given for overtime.",
    cell: "border-indigo-300 bg-indigo-100 text-indigo-950",
    swatch: "bg-indigo-500",
    bar: "border-l-indigo-500",
    tile: "border-indigo-300 border-b-indigo-500 bg-indigo-200 text-slate-950",
    meter: "bg-indigo-600",
  },
  holiday: {
    label: "Holiday",
    short: "H",
    hint: "A declared holiday.",
    cell: "border-pink-300 bg-gradient-to-br from-pink-200 to-emerald-200 text-pink-950",
    swatch: "bg-gradient-to-br from-pink-400 to-emerald-400",
    bar: "border-l-pink-500",
    tile: "border-pink-300 border-b-pink-500 bg-gradient-to-br from-pink-200 to-emerald-200 text-slate-950",
    meter: "bg-pink-600",
  },
  weekoff: {
    label: "Sunday off",
    short: "Sun",
    hint: "The weekly holiday: nobody is expected to work.",
    cell: "border-slate-200 bg-white text-slate-400",
    swatch: "bg-white ring-1 ring-slate-300",
    bar: "border-l-slate-300",
    tile: "border-slate-200 border-b-slate-300 bg-white text-slate-950",
    meter: "bg-slate-400",
  },
  holiday_worked: {
    label: "Worked holiday",
    short: "WH",
    hint: "A declared holiday that somebody worked: the real attendance is shown.",
    cell: "border-pink-300 bg-gradient-to-br from-pink-200 to-emerald-200 text-pink-950",
    swatch: "bg-gradient-to-br from-pink-400 to-emerald-400",
    bar: "border-l-pink-500",
    tile: "border-pink-300 border-b-pink-500 bg-gradient-to-br from-pink-200 to-emerald-200 text-slate-950",
    meter: "bg-emerald-600",
  },
  sunday_worked: {
    label: "Worked Sunday",
    short: "WS",
    hint: "A Sunday (the weekly holiday) that somebody worked: the real attendance is shown.",
    cell: "border-orange-300 bg-gradient-to-br from-orange-200 to-emerald-200 text-orange-950",
    swatch: "bg-gradient-to-br from-orange-400 to-emerald-400",
    bar: "border-l-orange-500",
    tile: "border-orange-300 border-b-orange-500 bg-gradient-to-br from-orange-200 to-emerald-200 text-slate-950",
    meter: "bg-emerald-600",
  },
  other: {
    label: "Other",
    short: "?",
    hint: "A status this page does not know.",
    cell: "border-dashed border-slate-300 bg-white text-slate-600",
    swatch: "bg-white ring-1 ring-slate-300",
    bar: "border-l-slate-300",
    tile: "border-dashed border-slate-300 border-b-slate-400 bg-white text-slate-950",
    meter: "bg-slate-500",
  },
};

const HOLIDAY_STATUSES = new Set(["holiday", "not_worked", "no_shift"]);
const WEEKOFF_STATUSES = new Set(["week_off", "weekly_off", "weekoff", "off"]);
const PAID_LEAVE_STATUSES = new Set(["paid_leave", "casual_leave"]);
const ON_LEAVE_STATUSES = new Set(["on_leave", "leave"]);

type KindInput = Pick<PayrollDay, "status" | "flags"> &
  Partial<
    Pick<
      PayrollDay,
      | "isLate"
      | "isEarlyOut"
      | "isPenaltyEarlyOut"
      | "isSunday"
      | "holidayName"
      | "casualLeave"
      | "compensationType"
      | "onDuty"
      | "workedOffDay"
      | "inProgress"
    >
  > & { shifts?: number | null };

/**
 * What kind of day a day was, most specific first. A day not worked keeps its status (absent, a leave, a holiday); a day an
 * On-Duty request touches without the HR approval AND the punches is shown as "On-Duty not verified", never as worked. A day
 * worked is then Casual Leave, a compensation, On-Duty (verified), a half day, Late In, Early Out or plain Present.
 * Staff payroll records a half day as a present day with 0.5 shifts and a half-day issue, so those count too.
 */
export function dayKind(day: KindInput): DayKind {
  // a day still running has no verdict yet: whatever the stored status says now, it is shown (and counted) as in progress
  if (isInProgress(day)) return "inprogress";
  const status = (day.status ?? "").toLowerCase();
  const flags = day.flags ?? [];
  const od = day.onDuty?.state;
  if (status === "absent") return od ? "onduty_pending" : "absent";
  if (status === "unpaid_leave") return "unpaid";
  if (PAID_LEAVE_STATUSES.has(status)) return status === "casual_leave" ? "casual" : "leave";
  if (ON_LEAVE_STATUSES.has(status)) return "onleave";
  if (WEEKOFF_STATUSES.has(status)) return "weekoff";
  if (HOLIDAY_STATUSES.has(status)) return day.isSunday && !day.holidayName ? "weekoff" : "holiday";
  const worked = status === "present" || status === "half_shift" || status === "half_day" || flags.includes("half_day");
  if (!worked) return "other";
  // a Sunday or holiday that was worked: the real attendance, in the colours of a worked day off
  if (day.workedOffDay && day.holidayName) return "holiday_worked";
  if (day.workedOffDay && day.isSunday) return "sunday_worked";
  if (day.casualLeave) return "casual";
  if (day.compensationType === "sunday_compensation") return "sunday_comp";
  if (day.compensationType === "ot_compensation") return "ot_comp";
  if (day.compensationType === "compensation") return "comp";
  if (od === "verified") return "onduty";
  if (od) return "onduty_pending";
  // 0.75 and 0.25 of a shift have colours of their own (owner 2026-12-02); a Late In / Early Out stays a tag on the card.
  // They are read before the half-day status / flag, which payroll puts on EVERY part day (2026-12-05: a 0.25 day showed "½")
  if (day.shifts === 0.75) return "three_quarter";
  if (day.shifts === 0.25) return "quarter";
  if (status === "half_shift" || status === "half_day" || flags.includes("half_day") || day.shifts === 0.5)
    return "half";
  if (day.isLate || flags.includes("late_in")) return "late";
  if (day.isEarlyOut || day.isPenaltyEarlyOut || flags.includes("early_out")) return "early";
  return "present";
}

// ── The attendance categories of a day ────────────────────────────────────────

/** The six categories HR looks for on a day, in the order they are listed everywhere. */
export const MARK_KEYS: DayMark[] = [
  "late",
  "permission",
  "excess_permission",
  "on_duty",
  "on_duty_punch",
  "missed_punch",
];

/**
 * One look per category: its words, a short word for the calendar cell, what it means, and a colour of its own in three
 * strengths: `cell` fills the whole day when this is the day's main category, `bar` is the solid edge of that cell, `pill` is
 * the solid tag every category a day carries is shown with, `swatch` is the solid dot of the legend.
 */
export const MARK_META: Record<
  DayMark,
  { label: string; short: string; hint: string; cell: string; bar: string; pill: string; swatch: string; tile: string }
> = {
  late: {
    label: "Late attendance",
    short: "Late",
    hint: "Arrived after the shift start and its grace time.",
    cell: "border-amber-300 bg-amber-100 text-amber-950",
    bar: "border-l-amber-500",
    pill: "bg-amber-500 text-white",
    swatch: "bg-amber-500",
    tile: "border-4 border-amber-500 bg-emerald-200 bg-[radial-gradient(150%_110%_at_0%_100%,var(--color-amber-400)_0%,transparent_60%)] text-slate-950",
  },
  permission: {
    label: "Permission",
    short: "Permission",
    hint: "An approved permission (Morning Late-In, Evening Early-Out or Middle One-Hour) within the monthly cap.",
    cell: "border-blue-300 bg-blue-100 text-blue-950",
    bar: "border-l-blue-600",
    pill: "bg-blue-600 text-white",
    swatch: "bg-blue-600",
    tile: "border-blue-300 border-b-blue-500 bg-blue-200 text-slate-950",
  },
  excess_permission: {
    label: "Excess permission",
    short: "Excess",
    hint: "An approved permission beyond the monthly cap: it did not excuse the day.",
    cell: "border-rose-400 bg-rose-200 text-rose-950",
    bar: "border-l-rose-600",
    pill: "bg-rose-600 text-white",
    swatch: "bg-rose-600",
    tile: "border-rose-300 border-b-rose-500 bg-rose-200 text-slate-950",
  },
  on_duty: {
    label: "On-Duty",
    short: "On-Duty",
    hint: "The day was inside an approved On-Duty (field visit) request.",
    cell: "border-teal-300 bg-teal-100 text-teal-950",
    bar: "border-l-teal-600",
    pill: "bg-teal-600 text-white",
    swatch: "bg-teal-600",
    tile: "border-teal-400 border-b-teal-600 bg-teal-300 text-slate-950",
  },
  on_duty_punch: {
    label: "On-Duty punch",
    short: "OD punch",
    hint: "A geo-punch taken during an On-Duty request was approved and counted as a punch of the day.",
    cell: "border-indigo-300 bg-indigo-100 text-indigo-950",
    bar: "border-l-indigo-600",
    pill: "bg-indigo-600 text-white",
    swatch: "bg-indigo-600",
    tile: "border-indigo-300 border-b-indigo-500 bg-indigo-200 text-slate-950",
  },
  missed_punch: {
    label: "Missed punch",
    short: "Missed",
    hint: "A punch was missing, or was added by an approved Missing Punch request.",
    cell: "border-violet-300 bg-violet-100 text-violet-950",
    bar: "border-l-violet-600",
    pill: "bg-violet-600 text-white",
    swatch: "bg-violet-600",
    tile: "border-violet-300 border-b-violet-500 bg-violet-200 text-slate-950",
  },
};

// What the payroll's own issues already say about a day, for a server that does not send `marks` (or sends fewer).
const FLAG_MARKS: Partial<Record<IssueCode, DayMark>> = {
  late_in: "late",
  excess_permission: "excess_permission",
  missing_punch: "missed_punch",
};

/** The categories a day carries, in the fixed order of MARK_KEYS: what the server marked plus what payroll flagged on it. */
export function marksOf(day: Pick<PayrollDay, "marks" | "flags">): DayMark[] {
  const found = new Set<DayMark>(day.marks ?? []);
  for (const flag of day.flags ?? []) {
    const mark = FLAG_MARKS[flag];
    if (mark) found.add(mark);
  }
  return MARK_KEYS.filter((k) => found.has(k));
}

/** Which category fills a day's cell when it carries several: the one that needs the most attention first. */
export const MARK_FILL_ORDER: DayMark[] = [
  "excess_permission",
  "permission",
  "missed_punch",
  "on_duty_punch",
  "on_duty",
  "late",
];

// A day that was not worked (absent, a leave, a holiday) or was cut to half keeps the colour of that status: it is what the
// pay follows. The categories it carries are still shown on it as tags.
const STATUS_FILLS: DayKind[] = DAY_KINDS.filter((k) => k !== "present" && k !== "late");

/** The category that fills the cell of a day, or null when the cell shows the day's status (a plain day, or a status that wins). */
export function fillMark(
  day: Pick<PayrollDay, "status" | "flags" | "marks" | "shifts"> & Partial<Pick<PayrollDay, "inProgress">>,
): DayMark | null {
  if (STATUS_FILLS.includes(dayKind(day))) return null;
  const marks = marksOf(day);
  return MARK_FILL_ORDER.find((m) => marks.includes(m)) ?? null;
}

/** How many days each status colours on the calendar (the days a category fills are counted under that category). */
export function fillKindCounts(days: PayrollDay[]): Record<DayKind, number> {
  const counts = Object.fromEntries(DAY_KINDS.map((k) => [k, 0])) as Record<DayKind, number>;
  for (const day of days) if (fillMark(day) === null) counts[dayKind(day)] += 1;
  return counts;
}

export function markCounts(days: PayrollDay[]): Record<DayMark, number> {
  const counts = Object.fromEntries(MARK_KEYS.map((k) => [k, 0])) as Record<DayMark, number>;
  for (const day of days) for (const mark of marksOf(day)) counts[mark] += 1;
  return counts;
}

/** "paid_leave" -> "Paid leave": a status the server sent, in words. */
export function statusLabel(status: string | null | undefined): string {
  const text = (status ?? "").replace(/_/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "—";
}

export function kindCounts(days: PayrollDay[]): Record<DayKind, number> {
  const counts = Object.fromEntries(DAY_KINDS.map((k) => [k, 0])) as Record<DayKind, number>;
  for (const day of days) counts[dayKind(day)] += 1;
  return counts;
}

export function filterDays(
  days: PayrollDay[],
  opts: { kind: DayKind | "all"; flaggedOnly: boolean; mark?: DayMark | "all"; plainOnly?: boolean },
): PayrollDay[] {
  const mark = opts.mark ?? "all";
  return days.filter(
    (d) =>
      (opts.kind === "all" || (dayKind(d) === opts.kind && (!opts.plainOnly || fillMark(d) === null))) &&
      (!opts.flaggedOnly || (d.flags ?? []).length > 0) &&
      (mark === "all" || marksOf(d).includes(mark)),
  );
}

export type CalendarCell =
  | { type: "blank"; key: string }
  | {
      type: "day";
      key: string;
      date: string;
      dayNumber: number;
      day: PayrollDay | null;
      kind: DayKind | null;
      /** A day the payroll does not list: a Sunday, a holiday, a day off (with what was worked on it, if anything). */
      off: OffDay | null;
    };

export const CALENDAR_HEADERS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The day a calendar cell shows for a day the payroll does not list: the real attendance when it was worked, else the day off. */
export function offDayAsDay(off: OffDay): PayrollDay {
  // the day's HR edit rides on the worked attendance, or on the off day itself (a Sunday HR marked, say, Compensation)
  const hrEdit = off.attendance?.hrEdit ?? off.hrEdit;
  const edited = hrEdit ? { hrEdit } : {};
  if (off.attendance) return { ...off.attendance, holidayName: off.name, workedOffDay: true, ...edited };
  return {
    ...edited,
    date: off.date,
    day: "",
    status: off.kind === "holiday" ? "holiday" : "weekly_off",
    firstIn: null,
    lastOut: null,
    shifts: null,
    flags: [],
    marks: [],
    note: null,
    holidayName: off.name,
    isSunday: off.kind === "weekly_off",
    onDuty: off.onDuty ?? null,
  };
}

/**
 * The calendar grid, Monday first: blank cells before the first day (as many as its weekday needs) and after the last
 * one, so every row has seven cells. It covers the period and any day the payroll has a record for. A day the payroll does not
 * list is a Sunday or a holiday (`offDays`: with its name, or the real attendance when it was worked) or a cell with no data.
 */
export function buildCalendar(
  days: PayrollDay[],
  start?: string | null,
  end?: string | null,
  offDays: OffDay[] = [],
): CalendarCell[][] {
  const dates = days.map((d) => d.date).sort();
  const first = [start, dates[0]].filter((d): d is string => !!parseIso(d)).sort()[0];
  const last = [end, dates[dates.length - 1]]
    .filter((d): d is string => !!parseIso(d))
    .sort()
    .at(-1);
  if (!first || !last) return [];
  const byDate = new Map(days.map((d) => [d.date, d]));
  const offByDate = new Map(offDays.map((o) => [o.date, o]));
  const cells: CalendarCell[] = [];
  for (let i = 0; i < weekdayOffset(first); i += 1) cells.push({ type: "blank", key: `lead-${i}` });
  for (const date of eachDay(first, last)) {
    const listed = byDate.get(date) ?? null;
    const off = listed ? null : (offByDate.get(date) ?? null);
    const day = listed ?? (off ? offDayAsDay(off) : null);
    cells.push({
      type: "day",
      key: date,
      date,
      dayNumber: parseIso(date)?.day ?? 0,
      day,
      kind: day ? dayKind(day) : null,
      off,
    });
  }
  for (let i = 0; cells.length % 7 !== 0; i += 1) cells.push({ type: "blank", key: `trail-${i}` });
  const weeks: CalendarCell[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// ── Rules ─────────────────────────────────────────────────────────────────────

export const countRules = (groups: RuleGroup[]): number => groups.reduce((n, g) => n + g.items.length, 0);

/** True when the rule is not what the payroll was generated with: regenerating would price it differently. */
export function isRuleChanged(item: RuleItem): boolean {
  if (item.changed !== undefined && item.changed !== null) return item.changed;
  return !!item.applied && item.applied !== item.value;
}

export function changedRules(groups: RuleGroup[]): { group: string; item: RuleItem }[] {
  return groups.flatMap((g) => g.items.filter(isRuleChanged).map((item) => ({ group: g.group, item })));
}

// ── Money and the dashboard ───────────────────────────────────────────────────

export function summaryNumber(summary: PayrollDetails["summary"] | null | undefined, key: string): number | null {
  const v = summary?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A number with at most two decimals and no trailing zeros: 23.5, 26, 0.25. */
export const trimNumber = (n: number): string => String(Math.round(n * 100) / 100);

/**
 * The "Days worked" (staff) or "Shifts" (production) tile: one big figure and a line that explains it.
 * `outOf` = what the salary was divided by (the per-day and gross lines use it): from 2026-11-04 the company month,
 * holidays included (27), on an older payroll its working days (25). `shownOutOf` = the total the tile shows: the company
 * month ("22 / 27"); `companyMonth` = what that total is made of ("25 Working Days + 2 Holidays"). `paid` = the days the
 * gross paid (worked + paid holidays) and `paidHolidays` the holidays among them: set only on a payroll that paid them
 * (`holidaysPaid`), where an older one paid no holiday but divided by fewer days.
 */
export function workTile(
  details: Pick<PayrollDetails, "summary">,
  kind: PayrollKind,
): {
  label: string;
  value: string;
  outOf: string | null;
  shownOutOf: string | null;
  sub: string;
  companyMonth: string | null;
  paid: string | null;
  paidHolidays: number;
  holidaysPaid: boolean;
} {
  const s = details.summary ?? {};
  const n = (key: string) => summaryNumber(s, key);
  if (kind === "production") {
    const shifts = n("totalShifts") ?? n("totalSessions");
    const worked = n("daysWorked");
    const absent = n("daysAbsent");
    return {
      label: "Shifts",
      value: shifts === null ? "—" : trimNumber(shifts),
      outOf: null,
      shownOutOf: null,
      sub: [worked !== null ? `${plural(worked, "day")} worked` : "", absent ? `${absent} absent` : ""]
        .filter(Boolean)
        .join(" · "),
      companyMonth: null,
      paid: null,
      paidHolidays: 0,
      holidaysPaid: false,
    };
  }
  // a payroll generated from 2026-11-04 records its working days apart (`workingDays`), divides by the company month
  // (`totalWorkingDays`) and pays the holidays (`effectivePaidDays` includes them; `workedDays` does not)
  const holidaysPaid = n("workingDays") !== null;
  const effective = holidaysPaid ? (n("workedDays") ?? n("presentDays")) : (n("effectivePaidDays") ?? n("presentDays"));
  const divisor = n("totalWorkingDays");
  const working = holidaysPaid ? n("workingDays") : divisor;
  const present = n("presentDays");
  const leave = n("paidLeaveDays");
  const lop = (n("absentDays") ?? 0) + (n("unpaidLeaveDays") ?? 0);
  const parts = [
    present !== null ? `${trimNumber(present)} present` : "",
    leave ? `${trimNumber(leave)} paid leave` : "",
    n("halfShiftDays") ? `${trimNumber(n("halfShiftDays")!)} half` : "",
    lop ? `${trimNumber(lop)} LOP` : "",
  ].filter(Boolean);
  // display only (2026-11-04): the company's count of the month, holidays included (27 = 25 working + 2 holidays)
  const companyDays = n("companyDays");
  const company = companyDays !== null && companyDays > 0 && working !== null ? companyDays : null;
  const holidays = company !== null && working !== null ? company - working : 0;
  const workingText = working !== null ? `${trimNumber(working)} Working ${working === 1 ? "Day" : "Days"}` : "";
  const outOf = effective !== null && divisor !== null ? trimNumber(divisor) : null;
  const paidDays = n("effectivePaidDays");
  return {
    label: "Days worked",
    value: effective === null ? "—" : trimNumber(effective),
    outOf,
    shownOutOf: outOf !== null && company !== null ? trimNumber(company) : outOf,
    sub: parts.join(" · "),
    companyMonth:
      company === null
        ? null
        : holidays > 0
          ? `${workingText} + ${trimNumber(holidays)} ${holidays === 1 ? "Holiday" : "Holidays"}`
          : workingText,
    paid: holidaysPaid && paidDays !== null ? trimNumber(paidDays) : null,
    paidHolidays: holidaysPaid ? (n("holidayDays") ?? 0) : 0,
    holidaysPaid,
  };
}

/** The Gross card's line: "earned for 24 of 27 days (22 worked + 2 paid holidays)"; an older payroll that paid no holiday
 *  "earned for 22 of 25 working days". */
export function grossLine(work: ReturnType<typeof workTile>): string {
  if (!work.holidaysPaid || work.paid === null) return `earned for ${work.value} of ${work.outOf} working days`;
  const holidays = work.paidHolidays;
  return holidays > 0
    ? `earned for ${work.paid} of ${work.outOf} days (${work.value} worked + ${holidays} paid ${holidays === 1 ? "holiday" : "holidays"})`
    : `earned for ${work.paid} of ${work.outOf} days`;
}

// ── The staff cards of 2026-12-02: Days worked, Deductions, Salary Advance / Term Loan ──

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * The staff "Days worked" card (owner 2026-12-02): the company's working days of the month (the 26/27-day count, holidays
 * included), the days actually worked (shifts earned, without paid leave), the holidays inside the company count, and the
 * paid leave and loss-of-pay days when there are any. An older payroll (no `workingDays`) divided by its working days and
 * paid no holiday: its company count is the read-time `companyDays`, so its holidays still show.
 */
export type DaysBreakdown = {
  company: number | null;
  worked: number | null;
  holidays: number;
  paidLeave: number;
  lop: number;
};

export function daysBreakdown(details: Pick<PayrollDetails, "summary">): DaysBreakdown {
  const s = details.summary ?? {};
  const n = (key: string) => summaryNumber(s, key);
  const holidaysPaid = n("workingDays") !== null;
  const divisor = n("totalWorkingDays");
  const working = holidaysPaid ? n("workingDays") : divisor;
  const companyDays = n("companyDays");
  const company = companyDays !== null && companyDays > 0 ? companyDays : divisor;
  const holidays =
    company !== null && working !== null ? Math.max(0, round2(company - working)) : (n("holidayDays") ?? 0);
  const paidLeave = n("paidLeaveDays") ?? 0;
  const all = holidaysPaid ? (n("workedDays") ?? n("presentDays")) : (n("effectivePaidDays") ?? n("presentDays"));
  return {
    company,
    worked: all === null ? null : Math.max(0, round2(all - paidLeave)),
    holidays,
    paidLeave,
    lop: round2((n("absentDays") ?? 0) + (n("unpaidLeaveDays") ?? 0)),
  };
}

/** The staff Deductions card (owner 2026-12-02): only what late attendance and permissions took off the salary. */
export function latePermissionDeductions(details: Pick<PayrollDetails, "deductions">): {
  late: number;
  permission: number;
  total: number;
} {
  const amount = (key: string) =>
    (details.deductions ?? []).filter((l) => l.key === key).reduce((sum, l) => sum + (l.amount || 0), 0);
  const late = round2(amount("late_penalty"));
  const permission = round2(amount("permission_penalty"));
  return { late, permission, total: round2(late + permission) };
}

export type DeductionPart = {
  key: "late_permission" | "salary_advance" | "term_loan" | "advance" | "statutory" | "hr";
  label: string;
  amount: number;
};

const LATE_PERMISSION_KEYS = new Set(["late_penalty", "permission_penalty"]);
const OWN_KEYS = new Set([...LATE_PERMISSION_KEYS, "advances", "hr_deduction"]);

/**
 * The staff payroll's deductions by kind, for the gross-to-net line (owner 2026-12-02: the salary advance and the term
 * loan are never shown lumped in with the other deductions): late & permission, salary advance, term loan (what THIS
 * payroll deducted for each), any advance recovery whose kind is unknown, PF / ESI / TDS, and HR's own change. Only the
 * kinds with an amount. Null when the parts do not add up to the payroll's own deductions (then the plain total is shown).
 */
export function deductionParts(
  details: Pick<PayrollDetails, "deductions" | "money" | "loans">,
): DeductionPart[] | null {
  const lines = (details.deductions ?? []).filter((l) => l.kind === "deduction");
  const sum = (pick: (key: string) => boolean) =>
    round2(lines.filter((l) => pick(l.key)).reduce((s, l) => s + (l.amount || 0), 0));
  const advances = sum((k) => k === "advances");
  const salaryAdvance = Math.min(advances, details.loans?.salaryAdvance?.deducted ?? 0);
  const termLoan = Math.min(round2(advances - salaryAdvance), details.loans?.termLoan?.deducted ?? 0);
  const parts: DeductionPart[] = [
    { key: "late_permission", label: "late & permission", amount: sum((k) => LATE_PERMISSION_KEYS.has(k)) },
    { key: "salary_advance", label: "salary advance", amount: salaryAdvance },
    { key: "term_loan", label: "term loan", amount: termLoan },
    { key: "advance", label: "advance recovery", amount: round2(advances - salaryAdvance - termLoan) },
    { key: "statutory", label: "PF / ESI / TDS", amount: sum((k) => !OWN_KEYS.has(k)) },
    { key: "hr", label: "HR adjustment", amount: sum((k) => k === "hr_deduction") },
  ].filter((p) => Math.abs(p.amount) >= 0.005) as DeductionPart[];
  const total = parts.reduce((s, p) => s + p.amount, 0);
  return Math.abs(total - (details.money?.deductions ?? 0)) < 0.5 ? parts : null;
}

// ── The staff salary statement (owner 2026-12-02: Pay & deductions, line by line) ──

export type StatementLine = {
  key: string;
  label: string;
  /** How the line was worked out, in words. */
  note: string | null;
  /** Always positive; `sign` says which way it goes. */
  amount: number;
  sign: "+" | "-" | "=";
  /** A subtotal (salary earned) drawn stronger. */
  strong?: boolean;
};

export type PayStatement = {
  monthly: number | null;
  earnings: StatementLine[];
  earningsTotal: number;
  deductions: StatementLine[];
  deductionsTotal: number;
  /** PF, ESI or TDS was deducted (else the statement says they do not apply). */
  statutoryApplies: boolean;
  /** What the saved net differs from earnings - deductions by: the round-up to the next rupee, or another difference. */
  rounding: { amount: number; label: string } | null;
  net: number;
};

/**
 * The whole staff salary of the month as one statement, from the payroll's own stored figures (nothing is recomputed):
 * the fixed monthly salary, the loss of pay (the days of the company month not paid, at the daily rate), the salary
 * earned, overtime pay and HR's Excess as earnings; late attendance, permissions, the Salary Advance and the Term Loan
 * (what THIS payroll deducted for each), the Emergency Term Loan EMI(s) when deducted, PF / ESI / TDS when deducted, HR's
 * own change and a Detection as deductions; the totals and the net payable.
 */
export function payStatement(details: PayrollDetails): PayStatement {
  const { money } = details;
  const lines = (details.deductions ?? []).filter((l) => l.kind === "deduction");
  const line = (key: string) => lines.find((l) => l.key === key) ?? null;
  const sum = (keys: string[]) =>
    round2(lines.filter((l) => keys.includes(l.key)).reduce((s, l) => s + (l.amount || 0), 0));
  const work = workTile(details, "staff");
  const monthly = money.monthlySalary;
  const earned = round2(money.gross ?? 0);
  const ot = round2(money.otAmount ?? 0);
  const bonus = round2(money.bonus ?? 0);
  const rate = money.dailyRate;
  const divisor = work.outOf !== null ? Number(work.outOf) : null;
  const paid = Number(work.paid ?? work.value);
  const unpaid = divisor !== null && Number.isFinite(paid) ? round2(Math.max(0, divisor - paid)) : null;

  const earnings: StatementLine[] = [];
  if (monthly) {
    earnings.push({
      key: "fixed",
      label: "Fixed monthly salary",
      note: "The full salary for the month",
      amount: monthly,
      sign: "=",
    });
    const lop = round2(monthly - earned);
    earnings.push({
      key: "lop",
      label: "Loss of pay",
      note:
        unpaid !== null && divisor !== null
          ? `${trimNumber(unpaid)} of ${trimNumber(divisor)} days not paid${rate ? ` × ${inr2(rate)}` : ""}`
          : "Days of the month not paid",
      amount: Math.max(0, lop),
      sign: "-",
    });
  }
  const monthName = details.period.label.split(" ")[0] || "the month";
  earnings.push({
    key: "earned",
    label: `Salary earned for ${monthName}`,
    note: divisor !== null && Number.isFinite(paid) ? `${trimNumber(paid)} of ${trimNumber(divisor)} days paid` : null,
    amount: earned,
    sign: "=",
    strong: true,
  });
  if (ot > 0) {
    const note = (details.earnings ?? []).find((l) => l.key === "ot_pay")?.note ?? "Overtime HR assigned as Pay";
    earnings.push({ key: "ot", label: "Overtime pay", note, amount: ot, sign: "+" });
  }
  if (bonus > 0) {
    earnings.push({
      key: "excess",
      label: "Excess added by HR",
      note: "Staff Payroll → Excess",
      amount: bonus,
      sign: "+",
    });
  }

  const loanNote = (card: PayrollLoanCard | null | undefined, kind: string): string => {
    if (!card) return `No ${kind} this month`;
    const due = card.monthDue > 0 ? `${inr2(card.monthDue)} due this month` : "Nothing due this month";
    return `${inr2(card.amount)} taken · ${due}`;
  };
  const salaryAdvance = round2(details.loans?.salaryAdvance?.deducted ?? 0);
  const termLoan = round2(details.loans?.termLoan?.deducted ?? 0);
  const advances = sum(["advances"]);
  const otherAdvance = round2(advances - salaryAdvance - termLoan);
  const deductions: StatementLine[] = [
    {
      key: "late",
      label: "Late attendance",
      note: line("late_penalty")?.note ?? "No late deduction",
      amount: sum(["late_penalty"]),
      sign: "-",
    },
    {
      key: "permission",
      label: "Permissions",
      note: line("permission_penalty")?.note ?? "No permission deduction",
      amount: sum(["permission_penalty"]),
      sign: "-",
    },
    {
      key: "salary_advance",
      label: "Salary Advance",
      note: loanNote(details.loans?.salaryAdvance, "salary advance"),
      amount: salaryAdvance,
      sign: "-",
    },
    {
      key: "term_loan",
      label: "Term Loan",
      note: loanNote(details.loans?.termLoan, "term loan"),
      amount: termLoan,
      sign: "-",
    },
  ];
  if (otherAdvance >= 0.005) {
    deductions.push({
      key: "advance",
      label: "Advance recovery",
      note: line("advances")?.note ?? null,
      amount: otherAdvance,
      sign: "-",
    });
  }
  // (2026-12-05) the Emergency Term Loan EMI(s): a line of their own (the server's "emergency_term_loan" money line),
  // never inside the advances; none on a payroll without one
  const emergency = sum(["emergency_term_loan"]);
  if (emergency >= 0.005) {
    deductions.push({
      key: "emergency_term_loan",
      label: "Emergency Term Loan",
      note: line("emergency_term_loan")?.note ?? null,
      amount: emergency,
      sign: "-",
    });
  }
  const statutory = lines.filter((l) => ["pf", "esi", "tds"].includes(l.key) && (l.amount || 0) > 0);
  for (const l of statutory) {
    deductions.push({ key: l.key, label: l.label, note: l.note ?? null, amount: round2(l.amount), sign: "-" });
  }
  const hr = sum(["hr_deduction"]);
  if (Math.abs(hr) >= 0.005) {
    deductions.push({
      key: "hr",
      label: hr > 0 ? "HR deduction adjustment" : "HR deduction reduced",
      note: line("hr_deduction")?.note ?? null,
      amount: Math.abs(hr),
      sign: hr > 0 ? "-" : "+",
    });
  }
  if (bonus < 0) {
    deductions.push({
      key: "detection",
      label: "Detection by HR",
      note: "Staff Payroll → Excess",
      amount: -bonus,
      sign: "-",
    });
  }

  const earningsTotal = round2(earned + ot + Math.max(0, bonus));
  const deductionsTotal = round2((money.deductions ?? 0) + Math.max(0, -bonus));
  const net = round2(money.net ?? 0);
  const gap = round2(net - (earningsTotal - deductionsTotal));
  return {
    monthly: monthly ?? null,
    earnings,
    earningsTotal,
    deductions,
    deductionsTotal,
    statutoryApplies: statutory.length > 0,
    rounding:
      Math.abs(gap) < 0.005
        ? null
        : {
            amount: gap,
            label: gap > 0 && gap < 1 ? "Rounded up to the next rupee" : "Difference in the saved net salary",
          },
    net,
  };
}

/** The Gross -> Deductions -> Net bar: how much of the gross went on deductions, and what the figures add up to. */
export function netBridge(money: PayrollDetails["money"]): {
  deductionsPct: number;
  netPct: number;
  bonus: number;
  other: number;
  otherIsOvertime: boolean;
} {
  const gross = money.gross ?? 0;
  const deductions = money.deductions ?? 0;
  const bonus = money.bonus ?? 0;
  const deductionsPct = gross > 0 ? Math.min(100, Math.max(0, (deductions / gross) * 100)) : 0;
  const residual = (money.net ?? 0) - (gross - deductions + bonus);
  const other = Math.abs(residual) >= 0.5 ? Math.round(residual * 100) / 100 : 0;
  return {
    deductionsPct,
    netPct: 100 - deductionsPct,
    bonus,
    other,
    otherIsOvertime: other !== 0 && !!money.otAmount && Math.abs(other - money.otAmount) < 0.5,
  };
}

/**
 * True when the payroll has no day-by-day breakdown behind it (an older session-based production payroll, or one with no
 * stored salary slip): its days, rules and issues cannot be shown, and the page says so instead of looking merely empty.
 */
export function isDegraded(details: Pick<PayrollDetails, "kind" | "days" | "rules">): boolean {
  return details.kind === "legacy_session" || (details.days.length === 0 && details.rules.length === 0);
}

// ── A safe shape ──────────────────────────────────────────────────────────────

/**
 * The payload with every list and object guaranteed to be there, so a section of a half-filled response (or an older
 * server) shows "nothing here" instead of crashing the whole page.
 */
export function normalizeDetails(raw: PayrollDetails): PayrollDetails {
  const issues = raw.issues ?? [];
  const counts = severityCounts(issues);
  return {
    ...raw,
    earnings: raw.earnings ?? [],
    deductions: raw.deductions ?? [],
    rules: raw.rules ?? [],
    issues,
    days: raw.days ?? [],
    advances: raw.advances ?? [],
    history: raw.history ?? [],
    summary: raw.summary ?? {},
    money: {
      gross: 0,
      deductions: 0,
      bonus: 0,
      otAmount: 0,
      net: 0,
      monthlySalary: null,
      dailyRate: null,
      ...(raw.money as Partial<PayrollDetails["money"]> | undefined),
    },
    issueCounts: raw.issueCounts ?? { total: issues.length, bySeverity: counts, byCode: {} },
    neighbours: {
      previousId: null,
      nextId: null,
      position: 1,
      total: 1,
      ...(raw.neighbours as Partial<PayrollDetails["neighbours"]> | undefined),
    },
    employee: {
      ...raw.employee,
      bank: {
        hasAccount: false,
        bankName: null,
        hasIfsc: false,
        accountLast4: null,
        ...(raw.employee?.bank as Partial<PayrollDetails["employee"]["bank"]> | undefined),
      },
    },
  };
}
