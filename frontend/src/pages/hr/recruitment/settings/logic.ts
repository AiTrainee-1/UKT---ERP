// The Recruitment settings page's own rules (Phase 1 of the HR Automation Engine, 2026-11-28): the letter template form's
// checks, the key made from a name, the reference number example, and the Automation form's checks. Pure, so they are
// tested without the page.
import { isEmail, splitEmails } from "@/components/hr-automation/shared";
import type {
  HiringSettingsInput,
  HrAutomationSettingsInput,
  LetterTemplateRow,
  OffboardingReminderOffsets,
  OffboardingSettingsInput,
  OnboardingSettingsInput,
} from "@/lib/api-client/custom-hooks";

/** The tabs of the page, in order (one row; ?tab= in the address). */
export const SETTINGS_TABS = [
  "letter-templates",
  "email-templates",
  "automation",
  "recruitment",
  "onboarding",
  "offboarding",
  "email-log",
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export const asSettingsTab = (raw: string): SettingsTab =>
  (SETTINGS_TABS as readonly string[]).includes(raw) ? (raw as SettingsTab) : "letter-templates";

/** The modules a letter template belongs to (the engine seeds onboarding and offboarding ones). */
export const LETTER_MODULES = ["onboarding", "offboarding", "recruitment"] as const;

/** The modules whose email types the Email templates tab edits (the Gmail Control catalog's keys). */
export const EMAIL_TEMPLATE_MODULES = ["onboarding", "offboarding", "recruitment"] as const;

export type LetterForm = {
  module: string;
  key: string;
  name: string;
  title: string;
  body: string;
  refPrefix: string;
  requiresAck: boolean;
  salaryRelated: boolean;
  description: string;
  isActive: boolean;
};

/** "Offer letter (staff)" -> "offer_letter_staff". */
export const slugKey = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);

/** How the letter's numbers will read ("UKT/HR/OFR/2026/0001"). */
export const refNoExample = (prefix: string, year = new Date().getFullYear()): string =>
  `UKT/HR/${prefix.trim().toUpperCase() || "XXX"}/${year}/0001`;

export function letterFormProblems(form: LetterForm, isNew: boolean): Partial<Record<keyof LetterForm, string>> {
  const out: Partial<Record<keyof LetterForm, string>> = {};
  if (!form.name.trim()) out.name = "Give the template a name.";
  if (!form.title.trim()) out.title = "Write the heading printed on the letter.";
  if (!/^[A-Z0-9]{2,8}$/.test(form.refPrefix.trim().toUpperCase()))
    out.refPrefix = "2 to 8 capital letters or digits, like OFR.";
  if (!form.body.trim()) out.body = "Write the letter.";
  if (isNew && !/^[a-z0-9_]{2,60}$/.test(form.key.trim())) out.key = "Small letters, digits and _ only (at least 2).";
  return out;
}

