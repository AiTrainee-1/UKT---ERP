// The employee form's rules, apart from the screens (tested in logic.test.ts): the identity check's input, what a field
// asks for (a plain answer, or Correct / Change when something is on record), the checks before review, and the
// multipart body the server receives.
import type { FormMode, IdentifyResult, PublicField } from "@/lib/api-client/custom-hooks/forms";

export type Step = "identify" | "fields" | "review" | "done";

/** One field's answer. `choice` only matters when something is on record (verification). */
export type Answer = {
  choice: "" | "correct" | "change";
  value: string;
  values: string[];
  checked: boolean;
  file: File | null;
};

export const EMPTY_ANSWER: Answer = { choice: "", value: "", values: [], checked: false, file: null };

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp";
const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const FILE_EXT = /\.(pdf|jpe?g|png|webp)$/i;

export const MODE_INTRO: Record<FormMode, string> = {
  missing_only: "These details are missing on your record. Please fill them in.",
  verify_existing:
    "Please check the details we have. Tap Correct when a detail is right, or Change to send the right one.",
  custom_fields: "Please fill in the details below.",
};

// ── Identity ────────────────────────────────────────────────────────────────────

export type IdentityInput = { employeeCode: string; dateOfBirth: string };

export function identityProblems(
  input: IdentityInput,
  today = new Date(),
): Partial<Record<keyof IdentityInput, string>> {
  const out: Partial<Record<keyof IdentityInput, string>> = {};
  if (!input.employeeCode.trim()) out.employeeCode = "Enter your employee code.";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.dateOfBirth);
  if (!input.dateOfBirth) out.dateOfBirth = "Enter your date of birth.";
  else if (!m) out.dateOfBirth = "Enter the date as day, month and year.";
  else {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (Number(m[1]) < 1900 || d.getMonth() !== Number(m[2]) - 1 || d > today) {
      out.dateOfBirth = "Enter your real date of birth.";
    }
  }
  return out;
}

export const cleanIdentity = (input: IdentityInput): IdentityInput => ({
  employeeCode: input.employeeCode.trim(),
  dateOfBirth: input.dateOfBirth,
});

/** The words for a refused identity check (the server never says which part was wrong). */
export function identifyRefusal(
  status: number,
  code: string | null,
  serverText: string | null,
  attemptsLeft: number | null = null,
): string {
  if (status === 429 || code === "locked" || code === "too_many_attempts") {
    // the server's own sentence says how many minutes are left
    return code === "locked" && serverText
      ? `${serverText} For your safety the form locks after 5 wrong tries.`
      : "Too many tries. For your safety the form is locked for 15 minutes. Please try again later.";
  }
  if (code === "not_in_audience") return serverText || "This form is not meant for you. Please ask HR.";
  if (code === "closed" || code === "form_closed") return serverText || "This form is closed.";
  const left =
    attemptsLeft !== null && attemptsLeft <= 3
      ? attemptsLeft === 0
        ? " The form is now locked for 15 minutes."
        : ` ${attemptsLeft} ${attemptsLeft === 1 ? "try" : "tries"} left before the form locks for 15 minutes.`
      : "";
  return `We could not find you with that employee code and date of birth. Please check both and try again.${left}`;
}

// ── What a field asks ───────────────────────────────────────────────────────────

/** Something is on record and the form verifies it: the employee confirms it (Correct) or sends a new one (Change). */
export const onRecord = (f: PublicField) => f.verify && !f.readOnly && !!f.existing && f.existing.trim() !== "";

/** Something is on record but the form does not verify it: it is shown over the box, and an empty box keeps it. */
export const recordHint = (f: PublicField) => !f.verify && !f.readOnly && !!f.existing && f.existing.trim() !== "";

/** What the employee is asked at all (a shown-only field is read, never answered). */
export const answerable = (f: PublicField) => !f.readOnly;

/** The fields to show: after "please correct" only the ones HR sent back (when it named them). */
export function visibleFields(r: Pick<IdentifyResult, "fields" | "previous">): PublicField[] {
  const back = r.previous?.status === "correction_requested" ? r.previous.correctionFieldIds : [];
  return back.length ? r.fields.filter((f) => back.includes(f.id)) : r.fields;
}

/** The fields grouped by their section (the order they came in). */
export function sectionsOf(fields: PublicField[]): { title: string; description: string; fields: PublicField[] }[] {
  const out: { title: string; description: string; fields: PublicField[] }[] = [];
  for (const f of fields) {
    const title = f.section || "Details";
    const group = out.find((g) => g.title === title);
    if (group) group.fields.push(f);
    else out.push({ title, description: f.sectionDescription, fields: [f] });
  }
  return out;
}

