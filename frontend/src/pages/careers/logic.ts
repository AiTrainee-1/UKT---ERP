// The public careers pages' own rules (Phase 4, 2026-11-30): the list's filters, the facts a card shows, the apply
// form's checks and the resume's limits. Pure, so they are tested without the pages.
import type { CareerOpening, CareersApplyInput } from "@/lib/api-client/custom-hooks";

/** The largest resume the server takes (5 MB) and the kinds it reads. */
export const MAX_RESUME_BYTES = 5 * 1024 * 1024;
export const RESUME_ACCEPT =
  ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type CareersFilters = { q: string; dept: string; loc: string; type: string };
export const NO_FILTERS: CareersFilters = { q: "", dept: "", loc: "", type: "" };

const TYPE_LABELS: Record<string, string> = { staff: "Staff", production: "Production" };

/** "Staff" / "Production" (the server's own label first). */
export const typeLabel = (o: Pick<CareerOpening, "employmentType" | "employmentTypeLabel">): string =>
  o.employmentTypeLabel?.trim() ||
  TYPE_LABELS[o.employmentType] ||
  o.employmentType.charAt(0).toUpperCase() + o.employmentType.slice(1).replace(/_/g, " ");

const uniqueSorted = (values: (string | null | undefined)[]) =>
  Array.from(new Set(values.map((v) => (v ?? "").trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));

/** The choices of the three dropdowns, from the openings that are published. */
export function filterOptions(openings: CareerOpening[]) {
  const types = new Map<string, string>();
  for (const o of openings) if (!types.has(o.employmentType)) types.set(o.employmentType, typeLabel(o));
  return {
    departments: uniqueSorted(openings.map((o) => o.department)),
    locations: uniqueSorted(openings.map((o) => o.location)),
    types: [...types.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  };
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD");

/** The openings that match the search words (title, department, location, short text) and the dropdowns. */
export function filterOpenings(openings: CareerOpening[], f: CareersFilters): CareerOpening[] {
  const words = fold(f.q).split(/\s+/).filter(Boolean);
  return openings.filter((o) => {
    if (f.dept && (o.department ?? "") !== f.dept) return false;
    if (f.loc && (o.location ?? "") !== f.loc) return false;
    if (f.type && o.employmentType !== f.type) return false;
    if (words.length === 0) return true;
    const hay = fold([o.title, o.department, o.location, o.summary].filter(Boolean).join(" "));
    return words.every((w) => hay.includes(w));
  });
}

export const hasFilters = (f: CareersFilters) => !!(f.q.trim() || f.dept || f.loc || f.type);

/** "Freshers welcome", "2+ years", "1–3 years", "3 years"; null when the opening says nothing about it. */
export function experienceText(min: number | null, max: number | null): string | null {
  if (min == null && max == null) return null;
  const lo = min ?? 0;
  if (max == null) return lo <= 0 ? "Freshers welcome" : `${lo}+ ${lo === 1 ? "year" : "years"}`;
  if (lo === max) return `${max} ${max === 1 ? "year" : "years"}`;
  return `${lo}–${max} years`;
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** "₹25,000 – ₹35,000", "From ₹25,000", "Up to ₹35,000"; null when the opening does not show its salary. */
export function salaryText(o: Pick<CareerOpening, "showSalary" | "salaryMin" | "salaryMax">): string | null {
  if (o.showSalary === false) return null;
  const min = o.salaryMin ?? null;
  const max = o.salaryMax ?? null;
  if (min == null && max == null) return null;
  if (min != null && max != null) return min === max ? rupees(min) : `${rupees(min)} – ${rupees(max)}`;
  return min != null ? `From ${rupees(min)}` : `Up to ${rupees(max as number)}`;
}

/** A YYYY-MM-DD day as that calendar day. */
function dayOf(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "15 Dec 2026". */
export function dayText(value: string | null | undefined): string {
  const d = value ? dayOf(value) : null;
  return d ? d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
}

/** "Apply by 15 Dec 2026", "Last day to apply: today", "Closed"; null without a closing date. */
export function closingText(value: string | null | undefined, today: Date = new Date()): string | null {
  const d = value ? dayOf(value) : null;
  if (!d) return null;
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (d.getTime() < t.getTime()) return "Closed";
  if (d.getTime() === t.getTime()) return "Last day to apply: today";
  return `Apply by ${dayText(value)}`;
}

// ── The apply form ──

export const EMPTY_APPLICATION: CareersApplyInput = {
  name: "",
  email: "",
  phone: "",
  city: "",
  experienceYears: "",
  currentCompany: "",
  expectedCtc: "",
  noticeDays: "",
  coverLetter: "",
  resume: null,
  consent: false,
  website: "",
};

export const COVER_LETTER_MAX = 3000;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The 10 digits of an Indian mobile number (a +91 / 91 / 0 in front taken off), as the server reads it. */
export function mobile10(digits: string): string {
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
}

/** Why this file cannot be sent (kind, size), or null. */
export function resumeProblem(file: File | null): string | null {
  if (!file) return "Attach your resume (PDF or Word .docx).";
  if (!/\.(pdf|docx)$/i.test(file.name)) return "Only a PDF or a Word .docx file can be sent.";
  if (file.size <= 0) return "This file is empty. Choose your resume again.";
  if (file.size > MAX_RESUME_BYTES) return "The file is larger than 5 MB. Please send a smaller copy.";
  return null;
}

/** "1.2 MB", "340 KB". */
export function fileSizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const numberProblem = (raw: string, min: number, max: number, whole: boolean, what: string): string | null => {
  const v = raw.trim();
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n)))
    return `${what} from ${min} to ${max.toLocaleString("en-IN")}.`;
  return null;
};

/** The form's problems, field -> the sentence shown under it. Empty = it may be sent. */
export function applyProblems(form: CareersApplyInput): Partial<Record<keyof CareersApplyInput, string>> {
  const out: Partial<Record<keyof CareersApplyInput, string>> = {};
  if (form.name.trim().length < 2) out.name = "Write your full name.";
  if (!form.email.trim()) out.email = "Write your email address.";
  else if (!EMAIL.test(form.email.trim())) out.email = "This does not look like an email address.";
  const digits = form.phone.replace(/\D/g, "");
  if (!digits) out.phone = "Write your mobile number.";
  else if (!/^[6-9]\d{9}$/.test(mobile10(digits))) out.phone = "Write a 10-digit mobile number.";
  const exp = numberProblem(form.experienceYears, 0, 60, false, "Years of experience: a number");
  if (exp) out.experienceYears = exp;
  const ctc = numberProblem(form.expectedCtc, 0, 100_000_000, false, "Expected salary: an amount");
  if (ctc) out.expectedCtc = ctc;
  const notice = numberProblem(form.noticeDays, 0, 365, true, "Notice period: whole days");
  if (notice) out.noticeDays = notice;
  if (form.coverLetter.length > COVER_LETTER_MAX)
    out.coverLetter = `Keep it under ${COVER_LETTER_MAX.toLocaleString("en-IN")} characters.`;
  const resume = resumeProblem(form.resume);
  if (resume) out.resume = resume;
  if (!form.consent) out.consent = "Please agree, so that we can consider your application.";
  return out;
}

/** The order the problems are read in (the first one is scrolled to). */
export const APPLY_FIELD_ORDER: (keyof CareersApplyInput)[] = [
  "name",
  "email",
  "phone",
  "city",
  "experienceYears",
  "currentCompany",
  "expectedCtc",
  "noticeDays",
  "resume",
  "coverLetter",
  "consent",
];

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";
