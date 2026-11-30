import {
  DEFAULT_ARRIVAL,
  MAX_WINDOW_MINUTES,
  minutesOf,
  validateArrival,
  type ArrivalSettings,
} from "@/lib/arrival-rules";
import type { PayrollSettingsItem } from "@/lib/api-client/custom-hooks";

// The Staff part of the Attendance tab as one form: what is loaded from GET /api/payroll-settings, what is checked
// before saving, what changed, and the exact body the "Save Attendance Settings" PUT sends. Number boxes are kept as the
// text typed (an emptied box is an error to fix, not a silent 0); they become numbers only in the request.

export type StaffDraft = {
  attendanceMode: "strict" | "simple";
  /** null = the server did not report the switch (an older backend): it cannot be changed here. */
  morningLateInEnabled: boolean | null;
  eveningEarlyOutEnabled: boolean | null;
  /** Penalty Early Out (null = not reported by the server: an older backend). */
  earlyOutPenaltyEnabled: boolean | null;
  earlyOutPenaltyMinutes: string;
  earlyOutPenaltyDeduction: string;
  earlyOutPenaltyFrom: "shift_end" | "deadline";
  earlyOutPenaltyInLatePool: boolean;
  /**
   * Early exit = Half Day (2026-11-30): a last punch before this "HH:MM" (and before the shift end) makes the day a Half
   * Day instead of a Penalty Early Out. "" = off; null = not reported by the server (an older backend).
   */
  earlyOutHalfDayBefore: string | null;
  secondHalfStart: string;
  lateWindow: string;
  permissionWindow: string;
  extraMinutes: string;
  quarterDeduction: string;
  nightLateWindow: string;
  lunchPermissionZone: string;
  forgottenExitHours: string;
  earlyArrivalProtectionHours: string;
  /** Staff next-morning cut-off: null = the server does not report it (an older backend), so it cannot be changed here. */
  nextMorningEnabled: boolean | null;
  /** "06:00" */
  nextMorningCutoff: string;
  /** YYYY-MM-DD the rule applies from ("" = not set yet); it can only be moved later. */
  nextMorningFrom: string;
};

/**
 * Settings nothing reads any more (the old half-shift cut-off, the six fixed production windows and the "defaults for
 * new shifts"). They have no control, but the Staff save has always sent them, so they are sent back exactly as loaded.
 */
export type CarriedKeys = Pick<
  PayrollSettingsItem,
  | "simpleHalfShiftCutoff"
  | "prodFirstHalfStart"
  | "prodFirstHalfEnd"
  | "prodSecondHalfStart"
  | "prodSecondHalfEnd"
  | "prodExtraStart"
  | "prodExtraEnd"
> & {
  defaultShiftGraceMinutes: number;
  defaultShiftFirstHalfEnd: string;
  defaultShiftLunchDurationMinutes: number;
  defaultShiftLunchGraceMinutes: number;
};

/** What the server allows this login to change (see the field notes in the tab). */
export type StaffAccess = {
  /** False for a branch-assigned login: company-wide rules are shown but never sent (the server answers 403). */
  companyWideEditable: boolean;
  halfDayReported: boolean;
  arrivalReported: boolean;
  morningReported: boolean;
  eveningReported: boolean;
  penaltyReported: boolean;
  nextMorningReported: boolean;
};

export function staffAccess(data: Partial<PayrollSettingsItem> | undefined): StaffAccess {
  return {
    companyWideEditable: data?.companyWideRulesEditable !== false,
    halfDayReported: data?.halfDaySecondHalfStartTime != null,
    arrivalReported: data?.arrivalLateWindowMinutes != null,
    morningReported: data?.morningLateInEnabled != null,
    eveningReported: data?.eveningEarlyOutEnabled != null,
    penaltyReported: data?.earlyOutPenaltyEnabled != null,
    nextMorningReported: data?.staffNextMorningEnabled != null,
  };
}

