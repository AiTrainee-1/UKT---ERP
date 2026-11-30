// onboarding: Staff Onboarding Automation (Phase 2, 2026-11-28), see ./index.ts.
//
// HR side: backend/api/onboarding/ under /api/onboarding/ (require_hr, branch-scoped by the candidate's unit; permission
// nodes `recruitment.onboarding` and its parts .candidates .verification .letters .approval .email .history; the insert
// needs the approval right `onboarding_insert`; the settings are `recruitment.settings`).
// Candidate side: the public portal /api/portal/onboarding/<token>/..., called WITHOUT the HR login: the phase 1
// `portalFetch` (credentials "omit", no Authorization) with the session from the OTP gate in X-Portal-Session.
//
// Everything builds on the HR Automation engine (./hr-automation.ts): emails, queue jobs, issued letters and activity keep
// that file's types; nothing of it is copied here.
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError, customFetch, getApiOrigin } from "../custom-fetch";
import {
  invalidateHrAutomation,
  portalFetch,
  type AutomationActivityEntry,
  type HrEmailRow,
  type HrQueueJob,
  type IssuedLetter,
} from "./hr-automation";

const BASE = "/api/onboarding";

// ── The vocabulary (backend/api/onboarding/constants.py) ─────────────────────

export type OnboardingStatus =
  | "registered"
  | "invitation_sent"
  | "portal_accessed"
  | "in_progress"
  | "submitted"
  | "under_verification"
  | "correction_required"
  | "resubmitted"
  | "verified"
  | "letters_issued"
  | "acknowledgement_pending"
  | "ready_to_join"
  | "joined"
  | "ready_for_approval"
  | "inserted"
  | "cancelled"
  | "did_not_join";

export type RecruitmentSource =
  "naukri" | "indeed" | "linkedin" | "referral" | "walk_in" | "campus" | "consultant" | "other";

export type ExperienceType = "fresher" | "experienced";
export type DocumentRequirement = "mandatory" | "optional" | "not_applicable";
export type DocumentStatus = "missing" | "uploaded" | "verified" | "correction" | "waived";
export type SectionKey = "personal" | "emergency" | "education" | "experience" | "bank" | "statutory";
export type SectionStatus = "not_started" | "in_progress" | "submitted" | "verified" | "correction";
export type ReviewDecision = "verified" | "correction" | "waived";
export type PortalLanguage = "en" | "ta";
export type RevealField = "aadhaar" | "pan" | "account";

/** The keys every query of the module starts with, so one call refreshes them all after a change. */
export const isOnboardingQuery = (q: { queryKey: readonly unknown[] }) =>
  typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(BASE);

/** A change to a candidate moves its emails, queue, letters and activity too: both modules' lists are refreshed. */
export const invalidateOnboarding = (client: QueryClient) =>
  Promise.all([client.invalidateQueries({ predicate: isOnboardingQuery }), invalidateHrAutomation(client)]);

function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** The server's own sentence for a refusal ({error} / {detail}), else `fallback`. */
export function onboardingErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown } | null;
    if (data && typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (data && typeof data.detail === "string" && data.detail.trim()) return data.detail.trim();
    if (err.status === 403) return "Your role may not do this.";
    if (err.status === 423) return "This part is locked.";
  }
  return fallback;
}

/** The refusal's machine code ({code} on the body: code_taken, duplicate, not_ready, ...), or null. */
export function onboardingErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { code?: unknown } | null;
  return data && typeof data.code === "string" ? data.code : null;
}

/** The reasons a refusal lists (a failed insert's checks, a submit's missing fields): their sentences. */
export function onboardingErrorReasons(err: unknown): string[] {
  if (!(err instanceof ApiError)) return [];
  const data = (err.data ?? null) as Record<string, unknown> | null;
  if (!data) return [];
  const out: string[] = [];
  for (const key of ["reasons", "missing", "checks", "problems"]) {
    const list = data[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === "string" && item.trim()) out.push(item.trim());
      else if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        // a check that passed is not a reason
        if (o.ok === true) continue;
        const sentence = [o.label, o.detail, o.reason, o.message].find((v) => typeof v === "string" && v.trim());
        if (typeof sentence === "string") out.push(sentence.trim());
      }
    }
  }
  return out;
}

// ── Lists ──────────────────────────────────────────────────────────────────────

/** The next automatic email of a candidate, as the rows show it. */
export type OnboardingNextEmail = { id: number; emailType: string; label: string; dueAt: string | null } | null;

export type OnboardingRef = { id: number; name: string };
export type OnboardingUnitRef = { id: number; name: string; unit?: string | null };
export type OnboardingDesignationRef = { id: number; title: string };

