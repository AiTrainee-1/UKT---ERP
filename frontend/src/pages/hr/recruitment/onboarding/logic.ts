// Staff Onboarding's own rules on the HR side (Phase 2, 2026-11-28): the status words, tones and owners (the owner's table),
// the Overview tiles, a candidate's progress figures, what may be done in each status, the New candidate form's checks and
// the document requirement preview. Pure, so they are tested without the pages.
import { isHrAutomationQuery, isOnboardingQuery } from "@/lib/api-client/custom-hooks";
import type {
  DocumentRequirement,
  DocumentStatus,
  ExperienceType,
  IssuedLetter,
  NewOnboardingCandidateInput,
  OnboardingActionKey,
  OnboardingCandidateDetail,
  OnboardingCandidateRow,
  OnboardingDocument,
  OnboardingDocumentRule,
  OnboardingOverview,
  OnboardingSectionState,
  OnboardingStatus,
  OnboardingTileKey,
  RecruitmentSource,
  SectionStatus,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";

/** Every query the onboarding pages read (their own and the engine's emails, queue, letters and activity). */
export const isOnboardingPageQuery = (q: { queryKey: readonly unknown[] }) =>
  isOnboardingQuery(q) || isHrAutomationQuery(q);

// ── statuses ──

export const STATUS_LABEL: Record<OnboardingStatus, string> = {
  registered: "Registered",
  invitation_sent: "Invitation sent",
  portal_accessed: "Portal opened",
  in_progress: "Form in progress",
  submitted: "Submitted",
  under_verification: "Under verification",
  correction_required: "Correction required",
  resubmitted: "Resubmitted",
  verified: "Verified",
  letters_issued: "Letters issued",
  acknowledgement_pending: "Acknowledgement pending",
  ready_to_join: "Ready to join",
  joined: "Joined",
  ready_for_approval: "Ready for final approval",
  inserted: "Inserted into HRMS",
  cancelled: "Cancelled",
  did_not_join: "Did not join",
};

export const STATUS_ORDER = Object.keys(STATUS_LABEL) as OnboardingStatus[];

export const STATUS_TONE: Record<OnboardingStatus, Tone> = {
  registered: "neutral",
  invitation_sent: "info",
  portal_accessed: "info",
  in_progress: "info",
  submitted: "accent",
  under_verification: "accent",
  correction_required: "warning",
  resubmitted: "accent",
  verified: "success",
  letters_issued: "info",
  acknowledgement_pending: "caution",
  ready_to_join: "success",
  joined: "success",
  ready_for_approval: "accent",
  inserted: "success",
  cancelled: "neutral",
  did_not_join: "danger",
};

/** Who has to act in each status (the owner's table). */
export const STATUS_OWNER: Record<OnboardingStatus, string> = {
  registered: "HR",
  invitation_sent: "System",
  portal_accessed: "Candidate",
  in_progress: "Candidate",
  submitted: "HR",
  under_verification: "HR",
  correction_required: "Candidate",
  resubmitted: "HR",
  verified: "HR",
  letters_issued: "System / HR",
  acknowledgement_pending: "Candidate",
  ready_to_join: "Candidate",
  joined: "HR",
  ready_for_approval: "HR",
  inserted: "Completed",
  cancelled: "Closed",
  did_not_join: "Closed",
};

/** What is waiting in each status, in a sentence (the header's "Pending" line). */
export const STATUS_NEXT: Record<OnboardingStatus, string> = {
  registered: "The invitation is about to go out",
  invitation_sent: "Waiting for the candidate to open the portal",
  portal_accessed: "Waiting for the candidate to fill the form",
  in_progress: "Waiting for the candidate to submit",
  submitted: "Verify the details and documents",
  under_verification: "Finish verifying the details and documents",
  correction_required: "Waiting for the candidate's corrections",
  resubmitted: "Verify the corrected items",
  verified: "Issue the company letters",
  letters_issued: "Waiting for the candidate to accept the letters",
  acknowledgement_pending: "Waiting for the candidate to accept the letters",
  ready_to_join: "Confirm the joining date when the candidate joins",
  joined: "Complete the final checks",
  ready_for_approval: "Approve and insert into HRMS",
  inserted: "Finish the follow-up tasks",
  cancelled: "Closed",
  did_not_join: "Closed",
};

export const statusLabel = (status: string | null | undefined): string =>
  status ? (STATUS_LABEL[status as OnboardingStatus] ?? status) : "—";

export const CLOSED: readonly OnboardingStatus[] = ["inserted", "cancelled", "did_not_join"];
export const PRE_SUBMIT: readonly OnboardingStatus[] = [
  "registered",
  "invitation_sent",
  "portal_accessed",
  "in_progress",
];
export const UNDER_REVIEW: readonly OnboardingStatus[] = ["submitted", "under_verification", "resubmitted"];
export const POST_VERIFY: readonly OnboardingStatus[] = [
  "verified",
  "letters_issued",
  "acknowledgement_pending",
  "ready_to_join",
  "joined",
  "ready_for_approval",
];
/** HR may verify sections / documents and ask for corrections. */
export const REVIEWABLE: readonly OnboardingStatus[] = [...UNDER_REVIEW, "correction_required", ...POST_VERIFY];

/** The status queues of the module's tabs (the server reads a comma list). */
export const VERIFICATION_STATUSES = UNDER_REVIEW.join(",");
export const LETTER_STATUSES = POST_VERIFY.join(",");
export const APPROVAL_STATUSES = ["joined", "ready_for_approval"].join(",");

export const isClosed = (status: string) => (CLOSED as readonly string[]).includes(status);

// ── the Overview tiles ──

export const TILE_STATUSES: Record<OnboardingTileKey, readonly OnboardingStatus[]> = {
  awaitingSubmission: PRE_SUBMIT,
  underVerification: UNDER_REVIEW,
  correctionRequired: ["correction_required"],
  readyToInsert: ["ready_for_approval"],
  onboarded: ["inserted"],
};

export type Tiles = Record<OnboardingTileKey | "total" | "overdue", number>;

/** The seven figures of the Overview: the server's tiles, else added up from the counts per status. */
export function tilesOf(overview: OnboardingOverview | undefined): Tiles {
  const counts = overview?.counts ?? {};
  const sum = (statuses: readonly string[]) => statuses.reduce((n, s) => n + (Number(counts[s]) || 0), 0);
  const tile = (key: OnboardingTileKey) => overview?.tiles?.[key] ?? sum(TILE_STATUSES[key]);
  return {
    total: overview?.tiles?.total ?? counts.total ?? sum(STATUS_ORDER),
    awaitingSubmission: tile("awaitingSubmission"),
    underVerification: tile("underVerification"),
    correctionRequired: tile("correctionRequired"),
    readyToInsert: tile("readyToInsert"),
    onboarded: tile("onboarded"),
    overdue: overview?.tiles?.overdue ?? counts.overdue ?? 0,
  };
}

// ── words ──

export const SOURCE_LABEL: Record<RecruitmentSource, string> = {
  naukri: "Naukri",
  indeed: "Indeed",
  linkedin: "LinkedIn",
  referral: "Referral",
  walk_in: "Walk-in",
  campus: "Campus",
  consultant: "Consultant",
  other: "Other",
};
export const SOURCES = Object.keys(SOURCE_LABEL) as RecruitmentSource[];
export const sourceLabel = (s: string | null | undefined) => (s ? (SOURCE_LABEL[s as RecruitmentSource] ?? s) : "—");

export const EXPERIENCE_LABEL: Record<ExperienceType, string> = { fresher: "Fresher", experienced: "Experienced" };

export const REQUIREMENT_LABEL: Record<DocumentRequirement, string> = {
  mandatory: "Mandatory",
  optional: "Optional",
  not_applicable: "Not applicable",
};
export const REQUIREMENTS = Object.keys(REQUIREMENT_LABEL) as DocumentRequirement[];

export const DOCUMENT_STATUS_LABEL: Record<DocumentStatus, string> = {
  missing: "Not uploaded",
  uploaded: "Waiting review",
  verified: "Verified",
  correction: "Needs correction",
  waived: "Waived",
};
export const DOCUMENT_STATUS_TONE: Record<DocumentStatus, Tone> = {
  missing: "neutral",
  uploaded: "info",
  verified: "success",
  correction: "warning",
  waived: "neutral",
};

export const SECTION_STATUS_LABEL: Record<SectionStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  submitted: "Waiting review",
  verified: "Verified",
  correction: "Needs correction",
};
export const SECTION_STATUS_TONE: Record<SectionStatus, Tone> = {
  not_started: "neutral",
  in_progress: "info",
  submitted: "info",
  verified: "success",
  correction: "warning",
};

