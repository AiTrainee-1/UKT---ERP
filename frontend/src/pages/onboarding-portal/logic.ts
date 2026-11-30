// The onboarding portal's own rules (Phase 2, 2026-11-28): the steps and the section each one saves into, the drafts the
// auto-save sends, the light checks of every step (the server checks everything again, names a badly formed field in the
// auto-save's `errors` and lists what is missing in `missing`), and the photo shrinking before an upload. Pure (except the
// compression, which needs a browser), so they are tested without the page. Field keys are the server's (`fullName`,
// `currentAddress.pincode`, `items.0.level` ...), so its errors land on the same fields as the page's own checks.
import { compressImageToDataUrl } from "@/lib/image-compression";
import type {
  OnboardingAddress,
  OnboardingBank,
  OnboardingEducationRow,
  OnboardingEmergency,
  OnboardingExperienceRow,
  OnboardingPersonal,
  OnboardingPortalState,
  OnboardingStatutory,
  PortalDocumentState,
  PortalStepState,
  SectionKey,
} from "@/lib/api-client/custom-hooks";
import type { PortalStringKey } from "./i18n";

// ── steps ──

export const FORM_STEPS = [
  "personal",
  "contact",
  "emergency",
  "education",
  "experience",
  "bank",
  "statutory",
  "documents",
  "review",
] as const;
export type FormStep = (typeof FORM_STEPS)[number];
/** The server's step for the company letters (shown once HR issued them). */
export const COMPANY_STEP = "letters";
export type StepKey = FormStep | typeof COMPANY_STEP;

/** The section each step's fields are saved into ("contact" is part of the personal section). */
export const STEP_SECTION: Partial<Record<StepKey, SectionKey>> = {
  personal: "personal",
  contact: "personal",
  emergency: "emergency",
  education: "education",
  experience: "experience",
  bank: "bank",
  statutory: "statutory",
};

/** The steps to show: the server's list (it leaves Experience out for a fresher and adds "letters" once there are
 *  letters), else the nine (and the letters step when there are letters). */
export function visibleSteps(state: OnboardingPortalState): { key: StepKey; server?: PortalStepState }[] {
  const known = new Set<string>([...FORM_STEPS, COMPANY_STEP]);
  const fromServer = (state.steps ?? []).filter((s) => known.has(s.key));
  let keys: StepKey[];
  if (fromServer.length > 0) keys = fromServer.map((s) => s.key as StepKey);
  else
    keys = FORM_STEPS.filter((k) => !(k === "experience" && state.candidate.experienceType === "fresher")) as StepKey[];
  if ((state.letters ?? []).length > 0 && !keys.includes(COMPANY_STEP)) keys = [...keys, COMPANY_STEP];
  return keys.map((key) => ({ key, server: fromServer.find((s) => s.key === key) }));
}

/** May the candidate change this step now? The server's word, else: everything before submitting, nothing after. */
export function stepEditable(state: OnboardingPortalState, key: StepKey): boolean {
  if (key === "review" || key === COMPANY_STEP) return true;
  const s = (state.steps ?? []).find((x) => x.key === key);
  if (s) return !!s.editable;
  return !state.readOnly;
}

/** The correction items HR sent for this step (by section, or a document's on the Documents step). */
export function correctionsFor(state: OnboardingPortalState, key: StepKey) {
  const items = state.corrections ?? [];
  if (key === "documents") return items.filter((i) => i.kind === "document");
  const section = STEP_SECTION[key];
  return section ? items.filter((i) => i.kind === "section" && i.key === section) : [];
}

// ── drafts ──

export type Drafts = {
  personal: Partial<OnboardingPersonal>;
  emergency: Partial<OnboardingEmergency>;
  statutory: Partial<OnboardingStatutory>;
  bank: Partial<OnboardingBank>;
  education: OnboardingEducationRow[];
  experience: OnboardingExperienceRow[];
};

export const EMPTY_ADDRESS: OnboardingAddress = {
  line1: "",
  line2: "",
  city: "",
  district: "",
  state: "",
  pincode: "",
};

