// Settings -> Compensation -> Claim window & expiry (owner brief 2026-12-01), as pure functions: the form's values, what is
// wrong with them, the request a save sends, the lines of the confirm dialog, and the live example worked out from the
// values on screen.
//
// The rule (backend comp_window.py; claim deadline: owner brief 2026-12-02): compensation earned on day E of month M can be
// REQUESTED until its claim deadline, then it expires: with the month rule day N of M+1 (`claimUntilDay`, 8 by default; 0 =
// the end of M), with the days rule E + `validityDays`. It can only be USED on a day of M, unless the month-end
// carry-forward (off by default) lets an earning on the 29th-31st run into the first days of M+1. A request sent in time
// stays valid until it is decided.
import type {
  CompensationExpiryInput,
  CompensationExpirySettings,
  CompensationExpiryTypes,
} from "@/lib/api-client/custom-hooks";
import { parseNumber, type NumberRule } from "../payroll/form";
import { formatDay } from "../payroll/preview";

// (kept here rather than imported from ./form, which imports this file)
const isIsoDate = (text: string): boolean => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/** "2026-11-30" -> "30 Nov 2026". */
const prettyDate = (text: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return m ? formatDay({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }) : text;
};

export type ExpiryValidity = "month" | "days";

export type ExpiryDraft = {
  enabled: boolean;
  validity: ExpiryValidity;
  /** Boxes hold text, so a cleared box is a problem to fix, not a silent 0. */
  validityDays: string;
  /** The claim deadline: day N of the next month, 0 = the end of the earned month (2026-12-02). */
  claimUntilDay: string;
  carryForwardEnabled: boolean;
  carryFromDay: string;
  carryUntilDay: string;
  useDayInWindow: boolean;
  pendingStaysValid: boolean;
  types: CompensationExpiryTypes;
  /** YYYY-MM-DD; blank = everything, whenever it was earned. */
  appliesFrom: string;
};

export const VALIDITY_DAYS: NumberRule = { min: 1, max: 366, decimals: 0 };
export const CLAIM_UNTIL_DAY: NumberRule = { min: 0, max: 28, decimals: 0 };
/** The claim deadline when nobody has set it: the 8th of the next month (owner brief 2026-12-02). */
export const CLAIM_UNTIL_DEFAULT = 8;
export const CARRY_FROM_DAY: NumberRule = { min: 1, max: 31, decimals: 0 };
export const CARRY_UNTIL_DAY: NumberRule = { min: 1, max: 28, decimals: 0 };

/** The four kinds of compensation the rule can apply to, in the order the tab lists them. */
export const EXPIRY_TYPES: { key: keyof CompensationExpiryTypes; label: string; hint: string }[] = [
  { key: "otAllowance", label: "OT allowance (Type 1)", hint: "the late-in minutes earned by extra work" },
  { key: "otShift", label: "OT shift (Type 2)", hint: "the shift value of a long overtime day" },
  { key: "holidayWork", label: "Sunday / holiday work", hint: "a Sunday or company holiday worked" },
  { key: "balance", label: "Compensation balance", hint: "every credit in the balance, each by its own earned day" },
];

/** What the rule is when nobody has set it: the owner's rule of 2026-12-01, with the claim deadline of 2026-12-02 (claim
 *  until the 8th of the next month, carry-forward off). */
export const EXPIRY_DEFAULTS: CompensationExpirySettings = {
  enabled: true,
  validity: "month",
  validityDays: 30,
  claimUntilDay: CLAIM_UNTIL_DEFAULT,
  carryForwardEnabled: false,
  carryFromDay: 29,
  carryUntilDay: 2,
  useDayInWindow: true,
  pendingStaysValid: true,
  types: { otAllowance: true, otShift: true, holidayWork: true, balance: true },
  appliesFrom: null,
};

/** The server's note when it sends none. */
export const EXPIRY_NOTE_DEFAULT =
  "Changes apply from now on. Compensation that has already expired is not restored, and nothing already used or approved changes.";