/** A candidate's progress figures (rows and detail). */
export type OnboardingProgress = {
  profilePercent: number;
  documentsVerified: number;
  documentsTotal: number;
  lettersAccepted: number;
  lettersTotal: number;
};

/** One candidate as the lists show it (serializers.candidate_row). */
export type OnboardingCandidateRow = {
  id: number;
  refNo: string;
  firstName: string;
  lastName: string;
  name: string;
  email: string;
  phone: string;
  proposedEmployeeCode: string;
  branch: OnboardingUnitRef | null;
  department: OnboardingRef | null;
  designation: OnboardingDesignationRef | null;
  recruitmentSource: RecruitmentSource | string;
  sourceDetail: string;
  experienceType: ExperienceType;
  expectedJoiningDate: string | null;
  submissionDeadline: string | null;
  status: OnboardingStatus;
  statusLabel: string;
  /** Who has to act now (HR / System / Candidate ...). */
  statusOwner: string;
  statusChangedAt: string | null;
  daysInStage: number;
  overdue: boolean;
  /** What is waiting, in a sentence ("Verify the submitted details"). */
  pendingAction: string;
  createdAt: string | null;
  createdBy?: string;
  invitedAt: string | null;
  firstOpenedAt: string | null;
  submittedAt: string | null;
  verifiedAt: string | null;
  joinedAt: string | null;
  insertedAt: string | null;
  insertedBy: string | null;
  employeeId: number | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  /** An employee with the same phone / email / Aadhaar exists (a rejoining warning, never a block). */
  rejoining: boolean;
  nextEmail: OnboardingNextEmail;
  /** Left out of the History rows. */
  progress?: OnboardingProgress;
  /** History rows only. */
  employeeCode?: string | null;
  closedAt?: string | null;
};

export type OnboardingCandidateList = {
  items: OnboardingCandidateRow[];
  total: number;
  /** Candidates per status, plus overdue / total / open (the filters' figures). */
  counts?: Record<string, number>;
  page?: number;
  pageSize?: number;
};

export type OnboardingCandidateFilters = {
  /** One status, or several joined by commas (a queue: "submitted,under_verification,resubmitted"). */
  status?: string;
  q?: string;
  department?: number | null;
  branch?: number | null;
  source?: string;
  overdue?: boolean;
  page: number;
  pageSize: number;
};

export const onboardingCandidatesKey = (filters: OnboardingCandidateFilters) =>
  [`${BASE}/candidates`, filters] as const;

