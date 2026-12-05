// Production salary structure (owner 2026-12-05): a production worker's Overall Shift Salary in two parts, like the staff
// Basic / HRA split.
//
//   Overall Shift Salary = Per-Day Shift Salary + Others        e.g. 350 + 100 = 450
//
// Production pay is unchanged: earned shifts × the Overall Shift Salary (0.25 shift = 112.50, 2 shifts = 900). "Others" is
// not a separate allowance, only part of the overall rate. The one figure the parts change is PF / ESI, worked out on the
// Per-Day Shift Salary part only (the server does that).
//
// Rules: the Per-Day Shift Salary is more than 0, Others is 0 or more (blank = 0), at most two decimals each, and the two
// add up to the Overall Shift Salary exactly (whole paise). A worker with nothing recorded has the whole rate as the
// Per-Day Shift Salary and 0 Others. The server applies the same rules (backend/api/salary_revision/production_split.py).

import { fromPaise, rupees, toPaise } from "./salary-split";

export const SHIFT_SALARY_LABEL = "Per-Day Shift Salary";
export const OTHERS_LABEL = "Others";
export const OVERALL_LABEL = "Overall Shift Salary";

/** One line for the forms: what the overall rate does and what the parts change. */
export const PRODUCTION_PAY_HINT = "Pay = earned shifts × Overall Shift Salary · PF/ESI on Per-Day Shift Salary";

export type ProductionSplitKey = "shiftSalary" | "others";

/** The two parts as a form holds them (text, so a half-typed amount is never rewritten under the cursor). */
export type ProductionSplitValues = { shiftSalary: string; others: string };

/** The split as the API sends it (employee JSON, profile, factory rows). `overall` / `recorded` only on an employee. */
export type ProductionSplitJson = {
  shiftSalary: number;
  others: number;
  overall?: number;
  /** false = nothing entered yet: the whole rate is counted as the Per-Day Shift Salary. */
  recorded?: boolean;
};

/** The two parts as exact decimal text, the way a request body carries them. */
export type ProductionSplitBody = { shiftSalary: string; others: string };

export const EMPTY_PRODUCTION_SPLIT: ProductionSplitValues = { shiftSalary: "", others: "0" };

const blank = (v: string | null | undefined) => v == null || String(v).trim() === "";

/** The automatic split of a rate: all of it Per-Day Shift Salary, 0 Others. Null when the rate is not a positive amount. */
export function defaultProductionSplit(rate: string | number | null | undefined): ProductionSplitValues | null {
  const paise = toPaise(rate);
  if (paise === null || paise <= 0) return null;
  return { shiftSalary: fromPaise(paise), others: "0.00" };
}

/** Others in paise: blank counts as 0; null when it is not a plain amount. */
const othersPaise = (values: Partial<ProductionSplitValues>): number | null =>
  blank(values.others) ? 0 : toPaise(values.others);

/** What the two parts add up to, in paise; null while either is not a plain amount (or the shift salary is blank). */
export function overallPaise(values: Partial<ProductionSplitValues>): number | null {
  if (blank(values.shiftSalary)) return null;
  const shift = toPaise(values.shiftSalary);
  const others = othersPaise(values);
  return shift === null || others === null ? null : shift + others;
}

/** The Overall Shift Salary the parts make, as text ("450.00"); "" while it cannot be worked out. */
export function overallOf(values: Partial<ProductionSplitValues>): string {
  const total = overallPaise(values);
  return total === null ? "" : fromPaise(total);
}

export type ProductionSplitCheck = {
  ok: boolean;
  /** The first problem in plain words (the server's wording), or null. */
  message: string | null;
  fieldErrors: Partial<Record<ProductionSplitKey, string>>;
  shiftPaise: number | null;
  othersPaise: number | null;
  /** What the two add up to now (null while either box is not a plain amount). */
  overallPaise: number | null;
  /** The Overall Shift Salary the parts must make, when one is given. */
  ratePaise: number | null;
  /** Paise still to place (positive) or over (negative) against the given rate; 0 without one. */
  difference: number;
};

const amountError = (raw: string) =>
  /^-/.test(raw.trim()) ? "Cannot be negative" : "Use a number with at most 2 decimals";

/**
 * Is `values` a valid split? Per-Day Shift Salary more than 0, Others 0 or more (blank = 0), at most two decimals; when a
 * `rate` is given (an Overall Shift Salary fixed elsewhere) the two must add up to it exactly. Live figures for the form,
 * and the message that blocks saving.
 */