const int = (n: unknown, fallback: number): number =>
  typeof n === "number" && Number.isFinite(n) ? Math.round(n) : fallback;

/** The saved block as form values; null when the server does not report it (an older backend). */
export function expiryDraftFrom(e: Partial<CompensationExpirySettings> | null | undefined): ExpiryDraft | null {
  if (!e || typeof e !== "object") return null;
  const d = EXPIRY_DEFAULTS;
  const t = e.types ?? d.types;
  return {
    enabled: e.enabled !== false,
    validity: e.validity === "days" ? "days" : "month",
    validityDays: String(int(e.validityDays, d.validityDays)),
    claimUntilDay: String(int(e.claimUntilDay, CLAIM_UNTIL_DEFAULT)),
    carryForwardEnabled: typeof e.carryForwardEnabled === "boolean" ? e.carryForwardEnabled : d.carryForwardEnabled,
    carryFromDay: String(int(e.carryFromDay, d.carryFromDay)),
    carryUntilDay: String(int(e.carryUntilDay, d.carryUntilDay)),
    useDayInWindow: e.useDayInWindow !== false,
    pendingStaysValid: e.pendingStaysValid !== false,
    types: {
      otAllowance: t.otAllowance !== false,
      otShift: t.otShift !== false,
      holidayWork: t.holidayWork !== false,
      balance: t.balance !== false,
    },
    appliesFrom: e.appliesFrom ?? "",
  };
}

const numText = (text: string): string => {
  const n = Number(text.trim());
  return text.trim() !== "" && Number.isFinite(n) ? String(n) : text.trim();
};

/** The same rule ("29" and "29.0" are the same day). */
export function sameExpiry(a: ExpiryDraft | null, b: ExpiryDraft | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.enabled === b.enabled &&
    a.validity === b.validity &&
    numText(a.validityDays) === numText(b.validityDays) &&
    numText(a.claimUntilDay) === numText(b.claimUntilDay) &&
    a.carryForwardEnabled === b.carryForwardEnabled &&
    numText(a.carryFromDay) === numText(b.carryFromDay) &&
    numText(a.carryUntilDay) === numText(b.carryUntilDay) &&
    a.useDayInWindow === b.useDayInWindow &&
    a.pendingStaysValid === b.pendingStaysValid &&
    EXPIRY_TYPES.every(({ key }) => a.types[key] === b.types[key]) &&
    a.appliesFrom === b.appliesFrom
  );
}

// ── which controls act ──

/** Which controls are in use: everything under the master switch; the claim deadline and the carry-forward only with the
 *  month rule. */
export function expiryActive(d: Pick<ExpiryDraft, "enabled" | "validity" | "carryForwardEnabled">) {
  const carry = d.enabled && d.validity === "month";
  return {
    validity: d.enabled,
    days: d.enabled && d.validity === "days",
    claimUntil: carry,
    carry,
    carryDays: carry && d.carryForwardEnabled,
  };
}

// ── what is wrong ──

export type ExpiryErrors = Partial<
  Record<"validityDays" | "claimUntilDay" | "carryFromDay" | "carryUntilDay" | "types" | "appliesFrom", string>
>;

/**
 * What the server would refuse, in plain words. Only a box that is in use is checked: a greyed-out box keeps whatever it
 * holds (a valid value in it is still sent, so switching back finds it).
 */