/** The staff next-morning cut-off as the server ships it: on, 06:00. */
export const NEXT_MORNING_DEFAULTS = { cutoff: "06:00" } as const;

const text = (value: number | null | undefined, fallback: number) => String(value ?? fallback);

/** Penalty Early Out as the server ships it (PayrollSettings.early_out_penalty_*): off, 75 minutes, 0.25 shift. */
export const PENALTY_DEFAULTS = { minutes: 75, deduction: 0.25, maxMinutes: 720 } as const;

/** Early exit = Half Day as the server ships it (PayrollSettings.early_out_half_day_before): on, before 16:30. */
export const HALF_DAY_EXIT_DEFAULT = "16:30";

export function staffDraftFrom(data: Partial<PayrollSettingsItem>): StaffDraft {
  return {
    attendanceMode: data.attendanceMode === "simple" ? "simple" : "strict",
    morningLateInEnabled: data.morningLateInEnabled ?? null,
    eveningEarlyOutEnabled: data.eveningEarlyOutEnabled ?? null,
    earlyOutPenaltyEnabled: data.earlyOutPenaltyEnabled ?? null,
    earlyOutPenaltyMinutes: text(data.earlyOutPenaltyMinutes, PENALTY_DEFAULTS.minutes),
    earlyOutPenaltyDeduction: text(data.earlyOutPenaltyDeduction, PENALTY_DEFAULTS.deduction),
    earlyOutPenaltyFrom: data.earlyOutPenaltyFrom === "deadline" ? "deadline" : "shift_end",
    earlyOutPenaltyInLatePool: data.earlyOutPenaltyInLatePool === true,
    earlyOutHalfDayBefore:
      typeof data.earlyOutHalfDayBefore === "string" ? data.earlyOutHalfDayBefore.slice(0, 5) : null,
    secondHalfStart: data.halfDaySecondHalfStartTime || "14:30",
    lateWindow: text(data.arrivalLateWindowMinutes, DEFAULT_ARRIVAL.lateWindowMinutes),
    permissionWindow: text(data.arrivalPermissionWindowMinutes, DEFAULT_ARRIVAL.permissionWindowMinutes),
    extraMinutes: text(data.arrivalExtraMinutes, DEFAULT_ARRIVAL.extraMinutes),
    quarterDeduction: text(data.arrivalQuarterDeduction, DEFAULT_ARRIVAL.quarterDeduction),
    nightLateWindow: text(data.afternoonLateWindowMinutes, 60),
    lunchPermissionZone: text(data.afternoonPermissionWindowMinutes, 60),
    forgottenExitHours: text(data.lastPunchPostShiftGraceHours, 9),
    earlyArrivalProtectionHours: text(data.firstPunchPreShiftBufferHours, 2),
    nextMorningEnabled: data.staffNextMorningEnabled ?? null,
    nextMorningCutoff: (data.staffNextMorningCutoff || NEXT_MORNING_DEFAULTS.cutoff).slice(0, 5),
    nextMorningFrom: data.staffNextMorningFrom ?? "",
  };
}

/** The same fallbacks the tab has always used, so a save sends back what it loaded. */
export function carriedKeysFrom(data: Partial<PayrollSettingsItem>): CarriedKeys {
  return {
    simpleHalfShiftCutoff: data.simpleHalfShiftCutoff || "13:30",
    prodFirstHalfStart: data.prodFirstHalfStart || "08:30",
    prodFirstHalfEnd: data.prodFirstHalfEnd || "12:30",
    prodSecondHalfStart: data.prodSecondHalfStart || "13:30",
    prodSecondHalfEnd: data.prodSecondHalfEnd || "17:30",
    prodExtraStart: data.prodExtraStart || "17:50",
    prodExtraEnd: data.prodExtraEnd || "20:00",
    defaultShiftGraceMinutes: data.defaultShiftGraceMinutes ?? 15,
    defaultShiftFirstHalfEnd: data.defaultShiftFirstHalfEnd || "13:30",
    defaultShiftLunchDurationMinutes: data.defaultShiftLunchDurationMinutes ?? 60,
    defaultShiftLunchGraceMinutes: data.defaultShiftLunchGraceMinutes ?? 10,
  };
}