export const SECTION_LABEL: Record<string, string> = {
  personal: "Personal details",
  emergency: "Emergency contact",
  education: "Education",
  experience: "Experience",
  bank: "Bank details",
  statutory: "Statutory details",
};

export const candidateName = (row: Pick<OnboardingCandidateRow, "firstName" | "lastName" | "name">): string =>
  row.name?.trim() || [row.firstName, row.lastName].filter(Boolean).join(" ").trim() || "—";

/** "1 Dec 2026" (a date the server sends as YYYY-MM-DD, read as that calendar day). */
export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** Whole days from `iso` to now (0 for today); null without a date. */
export function daysSince(iso: string | null | undefined, now = new Date()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

export const daysText = (n: number | null | undefined): string =>
  n == null ? "—" : n === 0 ? "Today" : `${n} ${n === 1 ? "day" : "days"}`;

/** "₹30,000". */
export function rupees(value: string | number | null | undefined): string {
  const n = typeof value === "string" ? Number(value) : value;
  if (n == null || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

// ── progress ──

export type Progress = {
  profilePercent: number;
  documentsVerified: number;
  documentsTotal: number;
  lettersAccepted: number;
  lettersTotal: number;
};

/** Documents that count (the server's rule): applicable, and mandatory or uploaded. */
export const countedDocuments = (docs: readonly OnboardingDocument[]) =>
  docs.filter(
    (d) =>
      d.applicable !== false &&
      d.requirement !== "not_applicable" &&
      (d.requirement === "mandatory" || d.status !== "missing"),
  );

/** Letters that need the candidate's acceptance (revoked ones left out). */
export const lettersNeedingAck = (letters: readonly IssuedLetter[]) =>
  letters.filter((l) => !l.revokedAt && l.ackStatus !== "not_required" && l.requiresAck !== false);

/** The header's figures: the server's, else worked out from the sections, documents and letters. */
export function progressOf(detail: OnboardingCandidateDetail): Progress {
  const p: Partial<Progress> = detail.candidate.progress ?? {};
  const sections = detail.sections.filter((s) => s.applicable !== false);
  const filled = sections.filter((s) => s.status === "submitted" || s.status === "verified").length;
  const docs = countedDocuments(detail.documents);
  const letters = lettersNeedingAck(detail.letters);
  return {
    profilePercent: p.profilePercent ?? (sections.length ? Math.round((filled / sections.length) * 100) : 0),
    documentsVerified:
      p.documentsVerified ?? docs.filter((d) => d.status === "verified" || d.status === "waived").length,
    documentsTotal: p.documentsTotal ?? docs.length,
    lettersAccepted: p.lettersAccepted ?? letters.filter((l) => l.ackStatus === "accepted").length,
    lettersTotal: p.lettersTotal ?? letters.length,
  };
}

/** The items a correction request would send now (the server's rule): sections and documents marked "Needs
 *  correction", and extra documents asked for and not uploaded yet; what the open request already holds is left out. */
export function pendingCorrections(
  detail: OnboardingCandidateDetail,
): { kind: string; label: string; reason: string }[] {
  const open = detail.corrections.find((c) => !c.resolvedAt);
  const alreadySent = new Set((open?.items ?? []).map((i) => `${i.kind}:${i.key}`));
  const out: { kind: string; label: string; reason: string }[] = [];
  for (const s of detail.sections)
    if (s.status === "correction" && !alreadySent.has(`section:${s.key}`))
      out.push({ kind: "section", label: s.label || SECTION_LABEL[s.key] || s.key, reason: s.remark });
  for (const d of detail.documents)
    if (
      (d.status === "correction" || (d.requestedExtra && d.status === "missing")) &&
      !alreadySent.has(`document:${d.key}`)
    )
      out.push({ kind: "document", label: d.label, reason: d.remark });
  return out;
}

// ── what may be done now ──

/** The server's allowed actions (allowedActions), else the status's own rules. "reveal" is not one of them: it is open
 *  whenever HR may verify. */
export function allowed(detail: OnboardingCandidateDetail, action: OnboardingActionKey | "reveal"): boolean {
  if (action === "reveal") return true;
  const a = detail.allowedActions;
  if (a && typeof a[action] === "boolean") return a[action] as boolean;
  const status = detail.candidate.status;
  const closed = isClosed(status);
  switch (action) {
    case "edit":
    case "cancel":
    case "requestDocument":
    case "editEmployment":
    case "confirmSalary":
      return !closed;
    case "resendInvitation":
      return !closed && (PRE_SUBMIT.includes(status) || status === "correction_required");
    case "review":
    case "requestCorrections":
      return REVIEWABLE.includes(status);
    case "issueLetters":
      return POST_VERIFY.includes(status);
    case "confirmJoining":
      return ["letters_issued", "acknowledgement_pending", "ready_to_join", "joined"].includes(status);
    case "insert":
      return status === "ready_for_approval" || status === "joined";
    case "reopen":
      return status === "cancelled" || status === "did_not_join";
    default:
      return false;
  }
}

/** Every final check passes (the button stays off until then; the server decides again). */
export const allChecksPass = (checks: readonly { ok: boolean }[] | undefined) =>
  !!checks && checks.length > 0 && checks.every((c) => c.ok);

// ── the New candidate form ──

export type NewCandidateForm = {
  name: string;
  email: string;
  phone: string;
  code: string;
  branchId: string;
  departmentId: string;
  designationId: string;
  source: RecruitmentSource;
  sourceDetail: string;
  experienceType: ExperienceType;
  joiningDate: string;
  submissionDays: string;
  notes: string;
};

export const EMPTY_NEW_CANDIDATE: NewCandidateForm = {
  name: "",
  email: "",
  phone: "",
  code: "",
  branchId: "",
  departmentId: "",
  designationId: "",
  source: "naukri",
  sourceDetail: "",
  experienceType: "fresher",
  joiningDate: "",
  submissionDays: "",
  notes: "",
};

const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;
/** An Indian mobile: 10 digits starting 6-9 (a +91 / 0 in front and spaces are allowed). */
export const normalisePhone = (raw: string): string => {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits;
};
export const isMobile = (raw: string) => /^[6-9]\d{9}$/.test(normalisePhone(raw));
export const isCode = (raw: string) => /^[A-Za-z0-9-]{2,20}$/.test(raw.trim());

/** "Arun Kumar" -> first "Arun", last "Kumar"; one word is the first name. */
export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] ?? "", lastName: "" };
  return { firstName: parts.slice(0, -1).join(" "), lastName: parts[parts.length - 1] };
}

