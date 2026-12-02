import type {
  OtBalance,
  OtBalanceItem,
  OtItemType,
  OvertimeConfig,
  OvertimeRow,
  PlacementDay,
  PlacementSource,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { dateShort, dayMonth, minutesText, shiftsText } from "../logic";
import { DAY_MARK, dayText, shiftWord } from "../leave/place-comp-logic";
import { claimByLabel, expiredOnText } from "../expiry-text";
import { allowanceUseText, creditOf, type1V2Key, type Pause, type Type1V2Key } from "./ot-logic";

// OT compensation on a CHOSEN date (owner brief 2026-11-30) as HR sees it, as pure functions. From the OT claims date
// (1 Nov 2026) a Type 1 allowance is no longer applied by itself: it is a balance item placed on a day, where it moves that
// day's on-time limit by its minutes (a late day it covers, or a day still to come). A Type 2 record's detected shift
// value is placed whole on one day. HR's assignment of a Type 1 allowance applies at once (HR is the approver); a Type 2
// value (owner 2026-12-02), and a worked Sunday / holiday served as a Type 2 item, is SENT for approval: the Department
// Head, then HR, and nothing is given until HR approves it. The dialog (OtAssignDialog) and the lists (Type1Section,
// Type2Section) only put the server's answers into words with these.

const EPS = 1e-9;

// ── what is assigned ──────────────────────────────────────────────────────────

/** One item to place: a Type 1 allowance (minutes) or a Type 2 shift value (shifts), of one OT record. */
export type OtAssignItem = {
  type: OtItemType;
  recordId: number;
  /** The OT day. */
  workDate: string;
  minutes: number | null;
  shifts: number | null;
  extraMinutes?: number | null;
  /** A worked Sunday / holiday / off Saturday served as a Type 2 item (2026-12-02), with the server's name for it. */
  offDay?: boolean;
  workLabel?: string | null;
};

/** Who and what the dialog assigns. */
export type OtAssignTarget = {
  employeeId: number;
  employeeName: string;
  employeeCode?: string | null;
  item: OtAssignItem;
};

/** A row of the OT list as the item it stands for (Type 2: its credit by the quarters rule, else the ladder's). */
export function itemOfRow(row: OvertimeRow): OtAssignItem {
  return row.otType === "allowance"
    ? {
        type: "allowance",
        recordId: row.id,
        workDate: row.date,
        minutes: row.allowanceMinutes,
        shifts: null,
        extraMinutes: row.otMinutes,
      }
    : {
        type: "shift",
        recordId: row.id,
        workDate: row.date,
        minutes: null,
        shifts: creditOf(row),
        extraMinutes: row.otMinutes,
      };
}

export const targetOfRow = (row: OvertimeRow): OtAssignTarget => ({
  employeeId: row.employeeId,
  employeeName: row.employeeName,
  employeeCode: row.employeeCode,
  item: itemOfRow(row),
});

/** A balance item (GET /compensation/ot/balance) as the item the dialog assigns. */
export const itemOfBalance = (i: OtBalanceItem): OtAssignItem => ({
  type: i.type,
  recordId: i.recordId,
  workDate: i.workDate,
  minutes: i.minutes,
  shifts: i.shifts,
  extraMinutes: i.extraMinutes,
  offDay: i.offDay,
  workLabel: i.workLabel,
});

/** Is HR's assignment of this item SENT for approval (the Department Head, then HR) rather than applied at once? Every
 *  Type 2 value (owner 2026-12-02), and so every worked Sunday / holiday; a Type 1 allowance applies at once. */
export const sentForApproval = (item: Pick<OtAssignItem, "type">): boolean => item.type === "shift";

/** "Sunday work", "Holiday work: Diwali", "Off Saturday work" for a worked off day; null for overtime. */
export const offDayLabel = (item: Pick<OtAssignItem, "offDay" | "workLabel">): string | null =>
  item.offDay ? item.workLabel || "Sunday / holiday work" : null;

/** The allowance's minutes: the calendar's, else the item's. */
export const minutesOf = (source: Pick<PlacementSource, "minutes"> | undefined, item: OtAssignItem): number =>
  Math.max(0, Math.round(source?.minutes ?? item.minutes ?? 0));

/** The Type 2 value placed whole: the calendar's (`shifts`, else its total), else the item's. */
export function valueOf(source: Pick<PlacementSource, "shifts" | "total"> | undefined, item: OtAssignItem): number {
  const value = source?.shifts ?? (source && source.total > EPS ? source.total : null) ?? item.shifts ?? 0;
  return Math.round(value * 100) / 100;
}

/** "30 min" / "0.75 shift": what the item is worth. */
export const amountText = (item: Pick<OtAssignItem, "type" | "minutes" | "shifts">): string =>
  item.type === "allowance" ? minutesText(item.minutes) : shiftWord(item.shifts);

/** "OT allowance of Wed 12 Nov · 30 min" / "OT shift of Wed 12 Nov · 0.75 shift". */
export const itemTitle = (
  item: Pick<OtAssignItem, "type" | "workDate" | "minutes" | "shifts" | "offDay" | "workLabel">,
): string =>
  `${offDayLabel(item) ?? (item.type === "allowance" ? "OT allowance" : "OT shift")} of ${dayText(item.workDate)} · ${amountText(item)}`;

// ── the days ──────────────────────────────────────────────────────────────────

/** How late the stored day was, when the server says it was late. */
export const lateOf = (day: Pick<PlacementDay, "isLate" | "lateMinutes">): number | null =>
  day.isLate && day.lateMinutes !== null && day.lateMinutes !== undefined ? Math.max(0, day.lateMinutes) : null;

/**
 * Type 1: can the allowance go on this day? The server decides (`selectable`: a late day within the minutes, today before
 * the first punch, a day still to come); a late day beyond the minutes is never taken, whatever else is said.
 */
export function allowanceDayOk(day: PlacementDay, minutes: number): boolean {
  if (!day.selectable) return false;
  const late = lateOf(day);
  return late === null || late <= minutes;
}

/** Type 1: why the day cannot take the allowance (the server's sentence first), or null when it can. */
export function allowanceDayProblem(day: PlacementDay, minutes: number): string | null {
  if (allowanceDayOk(day, minutes)) return null;
  const late = lateOf(day);
  if (late !== null && late > minutes) {
    return (
      day.reason ??
      `Late by ${minutesText(late)}: more than the ${minutesText(minutes)} allowance covers, so the day stays Late.`
    );
  }
  return day.reason ?? `${day.label || "This day"}: the allowance has nothing to cover on it.`;
}

/** Type 1: the word under a late day's number ("+12m"), else the day's usual word. */
export function allowanceDayMark(day: PlacementDay): string {
  const late = lateOf(day);
  if (late !== null) return `+${late}m`;
  return DAY_MARK[day.status] ?? "";
}

/** Type 1: "late by 12 minutes" for a screen reader, null on a day that was not late. */
export const allowanceDayDescribe = (day: PlacementDay): string | null => {
  const late = lateOf(day);
  return late === null ? null : `late by ${late} ${late === 1 ? "minute" : "minutes"}`;
};

/** Type 1: what placing the allowance on this day does, for the line under the calendar. */
export function allowanceDayNote(day: PlacementDay, minutes: number): string | null {
  const late = lateOf(day);
  const punch = day.firstPunch ? ` (first punch ${day.firstPunch})` : "";
  if (late !== null) {
    // a day late beyond the allowance: the reason says it (and the punches are in the line above)
    return late <= minutes
      ? `Late by ${minutesText(late)}${punch}: the ${minutesText(minutes)} allowance covers it, so the day is worked out again without the Late mark.`
      : null;
  }
  if (allowanceDayOk(day, minutes)) {
    return `On this day the on-time limit moves by ${minutesText(minutes)}: arriving within it is not Late.`;
  }
  return null;
}

/** Type 2: can this day take the WHOLE value? (amounts list the whole value; an older reply with no amounts: `selectable`.) */
export function wholeDayOk(day: PlacementDay, value: number): boolean {
  if (value <= EPS) return false;
  const amounts = day.amounts ?? [];
  if (amounts.length === 0) return day.selectable === true && (day.room ?? 0) + EPS >= value;
  return amounts.some((a) => Math.abs(a - value) < EPS);
}

/** Type 2: why the day cannot take the whole value, or null when it can. */
export function wholeDayProblem(day: PlacementDay, value: number): string | null {
  if (wholeDayOk(day, value)) return null;
  const amounts = day.amounts ?? [];
  if (amounts.length > 0) {
    return `This day can take at most ${shiftWord(Math.max(...amounts))}: the ${shiftWord(value)} is placed whole on one day.`;
  }
  return day.reason ?? `${day.label || "This day"}: it cannot be chosen.`;
}

/** The legend of a Type 1 calendar. */
export const ALLOWANCE_LEGEND: readonly (readonly [string, string])[] = [
  ["bg-white ring-1 ring-slate-300", "Still to come"],
  ["bg-amber-400", "Late, within the allowance (+ minutes late)"],
  ["bg-sky-600", "Picked"],
  ["bg-slate-300", "Cannot be chosen (press it to see why)"],
];

/** The colours of a Type 1 day that can be picked: amber for a late day it covers, else the calendar's own. */
export const ALLOWANCE_LATE_TONE =
  "border-amber-300 bg-amber-50 text-amber-900 hover:border-amber-500 hover:bg-amber-100";

// ── the words of the dialog ───────────────────────────────────────────────────

/** The sentence above Assign. */
export function assignSummaryText(
  employeeName: string,
  item: Pick<OtAssignItem, "type">,
  amount: { minutes: number; value: number },
  date: string,
  day?: PlacementDay,
): string {
  if (item.type === "allowance") {
    const late = day ? lateOf(day) : null;
    const past =
      late !== null
        ? ` ${dayText(date)} was late by ${minutesText(late)}: it is worked out again without the Late mark.`
        : "";
    return `${employeeName}'s on-time limit on ${dayText(date)} moves by ${minutesText(amount.minutes)}: arriving within it is not Late.${past} It applies at once.`;
  }
  return `${employeeName} gets ${shiftWord(amount.value)} off on ${dayText(date)}. It is sent to the Department Head, then HR: nothing is given until HR approves it.`;
}

/** The toast's line when the server sends no message. */
export function appliedText(employeeName: string, item: Pick<OtAssignItem, "type">, date: string): string {
  return item.type === "allowance"
    ? `${employeeName}: the OT allowance is placed on ${dayText(date)}. It shows in the employee's claim history.`
    : `${employeeName}: ${dayText(date)} is sent to the Department Head, then HR. Nothing is given until HR approves it.`;
}

/** The toast's title after HR's assignment: an allowance is applied; a Type 2 value (or Sunday / holiday work) is sent. */
export const assignedTitle = (item: Pick<OtAssignItem, "type">): string =>
  sentForApproval(item) ? "Sent for approval" : "Applied";

/**
 * The pause of one item: a worked Sunday / holiday follows the Sunday / holiday work switch, not Type 2's, so Type 2 being
 * switched off does not pause it (the server says when holiday work is off).
 */
export const itemPause = (pause: Pause, item: Pick<OtAssignItem, "offDay">): Pause =>
  item.offDay && pause?.setting === "shift-enabled" ? null : pause;

// ── who may assign, and when ──────────────────────────────────────────────────

const MASTER_PAUSE = "Paused: the OT / Compensation features are switched off in Settings → Payroll";

/** Why "Assign" is greyed out for a login without the approval right (HR's assignment is an approval). */
export const ASSIGN_RIGHT_NEEDED =
  "Needs the OT shift compensation approval right (Account Management → Roles & Permissions)";

/**
 * Why HR cannot assign an item of this type now (null when it can): the master switch, the type's own switch, then the
 * login's approval right. Relaxation / Payment do not matter: a placed item is neither.
 */
export function otAssignPause(
  config: Pick<OvertimeConfig, "masterEnabled" | "allowanceEnabled" | "shiftEnabled"> | undefined,
  featuresOff: boolean,
  type: OtItemType,
  mayApprove: boolean,
): Pause {
  if (featuresOff || config?.masterEnabled === false) return { reason: MASTER_PAUSE };
  if (type === "allowance" && config && !config.allowanceEnabled) {
    return {
      reason: "Paused: Type 1 (OT late-in allowance) is switched off in Settings → Compensation",
      setting: "allowance-enabled",
    };
  }
  if (type === "shift" && config && !config.shiftEnabled) {
    return {
      reason: "Paused: Type 2 (shift-based compensation) is switched off in Settings → Compensation",
      setting: "shift-enabled",
    };
  }
  return mayApprove ? null : { reason: ASSIGN_RIGHT_NEEDED };
}

// ── Type 1 rows as balance items ──────────────────────────────────────────────

export type Type1V2State = {
  status: Type1V2Key | "other";
  text: string;
  tone: Tone;
  title: string;
  /** A muted line under the chip ("For Wed 3 Dec", "Used on 7 Oct 2026 (18 min)"), or null. */
  sub: string | null;
};

/** The day a v2 allowance is (or was) placed on. */
export const placedDayOf = (row: Pick<OvertimeRow, "useDate" | "appliesOn" | "usedOn">): string | null =>
  row.useDate ?? row.appliesOn ?? row.usedOn ?? null;

/**
 * Where a Type 1 allowance stands, in the list's words: Available, Waiting for HOD (for the day chosen), Used on 3 Dec, or
 * Automatic (before 1 Nov) with what the old rule did. A rejected claim made it available again.
 */
export function type1V2State(row: OvertimeRow, otClaimsFrom: string | null): Type1V2State {
  const key = type1V2Key(row);
  const day = placedDayOf(row);
  if (key === "available") {
    const useBy = claimByLabel(row);
    const sub = [useBy, row.claim?.status === "rejected" ? "Last claim rejected" : null].filter(Boolean).join(" · ");
    return {
      status: "available",
      text: "Available",
      tone: "accent",
      title: `Not placed yet: the employee can claim it on a date in the app (the Department Head approves), or HR can assign it on a date here (it applies at once).${
        useBy ? ` ${useBy}: after that it expires.` : ""
      }${row.claim?.status === "rejected" ? " The last claim was rejected, so it is available again." : ""}`,
      sub: sub || null,
    };
  }
  if (key === "expired") {
    return {
      status: "expired",
      text: expiredOnText(row.expiresOn),
      tone: "neutral",
      title:
        "Its claim window ended before it was placed on a day, so it expired: it can no longer be claimed or assigned.",
      sub: null,
    };
  }
  if (key === "hod") {
    return {
      status: "hod",
      text: "Waiting for HOD",
      tone: "warning",
      title: `Claimed${day ? ` for ${dateShort(day)}` : ""}: waiting for the Department Head to decide.`,
      sub: day ? `For ${dayText(day)}` : null,
    };
  }
  if (key === "used") {
    return {
      status: "used",
      text: day ? `Used on ${dayMonth(day)}` : "Used",
      tone: "success",
      title: day
        ? `Placed on ${dateShort(day)}: that day's on-time limit moved by ${minutesText(row.allowanceMinutes)}.`
        : "Placed on a day: that day's on-time limit moved by the allowance.",
      sub: null,
    };
  }
  if (key === "auto") {
    const use = allowanceUseText(row);
    return {
      status: "auto",
      text: otClaimsFrom ? `Automatic (before ${dayMonth(otClaimsFrom)})` : "Automatic (old rule)",
      tone: "neutral",
      title: "Earned before OT claims on a chosen date: the old automatic rule applied it to the next working day.",
      sub: use.text,
    };
  }
  return {
    status: "other",
    text: row.claimStatusLabel ?? row.claimStatus ?? "—",
    tone: "neutral",
    title: row.claimStatusLabel ?? "",
    sub: null,
  };
}

/** Is "Assign date" offered on this Type 1 row (the server says it can be assigned, or calls it available)? A row the
 *  server calls available but not assignable (`canAssignDate: false`) is offered greyed out: see rowAssignBlock. */
export const canAssignRow = (
  row: Pick<OvertimeRow, "otType" | "canAssign" | "canAssignDate" | "claimStatus">,
): boolean =>
  row.otType === "allowance" &&
  (row.canAssignDate === true || row.canAssign === true || type1V2Key(row) === "available");

/** Is "Choose date" offered on this Type 2 row: available as a balance item, or claimable on an older server? */
export const canPlaceShiftRow = (
  row: Pick<OvertimeRow, "otType" | "canAssignDate" | "claimStatus" | "claimIn" | "claim">,
  claimable: boolean,
): boolean =>
  row.otType === "shift" &&
  (row.canAssignDate === true ||
    row.claimStatus === "available" ||
    (row.claimStatus == null && claimable) ||
    // a record placed on a chosen date (2026-12-02): offered while nothing is open on it, unless the server says no
    (row.claimIn === "choose_date" &&
      row.canAssignDate !== false &&
      row.claimStatus !== "expired" &&
      row.claim?.status !== "pending" &&
      row.claim?.status !== "approved"));

/** Why an offered row cannot be assigned now although nothing is paused: the server said no (`canAssignDate: false`). */
export const rowAssignBlock = (row: Pick<OvertimeRow, "canAssignDate">): string | null =>
  row.canAssignDate === false
    ? "It cannot be assigned now: the employee is not an active staff member, or the feature is switched off"
    : null;

// ── the balance (Assign compensation) ─────────────────────────────────────────

/** The items HR can assign now, newest OT day first. */
export function availableItems(balance: Pick<OtBalance, "allowance" | "shift">, type: OtItemType): OtBalanceItem[] {
  const block = type === "allowance" ? balance.allowance : balance.shift;
  return block.items
    .filter((i) => i.status === "available")
    .sort((a, b) => (a.workDate < b.workDate ? 1 : a.workDate > b.workDate ? -1 : a.recordId - b.recordId));
}

/** "2 available · 1 h" / "1 available · 0.75 shift" / "None available". */
export function balanceLine(balance: Pick<OtBalance, "allowance" | "shift">, type: OtItemType): string {
  if (type === "allowance") {
    const b = balance.allowance;
    return b.available > 0 ? `${b.available} available · ${minutesText(b.availableMinutes)}` : "None available";
  }
  const b = balance.shift;
  return b.available > 0 ? `${b.available} available · ${shiftsText(b.availableShifts)}` : "None available";
}

/** What else the employee has of this type: "1 waiting for the Department Head · 2 used". Null when nothing. */
export function balanceRest(balance: Pick<OtBalance, "allowance" | "shift">, type: OtItemType): string | null {
  const parts: string[] = [];
  if (type === "allowance") {
    const b = balance.allowance;
    if (b.pending > 0) parts.push(`${b.pending} waiting for the Department Head`);
    if (b.used > 0) parts.push(`${b.used} used`);
    if ((b.expired ?? 0) > 0) parts.push(`${b.expired} expired`);
  } else {
    const b = balance.shift;
    if (b.pending > 0) parts.push(`${b.pending} waiting for approval`);
    if (b.placed > 0) parts.push(`${b.placed} placed`);
    if ((b.expired ?? 0) > 0) parts.push(`${b.expired} expired`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}