/** A number box's text as a number; NaN when it is empty or not a number. */
export const num = (value: string): number => (value.trim() === "" ? NaN : Number(value));

export const arrivalOf = (d: StaffDraft): ArrivalSettings => ({
  lateWindowMinutes: num(d.lateWindow),
  permissionWindowMinutes: num(d.permissionWindow),
  extraMinutes: num(d.extraMinutes),
  quarterDeduction: num(d.quarterDeduction),
});

export type StaffErrors = Partial<Record<keyof StaffDraft, string>> & {
  /** The arrival timeline's own message (the first of its four numbers that is wrong). */
  arrival?: string;
};

const wholeMinutes = (value: string, label: string): string | undefined => {
  const n = num(value);
  return Number.isInteger(n) && n >= 0 && n <= MAX_WINDOW_MINUTES
    ? undefined
    : `${label} must be a whole number of minutes from 0 to ${MAX_WINDOW_MINUTES}.`;
};

/** Hours are stored with one decimal (9.5), so 9.25 would be silently rounded: it is refused instead. */
const hours = (value: string, label: string): string | undefined => {
  const n = num(value);
  return Number.isFinite(n) && n >= 0 && n <= 24 && Math.abs(n * 10 - Math.round(n * 10)) < 1e-9
    ? undefined
    : `${label} must be from 0 to 24 hours, with at most one decimal (for example 9 or 9.5).`;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-11-19" -> "19 Nov 2026". */
export function dayText(iso: string): string {
  if (!ISO_DAY.test(iso)) return iso;
  const [y, m, d] = iso.split("-").map(Number);
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1];
  return `${d} ${month} ${y}`;
}

/**
 * What is wrong with the next-morning cut-off: a morning clock time (after midnight, up to noon), and a start date that only
 * moves later (days already judged keep the old rule): a changed date is never before the saved date, nor before today (the
 * server refuses both).
 */
export function nextMorningErrors(
  d: Pick<StaffDraft, "nextMorningEnabled" | "nextMorningCutoff" | "nextMorningFrom">,
  savedFrom: string,
  today: string,
): Pick<StaffErrors, "nextMorningCutoff" | "nextMorningFrom"> {
  const errors: Pick<StaffErrors, "nextMorningCutoff" | "nextMorningFrom"> = {};
  if (d.nextMorningEnabled === null) return errors;
  const cutoff = minutesOf(d.nextMorningCutoff);
  if (cutoff === null || cutoff < 1 || cutoff > 12 * 60) {
    errors.nextMorningCutoff = "Next-morning cut-off must be a morning time from 00:01 to 12:00.";
  }
  const from = d.nextMorningFrom;
  if (from === savedFrom) return errors;
  if (from === "") {
    errors.nextMorningFrom = "Pick the date the next-morning cut-off applies from.";
  } else if (!ISO_DAY.test(from)) {
    errors.nextMorningFrom = "Pick a valid date.";
  } else if (savedFrom && from < savedFrom) {
    errors.nextMorningFrom = `The date can only be moved later than ${dayText(savedFrom)}: days before it keep the old rule.`;
  } else if (today && from < today) {
    errors.nextMorningFrom = "Pick today or a later date: days already judged are not changed.";
  }
  return errors;
}