export type NewCandidateProblems = Partial<Record<keyof NewCandidateForm, string>>;

export function newCandidateProblems(
  form: NewCandidateForm,
  opts: { codeTaken?: string | null; needsBranch?: boolean; today?: string } = {},
): NewCandidateProblems {
  const out: NewCandidateProblems = {};
  if (form.name.trim().length < 2) out.name = "Write the candidate's name.";
  if (!EMAIL_RE.test(form.email.trim())) out.email = "Write a valid email address: the invitation goes there.";
  if (!isMobile(form.phone)) out.phone = "Write a 10-digit mobile number.";
  if (!isCode(form.code)) out.code = "2 to 20 letters, digits or dashes.";
  else if (opts.codeTaken) out.code = opts.codeTaken;
  if (opts.needsBranch && !form.branchId) out.branchId = "Choose the working unit.";
  if (!form.departmentId) out.departmentId = "Choose the department.";
  if (!form.designationId) out.designationId = "Choose the designation.";
  if (!form.joiningDate) out.joiningDate = "Choose the expected joining date.";
  else if (opts.today && form.joiningDate < opts.today) out.joiningDate = "The joining date has already passed.";
  if (form.submissionDays.trim()) {
    const n = Number(form.submissionDays);
    if (!Number.isInteger(n) || n < 1 || n > 30) out.submissionDays = "A whole number from 1 to 30 days.";
  }
  return out;
}