export const useOnboardingCandidates = (filters: OnboardingCandidateFilters, enabled = true) =>
  useQuery<OnboardingCandidateList>({
    queryKey: onboardingCandidatesKey(filters),
    queryFn: () =>
      customFetch<OnboardingCandidateList>(
        `${BASE}/candidates${qs({
          status: filters.status,
          q: filters.q?.trim(),
          department: filters.department,
          branch: filters.branch,
          source: filters.source,
          overdue: filters.overdue ? "true" : undefined,
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
    placeholderData: (previous) => previous,
  });

export type OnboardingHistoryStatus = "inserted" | "cancelled" | "did_not_join";

export type OnboardingHistoryFilters = {
  status?: OnboardingHistoryStatus | "";
  q?: string;
  page: number;
  pageSize: number;
};

export const useOnboardingHistory = (filters: OnboardingHistoryFilters, enabled = true) =>
  useQuery<OnboardingCandidateList>({
    queryKey: [`${BASE}/history`, filters],
    queryFn: () =>
      customFetch<OnboardingCandidateList>(
        `${BASE}/history${qs({
          status: filters.status,
          q: filters.q?.trim(),
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
    placeholderData: (previous) => previous,
  });

// ── Overview ──────────────────────────────────────────────────────────────────

export type OnboardingPendingAction = {
  candidateId: number;
  refNo: string;
  name: string;
  status: OnboardingStatus;
  statusLabel: string;
  /** What is waiting ("Verify the submitted details", "Follow up: overdue"). */
  action: string;
  since: string | null;
  daysInStage: number;
  overdue: boolean;
};

type WithCandidate = { candidateRefNo?: string; candidateName?: string };

export type OnboardingOverview = {
  /** Candidates per status, plus overdue / total / open. */
  counts: Record<string, number>;
  /** The Overview tiles: total, overdue, awaitingSubmission, underVerification, correctionRequired, readyToInsert,
   *  onboarded. */
  tiles?: Partial<Record<OnboardingTileKey | "total" | "overdue", number>>;
  pendingActions: OnboardingPendingAction[];
  recentActivity?: (AutomationActivityEntry & WithCandidate)[];
  upcomingEmails?: (HrQueueJob & WithCandidate)[];
};

export type OnboardingTileKey =
  "awaitingSubmission" | "underVerification" | "correctionRequired" | "readyToInsert" | "onboarded";

export const useOnboardingOverview = (enabled = true) =>
  useQuery<OnboardingOverview>({
    queryKey: [`${BASE}/overview`],
    queryFn: () => customFetch<OnboardingOverview>(`${BASE}/overview`),
    enabled,
  });

/** An active Department Head the employment form may choose as the reporting manager (GET onboarding/department-heads,
 *  2026-11-28: needs only onboarding access, not User Management). */
export type OnboardingDepartmentHead = {
  employeeId: number;
  name: string;
  employeeCode: string;
  department: string | null;
  departments: { id: number; name: string }[];
};

export const useOnboardingDepartmentHeads = (enabled = true) =>
  useQuery<OnboardingDepartmentHead[]>({
    queryKey: [`${BASE}/department-heads`],
    queryFn: () => customFetch<OnboardingDepartmentHead[]>(`${BASE}/department-heads`),
    enabled,
    staleTime: 5 * 60_000,
  });

// ── Registration ──────────────────────────────────────────────────────────────

export type OnboardingDocumentOverride = { key: string; requirement: DocumentRequirement };

export type NewOnboardingCandidateInput = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  proposedEmployeeCode: string;
  branchId: number | null;
  departmentId: number | null;
  designationId: number | null;
  recruitmentSource: RecruitmentSource;
  sourceDetail: string;
  experienceType: ExperienceType;
  expectedJoiningDate: string | null;
  submissionDays?: number;
  documents?: OnboardingDocumentOverride[];
  notes: string;
};

/** 201: the new candidate's details; 409 `code_taken` / `duplicate` with the server's sentence. */
export const useCreateOnboardingCandidate = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: NewOnboardingCandidateInput) =>
      customFetch<OnboardingCandidateDetail>(`${BASE}/candidates`, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => invalidateOnboarding(client),
  });
};

export type OnboardingCodeCheck = { available: boolean; reason?: string | null };

/** Is a proposed employee code free (not an employee's, not reserved by another open candidate)? `candidateId` leaves
 *  that candidate's own reservation out. */
export const useOnboardingCodeCheck = (code: string, enabled = true, candidateId?: number | null) =>
  useQuery<OnboardingCodeCheck>({
    queryKey: [`${BASE}/candidates/check-code`, code, candidateId ?? null],
    queryFn: ({ signal }) =>
      customFetch<OnboardingCodeCheck>(`${BASE}/candidates/check-code${qs({ code, candidateId })}`, { signal }),
    enabled: enabled && code.trim().length > 0,
    staleTime: 15_000,
    retry: false,
  });

// ── One candidate ─────────────────────────────────────────────────────────────

export type OnboardingAddress = {
  line1: string;
  line2: string;
  city: string;
  district: string;
  state: string;
  pincode: string;
};

/** The candidate's personal and contact details (portal_service.personal_json). */
export type OnboardingPersonal = {
  fullName: string;
  dateOfBirth: string | null;
  gender: string;
  maritalStatus: string;
  bloodGroup: string;
  fatherOrSpouseName: string;
  nationality: string;
  personalEmail: string;
  mobile: string;
  alternateMobile: string;
  currentAddress: OnboardingAddress;
  permanentSame: boolean;
  permanentAddress: OnboardingAddress;
};

export type OnboardingEmergency = { name: string; relation: string; phone: string };

/** Aadhaar / PAN come MASKED ("XXXX XXXX 1234") to HR, and to the candidate once the step is locked (`masked`). */
export type OnboardingStatutory = {
  aadhaarNumber: string;
  panNumber: string;
  uanNumber: string;
  esiNumber: string;
  previousPf: boolean;
  masked?: boolean;
};

export type OnboardingEducationRow = {
  id?: number;
  level: string;
  course: string;
  institution: string;
  boardUniversity: string;
  yearOfPassing: number | null;
  score: string;
};

export type OnboardingExperienceRow = {
  id?: number;
  company: string;
  designation: string;
  fromDate: string | null;
  toDate: string | null;
  lastSalary: string | number | null;
  reasonForLeaving: string;
};

/** Bank details; the account number comes MASKED to HR (`masked`). */
export type OnboardingBank = {
  accountHolder: string;
  bankName: string;
  branchName: string;
  accountNumber: string;
  ifsc: string;
  masked?: boolean;
};