/** The checks the server makes on save (and a few it does not, where a value would be stored wrongly). */
export function validateStaff(
  d: StaffDraft,
  access: StaffAccess,
  context: { savedNextMorningFrom?: string; today?: string } = {},
): StaffErrors {
  const errors: StaffErrors = {};
  if (access.companyWideEditable && access.halfDayReported && minutesOf(d.secondHalfStart) === null) {
    errors.secondHalfStart = "Enter Second Half Start as a valid clock time.";
  }
  if (access.companyWideEditable && access.arrivalReported) {
    const arrival = arrivalOf(d);
    const message = validateArrival(arrival);
    if (message) {
      errors.arrival = message;
      const single = (key: keyof ArrivalSettings) => validateArrival({ ...DEFAULT_ARRIVAL, [key]: arrival[key] });
      if (single("lateWindowMinutes")) errors.lateWindow = message;
      if (single("permissionWindowMinutes")) errors.permissionWindow = message;
      if (single("extraMinutes")) errors.extraMinutes = message;
      if (single("quarterDeduction")) errors.quarterDeduction = message;
    }
  }
  const night = wholeMinutes(d.nightLateWindow, "Night Late window");
  if (night) errors.nightLateWindow = night;
  const zone = wholeMinutes(d.lunchPermissionZone, "Afternoon permission zone width");
  if (zone) errors.lunchPermissionZone = zone;
  const grace = hours(d.forgottenExitHours, "Forgotten last-out grace");
  if (grace) errors.forgottenExitHours = grace;
  const buffer = hours(d.earlyArrivalProtectionHours, "Next-day early-arrival protection");
  if (buffer) errors.earlyArrivalProtectionHours = buffer;
  if (access.nextMorningReported) {
    Object.assign(errors, nextMorningErrors(d, context.savedNextMorningFrom ?? d.nextMorningFrom, context.today ?? ""));
  }
  if (access.companyWideEditable && access.penaltyReported) {
    const minutes = num(d.earlyOutPenaltyMinutes);
    if (!(Number.isInteger(minutes) && minutes >= 1 && minutes <= PENALTY_DEFAULTS.maxMinutes)) {
      errors.earlyOutPenaltyMinutes = `Penalty Early Out minutes must be a whole number from 1 to ${PENALTY_DEFAULTS.maxMinutes}.`;
    }
    const shift = num(d.earlyOutPenaltyDeduction);
    if (!(
      Number.isFinite(shift) &&
      shift >= 0.01 &&
      shift <= 1 &&
      Math.abs(shift * 100 - Math.round(shift * 100)) < 1e-9
    )) {
      errors.earlyOutPenaltyDeduction =
        "Penalty Early Out deduction must be from 0.01 to 1 shift, with at most two decimals (for example 0.25).";
    }
  }
  if (
    access.companyWideEditable &&
    d.earlyOutHalfDayBefore !== null &&
    d.earlyOutHalfDayBefore !== "" &&
    minutesOf(d.earlyOutHalfDayBefore) === null
  ) {
    errors.earlyOutHalfDayBefore = "Enter the Half Day leaving time as a valid clock time (for example 16:30).";
  }
  return errors;
}

/** The first problem to show beside the Save button, or null. */
export const firstError = (errors: StaffErrors): string | null =>
  errors.secondHalfStart ??
  errors.arrival ??
  errors.nightLateWindow ??
  errors.lunchPermissionZone ??
  errors.forgottenExitHours ??
  errors.earlyArrivalProtectionHours ??
  errors.nextMorningCutoff ??
  errors.nextMorningFrom ??
  errors.earlyOutPenaltyMinutes ??
  errors.earlyOutPenaltyDeduction ??
  errors.earlyOutHalfDayBefore ??
  null;

type FieldInfo = {
  label: string;
  /** How a value is shown in the "what changes" list of the confirm dialog. */
  show: (v: string | boolean | null) => string;
  number: boolean;
  /** True when the field changes what someone is paid (not only what is shown). */
  money: boolean;
};

const plain = (unit: string) => (v: string | boolean | null) => `${v} ${unit}`;
const onOff = (v: string | boolean | null) => (v === null ? "not reported" : v ? "On" : "Off");

