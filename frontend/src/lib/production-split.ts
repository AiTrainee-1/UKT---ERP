// Production rate split (owner 2026-12-04): a production worker's rate per shift divided into Basic and optional "others",
// the same eight components as the staff salary split (lib/salary-split.ts) but with its own rule:
//
//   Basic + DA + Retaining + Other + Petrol + HRA + Special + CA = the rate per shift, exactly (to the paisa)
//   every amount >= 0, at most two decimals, Basic more than 0. No 50% + 50% rule.
//
// By default Basic is the whole rate and the others are 0. The split is descriptive: production pay is still shifts x rate.
// The server applies the same rule (backend/api/salary_revision production split); all arithmetic is in whole paise.

import {
  SPLIT_FIELDS,
  SPLIT_KEYS,
  SPLIT_LABEL,
  fromPaise,
  rupees,
  toPaise,
  type SplitKey,
  type SplitValues,
} from "./salary-split";

/** The optional components after Basic, in the order the forms show them. */
export const PRODUCTION_OTHERS = SPLIT_FIELDS.filter((f) => f.key !== "basic");

export type ProductionSplitCheck = {
  ok: boolean;
  /** The first problem in plain words, or null. */
  message: string | null;
  fieldErrors: Partial<Record<SplitKey, string>>;
  ratePaise: number | null;
  /** What the eight add up to now, in paise. */
  sumPaise: number;
  /** Paise still to place (positive) or over (negative). */
  difference: number;
};

/** The automatic split of a rate: all of it Basic. Null when the rate is not a positive amount. */
export function defaultProductionSplit(rate: string | number | null | undefined): SplitValues | null {
  const paise = toPaise(rate);
  if (paise === null || paise <= 0) return null;
  return Object.fromEntries(SPLIT_KEYS.map((k) => [k, k === "basic" ? fromPaise(paise) : "0.00"])) as SplitValues;
}

/**
 * A new rate with the same "others": they stay as they are and Basic takes the difference (what the server does when no
 * split is sent). Null when the rate is not a positive amount or the others already add up to the new rate or more.
 */
export function rebaseProductionSplit(
  current: Partial<SplitValues> | null | undefined,
  rate: string | number | null | undefined,
): SplitValues | null {
  const ratePaise = toPaise(rate);
  if (ratePaise === null || ratePaise <= 0) return null;
  if (!current) return defaultProductionSplit(rate);
  let others = 0;
  const out = {} as SplitValues;
  for (const { key } of PRODUCTION_OTHERS) {
    const paise = toPaise(current[key] ?? "0") ?? 0;
    others += paise;
    out[key] = fromPaise(paise);
  }
  if (others >= ratePaise) return null;
  out.basic = fromPaise(ratePaise - others);
  return out;
}

/** Is `values` a valid split of the rate? Live figures for the form, and the message that blocks saving. */
export function checkProductionSplit(
  rate: string | number | null | undefined,
  values: Partial<SplitValues>,
): ProductionSplitCheck {
  const ratePaise = toPaise(rate);
  const fieldErrors: Partial<Record<SplitKey, string>> = {};
  let sum = 0;
  for (const key of SPLIT_KEYS) {
    const raw = String(values[key] ?? "").trim();
    if (raw === "") {
      fieldErrors[key] = "Enter an amount (0 if none)";
      continue;
    }
    const paise = toPaise(raw);
    if (paise === null) {
      fieldErrors[key] = /^-/.test(raw) ? "Cannot be negative" : "Use a number with at most 2 decimals";
      continue;
    }
    sum += paise;
  }
  if (!fieldErrors.basic && (toPaise(values.basic ?? "") ?? 0) <= 0) fieldErrors.basic = "Basic must be more than 0";

  let message: string | null = null;
  if (ratePaise === null || ratePaise <= 0) {
    message = "Enter the rate per shift (up to two decimal places) to work out the split.";
  } else if (Object.keys(fieldErrors).length > 0) {
    const key = SPLIT_KEYS.find((k) => fieldErrors[k]) as SplitKey;
    message = `${SPLIT_LABEL[key]}: ${fieldErrors[key]}.`;
  } else if (sum !== ratePaise) {
    message = `Basic and the other components add up to ${rupees(sum)} but the rate is ${rupees(ratePaise)}; together they must equal the rate exactly.`;
  }
  const difference = ratePaise !== null && ratePaise > 0 ? ratePaise - sum : 0;
  return { ok: message === null, message, fieldErrors, ratePaise, sumPaise: sum, difference };
}