export const EMPTY_EDUCATION: OnboardingEducationRow = {
  level: "",
  course: "",
  institution: "",
  boardUniversity: "",
  yearOfPassing: null,
  score: "",
};

export const EMPTY_EXPERIENCE: OnboardingExperienceRow = {
  company: "",
  designation: "",
  fromDate: null,
  toDate: null,
  lastSalary: null,
  reasonForLeaving: "",
};

export function draftsOf(state: OnboardingPortalState): Drafts {
  const p = state.personal ?? {};
  return {
    personal: {
      ...p,
      nationality: p.nationality || "Indian",
      permanentSame: p.permanentSame ?? true,
      currentAddress: { ...EMPTY_ADDRESS, ...(p.currentAddress ?? {}) },
      permanentAddress: { ...EMPTY_ADDRESS, ...(p.permanentAddress ?? {}) },
    },
    emergency: { ...(state.emergency ?? {}) },
    statutory: { ...(state.statutory ?? {}) },
    bank: { ...(state.bank ?? {}) },
    education: (state.education ?? []).length ? state.education.map((r) => ({ ...r })) : [{ ...EMPTY_EDUCATION }],
    experience: (state.experience ?? []).length ? state.experience.map((r) => ({ ...r })) : [{ ...EMPTY_EXPERIENCE }],
  };
}

const blankRow = (row: object) =>
  Object.entries(row).every(([k, v]) => k === "id" || v === null || v === undefined || String(v).trim() === "");

/** The body of PUT sections/<key>: the whole section (rows with nothing typed are left out, `masked` never sent). */
export function sectionBody(key: SectionKey, drafts: Drafts) {
  switch (key) {
    case "education":
      return { items: drafts.education.filter((r) => !blankRow(r)) };
    case "experience":
      return { items: drafts.experience.filter((r) => !blankRow(r)) };
    case "bank": {
      const { masked: _masked, ...rest } = drafts.bank;
      return rest;
    }
    case "statutory": {
      const { masked: _masked, ...rest } = drafts.statutory;
      return rest;
    }
    default:
      return drafts[key];
  }
}

/** The sections whose fields a step shows (its server errors are kept per section). */
export const sectionOf = (key: StepKey): SectionKey | null => STEP_SECTION[key] ?? null;

// ── checks ──

export type Problems = Record<string, PortalStringKey>;

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const digits = (v: unknown) => text(v).replace(/[\s-]/g, "");
const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;
export const isMobile = (v: unknown) => /^(?:\+?91|0)?[6-9]\d{9}$/.test(digits(v));
const isPincode = (v: unknown) => /^[1-9]\d{5}$/.test(digits(v));
const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(text(v)) && !Number.isNaN(new Date(text(v)).getTime());
/** The server asks for the Aadhaar of an Indian candidate (an empty nationality counts as Indian). */
const isIndian = (nationality: unknown) => ["", "indian", "india"].includes(text(nationality).toLowerCase());

function ageOn(dob: string, now: Date): number {
  const d = new Date(dob);
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age -= 1;
  return age;
}

function addressProblems(
  out: Problems,
  key: "currentAddress" | "permanentAddress",
  a: Partial<OnboardingAddress> = {},
) {
  if (!text(a.line1)) out[`${key}.line1`] = "vRequired";
  if (!text(a.city)) out[`${key}.city`] = "vRequired";
  if (!text(a.state)) out[`${key}.state`] = "vRequired";
  if (!text(a.pincode)) out[`${key}.pincode`] = "vRequired";
  else if (!isPincode(a.pincode)) out[`${key}.pincode`] = "vPincode";
}