export const STAFF_FIELDS: Record<keyof StaffDraft, FieldInfo> = {
  attendanceMode: {
    label: "Attendance calculation mode",
    show: (v) => (v === "simple" ? "Simple" : "Strict"),
    number: false,
    money: false,
  },
  morningLateInEnabled: { label: "Morning Late-In marks", show: onOff, number: false, money: true },
  eveningEarlyOutEnabled: { label: "Evening Early-Out marks", show: onOff, number: false, money: true },
  earlyOutPenaltyEnabled: { label: "Penalty Early Out", show: onOff, number: false, money: true },
  earlyOutPenaltyMinutes: { label: "Penalty Early Out after", show: plain("minutes early"), number: true, money: true },
  earlyOutPenaltyDeduction: { label: "Penalty Early Out deduction", show: plain("shift"), number: true, money: true },
  earlyOutPenaltyFrom: {
    label: "Penalty Early Out measured from",
    show: (v) => (v === "deadline" ? "the Early-Out deadline (end - grace)" : "the shift end"),
    number: false,
    money: true,
  },
  earlyOutPenaltyInLatePool: {
    label: "Penalty Early Out also a late-pool mark",
    show: (v) => (v ? "Yes" : "No"),
    number: false,
    money: true,
  },
  earlyOutHalfDayBefore: {
    label: "Half Day when leaving before",
    show: (v) => (v === null ? "not reported" : v ? String(v) : "Off"),
    number: false,
    money: true,
  },
  secondHalfStart: { label: "Second Half Start Time", show: (v) => String(v), number: false, money: true },
  lateWindow: { label: "Late window", show: plain("minutes"), number: true, money: true },
  permissionWindow: { label: "Permission window", show: plain("minutes"), number: true, money: true },
  extraMinutes: { label: "Extra minutes", show: plain("minutes"), number: true, money: true },
  quarterDeduction: { label: "Quarter-shift deduction", show: plain("shift"), number: true, money: true },
  nightLateWindow: { label: "Night Late window", show: plain("minutes"), number: true, money: false },
  lunchPermissionZone: { label: "Afternoon permission zone width", show: plain("minutes"), number: true, money: false },
  forgottenExitHours: { label: "Forgotten last-out grace", show: plain("hours"), number: true, money: true },
  earlyArrivalProtectionHours: {
    label: "Next-day early-arrival protection",
    show: plain("hours"),
    number: true,
    money: true,
  },
  nextMorningEnabled: { label: "Next-morning cut-off", show: onOff, number: false, money: true },
  nextMorningCutoff: { label: "Next-morning cut-off time", show: (v) => String(v), number: false, money: true },
  nextMorningFrom: {
    label: "Next-morning cut-off applies from",
    show: (v) => (v ? dayText(String(v)) : "not set"),
    number: false,
    money: true,
  },
};

const KEYS = Object.keys(STAFF_FIELDS) as (keyof StaffDraft)[];

const same = (key: keyof StaffDraft, a: StaffDraft, b: StaffDraft): boolean => {
  if (!STAFF_FIELDS[key].number) return a[key] === b[key];
  const x = num(a[key] as string);
  const y = num(b[key] as string);
  return Number.isNaN(x) || Number.isNaN(y) ? a[key] === b[key] : x === y;
};

export const sameStaff = (a: StaffDraft, b: StaffDraft): boolean => KEYS.every((k) => same(k, a, b));

export type Change = { key: string; label: string; from: string; to: string; money: boolean };

/** Every field whose value differs from what is saved, in the order the tab shows them. */
export function staffChanges(draft: StaffDraft, saved: StaffDraft): Change[] {
  return KEYS.filter((k) => !same(k, draft, saved)).map((k) => ({
    key: k,
    label: STAFF_FIELDS[k].label,
    from: STAFF_FIELDS[k].show(saved[k]),
    to: STAFF_FIELDS[k].show(draft[k]),
    money: STAFF_FIELDS[k].money,
  }));
}

/**
 * The body of the Save Attendance Settings PUT: the same keys the tab has always sent. Company-wide rules only when this
 * login may change them and the server reported them; a switch only when it was changed (a guessed default is never
 * written); the settings nothing reads any more exactly as they were loaded.
 */