export type OnboardingSectionState = {
  key: SectionKey;
  label?: string;
  status: SectionStatus;
  remark: string;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  locked: boolean;
  /** False for a section the candidate does not need (Experience for a fresher). */
  applicable?: boolean;
};

export type OnboardingFileInfo = {
  name: string;
  size: number;
  contentType: string;
  uploadedAt: string | null;
  url?: string;
  version?: number;
};

export type OnboardingDocumentVersion = OnboardingFileInfo & {
  id: number;
  version: number;
  status: DocumentStatus;
  remark: string;
};

export type OnboardingDocument = {
  id: number;
  /** The document type ("photo", "bank_proof" ...). */
  key: string;
  label: string;
  helpText: string;
  requirement: DocumentRequirement;
  applicable: boolean;
  status: DocumentStatus;
  remark: string;
  version: number;
  /** HR asked for it during verification. */
  requestedExtra: boolean;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  file: OnboardingFileInfo | null;
  /** Earlier uploads of the same document (kept, never deleted while the candidate is open). */
  versions: OnboardingDocumentVersion[];
};

export type OnboardingCorrectionItem = {
  kind: "section" | "document";
  key: string;
  label: string;
  reason: string;
};

export type OnboardingCorrection = {
  id: number;
  items: OnboardingCorrectionItem[];
  message?: string;
  requestedBy?: string | null;
  requestedAt: string | null;
  deadline: string | null;
  resolvedAt: string | null;
  emailLogId?: number | null;
};

export type OnboardingPerson = { id: number; name: string; code?: string | null };

/** HR's employment configuration (serializers.employment_json). */
export type OnboardingEmployment = {
  employeeCode: string;
  branch: OnboardingUnitRef | null;
  department: OnboardingRef | null;
  designation: OnboardingDesignationRef | null;
  reportingManager: OnboardingPerson | null;
  /** The department's Department Head (the reporting manager when none is chosen). */
  defaultReportingManager: OnboardingPerson | null;
  reportingManagerIsDefault: boolean;
  /** Null when this login may not see salaries (`salaryHidden`). */
  salaryAmount: number | null;
  /** The 50 / 50 split (lib/salary-split keys -> amount). */
  salaryBreakup: Record<string, number> | null;
  salaryHidden: boolean;
  salaryConfirmed: boolean;
  salaryConfirmedBy: string | null;
  salaryConfirmedAt: string | null;
  shift: { id: number; name: string; startTime: string; endTime: string } | null;
  saturdayOff: boolean;
  actualJoiningDate: string | null;
  probationMonths: number | null;
  pfApplicable: boolean;
  esiApplicable: boolean;
  notes: string;
  updatedBy: string | null;
  updatedAt: string | null;
};

/** The body of PUT employment (every key optional; a different salary clears its confirmation). */
export type OnboardingEmploymentInput = {
  employeeCode: string;
  branchId: number | null;
  departmentId: number | null;
  designationId: number | null;
  reportingManagerId: number | null;
  salaryAmount: number | null;
  salaryBreakup: Record<string, number> | null;
  shiftId: number | null;
  saturdayOff: boolean;
  actualJoiningDate: string | null;
  probationMonths: number | null;
  pfApplicable: boolean;
  esiApplicable: boolean;
  notes: string;
};

export type OnboardingTask = {
  id: number;
  key: string;
  label: string;
  status: "open" | "done";
  doneBy?: string | null;
  doneAt?: string | null;
  notes: string;
};

/** One of the owner's ten final checks. */
export type OnboardingCheck = { key: string; label: string; ok: boolean; detail?: string | null };

export type OnboardingStageDuration = {
  status: OnboardingStatus | string;
  label: string;
  from: string | null;
  to: string | null;
  by: string;
  /** Days in the stage, to one decimal. */
  days: number;
  current: boolean;
};

/** What the server allows on this candidate now (serializers.allowed_actions). */
export type OnboardingActionKey =
  | "edit"
  | "compose"
  | "resendInvitation"
  | "cancel"
  | "reopen"
  | "review"
  | "requestCorrections"
  | "requestDocument"
  | "editEmployment"
  | "confirmSalary"
  | "issueLetters"
  | "confirmJoining"
  | "insert"
  | "canApproveInsert";

export type OnboardingMissingItem = { step: string; field: string; label: string };

