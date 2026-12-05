// The production salary structure on every payroll screen (owner 2026-12-05): a worker's Overall Shift Salary is the
// Per-Day Shift Salary + Others (350 + 100 = 450). Pay is unchanged (shifts x the overall rate); payroll records what each
// part paid in the breakdown's `rateSplit`. A row worked out before the structure existed has no block: it paid the whole
// rate as Per-Day Shift Salary and 0 Others, which is exactly what the fallback here says (backend
// salary_revision/production_split.of_breakdown does the same). Pure, so it is easy to test.

import type { ProductionSplitNow, RateSplit } from "@/lib/api-client/custom-hooks";

export const SHIFT_SALARY_LABEL = "Per-Day Shift Salary";
export const OTHERS_LABEL = "Others";
export const OVERALL_LABEL = "Overall Shift Salary";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A stored block as a RateSplit (null when it is not one). */
function readBlock(block: unknown): RateSplit | null {
  if (!block || typeof block !== "object" || !("shiftSalary" in block)) return null;
  const b = block as Record<string, unknown>;
  return {
    shiftSalary: num(b.shiftSalary),
    others: num(b.others),
    overall: num(b.overall),
    shiftSalaryAmount: num(b.shiftSalaryAmount) ?? 0,
    othersAmount: num(b.othersAmount) ?? 0,
  };
}

/** A row's own split as sent (null when the row has none: an older server, or no slip breakdown). */
export const rateSplitOf = (block: RateSplit | null | undefined): RateSplit | null => readBlock(block);

/** The whole rate and gross as Per-Day Shift Salary, 0 Others: what a row from before the structure paid. */
export function wholeRateSplit(rate: number | null | undefined, gross: number | null | undefined): RateSplit {
  const r = num(rate);
  return {
    shiftSalary: r,
    others: r === null ? null : 0,
    overall: r,
    shiftSalaryAmount: num(gross) ?? 0,
    othersAmount: 0,
  };
}

/** A row's own split, or the whole-rate fallback from its rate and gross wages. */
export function rateSplitOr(
  split: RateSplit | null | undefined,
  rate: number | null | undefined,
  gross: number | null | undefined,
): RateSplit {
  return readBlock(split) ?? wholeRateSplit(rate, gross);
}

type BreakdownLike = {
  rateSplit?: RateSplit | null;
  salaryPerShift?: number | null;
  earnings?: { salaryPerShift?: number | null; grossSalary?: number | null } | null;
};

/** The split a production payroll was paid with, from its breakdown (the fallback for a row worked out before). */
export function rateSplitOfBreakdown(bd: BreakdownLike | null | undefined): RateSplit | null {
  if (!bd) return null;
  const own = readBlock(bd.rateSplit);
  if (own) return own;
  const rate = num(bd.earnings?.salaryPerShift) ?? num(bd.salaryPerShift);
  return wholeRateSplit(rate, bd.earnings?.grossSalary ?? 0);
}

/** The rate parts of a worker's profile now: the recorded split, else the whole rate as Per-Day Shift Salary. */
export function profileSplit(
  split: ProductionSplitNow | null | undefined,
  salaryPerShift: number | null | undefined,
): { shiftSalary: number | null; others: number | null; overall: number | null } {
  if (split && num(split.overall) !== null) {
    return { shiftSalary: split.shiftSalary, others: split.others, overall: split.overall };
  }
  const r = num(salaryPerShift) && (salaryPerShift as number) > 0 ? (salaryPerShift as number) : null;
  return { shiftSalary: r, others: r === null ? null : 0, overall: r };
}

/** Does the split have a non-zero Others part (rate or amount)? */
export const hasOthers = (split: Partial<Pick<RateSplit, "others" | "othersAmount">> | null | undefined): boolean =>
  !!split && ((num(split.others) ?? 0) !== 0 || (num(split.othersAmount) ?? 0) !== 0);

/** Indian grouping, paise only when there are some: 350 -> "350", 1234.5 -> "1,234.50". */
export function plainAmount(value: number | null | undefined): string {
  const v = num(value);
  if (v === null) return "—";
  const digits = Number.isInteger(v) ? 0 : 2;
  return v.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** "₹350" / "₹1,234.50" (paise only when there are some). */
export const rupees = (value: number | null | undefined): string =>
  num(value) === null ? "—" : `₹${plainAmount(value)}`;

/** "350 + 100": the two parts of the rate (null when a part is unknown). */
export function partsText(shiftSalary: number | null | undefined, others: number | null | undefined): string | null {
  if (num(shiftSalary) === null || num(others) === null) return null;
  return `${plainAmount(shiftSalary)} + ${plainAmount(others)}`;
}

/**
 * The overall rate with its parts when Others is not 0: "₹450 (350 + 100)"; just "₹450" when Others is 0 or unknown;
 * "—" without a rate. `suffix` goes after the rate ("₹450 / shift (350 + 100)").
 */
export function rateWithParts(
  overall: number | null | undefined,
  shiftSalary: number | null | undefined,
  others: number | null | undefined,
  suffix = "",
): string {
  if (num(overall) === null) return "—";
  const head = `${rupees(overall)}${suffix}`;
  const parts = (num(others) ?? 0) !== 0 ? partsText(shiftSalary, others) : null;
  return parts ? `${head} (${parts})` : head;
}

/** A RateSplit's rate as "₹450 (350 + 100)". */
export const splitRateText = (split: RateSplit | null | undefined, suffix = ""): string =>
  split ? rateWithParts(split.overall, split.shiftSalary, split.others, suffix) : "—";

/** The export cells of a row's earned amounts: Per-Day Shift Salary and Others (null when the row has no figures). */
export function splitAmounts(split: RateSplit | null | undefined): { shift: number | null; others: number | null } {
  return split ? { shift: split.shiftSalaryAmount, others: split.othersAmount } : { shift: null, others: null };
}