/** The templates of each module in the owner's order (an unknown module last), each group sorted by name. */
export function groupTemplates(rows: LetterTemplateRow[]): { module: string; rows: LetterTemplateRow[] }[] {
  const order = [...LETTER_MODULES, "other"] as string[];
  const modules = Array.from(new Set(rows.map((r) => r.module))).sort((a, b) => {
    const ia = order.indexOf(a) < 0 ? order.length : order.indexOf(a);
    const ib = order.indexOf(b) < 0 ? order.length : order.indexOf(b);
    return ia - ib || a.localeCompare(b);
  });
  return modules.map((module) => ({
    module,
    rows: rows.filter((r) => r.module === module).sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

/** "09:00:00" / "09:00" / null -> "09:00" or "" (the time box's value). */
export const timeValue = (t: string | null | undefined): string => (t ? t.slice(0, 5) : "");

export type AutomationProblems = Partial<Record<keyof HrAutomationSettingsInput, string>>;

const NUMBER_RULES: [keyof HrAutomationSettingsInput, number, number, string][] = [
  ["retryMinutes", 1, 1440, "minutes"],
  ["maxAttempts", 1, 10, "tries"],
  ["portalLinkDays", 1, 60, "days"],
  ["otpMinutes", 2, 60, "minutes"],
  ["otpMaxAttempts", 3, 10, "tries"],
  ["sessionHours", 1, 72, "hours"],
];

export const NUMBER_LIMITS: Record<string, { min: number; max: number }> = Object.fromEntries(
  NUMBER_RULES.map(([key, min, max]) => [key, { min, max }]),
);

/** The allowed range of each number: the server's (`limits` on the settings) over the defaults here. */
export function limitsWith(
  server?: Record<string, { min: number; max: number }>,
): Record<string, { min: number; max: number }> {
  return { ...NUMBER_LIMITS, ...(server ?? {}) };
}

export function automationProblems(
  form: HrAutomationSettingsInput,
  limits: Record<string, { min: number; max: number }> = NUMBER_LIMITS,
): AutomationProblems {
  const out: AutomationProblems = {};
  for (const [key, fallbackMin, fallbackMax, unit] of NUMBER_RULES) {
    const min = limits[key]?.min ?? fallbackMin;
    const max = limits[key]?.max ?? fallbackMax;
    const v = form[key] as number;
    if (!Number.isInteger(v) || v < min || v > max) out[key] = `A whole number from ${min} to ${max} ${unit}.`;
  }
  const start = timeValue(form.sendingHoursStart);
  const end = timeValue(form.sendingHoursEnd);
  if (!!start !== !!end) out.sendingHoursEnd = "Give both times, or neither (any time).";
  else if (start && start === end) out.sendingHoursEnd = "The window must end at a different time than it starts.";
  for (const key of ["defaultCc", "hrNotifyEmails"] as const) {
    const bad = splitEmails(form[key] ?? "").filter((e) => !isEmail(e));
    if (bad.length > 0) out[key] = `Not a valid email address: ${bad.join(", ")}`;
  }
  return out;
}

/** The comma list the server keeps, tidied ("a@x.com, b@y.com"). */
export const tidyEmails = (text: string): string => splitEmails(text).join(", ");

/** A sentence for the sending window ("Between 09:00 and 18:00", "At any time"). */
export function windowSentence(start: string | null, end: string | null): string {
  const s = timeValue(start);
  const e = timeValue(end);
  if (!s || !e) return "At any time of day";
  return s < e ? `Between ${s} and ${e}` : `From ${s} overnight until ${e}`;
}

// ── Onboarding (Phase 2, 2026-11-28) ──

/** The document types the server seeds (backend/api/onboarding/constants.py): their names are fixed, a custom one's is not. */
export const DEFAULT_DOCUMENT_KEYS: readonly string[] = [
  "photo",
  "identity_proof",
  "address_proof",
  "dob_proof",
  "aadhaar",
  "pan",
  "resume",
  "marksheets",
  "degree",
  "bank_proof",
  "experience_certificate",
  "relieving_letter",
  "salary_slip",
  "uan_pf",
  "esi",
];

type OnboardingNumberKey =
  | "submissionDays"
  | "firstReminderHours"
  | "finalReminderHoursBefore"
  | "correctionDays"
  | "correctionReminderHours"
  | "ackReminderHours"
  | "joiningReminderDaysBefore";

/** Each timeline number, its default range and its unit (the server's `limits` win when it sends them). */
export const ONBOARDING_NUMBERS: readonly [OnboardingNumberKey, number, number, string][] = [
  ["submissionDays", 1, 30, "days"],
  ["firstReminderHours", 1, 240, "hours"],
  ["finalReminderHoursBefore", 0, 240, "hours"],
  ["correctionDays", 1, 30, "days"],
  ["correctionReminderHours", 1, 240, "hours"],
  ["ackReminderHours", 1, 240, "hours"],
  ["joiningReminderDaysBefore", 0, 14, "days"],
];

/** The Onboarding tab's checks: field (or `doc.<key>`) -> the sentence. */
export function onboardingSettingsProblems(
  form: OnboardingSettingsInput,
  limits?: Record<string, { min: number; max: number }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, fallbackMin, fallbackMax, unit] of ONBOARDING_NUMBERS) {
    const min = limits?.[key]?.min ?? fallbackMin;
    const max = limits?.[key]?.max ?? fallbackMax;
    const v = form[key];
    if (!Number.isInteger(v) || v < min || v > max) out[key] = `A whole number from ${min} to ${max} ${unit}.`;
  }
  if (form.hrContactEmail.trim() && !isEmail(form.hrContactEmail)) out.hrContactEmail = "Not a valid email address.";
  if (form.hrContactPhone.trim() && form.hrContactPhone.replace(/\D/g, "").length < 8)
    out.hrContactPhone = "Write the phone number with its digits.";
  const seen = new Set<string>();
  for (const d of form.documentRequirements) {
    const label = d.label.trim().toLowerCase();
    if (!label) out[`doc.${d.key}`] = "Name the document.";
    else if (seen.has(label)) out[`doc.${d.key}`] = "Another document has this name.";
    seen.add(label);
  }
  return out;
}

// ── Offboarding (Phase 3, 2026-11-28) ──

/** The form's starting point before the server answers (the server's defaults, backend/api/offboarding/constants.py). */
export const OFFBOARDING_DEFAULTS: OffboardingSettingsInput = {
  enabled: true,
  defaultNoticeDays: 30,
  noticeByDesignation: [],
  noticeBasis: "calendar",
  requireMdApproval: false,
  earlyReleaseRight: "",
  waiverRight: "",
  clearanceDepartments: [],
  exitInterviewEnabled: true,
  reminderOffsets: { handover: 15, clearance: 7, exitInterview: 5, pendingClearance: 3, finalDay: 1 },
  approvalReminderHours: 24,
  settlementChain: [],
  leaveEncashmentEnabled: false,
  compEncashmentEnabled: false,
  gratuityMinYears: 5,
  gratuityRounding: "six_months",
  wagesDueWorkingDays: 2,
  gratuityDueDays: 30,
  exitPortalDays: 90,
  separationReminder: true,
  lettersOnSubmit: [],
  lettersOnAccept: [],
  lettersOnSeparation: [],
};

export type OffboardingNumberKey =
  | "defaultNoticeDays"
  | "approvalReminderHours"
  | "gratuityMinYears"
  | "wagesDueWorkingDays"
  | "gratuityDueDays"
  | "exitPortalDays";

/** Each number, its default range and its unit (the server's `limits` win when it sends them). */
export const OFFBOARDING_NUMBERS: readonly [OffboardingNumberKey, number, number, string][] = [
  ["defaultNoticeDays", 0, 180, "days"],
  ["approvalReminderHours", 1, 240, "hours"],
  ["gratuityMinYears", 0, 40, "years"],
  ["wagesDueWorkingDays", 0, 30, "working days"],
  ["gratuityDueDays", 0, 90, "days"],
  ["exitPortalDays", 7, 365, "days"],
];

/** The reminders before the last working day, in the owner's order (table 12). */
export const REMINDER_FIELDS: readonly [keyof OffboardingReminderOffsets, string][] = [
  ["handover", "Handover reminder"],
  ["clearance", "Clearance request"],
  ["exitInterview", "Exit interview link"],
  ["pendingClearance", "Pending clearance reminder"],
  ["finalDay", "Final day reminder"],
];

/** The Offboarding tab's checks: field (or `dept.<key>`, `deptEmail.<key>`, `chain.<key>`, `reminder.<key>`) ->
 *  the sentence. */
export function offboardingSettingsProblems(
  form: OffboardingSettingsInput,
  limits?: Record<string, { min: number; max: number }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, fallbackMin, fallbackMax, unit] of OFFBOARDING_NUMBERS) {
    const min = limits?.[key]?.min ?? fallbackMin;
    const max = limits?.[key]?.max ?? fallbackMax;
    const v = form[key];
    if (!Number.isInteger(v) || v < min || v > max) out[key] = `A whole number from ${min} to ${max} ${unit}.`;
  }
  for (const [key] of REMINDER_FIELDS) {
    const v = form.reminderOffsets?.[key];
    if (!Number.isInteger(v) || v < 0 || v > 90) out[`reminder.${key}`] = "0 to 90 days.";
  }
  if (form.noticeByDesignation.some((r) => !Number.isInteger(r.days) || r.days < 0 || r.days > 180))
    out.noticeByDesignation = "Each designation's notice is a whole number from 0 to 180 days.";
  if (form.clearanceDepartments.length === 0) out.clearanceDepartments = "Keep at least one department.";
  const seen = new Set<string>();
  for (const d of form.clearanceDepartments) {
    const label = d.label.trim().toLowerCase();
    if (!label) out[`dept.${d.key}`] = "Name the department.";
    else if (seen.has(label)) out[`dept.${d.key}`] = "Another department has this name.";
    seen.add(label);
    const bad = splitEmails(d.email ?? "").filter((e) => !isEmail(e));
    if (!d.auto && bad.length > 0) out[`deptEmail.${d.key}`] = `Not a valid email address: ${bad.join(", ")}`;
  }
  for (const step of form.settlementChain) {
    const bad = splitEmails(step.email ?? "").filter((e) => !isEmail(e));
    if (bad.length > 0) out[`chain.${step.key}`] = `Not a valid email address: ${bad.join(", ")}`;
  }
  return out;
}