export type OnboardingCandidateDetail = {
  candidate: OnboardingCandidateRow & {
    notes: string;
    language: PortalLanguage;
    documentOverrides: Record<string, DocumentRequirement>;
  };
  personal: OnboardingPersonal | null;
  emergency: OnboardingEmergency | null;
  statutory: OnboardingStatutory | null;
  education: OnboardingEducationRow[];
  experience: OnboardingExperienceRow[];
  bank: OnboardingBank | null;
  sections: OnboardingSectionState[];
  documents: OnboardingDocument[];
  employment: OnboardingEmployment | null;
  letters: IssuedLetter[];
  corrections: OnboardingCorrection[];
  tasks: OnboardingTask[];
  portal: {
    linkActive: boolean;
    linkExpiresAt: string | null;
    firstOpenedAt: string | null;
    lastOpenedAt: string | null;
    openCount: number;
    verifiedAt: string | null;
    email: string | null;
  } | null;
  timeline: AutomationActivityEntry[];
  emails: HrEmailRow[];
  queue: HrQueueJob[];
  nextEmail: HrQueueJob | null;
  daysInStage: number;
  stageDurations: OnboardingStageDuration[];
  validation: OnboardingCheck[];
  /** Required fields and documents the candidate has not given yet. */
  missing: OnboardingMissingItem[];
  rejoining: {
    employeeId: number;
    employeeCode: string;
    name: string;
    status: string;
    matchedOn: string;
  } | null;
  /** The employee made at the insert. */
  employee: { id: number; code: string; name: string } | null;
  allowedActions: Partial<Record<OnboardingActionKey, boolean>>;
};

export const onboardingCandidateKey = (id: number | null) => [`${BASE}/candidates/detail`, id] as const;

export const useOnboardingCandidate = (id: number | null) =>
  useQuery<OnboardingCandidateDetail>({
    queryKey: onboardingCandidateKey(id),
    queryFn: () => customFetch<OnboardingCandidateDetail>(`${BASE}/candidates/${id}`),
    enabled: id != null && id > 0,
  });

/** A change answers the candidate's new details (most endpoints); the page reads the detail again either way. */
function candidateMutation<TInput, TResult = OnboardingCandidateDetail>(
  build: (input: TInput) => { path: string; method?: string; body?: unknown },
) {
  return () => {
    const client = useQueryClient();
    return useMutation({
      mutationFn: (input: TInput) => {
        const { path, method = "POST", body } = build(input);
        return customFetch<TResult>(`${BASE}${path}`, {
          method,
          body: body === undefined ? "{}" : JSON.stringify(body),
        });
      },
      onSettled: () => invalidateOnboarding(client),
    });
  };
}

/** The registration fields while the candidate is not inserted (a new joining date or deadline re-plans the reminders). */
export const useUpdateOnboardingCandidate = candidateMutation(
  ({
    id,
    data,
  }: {
    id: number;
    data: Partial<NewOnboardingCandidateInput> & { submissionDeadline?: string | null };
  }) => ({
    path: `/candidates/${id}`,
    method: "PATCH",
    body: data,
  }),
);

/** A new portal link (the old one stops working) and the invitation again. */
export const useResendOnboardingInvitation = candidateMutation(({ id }: { id: number }) => ({
  path: `/candidates/${id}/resend-invitation`,
}));

/** Cancels the onboarding (or marks "did not join"): every scheduled email stops and the link is revoked. */
export const useCancelOnboarding = candidateMutation(
  ({ id, reason, didNotJoin }: { id: number; reason: string; didNotJoin: boolean }) => ({
    path: `/candidates/${id}/cancel`,
    body: { reason, didNotJoin },
  }),
);

export const useReopenOnboarding = candidateMutation(({ id }: { id: number }) => ({
  path: `/candidates/${id}/reopen`,
}));

export type OnboardingReviewItem = {
  kind: "section" | "document";
  /** A section's key. */
  key?: string;
  /** A document's id. */
  id?: number;
  decision: ReviewDecision;
  reason?: string;
};

/** HR's verdict on sections and documents (Verify / Needs correction with a reason / Waive). */
export const useReviewOnboarding = candidateMutation(
  ({ id, items }: { id: number; items: OnboardingReviewItem[] }) => ({
    path: `/candidates/${id}/review`,
    body: { items },
  }),
);

/** Sends the items marked "Needs correction" back to the candidate (one correction request, an email and a reminder). */
export const useRequestOnboardingCorrections = candidateMutation(
  ({ id, deadlineDays, message }: { id: number; deadlineDays?: number; message?: string }) => ({
    path: `/candidates/${id}/request-corrections`,
    body: { ...(deadlineDays ? { deadlineDays } : {}), ...(message ? { message } : {}) },
  }),
);