export function staffPayload(
  draft: StaffDraft,
  saved: StaffDraft,
  carried: CarriedKeys,
  access: StaffAccess,
): Partial<PayrollSettingsItem> {
  const arrival = arrivalOf(draft);
  const companyWide: Partial<PayrollSettingsItem> = {};
  if (access.companyWideEditable) {
    if (
      access.morningReported &&
      draft.morningLateInEnabled !== null &&
      draft.morningLateInEnabled !== saved.morningLateInEnabled
    ) {
      companyWide.morningLateInEnabled = draft.morningLateInEnabled;
    }
    if (
      access.eveningReported &&
      draft.eveningEarlyOutEnabled !== null &&
      draft.eveningEarlyOutEnabled !== saved.eveningEarlyOutEnabled
    ) {
      companyWide.eveningEarlyOutEnabled = draft.eveningEarlyOutEnabled;
    }
    if (access.penaltyReported && draft.earlyOutPenaltyEnabled !== null) {
      companyWide.earlyOutPenaltyEnabled = draft.earlyOutPenaltyEnabled;
      companyWide.earlyOutPenaltyMinutes = num(draft.earlyOutPenaltyMinutes);
      companyWide.earlyOutPenaltyDeduction = num(draft.earlyOutPenaltyDeduction);
      companyWide.earlyOutPenaltyFrom = draft.earlyOutPenaltyFrom;
      companyWide.earlyOutPenaltyInLatePool = draft.earlyOutPenaltyInLatePool;
    }
    if (draft.earlyOutHalfDayBefore !== null) companyWide.earlyOutHalfDayBefore = draft.earlyOutHalfDayBefore;
    if (access.halfDayReported) companyWide.halfDaySecondHalfStartTime = draft.secondHalfStart;
    if (access.arrivalReported) {
      companyWide.arrivalLateWindowMinutes = arrival.lateWindowMinutes;
      companyWide.arrivalPermissionWindowMinutes = arrival.permissionWindowMinutes;
      companyWide.arrivalExtraMinutes = arrival.extraMinutes;
      companyWide.arrivalQuarterDeduction = arrival.quarterDeduction;
    }
    // the next-morning cut-off (a company-wide rule: a branch login's save would be refused) only when the server
    // reports it; its start date only when it was moved
    if (access.nextMorningReported && draft.nextMorningEnabled !== null) {
      companyWide.staffNextMorningEnabled = draft.nextMorningEnabled;
      companyWide.staffNextMorningCutoff = draft.nextMorningCutoff;
      if (draft.nextMorningFrom !== saved.nextMorningFrom && draft.nextMorningFrom) {
        companyWide.staffNextMorningFrom = draft.nextMorningFrom;
      }
    }
  }
  return {
    attendanceMode: draft.attendanceMode,
    simpleHalfShiftCutoff: carried.simpleHalfShiftCutoff,
    ...companyWide,
    afternoonLateWindowMinutes: num(draft.nightLateWindow),
    afternoonPermissionWindowMinutes: num(draft.lunchPermissionZone),
    lastPunchPostShiftGraceHours: num(draft.forgottenExitHours),
    firstPunchPreShiftBufferHours: num(draft.earlyArrivalProtectionHours),
    prodFirstHalfStart: carried.prodFirstHalfStart,
    prodFirstHalfEnd: carried.prodFirstHalfEnd,
    prodSecondHalfStart: carried.prodSecondHalfStart,
    prodSecondHalfEnd: carried.prodSecondHalfEnd,
    prodExtraStart: carried.prodExtraStart,
    prodExtraEnd: carried.prodExtraEnd,
    defaultShiftGraceMinutes: carried.defaultShiftGraceMinutes,
    defaultShiftFirstHalfEnd: carried.defaultShiftFirstHalfEnd,
    defaultShiftLunchDurationMinutes: carried.defaultShiftLunchDurationMinutes,
    defaultShiftLunchGraceMinutes: carried.defaultShiftLunchGraceMinutes,
  };
}