// ── Recruitment (Phase 4, 2026-11-30) ──

/** The form's starting point before the server answers (the spec's defaults: careers on, AI weight 0.6, rejected
 *  applicants' resumes kept 180 days, interview reminders off, the MD step and the automatic replacement draft off). */
export const HIRING_DEFAULTS: HiringSettingsInput = {
  requireMdRequisition: false,
  careersEnabled: true,
  careersIntro: "",
  companyBlurb: "",
  ackEmailEnabled: true,
  autoScreenOnApply: true,
  aiEnabled: true,
  aiModel: "",
  aiWeight: 0.6,
  dailyAiLimit: 200,
  redactPii: true,
  summaryLanguage: "en",
  autoReplacementDraft: false,
  defaultInterviewMinutes: 30,
  interviewReminderHours: 0,
  duplicateWindowDays: 90,
  applicantRetentionDays: 180,
};

/** The parts of the Recruitment tab, picked with one dropdown (one part shows at a time; one Save for all). */
export const HIRING_PARTS = [
  { value: "requirements", label: "Hiring requirements" },
  { value: "careers", label: "Careers page" },
  { value: "ai", label: "AI screening" },
  { value: "interviews", label: "Interviews and applicants" },
] as const;
export type HiringPart = (typeof HIRING_PARTS)[number]["value"];
export const asHiringPart = (raw: string): HiringPart =>
  HIRING_PARTS.some((p) => p.value === raw) ? (raw as HiringPart) : "requirements";