/** Asks for one more document during verification, without reopening the whole form. */
export const useRequestOnboardingDocument = candidateMutation(
  ({
    id,
    ...body
  }: {
    id: number;
    key?: string;
    label: string;
    reason: string;
    requirement: Exclude<DocumentRequirement, "not_applicable">;
    /** Default true: on a submitted form it goes to the candidate at once, as a correction request. */
    sendNow?: boolean;
  }) => ({ path: `/candidates/${id}/request-document`, body }),
);

/** Shows one hidden number in full (Edit; the server records who looked). */
export const useRevealOnboardingValue = () =>
  useMutation({
    mutationFn: ({ id, field }: { id: number; field: RevealField }) =>
      customFetch<{ field: RevealField; value: string }>(`${BASE}/candidates/${id}/reveal`, {
        method: "POST",
        body: JSON.stringify({ field }),
      }),
  });

export type OnboardingEmploymentAnswer = OnboardingEmployment & {
  candidateStatus: OnboardingStatus;
  validation: OnboardingCheck[];
};

export const useOnboardingEmployment = (id: number | null, enabled = true) =>
  useQuery<OnboardingEmploymentAnswer>({
    queryKey: [`${BASE}/candidates/employment`, id],
    queryFn: () => customFetch<OnboardingEmploymentAnswer>(`${BASE}/candidates/${id}/employment`),
    enabled: enabled && id != null && id > 0,
  });

/** Saves HR's employment configuration; a different salary clears its confirmation. */
export const useSaveOnboardingEmployment = candidateMutation<
  { id: number; data: Partial<OnboardingEmploymentInput> },
  OnboardingEmploymentAnswer
>(({ id, data }) => ({ path: `/candidates/${id}/employment`, method: "PUT", body: data }));

export const useConfirmOnboardingSalary = candidateMutation(({ id }: { id: number }) => ({
  path: `/candidates/${id}/confirm-salary`,
}));

/** Issues company letters from templates (salary letters need the confirmed salary) and, with `send`, emails them. */
export const useIssueOnboardingLetters = candidateMutation(
  ({ id, templateKeys, send }: { id: number; templateKeys: string[]; send: boolean }) => ({
    path: `/candidates/${id}/letters`,
    body: { templateKeys, send },
  }),
);

export const useRevokeOnboardingLetter = candidateMutation(
  ({ id, letterId, reason }: { id: number; letterId: number; reason: string }) => ({
    path: `/candidates/${id}/letters/${letterId}/revoke`,
    body: { reason },
  }),
);

export const useConfirmOnboardingJoining = candidateMutation(
  ({ id, actualJoiningDate }: { id: number; actualJoiningDate: string }) => ({
    path: `/candidates/${id}/confirm-joining`,
    body: { actualJoiningDate },
  }),
);

export const useOnboardingValidation = (id: number | null, enabled = true) =>
  useQuery<OnboardingCheck[]>({
    queryKey: [`${BASE}/candidates/validation`, id],
    queryFn: () => customFetch<OnboardingCheck[]>(`${BASE}/candidates/${id}/validation`),
    enabled: enabled && id != null && id > 0,
  });

/** The candidate's details after the insert, with the employee made (201) or found (200, `alreadyInserted`). */
export type OnboardingInsertResult = Omit<OnboardingCandidateDetail, "employee"> & {
  employee: { id: number; employeeCode: string; name: string };
  alreadyInserted: boolean;
};

/** "Approve & insert into HRMS" (approval right onboarding_insert): one transaction, safe to repeat. */
export const useInsertOnboardingCandidate = candidateMutation<{ id: number }, OnboardingInsertResult>(({ id }) => ({
  path: `/candidates/${id}/insert`,
}));

export const useUpdateOnboardingTask = candidateMutation(
  ({ id, taskId, status, notes }: { id: number; taskId: number; status: "open" | "done"; notes?: string }) => ({
    path: `/candidates/${id}/tasks/${taskId}`,
    body: { status, ...(notes !== undefined ? { notes } : {}) },
  }),
);

/** One uploaded document, as a Blob (served only to a signed-in HR login). */
export const fetchOnboardingDocumentFile = (candidateId: number, documentId: number) =>
  customFetch<Blob>(`${BASE}/candidates/${candidateId}/documents/${documentId}/file`, { responseType: "blob" });

// ── Settings ──────────────────────────────────────────────────────────────────

export type OnboardingDocumentRule = {
  key: string;
  label: string;
  fresher: DocumentRequirement;
  experienced: DocumentRequirement;
  helpText?: string;
};