export function checkProductionSplit(
  values: Partial<ProductionSplitValues>,
  rate?: string | number | null,
): ProductionSplitCheck {
  const fieldErrors: Partial<Record<ProductionSplitKey, string>> = {};
  const shiftRaw = String(values.shiftSalary ?? "");
  let shift: number | null = null;
  if (blank(shiftRaw)) fieldErrors.shiftSalary = "Enter an amount";
  else {
    shift = toPaise(shiftRaw);
    if (shift === null) fieldErrors.shiftSalary = amountError(shiftRaw);
    else if (shift <= 0) fieldErrors.shiftSalary = "Must be more than 0";
  }
  const others = othersPaise(values);
  if (others === null) fieldErrors.others = amountError(String(values.others ?? ""));

  const overall = shift !== null && others !== null ? shift + others : null;
  const hasRate = rate !== undefined && rate !== null && String(rate).trim() !== "";
  const ratePaise = hasRate ? toPaise(rate) : null;

  let message: string | null = null;
  if (fieldErrors.shiftSalary) {
    message = blank(shiftRaw)
      ? `Enter the ${SHIFT_SALARY_LABEL}.`
      : `${SHIFT_SALARY_LABEL}: ${fieldErrors.shiftSalary}.`;
  } else if (fieldErrors.others) {
    message = `${OTHERS_LABEL}: ${fieldErrors.others}.`;
  } else if (hasRate && (ratePaise === null || ratePaise <= 0)) {
    message = `Enter the ${OVERALL_LABEL} (more than 0, up to two decimal places).`;
  } else if (ratePaise !== null && overall !== ratePaise) {
    message = `${SHIFT_SALARY_LABEL} + ${OTHERS_LABEL} make ${rupees(overall ?? 0)} but the ${OVERALL_LABEL} is ${rupees(ratePaise)}; the two must add up to it exactly.`;
  }
  const difference = ratePaise !== null && ratePaise > 0 && overall !== null ? ratePaise - overall : 0;
  return {
    ok: message === null,
    message,
    fieldErrors,
    shiftPaise: shift,
    othersPaise: others,
    overallPaise: overall,
    ratePaise,
    difference,
  };
}

const LEGACY_OTHERS = [
  "da",
  "retainingAllowance",
  "otherAllowance",
  "petrolAllowance",
  "hra",
  "specialAllowance",
  "ca",
  // older key names the server still reads (salary_split.LEGACY_JSON_KEYS)
  "retentionAllowance",
  "rha",
] as const;

const paiseOf = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};

/**
 * A split from the API as form text: `{shiftSalary, others}`, or the older eight-part shape (`{basic, da, ...}`: Basic is
 * the Per-Day Shift Salary, the other seven added up are Others). Null when there is none (or it is unreadable).
 */
export function productionSplitFrom(json: unknown): ProductionSplitValues | null {
  if (!json || typeof json !== "object") return null;
  const o = json as Record<string, unknown>;
  if ("shiftSalary" in o) {
    const shift = paiseOf(o.shiftSalary);
    if (shift === null) return null;
    return { shiftSalary: fromPaise(shift), others: fromPaise(paiseOf(o.others) ?? 0) };
  }
  if ("basic" in o) {
    const shift = paiseOf(o.basic);
    if (shift === null) return null;
    const others = LEGACY_OTHERS.reduce((n, k) => n + (paiseOf(o[k]) ?? 0), 0);
    return { shiftSalary: fromPaise(shift), others: fromPaise(others) };
  }
  return null;
}

/** The split shown for a worker: the one from the API, else (with a rate) the whole rate as the shift salary. */
export function productionSplitOrDefault(
  json: unknown,
  rate: string | number | null | undefined,
): ProductionSplitValues | null {
  return productionSplitFrom(json) ?? defaultProductionSplit(rate);
}

/** What goes into a request: the two parts as exact decimal text (blank Others = 0). */
export function toProductionSplitBody(values: ProductionSplitValues): ProductionSplitBody {
  const exact = (v: string, fallback: string) => {
    if (blank(v)) return fallback;
    const paise = toPaise(v);
    return paise === null ? v.trim() : fromPaise(paise);
  };
  return { shiftSalary: exact(values.shiftSalary, ""), others: exact(values.others, "0.00") };
}

/** Do two splits hold the same amounts (to the paisa; blank Others = 0)? */
export function sameProductionSplit(
  a: Partial<ProductionSplitValues> | null | undefined,
  b: Partial<ProductionSplitValues> | null | undefined,
): boolean {
  if (!a || !b) return false;
  const shiftA = blank(a.shiftSalary) ? null : toPaise(a.shiftSalary);
  const shiftB = blank(b.shiftSalary) ? null : toPaise(b.shiftSalary);
  return shiftA !== null && shiftA === shiftB && othersPaise(a) === othersPaise(b);
}

/** An amount the short way: "350", "1,250", "112.50". */
export function shortAmount(value: number | string | null | undefined): string {
  const n = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return "—";
  return Number.isInteger(n)
    ? n.toLocaleString("en-IN")
    : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** "350 + 100" (Per-Day Shift Salary + Others) for a list beside the Overall Shift Salary; null when there is nothing to
 *  split (no split, or Others is 0: the whole rate is the Per-Day Shift Salary). */
export function productionSplitText(json: unknown, rate?: string | number | null): string | null {
  const values = productionSplitOrDefault(json, rate ?? null);
  if (!values || !(toPaise(values.others) ?? 0)) return null;
  return `${shortAmount(values.shiftSalary)} + ${shortAmount(values.others)}`;
}