/** The light checks of one step: field -> the message key. Empty when the step is fine. */
export function stepProblems(key: StepKey, drafts: Drafts, now = new Date()): Problems {
  const out: Problems = {};
  const p = drafts.personal;
  switch (key) {
    case "personal": {
      if (text(p.fullName).length < 2) out.fullName = "vRequired";
      if (!text(p.dateOfBirth)) out.dateOfBirth = "vRequired";
      else if (!isDate(p.dateOfBirth)) out.dateOfBirth = "vDate";
      else {
        const age = ageOn(text(p.dateOfBirth), now);
        if (age < 16 || age > 75) out.dateOfBirth = "vAge";
      }
      if (!text(p.gender)) out.gender = "vRequired";
      break;
    }
    case "contact": {
      if (!text(p.mobile)) out.mobile = "vRequired";
      else if (!isMobile(p.mobile)) out.mobile = "vMobile";
      if (text(p.alternateMobile) && !isMobile(p.alternateMobile)) out.alternateMobile = "vMobile";
      if (text(p.personalEmail) && !EMAIL_RE.test(text(p.personalEmail))) out.personalEmail = "vEmail";
      addressProblems(out, "currentAddress", p.currentAddress);
      if (p.permanentSame === false) addressProblems(out, "permanentAddress", p.permanentAddress);
      break;
    }
    case "emergency": {
      const e = drafts.emergency;
      if (!text(e.name)) out.name = "vRequired";
      if (!text(e.relation)) out.relation = "vRequired";
      if (!text(e.phone)) out.phone = "vRequired";
      else if (!isMobile(e.phone)) out.phone = "vMobile";
      break;
    }
    case "education": {
      // the server's rule: a qualification is its level and its course or institution; the year is checked when given
      const rows = drafts.education.filter((r) => !blankRow(r));
      if (rows.length === 0) out.items = "vOneEducation";
      drafts.education.forEach((r, i) => {
        if (blankRow(r)) return;
        if (!text(r.level)) out[`items.${i}.level`] = "vRequired";
        if (!text(r.institution) && !text(r.course)) out[`items.${i}.institution`] = "vRequired";
        const y = Number(r.yearOfPassing);
        if (r.yearOfPassing && (!Number.isInteger(y) || y < 1950 || y > now.getFullYear() + 1))
          out[`items.${i}.yearOfPassing`] = "vYear";
      });
      break;
    }
    case "experience": {
      const rows = drafts.experience.filter((r) => !blankRow(r));
      if (rows.length === 0) out.items = "vOneExperience";
      drafts.experience.forEach((r, i) => {
        if (blankRow(r)) return;
        if (!text(r.company)) out[`items.${i}.company`] = "vRequired";
        if (!text(r.fromDate)) out[`items.${i}.fromDate`] = "vRequired";
        else if (!isDate(r.fromDate)) out[`items.${i}.fromDate`] = "vDate";
        if (text(r.toDate) && isDate(r.toDate) && isDate(r.fromDate) && text(r.toDate) < text(r.fromDate))
          out[`items.${i}.toDate`] = "vToBeforeFrom";
      });
      break;
    }
    case "bank": {
      const b = drafts.bank;
      if (b.masked) break; // locked: shown hidden, nothing to check
      if (!text(b.accountHolder)) out.accountHolder = "vRequired";
      if (!text(b.bankName)) out.bankName = "vRequired";
      if (!text(b.accountNumber)) out.accountNumber = "vRequired";
      else if (!/^\d{6,20}$/.test(digits(b.accountNumber))) out.accountNumber = "vAccount";
      if (!text(b.ifsc)) out.ifsc = "vRequired";
      else if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(text(b.ifsc).toUpperCase())) out.ifsc = "vIfsc";
      break;
    }
    case "statutory": {
      const s = drafts.statutory;
      if (s.masked) break;
      if (!text(s.aadhaarNumber)) {
        if (isIndian(p.nationality)) out.aadhaarNumber = "vRequired";
      } else if (!/^\d{12}$/.test(digits(s.aadhaarNumber))) out.aadhaarNumber = "vAadhaar";
      if (text(s.panNumber) && !/^[A-Z]{5}\d{4}[A-Z]$/.test(text(s.panNumber).toUpperCase())) out.panNumber = "vPan";
      if (text(s.uanNumber) && !/^\d{12}$/.test(digits(s.uanNumber))) out.uanNumber = "vUan";
      if (text(s.esiNumber) && !/^(\d{10}|\d{17})$/.test(digits(s.esiNumber))) out.esiNumber = "vEsi";
      break;
    }
    default:
      break;
  }
  return out;
}