export type OnboardingSettings = {
  enabled: boolean;
  submissionDays: number;
  firstReminderHours: number;
  finalReminderHoursBefore: number;
  correctionDays: number;
  correctionReminderHours: number;
  ackReminderHours: number;
  joiningReminderDaysBefore: number;
  reportingTime: string;
  reportingLocation: string;
  hrContactName: string;
  hrContactPhone: string;
  hrContactEmail: string;
  documentRequirements: OnboardingDocumentRule[];
  lettersAfterVerification: string[];
  lettersAfterInsert: string[];
  joiningReportOnJoin: boolean;
  requireOtp: boolean;
  languages: PortalLanguage[];
  updatedBy?: string | null;
  updatedAt?: string | null;
  /** Settings -> HR Contact, used when the onboarding contact is left empty. */
  hrContactDefault?: { name: string; phone: string; email: string };
  /** The onboarding letter templates the pickers offer. */
  letterTemplates?: { key: string; name: string; requiresAck: boolean; salaryRelated: boolean; isActive: boolean }[];
  sources?: { key: string; label: string }[];
  /** Each number's allowed range. */
  limits?: Record<string, { min: number; max: number }>;
  approvalRight?: { kind: string; label: string; managedIn: string };
  /** This login may change them (Edit on recruitment.settings, not a branch login). */
  canChange?: boolean;
};

export type OnboardingSettingsInput = Pick<
  OnboardingSettings,
  | "enabled"
  | "submissionDays"
  | "firstReminderHours"
  | "finalReminderHoursBefore"
  | "correctionDays"
  | "correctionReminderHours"
  | "ackReminderHours"
  | "joiningReminderDaysBefore"
  | "reportingTime"
  | "reportingLocation"
  | "hrContactName"
  | "hrContactPhone"
  | "hrContactEmail"
  | "documentRequirements"
  | "lettersAfterVerification"
  | "lettersAfterInsert"
  | "joiningReportOnJoin"
  | "requireOtp"
  | "languages"
>;

export const ONBOARDING_SETTINGS_KEY = [`${BASE}/settings`] as const;

export const useOnboardingSettings = (enabled = true) =>
  useQuery<OnboardingSettings>({
    queryKey: ONBOARDING_SETTINGS_KEY,
    queryFn: () => customFetch<OnboardingSettings>(`${BASE}/settings`),
    enabled,
    staleTime: 60_000,
  });

export const useUpdateOnboardingSettings = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<OnboardingSettingsInput>) =>
      customFetch<OnboardingSettings>(`${BASE}/settings`, { method: "PUT", body: JSON.stringify(data) }),
    onSuccess: (data) => client.setQueryData(ONBOARDING_SETTINGS_KEY, data),
  });
};

// ── The candidate portal (no HR login) ───────────────────────────────────────

const portalPath = (token: string) => `/api/portal/onboarding/${encodeURIComponent(token)}`;

export type PortalStepState = {
  /** personal | contact | emergency | education | experience | bank | statutory | documents | review | letters */
  key: string;
  label: string;
  section?: string | null;
  /** not_started | in_progress | complete | submitted | verified | correction | ready | pending */
  status: string;
  editable: boolean;
  remark?: string;
};

export type PortalDocumentState = {
  key: string;
  label: string;
  helpText?: string;
  requirement: DocumentRequirement;
  status: DocumentStatus;
  remark: string;
  editable: boolean;
  requestedExtra?: boolean;
  isPhoto?: boolean;
  file: { name: string; size: number; uploadedAt: string | null; contentType?: string; version?: number } | null;
};

export type PortalLetter = {
  id: number;
  title: string;
  refNo: string;
  requiresAck: boolean;
  ackStatus: "pending" | "accepted" | "declined" | "not_required";
  issuedAt: string | null;
  acknowledgedAt?: string | null;
};

/** The portal's whole state (portal_service.state); every change answers it again. */
export type OnboardingPortalState = {
  candidate: {
    name: string;
    firstName?: string;
    refNo: string;
    designation: string;
    department: string;
    unit: string;
    expectedJoiningDate: string | null;
    deadline: string | null;
    language: PortalLanguage;
    experienceType?: ExperienceType;
    status?: OnboardingStatus;
    statusLabel?: string;
  };
  steps: PortalStepState[];
  personal: Partial<OnboardingPersonal> | null;
  education: OnboardingEducationRow[];
  experience: OnboardingExperienceRow[];
  bank: Partial<OnboardingBank> | null;
  statutory: Partial<OnboardingStatutory> | null;
  emergency: Partial<OnboardingEmergency> | null;
  sections?: { key: SectionKey; status: SectionStatus; editable: boolean; remark: string }[];
  documents: PortalDocumentState[];
  letters: PortalLetter[];
  /** The open correction items, with HR's reasons. */
  corrections: OnboardingCorrectionItem[];
  correctionDeadline?: string | null;
  correctionMessage?: string;
  /** Required fields and documents still missing (what submit would refuse). */
  missing?: OnboardingMissingItem[];
  canSubmit: boolean;
  submitted: boolean;
  readOnly: boolean;
  progressPercent?: number;
  hrContact: { name: string; phone: string; email: string } | null;
  languages?: PortalLanguage[];
  otpRequired?: boolean;
};