/** The body of POST /api/onboarding/candidates. */
export function newCandidateBody(
  form: NewCandidateForm,
  overrides: Record<string, DocumentRequirement>,
): NewOnboardingCandidateInput {
  const { firstName, lastName } = splitName(form.name);
  const docs = Object.entries(overrides).map(([key, requirement]) => ({ key, requirement }));
  return {
    firstName,
    lastName,
    email: form.email.trim(),
    phone: normalisePhone(form.phone),
    proposedEmployeeCode: form.code.trim(),
    branchId: form.branchId ? Number(form.branchId) : null,
    departmentId: form.departmentId ? Number(form.departmentId) : null,
    designationId: form.designationId ? Number(form.designationId) : null,
    recruitmentSource: form.source,
    sourceDetail: form.sourceDetail.trim(),
    experienceType: form.experienceType,
    expectedJoiningDate: form.joiningDate || null,
    ...(form.submissionDays.trim() ? { submissionDays: Number(form.submissionDays) } : {}),
    ...(docs.length ? { documents: docs } : {}),
    notes: form.notes.trim(),
  };
}

/** The documents a candidate of this kind will be asked for: Settings' requirement, HR's override on top. */
export function documentPreview(
  rules: readonly OnboardingDocumentRule[],
  experienceType: ExperienceType,
  overrides: Record<string, DocumentRequirement> = {},
): { key: string; label: string; requirement: DocumentRequirement; changed: boolean; helpText?: string }[] {
  return rules.map((r) => {
    const base = r[experienceType] ?? "optional";
    const requirement = overrides[r.key] ?? base;
    return { key: r.key, label: r.label, requirement, changed: requirement !== base, helpText: r.helpText };
  });
}

/** "YYYY-MM-DD" of today (the machine's calendar day). */
export function todayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Sections in the portal's order, with the experience section left out for a fresher. */
export const SECTION_ORDER = ["personal", "emergency", "education", "experience", "bank", "statutory"] as const;

export function orderedSections(
  sections: readonly OnboardingSectionState[],
  experienceType: ExperienceType,
): OnboardingSectionState[] {
  const byKey = new Map(sections.map((s) => [s.key, s]));
  return SECTION_ORDER.map(
    (k) => byKey.get(k) ?? { key: k, status: "not_started" as SectionStatus, remark: "", locked: false },
  ).filter((s) =>
    s.applicable === false
      ? false
      : !(experienceType === "fresher" && s.key === "experience" && s.status === "not_started"),
  );
}

/** The ten final checks with the house words ("Department Head", never "HOD"). */
export const checkLabel = (check: { key: string; label: string }): string =>
  check.key === "department_hod"
    ? "Department and Department Head assigned"
    : check.label.replace(/\bHOD\b/g, "Department Head");
