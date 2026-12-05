// Settings -> Loan & Advance -> Emergency Term Loan Rules (owner 2026-12-05): the form behind the block, apart from the
// screen so it can be tested on its own. The server checks everything again (api/emergency_loan/rules.py clean): whole
// numbers in LIMITS, the two choices, one on/off switch; a refusal is {error, code: "rules", field: <camelCase key>}.

import type { EmergencyLoanRules, EmergencyLoanSettingsInput } from "@/lib/api-client/custom-hooks/emergency-loans";

export type EtlForm = {
  maxTenureMonths: string;
  minAmount: string;
  minServiceMonths: string;
  firstDeduction: EmergencyLoanRules["firstDeduction"];
  emiRounding: EmergencyLoanRules["emiRounding"];
  oneOpenAtATime: boolean;
};

export type EtlKey = keyof EtlForm;
export type EtlNumberKey = "maxTenureMonths" | "minAmount" | "minServiceMonths";

const NUMBER_KEYS: readonly EtlNumberKey[] = ["maxTenureMonths", "minAmount", "minServiceMonths"];
const ALL_KEYS: readonly EtlKey[] = [...NUMBER_KEYS, "firstDeduction", "emiRounding", "oneOpenAtATime"];

/** rules.py LIMITS: 1 to 12 months (12 is the owner's cap, never a setting), the smallest amount up to ₹10 crore, up to
 *  120 months of service. */
export const ETL_LIMITS: Record<EtlNumberKey, { min: number; max: number }> = {
  maxTenureMonths: { min: 1, max: 12 },
  minAmount: { min: 0, max: 100_000_000 },
  minServiceMonths: { min: 0, max: 120 },
};

/** rules.py DEFAULT: any amount, up to 12 monthly EMIs from the month after the issue date, EMIs rounded up to the
 *  rupee, one open loan per employee, no service needed. */
export const ETL_DEFAULTS: Omit<EmergencyLoanRules, "summary" | "absoluteMaxMonths" | "staffOnly"> = {
  maxTenureMonths: 12,
  minAmount: 0,
  firstDeduction: "next",
  emiRounding: "rupee",
  oneOpenAtATime: true,
  minServiceMonths: 0,
};

export const FIRST_DEDUCTION_OPTIONS: readonly { value: EtlForm["firstDeduction"]; label: string; help: string }[] = [
  {
    value: "next",
    label: "The month after the issue date",
    help: "Issued on 5 December: the first EMI is in January.",
  },
  { value: "same", label: "The issue date's month", help: "Issued on 5 December: the first EMI is in December." },
];

export const ROUNDING_OPTIONS: readonly { value: EtlForm["emiRounding"]; label: string; help: string }[] = [
  {
    value: "rupee",
    label: "Up to the whole rupee",
    help: "₹10,000 over 3 months: ₹3,334, ₹3,334 and a last EMI of ₹3,332.",
  },
  {
    value: "paise",
    label: "To the paisa",
    help: "₹10,000 over 3 months: ₹3,333.33, ₹3,333.33 and a last EMI of ₹3,333.34.",
  },
];

/** The cap on the tenure the server sends (absoluteMaxMonths), never above 12. */
export const tenureCap = (rules: Pick<EmergencyLoanRules, "absoluteMaxMonths"> | null | undefined): number =>
  Math.max(1, Math.min(ETL_LIMITS.maxTenureMonths.max, rules?.absoluteMaxMonths || ETL_LIMITS.maxTenureMonths.max));

export const etlFormOf = (r: Omit<EmergencyLoanRules, "summary" | "absoluteMaxMonths" | "staffOnly">): EtlForm => ({
  maxTenureMonths: String(r.maxTenureMonths),
  minAmount: String(r.minAmount),
  minServiceMonths: String(r.minServiceMonths),
  firstDeduction: r.firstDeduction,
  emiRounding: r.emiRounding,
  oneOpenAtATime: r.oneOpenAtATime,
});

const wholeNumber = (text: string): number | null => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null);
const grouped = (n: number) => n.toLocaleString("en-IN");

/** What stops the rules from being saved, field by field ({} when nothing). */
export function etlProblems(
  form: EtlForm,
  cap = ETL_LIMITS.maxTenureMonths.max,
): Partial<Record<EtlNumberKey, string>> {
  const out: Partial<Record<EtlNumberKey, string>> = {};
  for (const key of NUMBER_KEYS) {
    const { min } = ETL_LIMITS[key];
    const max = key === "maxTenureMonths" ? Math.min(cap, ETL_LIMITS[key].max) : ETL_LIMITS[key].max;
    const n = wholeNumber(form[key]);
    if (n === null || n < min || n > max) out[key] = `Enter a whole number from ${grouped(min)} to ${grouped(max)}.`;
  }
  return out;
}

export const hasEtlProblems = (p: Partial<Record<EtlNumberKey, string>>): boolean => Object.keys(p).length > 0;

/** Only what changed, as the PUT takes it (numbers as numbers). A number that is not a whole number yet is left out:
 *  the form shows its problem and Save stays off. */
export function etlChanges(
  saved: Omit<EmergencyLoanRules, "summary" | "absoluteMaxMonths" | "staffOnly">,
  form: EtlForm,
): EmergencyLoanSettingsInput {
  const out: EmergencyLoanSettingsInput = {};
  for (const key of NUMBER_KEYS) {
    const n = wholeNumber(form[key]);
    if (n !== null && n !== saved[key]) out[key] = n;
  }
  if (form.firstDeduction !== saved.firstDeduction) out.firstDeduction = form.firstDeduction;
  if (form.emiRounding !== saved.emiRounding) out.emiRounding = form.emiRounding;
  if (form.oneOpenAtATime !== saved.oneOpenAtATime) out.oneOpenAtATime = form.oneOpenAtATime;
  return out;
}

/** The rules the form stands for, for the preview line (a number not valid yet keeps its saved value). */
export function etlRulesOf(
  form: EtlForm,
  saved: Omit<EmergencyLoanRules, "summary" | "absoluteMaxMonths" | "staffOnly">,
): Omit<EmergencyLoanRules, "summary" | "absoluteMaxMonths" | "staffOnly"> {
  const problems = etlProblems(form);
  const num = (key: EtlNumberKey) => (problems[key] ? saved[key] : Number(form[key].trim()));
  return {
    maxTenureMonths: num("maxTenureMonths"),
    minAmount: num("minAmount"),
    minServiceMonths: num("minServiceMonths"),
    firstDeduction: form.firstDeduction,
    emiRounding: form.emiRounding,
    oneOpenAtATime: form.oneOpenAtATime,
  };
}

/** The form field a refusal's `field` names (the server sends the camelCase key itself), or null. */
export const etlFieldOf = (field: string | null | undefined): EtlKey | null =>
  ALL_KEYS.includes(field as EtlKey) ? (field as EtlKey) : null;