export function validateExpiry(d: ExpiryDraft): ExpiryErrors {
  const errors: ExpiryErrors = {};
  const active = expiryActive(d);
  if (active.days) {
    const e = parseNumber(d.validityDays, VALIDITY_DAYS).error;
    if (e) errors.validityDays = e;
  }
  if (active.claimUntil) {
    const e = parseNumber(d.claimUntilDay, CLAIM_UNTIL_DAY).error;
    if (e) errors.claimUntilDay = e;
  }
  if (active.carryDays) {
    const from = parseNumber(d.carryFromDay, CARRY_FROM_DAY);
    if (from.error) errors.carryFromDay = from.error;
    // the server refuses it too: from the 1st every day of the month would carry forward
    else if ((from.value ?? 0) < 2) {
      errors.carryFromDay =
        "Carrying forward from the 1st would carry the whole month: choose a day from the 2nd on, or switch the carry-forward off.";
    }
    const until = parseNumber(d.carryUntilDay, CARRY_UNTIL_DAY).error;
    if (until) errors.carryUntilDay = until;
  }
  if (d.enabled && !EXPIRY_TYPES.some(({ key }) => d.types[key])) {
    errors.types = "Tick at least one kind of compensation, or switch automatic expiry off.";
  }
  if (d.appliesFrom !== "" && !isIsoDate(d.appliesFrom)) errors.appliesFrom = "Pick a valid date, or leave it empty.";
  return errors;
}

const LABELS: Record<keyof ExpiryErrors, string> = {
  validityDays: "Claim validity days",
  claimUntilDay: "Claim deadline",
  carryFromDay: "Month-end from day",
  carryUntilDay: "Usable until day",
  types: "Applies to",
  appliesFrom: "Applies from",
};

/** The first problem as a sentence for the Save bar, or null. */
export function firstExpiryProblem(errors: ExpiryErrors): string | null {
  const key = (Object.keys(LABELS) as (keyof ExpiryErrors)[]).find((k) => errors[k]);
  return key ? `Claim window & expiry, ${LABELS[key]}: ${errors[key]}` : null;
}

// ── what is sent ──

/** The `expiry` block of a save. A number box that cannot be read (only possible while it is greyed out) is left out, so
 *  the server keeps its saved value. */
export function expiryInput(d: ExpiryDraft): CompensationExpiryInput {
  const n = (text: string, rule: NumberRule) => parseNumber(text, rule).value;
  const days = n(d.validityDays, VALIDITY_DAYS);
  const claimUntil = n(d.claimUntilDay, CLAIM_UNTIL_DAY);
  const from = n(d.carryFromDay, CARRY_FROM_DAY);
  const until = n(d.carryUntilDay, CARRY_UNTIL_DAY);
  return {
    enabled: d.enabled,
    validity: d.validity,
    ...(days === null ? {} : { validityDays: days }),
    ...(claimUntil === null ? {} : { claimUntilDay: claimUntil }),
    carryForwardEnabled: d.carryForwardEnabled,
    ...(from === null ? {} : { carryFromDay: from }),
    ...(until === null ? {} : { carryUntilDay: until }),
    useDayInWindow: d.useDayInWindow,
    pendingStaysValid: d.pendingStaysValid,
    types: { ...d.types },
    appliesFrom: d.appliesFrom === "" ? null : d.appliesFrom,
  };
}

// ── the confirm dialog ──

export type ExpiryChange = { key: string; label: string; from: string; to: string; money: boolean };

const onOff = (v: boolean) => (v ? "On" : "Off");

/** "Within the month it was earned" / "30 days after it was earned". */
export function validityText(d: Pick<ExpiryDraft, "validity" | "validityDays">): string {
  if (d.validity === "month") return "Within the month it was earned";
  const n = Number(d.validityDays);
  return `${d.validityDays.trim() || "?"} ${n === 1 ? "day" : "days"} after it was earned`;
}

/** "Day 8 of the next month" / "End of the earned month". */
export function claimDeadlineText(d: Pick<ExpiryDraft, "claimUntilDay">): string {
  const n = numText(d.claimUntilDay);
  if (n === "0") return "End of the earned month";
  return `Day ${n || "?"} of the next month`;
}

/** "OT allowance (Type 1), Sunday / holiday work" / "Nothing". */
export function typesText(types: CompensationExpiryTypes): string {
  const on = EXPIRY_TYPES.filter(({ key }) => types[key]).map((t) => t.label);
  if (on.length === EXPIRY_TYPES.length) return "All four kinds";
  return on.length > 0 ? on.join(", ") : "Nothing";
}