/** A Change starts from what is on record when it can be read (never a masked value). */
export function changeStart(f: PublicField): Partial<Answer> {
  if (!onRecord(f) || f.sensitive || f.type === "file") return {};
  if (f.type === "checkbox") return { checked: isYes(f.existing) };
  if (f.type === "multi_checkbox") return { values: splitList(f.existing).filter((v) => f.options.includes(v)) };
  if (f.type === "dropdown") return f.options.includes(f.existing ?? "") ? { value: f.existing ?? "" } : {};
  return { value: f.existing ?? "" };
}

const isYes = (v: string | null | undefined) => /^(true|yes|y|1)$/i.test((v ?? "").trim());
const splitList = (v: string | null | undefined) =>
  (v ?? "")
    .split(/\s*,\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The answer in the words the server stores (for the "is it the same?" check and the review list). */
export function answerText(f: PublicField, a: Answer): string {
  switch (f.type) {
    case "checkbox":
      return a.checked ? "Yes" : "No";
    case "multi_checkbox":
      return a.values.join(", ");
    case "file":
      return a.file ? a.file.name : "";
    default:
      return a.value.trim();
  }
}

/** Something was given (a plain field), so it is sent. */
export function hasAnswer(f: PublicField, a: Answer): boolean {
  switch (f.type) {
    case "checkbox":
      return a.checked;
    case "multi_checkbox":
      return a.values.length > 0;
    case "file":
      return !!a.file;
    default:
      return a.value.trim() !== "";
  }
}

/** The new value says what the record already says. */
export function sameAsRecord(f: PublicField, a: Answer): boolean {
  const was = (f.existing ?? "").trim();
  if (f.type === "checkbox") return a.checked === isYes(was);
  if (f.type === "multi_checkbox") {
    const before = splitList(was).sort();
    const now = [...a.values].sort();
    return before.length === now.length && before.every((v, i) => v === now[i]);
  }
  return a.value.trim() === was;
}

/** A Change was filled in (a checkbox is always an answer there: ticked or not). */
const changeGiven = (f: PublicField, a: Answer) => f.type === "checkbox" || hasAnswer(f, a);

/** Will this field send a new value? */
export function sendsValue(f: PublicField, a: Answer): boolean {
  if (!answerable(f)) return false;
  if (onRecord(f)) return a.choice === "change" && changeGiven(f, a);
  return hasAnswer(f, a);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function fileProblem(file: File): string | null {
  if (file.size > MAX_FILE_BYTES) return "The file is larger than 5 MB.";
  if (!FILE_TYPES.includes(file.type) && !FILE_EXT.test(file.name)) return "Only PDF, JPG, PNG or WEBP files.";
  return null;
}

/** Why the answer cannot be sent yet, or null. */
export function answerProblem(f: PublicField, a: Answer): string | null {
  if (!answerable(f)) return null;
  if (onRecord(f)) {
    if (!a.choice) return f.required ? "Tap Correct or Change." : null;
    if (a.choice === "correct") return null;
    if (!changeGiven(f, a)) return f.type === "file" ? "Choose the file to send." : "Enter the new value.";
    if (!f.sensitive && f.type !== "file" && sameAsRecord(f, a)) {
      return "This is the same as on record. Tap Correct instead.";
    }
  } else if (!hasAnswer(f, a)) {
    // something on record already answers a required field (the server's rule outside missing-data mode)
    if (!f.required || recordHint(f)) return null;
    if (f.type === "checkbox") return "Please tick this box.";
    if (f.type === "file") return "Choose a file to upload.";
    if (f.type === "multi_checkbox") return "Choose at least one.";
    return f.type === "dropdown" ? "Choose one." : "This is required.";
  }
  return valueProblem(f, a);
}

/** The checks of the value itself (type, length, range, pattern, file). */
export function valueProblem(f: PublicField, a: Answer): string | null {
  const v = f.validation;
  const text = a.value.trim();
  switch (f.type) {
    case "file":
      return a.file ? fileProblem(a.file) : null;
    case "checkbox":
      return null;
    case "multi_checkbox":
      return a.values.every((x) => f.options.includes(x)) ? null : "Choose from the list.";
    case "dropdown":
      return !text || f.options.includes(text) ? null : "Choose from the list.";
    case "email":
      if (text && !EMAIL.test(text)) return "Enter a valid email address.";
      break;
    case "phone": {
      const digits = text.replace(/\D/g, "");
      if (text && (!/^\+?[\d\s-]+$/.test(text) || digits.length < 10 || digits.length > 13)) {
        return "Enter a valid phone number (10 digits).";
      }
      break;
    }
    case "number": {
      if (!text) break;
      const n = Number(text);
      if (!Number.isFinite(n)) return "Enter a number.";
      if (v.min !== null && n < v.min) return `Enter ${v.min} or more.`;
      if (v.max !== null && n > v.max) return `Enter ${v.max} or less.`;
      break;
    }
    case "date":
      if (text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return "Enter a valid date.";
      break;
  }
  if (text && (f.type === "text" || f.type === "textarea" || f.type === "email" || f.type === "phone")) {
    if (v.minLength !== null && text.length < v.minLength) return `At least ${v.minLength} characters.`;
    if (v.maxLength !== null && text.length > v.maxLength) return `At most ${v.maxLength} characters.`;
    if (v.regex) {
      try {
        if (!new RegExp(v.regex).test(text)) return v.regexMessage || "This is not in the expected format.";
      } catch {
        // a bad pattern from the server is the server's to check
      }
    }
  }
  return null;
}

/**
 * A correction starts from what the employee sent last time (never a sensitive value or a file): a field on record as a
 * Change, any other as its answer. Answers already given are kept.
 */
export function prefillAnswers(fields: PublicField[], current: Record<number, Answer>): Record<number, Answer> {
  const out = { ...current };
  for (const f of fields) {
    const before = (f.previousValue ?? "").trim();
    if (!before || out[f.id] || !answerable(f) || f.sensitive || f.type === "file") continue;
    let answer: Partial<Answer>;
    if (f.type === "checkbox") answer = { checked: isYes(before) };
    else if (f.type === "multi_checkbox") answer = { values: splitList(before).filter((v) => f.options.includes(v)) };
    else if (f.type === "dropdown") answer = f.options.includes(before) ? { value: before } : {};
    else answer = { value: before };
    out[f.id] = { ...EMPTY_ANSWER, ...answer, ...(onRecord(f) ? { choice: "change" as const } : {}) };
  }
  return out;
}

/** Every problem of the form, by field id (empty = ready for review). */
export function formProblems(fields: PublicField[], answers: Record<number, Answer>): Record<number, string> {
  const out: Record<number, string> = {};
  for (const f of fields) {
    const p = answerProblem(f, answers[f.id] ?? EMPTY_ANSWER);
    if (p) out[f.id] = p;
  }
  return out;
}

/** "Mark all correct": every field of the list with something on record and no choice yet. */
export function markAllCorrect(fields: PublicField[], answers: Record<number, Answer>): Record<number, Answer> {
  const out = { ...answers };
  for (const f of fields) {
    if (onRecord(f) && !(out[f.id]?.choice ?? "")) out[f.id] = { ...(out[f.id] ?? EMPTY_ANSWER), choice: "correct" };
  }
  return out;
}

export type ReviewLine = { field: PublicField; kind: "new" | "change" | "correct"; text: string };

/** The review step's list: what is sent, and what was confirmed as correct. */
export function reviewLines(fields: PublicField[], answers: Record<number, Answer>): ReviewLine[] {
  const out: ReviewLine[] = [];
  for (const f of fields) {
    const a = answers[f.id] ?? EMPTY_ANSWER;
    if (onRecord(f) && a.choice === "correct") out.push({ field: f, kind: "correct", text: f.existing ?? "" });
    else if (sendsValue(f, a)) out.push({ field: f, kind: onRecord(f) ? "change" : "new", text: answerText(f, a) });
  }
  return out;
}

/**
 * The multipart body: `values` = JSON {fieldId: value} of the fields that send something (text as a string, a checkbox as
 * true/false, multiple choice as a list), `confirmed` = JSON [fieldId] of the fields marked Correct, and each file as
 * `file_<fieldId>`.
 */
export function submissionBody(fields: PublicField[], answers: Record<number, Answer>): FormData {
  const values: Record<string, unknown> = {};
  const confirmed: number[] = [];
  const body = new FormData();
  for (const f of fields) {
    const a = answers[f.id] ?? EMPTY_ANSWER;
    if (onRecord(f) && a.choice === "correct") {
      confirmed.push(f.id);
      continue;
    }
    if (!sendsValue(f, a)) continue;
    if (f.type === "file") {
      if (a.file) body.append(`file_${f.id}`, a.file, a.file.name);
      continue;
    }
    values[String(f.id)] =
      f.type === "checkbox" ? a.checked : f.type === "multi_checkbox" ? [...a.values] : a.value.trim();
  }
  body.append("values", JSON.stringify(values));
  body.append("confirmed", JSON.stringify(confirmed));
  return body;
}

/** How many fields still need something (the progress line). */
export function remainingCount(fields: PublicField[], answers: Record<number, Answer>): number {
  return Object.keys(formProblems(fields, answers)).length;
}

/** A value on record as the employee reads it (a date as "5 Dec 1990"; masked values as they came). */
export function recordText(f: PublicField): string {
  const v = (f.existing ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (f.type === "date" && m) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${Number(m[3])} ${months[Number(m[2]) - 1] ?? ""} ${m[1]}`;
  }
  if (f.type === "checkbox") return isYes(v) ? "Yes" : v ? "No" : "";
  return v;
}

export const fileSizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
