import { inr2 } from "@/components/payroll/kit/format";
import type { BonusBase, BonusRounding, BonusRules } from "@/pages/hr/bonus/api";
import { BASE_LABEL, MONTHS, ROUNDING_LABEL } from "@/pages/hr/bonus/logic";
import type { BonusCategory } from "@/pages/hr/bonus/routes";
import { boxText, parseNumber, RANGES, type NumberRule } from "../payroll/form";

/**
 * Settings -> Bonus, one category's form: what the boxes start from (the saved values), the checks the server makes
 * (api/bonus/rules.py, so a value is refused before it is sent), what a Save sends (only the changed keys) and the
 * "label: from -> to" lines the confirmation lists.
 */

export type BonusForm = {
  percent: string;
  minPercent: string;
  maxPercent: string;
  wageCeiling: string;
  eligibilityCeiling: string;
  minDaysWorked: string;
  enforceMinDays: boolean;
  fyStartMonth: string;
  base: BonusBase;
  includeLeavers: boolean;
  rounding: BonusRounding;
};

export const DAYS_RULE: NumberRule = { min: 0, max: 366, decimals: 0 };

const NUMBER_RULES: Partial<Record<keyof BonusForm, NumberRule>> = {
  percent: RANGES.percent,
  minPercent: RANGES.percent,
  maxPercent: RANGES.percent,
  wageCeiling: RANGES.amount,
  eligibilityCeiling: RANGES.amount,
  minDaysWorked: DAYS_RULE,
};

export function formOf(s: BonusRules): BonusForm {
  return {
    percent: boxText(s.percent),
    minPercent: boxText(s.minPercent),
    maxPercent: boxText(s.maxPercent),
    wageCeiling: boxText(s.wageCeiling),
    eligibilityCeiling: boxText(s.eligibilityCeiling),
    minDaysWorked: boxText(s.minDaysWorked),
    enforceMinDays: s.enforceMinDays,
    fyStartMonth: String(s.fyStartMonth),
    base: s.base,
    includeLeavers: s.includeLeavers,
    rounding: s.rounding,
  };
}

const num = (text: string) => Number(text.trim());

/** The problem with each box (a box whose value is the saved one is never refused). */
export function errorsOf(form: BonusForm, saved: BonusForm): Partial<Record<keyof BonusForm, string>> {
  const errors: Partial<Record<keyof BonusForm, string>> = {};
  for (const [key, rule] of Object.entries(NUMBER_RULES) as [keyof BonusForm, NumberRule][]) {
    const text = String(form[key]);
    if (text.trim() === String(saved[key]).trim()) continue;
    const problem = parseNumber(text, rule).error;
    if (problem) errors[key] = problem;
  }
  const low = parseNumber(form.minPercent, RANGES.percent).value;
  const high = parseNumber(form.maxPercent, RANGES.percent).value;
  const rate = parseNumber(form.percent, RANGES.percent).value;
  if (low !== null && high !== null && low > high) {
    errors.maxPercent ??= "The highest rate cannot be below the lowest.";
  }
  const bandTouched = ["percent", "minPercent", "maxPercent"].some(
    (k) => String(form[k as keyof BonusForm]).trim() !== String(saved[k as keyof BonusForm]).trim(),
  );
  if (bandTouched && low !== null && high !== null && rate !== null && low <= high && (rate < low || rate > high)) {
    errors.percent ??= `Must be between the lowest (${low}%) and the highest (${high}%) rate allowed.`;
  }
  return errors;
}

export const hasErrors = (errors: object) => Object.keys(errors).length > 0;

/** "Save": only the changed keys, as the server takes them. */
export function payloadOf(form: BonusForm, changed: readonly (keyof BonusForm)[]): Partial<BonusRules> {
  const out: Partial<BonusRules> = {};
  for (const key of changed) {
    const value = form[key];
    if (key === "enforceMinDays" || key === "includeLeavers") out[key] = value as boolean;
    else if (key === "base") out.base = value as BonusBase;
    else if (key === "rounding") out.rounding = value as BonusRounding;
    else (out as Record<string, number>)[key] = num(String(value));
  }
  return out;
}

/** A warning (never a refusal): the rate or the band goes beyond the Act's 8.33% to 20%. */
export function actWarning(form: BonusForm): string | null {
  const rate = parseNumber(form.percent, RANGES.percent).value;
  const low = parseNumber(form.minPercent, RANGES.percent).value;
  const high = parseNumber(form.maxPercent, RANGES.percent).value;
  if ((low !== null && low < 8.33) || (high !== null && high > 20) || (rate !== null && (rate < 8.33 || rate > 20))) {
    return "Outside the Payment of Bonus Act's 8.33% to 20%. The bonus pages will still use it.";
  }
  return null;
}

export type Change = { label: string; from: string; to: string };

const LABELS: Record<keyof BonusForm, string> = {
  percent: "Bonus rate",
  minPercent: "Lowest rate allowed",
  maxPercent: "Highest rate allowed",
  wageCeiling: "Wage ceiling",
  eligibilityCeiling: "Eligibility limit",
  minDaysWorked: "Minimum days worked",
  enforceMinDays: "Leave out employees below the minimum",
  fyStartMonth: "Financial year start month",
  base: "Bonus wage base",
  includeLeavers: "Include employees who left during the year",
  rounding: "Rounding",
};

function say(category: BonusCategory, key: keyof BonusForm, value: unknown): string {
  switch (key) {
    case "percent":
    case "minPercent":
    case "maxPercent":
      return `${num(String(value))}%`;
    case "wageCeiling":
    case "eligibilityCeiling":
      return inr2(num(String(value)));
    case "minDaysWorked":
      return `${num(String(value))} days`;
    case "enforceMinDays":
    case "includeLeavers":
      return value ? "On" : "Off";
    case "fyStartMonth":
      return MONTHS[num(String(value)) - 1] ?? String(value);
    case "base":
      return BASE_LABEL[category][value as BonusBase];
    case "rounding":
      return ROUNDING_LABEL[value as BonusRounding];
  }
}

export function changesOf(
  category: BonusCategory,
  changed: readonly (keyof BonusForm)[],
  saved: BonusForm,
  form: BonusForm,
): Change[] {
  return changed.map((key) => ({
    label: LABELS[key],
    from: say(category, key, saved[key]),
    to: say(category, key, form[key]),
  }));
}

/** The base choices of a category, in the order the page offers them (its default first). */
export const BASE_CHOICES: Record<BonusCategory, BonusBase[]> = {
  staff: ["basic", "gross"],
  production: ["gross", "basic"],
};

/** "4 Dec 2026" (the day only; an unreadable stamp gives ""). */
function dayOf(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
    : "";
}

/**
 * The line under a category's settings saying who last changed them. The values every company started from were copied
 * by the upgrade of 4 Dec 2026 (the row's author is then the upgrade itself, "migration ..."): that is said in words,
 * never by its technical name.
 */
export function lastChangedText(updatedBy: string | null, updatedAt: string | null): string {
  if (!updatedBy) return "";
  const day = dayOf(updatedAt);
  if (/^migration\b/i.test(updatedBy.trim())) return ` Copied from the old bonus settings${day ? ` on ${day}` : ""}.`;
  return ` Last changed by ${updatedBy}${day ? ` on ${day}` : ""}.`;
}