const FIELDS: { key: string; label: string; show: (d: ExpiryDraft) => string }[] = [
  { key: "enabled", label: "Automatic expiry", show: (d) => onOff(d.enabled) },
  { key: "validity", label: "Claim validity period", show: validityText },
  { key: "claimUntilDay", label: "Claim deadline", show: claimDeadlineText },
  { key: "carryForwardEnabled", label: "Month-end carry-forward", show: (d) => onOff(d.carryForwardEnabled) },
  { key: "carryFromDay", label: "Month-end = earned on or after day", show: (d) => numText(d.carryFromDay) },
  { key: "carryUntilDay", label: "Usable until day (next month)", show: (d) => numText(d.carryUntilDay) },
  { key: "useDayInWindow", label: "Used day inside the window", show: (d) => onOff(d.useDayInWindow) },
  { key: "pendingStaysValid", label: "Requests sent in time stay valid", show: (d) => onOff(d.pendingStaysValid) },
  { key: "types", label: "Applies to", show: (d) => typesText(d.types) },
  {
    key: "appliesFrom",
    label: "Applies to compensation earned from",
    show: (d) => (d.appliesFrom ? prettyDate(d.appliesFrom) : "Everything"),
  },
];

/** Every value that differs from what is saved, in the order the tab shows them (the confirm dialog's lines). */
export function expiryChanges(saved: ExpiryDraft | null, draft: ExpiryDraft | null): ExpiryChange[] {
  if (!saved || !draft) return [];
  return FIELDS.filter((f) => f.show(saved) !== f.show(draft)).map((f) => ({
    key: `expiry-${f.key}`,
    label: f.label,
    from: f.show(saved),
    to: f.show(draft),
    money: false,
  }));
}

// ── the window and the live example ──

type Ymd = { y: number; m: number; d: number };

