import type {
  BalanceEntry,
  CompensationWindow,
  CreateWindowBody,
  HolidayWorkClaim,
  HolidayWorkEligibleEmployee,
  HolidayWorkEligibleResponse,
  RaiseHolidayWorkBody,
  ShiftsValue,
} from "@/lib/api-client/custom-hooks";
import { waitingText } from "@/lib/approval-workflow";
import type { Tone } from "@/lib/statusTones";
import {
  addDays,
  clock12,
  dateLong,
  dateShort,
  isIsoDate,
  isShiftsValue,
  MONTH_NAMES,
  parseIso,
  shiftsText,
  sumShifts,
  fmtShifts,
} from "../logic";

// The rules of Compensation Leave as pure functions: the announce form (A), the Sunday / holiday work claim form and the claim
// list (B), the balance and the redeem form (B), with the words each one shows.

// ── A. Announced late-in / early-out ──────────────────────────────────────────

export const WINDOW_REASON_MAX = 300;

/**
 * The dates a window can be announced for (owner 2026-11-13): every day of the current month, past or upcoming, the 1st to
 * the last. Once the next month begins the previous one is closed; a later month opens on its own 1st. The server enforces
 * the same rule.
 */
export function windowDateRange(today: string): { min: string; max: string; label: string } {
  const d = parseIso(today);
  if (!d) return { min: today, max: today, label: "" };
  const lastDay = new Date(Date.UTC(d.year, d.month, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  const month = MONTH_NAMES[d.month - 1];
  return {
    min: `${d.year}-${pad(d.month)}-01`,
    max: `${d.year}-${pad(d.month)}-${pad(lastDay)}`,
    label: `${month} ${d.year} (1 to ${lastDay} ${month})`,
  };
}

export type WindowForm = {
  date: string;
  kind: "late_in" | "early_out";
  /** HH:MM */
  time: string;
  reason: string;
  departmentId: string;
  branchId: string;
};

export const emptyWindowForm = (today: string): WindowForm => ({
  date: today,
  kind: "late_in",
  time: "",
  reason: "",
  departmentId: "",
  branchId: "",
});

export type WindowCheck = { ok: boolean; problems: Partial<Record<"date" | "time" | "reason", string>> };

/** What is wrong with the announce form (the same rules the server enforces, so HR sees them before sending). */
export function checkWindow(form: WindowForm, today: string): WindowCheck {
  const problems: WindowCheck["problems"] = {};
  if (!form.date) problems.date = "Choose the date.";
  else if (!isIsoDate(form.date)) problems.date = "Enter a valid date.";
  else {
    const range = windowDateRange(today);
    if (form.date < range.min || form.date > range.max) {
      problems.date =
        `A window can only be announced for a date in the current month, ${range.label}: ` +
        "an earlier month is closed, and a later month opens on its 1st.";
    }
  }
  if (!/^\d{2}:\d{2}$/.test(form.time)) {
    problems.time = form.kind === "late_in" ? "Enter the latest arrival time." : "Enter the earliest leaving time.";
  }
  const reason = form.reason.trim();
  if (reason === "") problems.reason = "Give a reason (what happened?): staff see it with the announcement.";
  else if (reason.length > WINDOW_REASON_MAX)
    problems.reason = `The reason can be at most ${WINDOW_REASON_MAX} characters.`;
  return { ok: Object.keys(problems).length === 0, problems };
}

export function windowPayload(form: WindowForm): CreateWindowBody {
  return {
    date: form.date,
    kind: form.kind,
    time: form.time,
    reason: form.reason.trim(),
    branchId: form.branchId ? Number(form.branchId) : null,
    departmentId: form.departmentId ? Number(form.departmentId) : null,
  };
}

/** Who an announcement covers, in words: "all staff", "all staff of Head Office", "Cutting staff of Head Office". */
export function scopeText(parts: { branch?: string | null; department?: string | null }): string {
  const { branch, department } = parts;
  if (department && branch) return `${department} staff of ${branch}`;
  if (department) return `${department} staff`;
  if (branch) return `all staff of ${branch}`;
  return "all staff";
}

/** What an announcement will do, before it is sent. */
export function windowSentence(
  form: WindowForm,
  scope: { branch?: string | null; department?: string | null },
): string {
  if (!form.date || !/^\d{2}:\d{2}$/.test(form.time)) return "";
  const who = scopeText(scope);
  const time = clock12(form.time);
  if (form.kind === "late_in") {
    return `On ${dateLong(form.date)}, ${who} may arrive up to ${time}. Their regular shift start and grace do not apply that day, so nobody arriving by ${time} is marked Late; after ${time} the usual Late rules count from ${time}.`;
  }
  return `On ${dateLong(form.date)}, ${who} may leave from ${time}. Their regular shift end and grace do not apply that day, so nobody leaving at or after ${time} is marked Early Out.`;
}

/** The announcements from today on (soonest first) and the earlier ones (newest first). */
export function splitWindows(
  rows: CompensationWindow[],
  today: string,
): { upcoming: CompensationWindow[]; earlier: CompensationWindow[] } {
  const upcoming = rows.filter((r) => r.date >= today).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const earlier = rows.filter((r) => r.date < today).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  return { upcoming, earlier };
}

export function windowKindText(row: Pick<CompensationWindow, "kind" | "kindLabel">): string {
  if (row.kind === "day") return "Compensation Day (older kind)";
  return row.kindLabel || (row.kind === "late_in" ? "Late-in" : "Early-out");
}

/** "Arrive up to 10:30 AM", "Leave from 4:00 PM", or the old "Leave until" of an older Compensation Day. */
export function windowTimeText(row: Pick<CompensationWindow, "kind" | "time">): string {
  if (row.kind === "day")
    return row.time ? `Leave until ${clock12(row.time)}` : "Whole day exempt from Late / Permission";
  if (!row.time) return "—";
  return row.kind === "late_in" ? `Arrive up to ${clock12(row.time)}` : `Leave from ${clock12(row.time)}`;
}

export function windowScopeText(row: CompensationWindow): string {
  if (row.employeeCount > 0) return `${row.employeeCount} named ${row.employeeCount === 1 ? "employee" : "employees"}`;
  return scopeText({ branch: row.branch, department: row.department });
}

// ── B. Work on Sundays and company holidays ───────────────────────────────────

export const CLAIM_REASON_MAX = 500;

/** The month value of the claims list that means every month (`?hmonth=all`, asked as `anyMonth=1`). */
export const WHOLE_YEAR = "all";

/** The ticked employees and the shifts chosen for each (null = not chosen yet). */
export type ClaimSelection = Record<number, ShiftsValue | null>;

export type ClaimCheck = {
  ok: boolean;
  /** Why the form cannot be sent yet, in one sentence (null when it can). */
  first: string | null;
  /** The ticked employees with no shifts chosen. */
  missingShifts: number[];
  reasonProblem: string | null;
};

export function checkClaim(selection: ClaimSelection, reason: string, canRaise: boolean): ClaimCheck {
  const ids = Object.keys(selection).map(Number);
  const missing = ids.filter((id) => selection[id] === null);
  const text = reason.trim();
  const reasonProblem =
    text === ""
      ? "Give a reason (what was the work on that day?): the Department Head reads it before deciding."
      : text.length > CLAIM_REASON_MAX
        ? `The reason can be at most ${CLAIM_REASON_MAX} characters.`
        : null;
  let first: string | null = null;
  if (!canRaise) first = "Raising claims is paused: see the notice above.";
  else if (ids.length === 0) first = "Tick the employees who worked.";
  else if (missing.length > 0) first = "Choose the shifts for every ticked employee.";
  else if (reasonProblem) first = reasonProblem;
  return { ok: first === null, first, missingShifts: missing, reasonProblem };
}

/**
 * The raise request. On a system-value day (`system`, from 1 Oct 2026) no shifts are sent: the server takes each employee's
 * system value (another value would be refused). Otherwise each employee's chosen shifts.
 */
export function claimPayload(
  workDate: string,
  selection: ClaimSelection,
  reason: string,
  system = false,
): RaiseHolidayWorkBody {
  return {
    workDate,
    reason: reason.trim(),
    items: Object.entries(selection).map(([id, shifts]) =>
      system ? { employeeId: Number(id) } : { employeeId: Number(id), shifts: shifts as ShiftsValue },
    ),
  };
}

// ── The system value (owner 2026-12-02) ──────────────────────────────────────

/** Is the day valued by the system (a Sunday / holiday / off Saturday from 1 Oct 2026)? Only on the server's word. */
export const isSystemDay = (data: Pick<HolidayWorkEligibleResponse, "systemValue"> | null | undefined): boolean =>
  data?.systemValue === true;

/** An employee's system value as one of the four amounts, or null (less than a quarter shift, or not sent). */
export function systemValueOf(p: Pick<HolidayWorkEligibleEmployee, "suggestedShifts">): ShiftsValue | null {
  const value = p.suggestedShifts;
  return isShiftsValue(value) ? value : null;
}

/** Can this employee be ticked? On a system-value day only with a value of at least a quarter shift. */
export const canTick = (
  p: Pick<HolidayWorkEligibleEmployee, "eligible" | "suggestedShifts">,
  system: boolean,
): boolean => p.eligible && (!system || systemValueOf(p) !== null);

/** The line under a system value: what the attendance gave the day ("By the attendance: 1.12 shifts, in quarters"). */
export function systemValueNote(p: Pick<HolidayWorkEligibleEmployee, "shiftsEarned">): string {
  return p.shiftsEarned !== null && p.shiftsEarned !== undefined
    ? `From the punches: the attendance gives the day ${fmtShifts(p.shiftsEarned)} ${p.shiftsEarned === 1 ? "shift" : "shifts"} (in quarters, at most 1.00)`
    : "From the day's punches (in quarters, at most 1.00)";
}

/** Why a system-value employee cannot be claimed for when the server gave no reason. */
export const BELOW_QUARTER = "Less than a quarter shift by the attendance, so there is no compensation to claim.";

/** The plain words when the server refused the values sent (code "system_value"): the list is read again. */
export const SYSTEM_VALUE_REFUSED =
  "Only the system value (worked out from the day's punches) can be claimed for this day. The list was read again with each employee's value: check it and send again. Nothing was raised.";

/** "9:00 - 17:30 (8 h 30 min, 4 punches)": what the employee's punches on the day say. */
export function punchSummary(
  e: Pick<HolidayWorkEligibleEmployee, "firstPunch" | "lastPunch" | "spanMinutes" | "punchCount">,
): string {
  if (!e.firstPunch) return e.punchCount > 0 ? `${e.punchCount} punches` : "No punches";
  const span =
    e.spanMinutes && e.spanMinutes > 0
      ? `${Math.floor(e.spanMinutes / 60)} h ${String(e.spanMinutes % 60).padStart(2, "0")} min`
      : null;
  const punches = `${e.punchCount} ${e.punchCount === 1 ? "punch" : "punches"}`;
  return `${e.firstPunch} - ${e.lastPunch ?? "?"} (${[span, punches].filter(Boolean).join(", ")})`;
}

/** The last Sunday on or before a day: where the date of a claim starts. */
export function lastSunday(today: string): string {
  const [y, m, d] = today.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(today, -dow);
}

export type ClaimStatusInfo = { label: string; tone: Tone };

/** "Waiting for HOD" / "Approved" / "Rejected" for a claim, from the approval pipeline when the server sent it. */
export function claimStatusInfo(claim: Pick<HolidayWorkClaim, "status" | "approval">): ClaimStatusInfo {
  if (claim.status === "approved") return { label: "Approved", tone: "success" };
  if (claim.status === "rejected") return { label: "Rejected", tone: "danger" };
  return { label: waitingText(claim.approval) ?? "Waiting for HOD", tone: "warning" };
}

/** Who decided and when ("Approved by Suresh Raj, 14 Oct 2026"), or null while it waits. */
export function decisionText(claim: Pick<HolidayWorkClaim, "status" | "reviewedBy" | "reviewedAt">): string | null {
  if (claim.status === "pending") return null;
  const who = claim.reviewedBy ? ` by ${claim.reviewedBy}` : "";
  const when = claim.reviewedAt ? `, ${dateShort(claim.reviewedAt.slice(0, 10))}` : "";
  return `${claim.status === "approved" ? "Approved" : "Rejected"}${who}${when}`;
}

/** "Sunday", "Off Saturday" (an employee's own Saturday off: never a company holiday), "Holiday: Diwali", "Company holiday". */
export function dayKindText(claim: Pick<HolidayWorkClaim, "dayKind" | "holidayName">): string {
  if (claim.dayKind === "sunday") return "Sunday";
  if (claim.dayKind === "off_saturday") return "Off Saturday";
  return claim.holidayName ? `Holiday: ${claim.holidayName}` : "Company holiday";
}

export const CLAIM_STATUS_OPTIONS = [
  { value: "pending", label: "Waiting for HOD" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

// ── The balance ───────────────────────────────────────────────────────────────

/** What a ledger entry is, in words HR reads. */
export function entrySourceText(entry: Pick<BalanceEntry, "source" | "type">): string {
  switch (entry.source) {
    case "holiday_work":
      return "Sunday / holiday work (approved by the Department Head)";
    case "legacy_credit":
      return entry.type === "credit" ? "Earlier Alternative-Day credit" : "Earlier Alternative-Day credit used";
    case "redemption":
      return "Redeemed as a day off";
    case "ot_shift":
      return "Overtime relaxation without a date";
    default:
      return entry.type === "credit" ? "Added" : "Used";
  }
}

/**
 * HR's own direct redeem, kept beside "Use balance" (which goes to the Department Head): its name says plainly that HR
 * does it at once, with no Department Head approval.
 */
export const REDEEM_NOW = "Redeem now (HR, without the Department Head)";

export type RedeemForm = { date: string; shifts: ShiftsValue | null };
export type RedeemCheck = {
  ok: boolean;
  dateProblem: string | null;
  shiftsProblem: string | null;
  after: number | null;
};

/** The redeem form: a date, and shifts that are one of the four amounts and not more than the balance. */
export function checkRedeem(form: RedeemForm, balance: number): RedeemCheck {
  let dateProblem: string | null = null;
  if (!form.date) dateProblem = "Choose the day the day off is taken.";
  else if (!isIsoDate(form.date)) dateProblem = "Enter a valid date.";
  let shiftsProblem: string | null = null;
  if (form.shifts === null) shiftsProblem = "Choose how many shifts.";
  else if (!isShiftsValue(form.shifts)) shiftsProblem = "Shifts must be 0.25, 0.50, 0.75 or 1.";
  else if (form.shifts > balance + 1e-9) shiftsProblem = `More than the balance (${fmtShifts(balance)}).`;
  return {
    ok: dateProblem === null && shiftsProblem === null,
    dateProblem,
    shiftsProblem,
    after: form.shifts !== null && form.shifts <= balance + 1e-9 ? sumShifts([balance, -form.shifts]) : null,
  };
}

/** "The day is topped up by 0.50 shift: the balance goes from 1.50 to 1.00." */
export function redeemSummary(form: RedeemForm, balance: number): string {
  if (form.shifts === null) return "";
  const after = sumShifts([balance, -form.shifts]);
  const day = form.date ? dateLong(form.date) : "the chosen day";
  return `${day} is topped up by ${shiftsText(form.shifts)} (a day never goes above 1 shift) and marked Compensation in attendance. The balance goes from ${fmtShifts(balance)} to ${fmtShifts(after)}.`;
}