/** A mandatory document still without a file (or sent back for correction). */
export const documentMissing = (d: PortalDocumentState) =>
  d.requirement === "mandatory" && (d.status === "missing" || d.status === "correction");

export type MissingStep = { step: StepKey; labels: string[]; problems: number };

/**
 * What still stands before submitting, per step: the server's `missing` list (what submit would refuse: it knows the
 * saved values) joined with the page's own checks of the editable steps (formats typed but not saved yet).
 */
export function missingItems(state: OnboardingPortalState, drafts: Drafts): MissingStep[] {
  const out: MissingStep[] = [];
  const server = state.missing ?? [];
  for (const { key } of visibleSteps(state)) {
    if (key === "review" || key === COMPANY_STEP) continue;
    const labels = server.filter((m) => m.step === key).map((m) => m.label);
    if (key === "documents") {
      const local = (state.documents ?? [])
        .filter((d) => d.editable !== false && documentMissing(d))
        .map((d) => d.label);
      const all = Array.from(new Set([...labels, ...local]));
      if (all.length) out.push({ step: key, labels: all, problems: all.length });
      continue;
    }
    const local = stepEditable(state, key) ? Object.keys(stepProblems(key, drafts)).length : 0;
    if (labels.length || local) out.push({ step: key, labels, problems: Math.max(labels.length, local) });
  }
  return out;
}

// ── files ──

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const OK_EXT = ["pdf", "jpg", "jpeg", "png", "heic", "heif", "webp"];
/** Photos above this are shrunk in the browser before they go up. */
export const COMPRESS_ABOVE_BYTES = 1.2 * 1024 * 1024;

export const extensionOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** A file the portal may send: null when fine, else the message key. The photograph must be a picture. */
export function fileProblem(file: File, photoOnly = false): PortalStringKey | null {
  const ext = extensionOf(file.name);
  const isPdf = file.type === "application/pdf" || ext === "pdf";
  const isImage = file.type.startsWith("image/") || ["jpg", "jpeg", "png", "heic", "heif", "webp"].includes(ext);
  if (!OK_EXT.includes(ext) && !isPdf && !isImage) return "badType";
  if (photoOnly && !isImage) return "photoOnly";
  return null;
}

function dataUrlToFile(dataUrl: string, name: string): File {
  const [head, body] = dataUrl.split(",");
  const type = /data:([^;]+)/.exec(head)?.[1] ?? "image/jpeg";
  const bytes = atob(body);
  const array = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) array[i] = bytes.charCodeAt(i);
  return new File([array], name, { type });
}

/** A HEIC / HEIF / WebP picture: the server takes only JPG / PNG / PDF, so it is always turned into a JPEG first. */
const mustConvert = (file: File) =>
  /^image\/(heic|heif|webp)$/.test(file.type) || ["heic", "heif", "webp"].includes(extensionOf(file.name));

/**
 * A photo made ready for upload: a HEIC / HEIF / WebP picture is turned into a JPEG; a large JPEG / PNG is shrunk to a JPEG
 * of at most `maxSide` px (a 4-8 MB phone photo becomes a few hundred KB). A PDF or a small JPG / PNG goes as it is. If
 * the browser cannot read the picture (HEIC outside Safari) or it takes too long, the original goes and the server says
 * what to do.
 */
export async function prepareUpload(file: File, maxSide = 1800): Promise<File> {
  const convert = mustConvert(file);
  const shrink = /^image\/(jpeg|png)$/.test(file.type) && file.size > COMPRESS_ABOVE_BYTES;
  if (!convert && !shrink) return file;
  try {
    const dataUrl = await Promise.race([
      compressImageToDataUrl(file.type ? file : new File([file], file.name, { type: "image/heic" }), {
        maxWidth: maxSide,
        maxHeight: maxSide,
        quality: 0.82,
        format: "image/jpeg",
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("slow")), 10_000)),
    ]);
    const base = file.name.replace(/\.[^.]+$/, "") || "photo";
    const out = dataUrlToFile(dataUrl, `${base}.jpg`);
    return convert || out.size < file.size ? out : file;
  } catch {
    return file;
  }
}