const parse = (iso: string): Ymd | null => {
  if (!isIsoDate(iso)) return null;
  const [y, m, d] = iso.split("-").map(Number);
  return { y, m, d };
};
const iso = ({ y, m, d }: Ymd): string => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const lastDay = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
const addDays = (day: Ymd, n: number): Ymd => {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The rule as numbers (the typed value when it can be read, else the default). */
export type ExpiryRule = {
  validity: ExpiryValidity;
  validityDays: number;
  claimUntilDay: number;
  carryForwardEnabled: boolean;
  carryFromDay: number;
  carryUntilDay: number;
};

export function ruleOf(d: ExpiryDraft): ExpiryRule {
  const n = (text: string, rule: NumberRule, fallback: number) => parseNumber(text, rule).value ?? fallback;
  return {
    validity: d.validity,
    validityDays: n(d.validityDays, VALIDITY_DAYS, EXPIRY_DEFAULTS.validityDays),
    claimUntilDay: n(d.claimUntilDay, CLAIM_UNTIL_DAY, CLAIM_UNTIL_DEFAULT),
    carryForwardEnabled: d.carryForwardEnabled,
    carryFromDay: n(d.carryFromDay, CARRY_FROM_DAY, EXPIRY_DEFAULTS.carryFromDay),
    carryUntilDay: n(d.carryUntilDay, CARRY_UNTIL_DAY, EXPIRY_DEFAULTS.carryUntilDay),
  };
}

export type ClaimWindow = {
  /** The first day it may be used on: the 1st of the earned month. */
  useFrom: string;
  /** The last day it may be used on: the end of the earned month, or the carry-forward's day of the next month. */
  useUntil: string;
  /** The last day it may be requested (the claim deadline): after it, it expires. */
  claimBy: string;
  /** True when a month-end earning runs into the next month. */
  carried: boolean;
};

const nextMonth = (e: Ymd) => (e.m === 12 ? { y: e.y + 1, m: 1 } : { y: e.y, m: e.m + 1 });

/**
 * The window of something earned on `earned` (YYYY-MM-DD) under `rule`; null for a date that cannot be read. With the
 * month rule the claim deadline is day N of the next month (0 = the end of the earned month), never before the last day it
 * may be used on (a carried month-end earning can always be claimed for its days). With the days rule it is E + N days, and
 * it is used on a day of the earned month.
 */
export function claimWindow(earned: string, rule: ExpiryRule): ClaimWindow | null {
  const e = parse(earned);
  if (!e) return null;
  const first = iso({ ...e, d: 1 });
  const monthEnd = iso({ ...e, d: lastDay(e.y, e.m) });
  if (rule.validity === "days") {
    return {
      useFrom: first,
      useUntil: monthEnd,
      claimBy: iso(addDays(e, Math.max(1, rule.validityDays))),
      carried: false,
    };
  }
  const next = nextMonth(e);
  const carried = rule.carryForwardEnabled && e.d >= rule.carryFromDay;
  const useUntil = carried ? iso({ ...next, d: Math.min(rule.carryUntilDay, lastDay(next.y, next.m)) }) : monthEnd;
  const deadline =
    rule.claimUntilDay <= 0 ? monthEnd : iso({ ...next, d: Math.min(rule.claimUntilDay, lastDay(next.y, next.m)) });
  return { useFrom: first, useUntil, claimBy: deadline > useUntil ? deadline : useUntil, carried };
}

export type ExpiryExample = {
  key: string;
  earned: string;
  /** "Earned 12 Nov 2026". */
  label: string;
  /** "claim by 8 Dec 2026, use on a November day" / "never expires". */
  result: string;
  /** A line under it, or null. */
  note: string | null;
  tone: "neutral" | "good" | "warn" | "info";
};

/** The made-up days the example uses: mid-month, the last day of a 30-day month, and a February without a 29th. */
export const EXAMPLE_DAYS = ["2026-11-12", "2026-11-30", "2027-02-28"] as const;

/**
 * The live example, worked out in the browser from the values on screen: until when something earned on each example day
 * can be claimed, and on which days it can be used. Off: it never expires. A day before "applies from" is not affected.
 */
export function expiryExamples(d: ExpiryDraft): ExpiryExample[] {
  const rule = ruleOf(d);
  return EXAMPLE_DAYS.map((earned) => {
    const label = `Earned ${prettyDate(earned)}`;
    if (!d.enabled) {
      return { key: earned, earned, label, result: "never expires", note: null, tone: "neutral" as const };
    }
    if (d.appliesFrom && isIsoDate(d.appliesFrom) && earned < d.appliesFrom) {
      return {
        key: earned,
        earned,
        label,
        result: "never expires",
        note: `Earned before ${prettyDate(d.appliesFrom)}, so the rule does not apply to it.`,
        tone: "neutral" as const,
      };
    }
    const w = claimWindow(earned, rule)!;
    const month = MONTHS[Number(earned.slice(5, 7)) - 1];
    let use = "";
    if (d.useDayInWindow) {
      use = w.carried
        ? `, use from ${prettyDate(w.useFrom)} to ${prettyDate(w.useUntil)}`
        : `, use on ${/^[AEIOU]/.test(month) ? "an" : "a"} ${month} day`;
    }
    let note: string | null = null;
    if (w.carried) {
      note = `A month-end day: it can also be used until day ${rule.carryUntilDay} of the next month.`;
    } else if (
      rule.validity === "month" &&
      earned === "2027-02-28" &&
      rule.carryForwardEnabled &&
      rule.carryFromDay > 28
    ) {
      note = `February 2027 has no day ${rule.carryFromDay}, so the 28th is not a month-end day: no carry-forward.`;
    }
    if (rule.validity === "month" && rule.claimUntilDay <= 0 && !w.carried) {
      note = note ?? "Claim deadline 0: it must be claimed by the end of the month it was earned in.";
    }
    return {
      key: earned,
      earned,
      label,
      result: `claim by ${prettyDate(w.claimBy)}${use}`,
      note,
      tone: w.carried ? ("info" as const) : ("good" as const),
    };
  });
}