/** A change answers the state again, with when it saved and the fields it could not take (field -> sentence). */
export type PortalSaveResult = OnboardingPortalState & { savedAt?: string; errors?: Record<string, string> };

export const onboardingPortalKey = (token: string, session: string) => ["portal-onboarding", token, session] as const;

export const useOnboardingPortalState = (token: string, session: string) =>
  useQuery<OnboardingPortalState>({
    queryKey: onboardingPortalKey(token, session),
    queryFn: () => portalFetch<OnboardingPortalState>(`${portalPath(token)}/state`, { session }),
    // an empty session: the portal does not ask for the code (Settings -> Onboarding), the link alone opens it
    enabled: token.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

/** The body each step's auto-save sends (the whole step, every time). */
export type PortalSectionBody =
  | Partial<OnboardingPersonal>
  | Partial<OnboardingEmergency>
  | Partial<OnboardingStatutory>
  | Partial<OnboardingBank>
  | { items: OnboardingEducationRow[] }
  | { items: OnboardingExperienceRow[] };

export type PortalStepKey = "personal" | "contact" | "emergency" | "education" | "experience" | "bank" | "statutory";

/** Auto-save of one step (`key` is the STEP: personal and contact both save the personal section). 423 when HR has
 *  verified and locked it; a field it cannot take comes back in `errors` (the rest is saved). */
export const savePortalSection = (token: string, session: string, key: PortalStepKey, body: PortalSectionBody) =>
  portalFetch<PortalSaveResult>(`${portalPath(token)}/sections/${key}`, {
    method: "PUT",
    body: JSON.stringify(body),
    session,
  });

/** One document's file (multipart "file"); refused for a verified or locked document. */
export const uploadPortalDocument = (token: string, session: string, key: string, file: File) => {
  const form = new FormData();
  form.append("file", file, file.name);
  return portalFetch<PortalSaveResult>(`${portalPath(token)}/documents/${encodeURIComponent(key)}`, {
    method: "POST",
    body: form,
    session,
  });
};

export const deletePortalDocument = (token: string, session: string, key: string) =>
  portalFetch<PortalSaveResult>(`${portalPath(token)}/documents/${encodeURIComponent(key)}`, {
    method: "DELETE",
    session,
  });

/** The portal's file fetch (the candidate's own upload, a letter's PDF): no HR login, no cookies. */
async function portalBlob(path: string, session: string): Promise<Blob> {
  const url = `${getApiOrigin()}${path}`;
  const response = await fetch(url, {
    headers: { "X-Portal-Session": session },
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok) {
    let data: unknown = null;
    try {
      data = JSON.parse(await response.text());
    } catch {
      data = null;
    }
    throw new ApiError(response, data, { method: "GET", url });
  }
  return response.blob();
}

export const fetchPortalDocumentFile = (token: string, session: string, key: string) =>
  portalBlob(`${portalPath(token)}/documents/${encodeURIComponent(key)}/file`, session);

export const fetchPortalLetterPdf = (token: string, session: string, letterId: number) =>
  portalBlob(`${portalPath(token)}/letters/${letterId}/pdf`, session);

/** Full checks of every mandatory field and document; 400 `incomplete` with `missing` [{step, field, label}]. */
export const submitPortal = (token: string, session: string) =>
  portalFetch<OnboardingPortalState>(`${portalPath(token)}/submit`, {
    method: "POST",
    body: "{}",
    session,
  });

export const acknowledgePortalLetter = (
  token: string,
  session: string,
  letterId: number,
  body: { accepted: boolean; name: string; remark?: string },
) =>
  portalFetch<OnboardingPortalState>(`${portalPath(token)}/letters/${letterId}/acknowledge`, {
    method: "POST",
    body: JSON.stringify(body),
    session,
  });

export const savePortalLanguage = (token: string, session: string, language: PortalLanguage) =>
  portalFetch<OnboardingPortalState>(`${portalPath(token)}/language`, {
    method: "PUT",
    body: JSON.stringify({ language }),
    session,
  });