export type HiringNumberKey =
  | "dailyAiLimit"
  | "defaultInterviewMinutes"
  | "interviewReminderHours"
  | "duplicateWindowDays"
  | "applicantRetentionDays";

/** Each whole number, its default range and its unit (the server's `limits` win when it sends them). The reminder's
 *  range applies only while reminders are on (0 = off). */
export const HIRING_NUMBERS: readonly [HiringNumberKey, number, number, string][] = [
  ["dailyAiLimit", 0, 5000, "screenings"],
  ["defaultInterviewMinutes", 10, 480, "minutes"],
  ["interviewReminderHours", 1, 168, "hours"],
  ["duplicateWindowDays", 1, 730, "days"],
  ["applicantRetentionDays", 7, 3650, "days"],
];

/** Which part of the tab each field is on (to open the part of the first problem). */
export const HIRING_FIELD_PART: Record<keyof HiringSettingsInput, HiringPart> = {
  requireMdRequisition: "requirements",
  autoReplacementDraft: "requirements",
  careersEnabled: "careers",
  careersIntro: "careers",
  companyBlurb: "careers",
  ackEmailEnabled: "careers",
  autoScreenOnApply: "careers",
  aiEnabled: "ai",
  aiModel: "ai",
  aiWeight: "ai",
  dailyAiLimit: "ai",
  redactPii: "ai",
  summaryLanguage: "ai",
  defaultInterviewMinutes: "interviews",
  interviewReminderHours: "interviews",
  duplicateWindowDays: "interviews",
  applicantRetentionDays: "interviews",
};

export const CAREERS_TEXT_MAX = 2000;

/** The Recruitment tab's checks: field -> the sentence. */
export function hiringSettingsProblems(
  form: HiringSettingsInput,
  limits?: Record<string, { min: number; max: number }>,
): Partial<Record<keyof HiringSettingsInput, string>> {
  const out: Partial<Record<keyof HiringSettingsInput, string>> = {};
  for (const [key, fallbackMin, fallbackMax, unit] of HIRING_NUMBERS) {
    const v = form[key];
    if (key === "interviewReminderHours" && v === 0) continue;
    // while reminders are on, at least 1 hour (the server's 0 means off)
    const min = Math.max(limits?.[key]?.min ?? fallbackMin, key === "interviewReminderHours" ? 1 : -Infinity);
    const max = limits?.[key]?.max ?? fallbackMax;
    if (!Number.isInteger(v) || v < min || v > max) out[key] = `A whole number from ${min} to ${max} ${unit}.`;
  }
  if (!Number.isFinite(form.aiWeight) || form.aiWeight < 0 || form.aiWeight > 1)
    out.aiWeight = "A share from 0 to 100%.";
  if (form.aiModel.trim() && !/^[A-Za-z0-9._-]+$/.test(form.aiModel.trim()))
    out.aiModel = "Letters, digits, '-', '.' and '_' only.";
  if (form.careersIntro.length > CAREERS_TEXT_MAX)
    out.careersIntro = `Keep it under ${CAREERS_TEXT_MAX.toLocaleString("en-IN")} characters.`;
  if (form.companyBlurb.length > CAREERS_TEXT_MAX)
    out.companyBlurb = `Keep it under ${CAREERS_TEXT_MAX.toLocaleString("en-IN")} characters.`;
  return out;
}

/** The parts that hold a problem (the dropdown marks them). */
export const partsWithProblems = (problems: Partial<Record<keyof HiringSettingsInput, string>>): Set<HiringPart> =>
  new Set(Object.keys(problems).map((k) => HIRING_FIELD_PART[k as keyof HiringSettingsInput]));

/** "60% AI, 40% local" (the blend the final score uses). */
export function blendSentence(weight: number): string {
  const ai = Math.round(Math.min(1, Math.max(0, weight)) * 100);
  if (ai === 0) return "The local score only";
  if (ai === 100) return "The AI's score only";
  return `${ai}% the AI's score, ${100 - ai}% the local score`;
}
