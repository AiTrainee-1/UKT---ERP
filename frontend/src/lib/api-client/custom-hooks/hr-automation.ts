// hr-automation: the Shared HR Automation Engine (Phase 1, 2026-11-28), see ./index.ts.
//
// Backend: backend/api/hr_automation/views.py under /api/hr-automation/ (require_hr; branch scope where an employee is
// involved; permission node `recruitment.communication`: View reads, Edit sends and edits templates; the settings are
// `recruitment.settings`). The public portal endpoints are /api/portal/<purpose>/<token>... and are called WITHOUT the HR
// login (see portalFetch below).
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError, customFetch, getApiOrigin } from "../custom-fetch";

const BASE = "/api/hr-automation";

/** The modules the engine knows. "all" is only a filter (no module sent): every email the HRMS logs. */
export type HrAutomationModule = "onboarding" | "offboarding" | "recruitment" | "other";
export type HrAutomationModuleFilter = HrAutomationModule | "all";

/** sent: the mail server accepted it · failed: an attempt that could not complete · blocked: deliberately not attempted. */
export type HrEmailStatus = "sent" | "failed" | "blocked";

/** One email of the log (EmailMessageLog), manual or automatic. */
export type HrEmailRow = {
  id: number;
  emailType: string;
  emailTypeLabel: string;
  module: string;
  refType: string;
  refId: number | null;
  to: string[];
  cc: string[];
  bcc: string[];
  recipientName: string;
  subject: string;
  status: HrEmailStatus;
  /** Why it failed or was not sent ("" when it went). */
  error: string;
  /** HR composed it by hand. */
  isManual: boolean;
  /** The engine / queue sent it on its own. */
  automatic: boolean;
  attachmentCount: number;
  /** The files' names (a list; an older server may send one comma-joined string). */
  attachmentNames: string[] | string;
  sentBy: string | null;
  createdAt: string | null;
  /** The email this one re-sends. */
  resendOf: number | null;
  /** Additive: the employee the email is about, and the queue job that sent it. */
  employeeId?: number | null;
  jobId?: number | null;
};

export type HrEmailAttachment = { id: number; filename: string; contentType: string; size: number };

export type HrEmailDetail = HrEmailRow & {
  /** The plain-text version that went out. */
  text: string;
  /** The exact HTML that went out ("" for an email logged before the engine). */
  html: string;
  attachments: HrEmailAttachment[];
  resends: { id: number; status: HrEmailStatus; createdAt: string | null }[];
};

export type HrEmailSummary = { sent: number; failed: number; blocked: number; total: number };

export type HrEmailList = {
  items: HrEmailRow[];
  page: number;
  pageSize: number;
  total: number;
  summary: HrEmailSummary;
};

export type HrEmailFilters = {
  module: HrAutomationModuleFilter;
  refType?: string;
  refId?: number | null;
  status?: HrEmailStatus | "";
  /** "true": composed by hand only · "false": automatic / system only · "": both. */
  manual?: "true" | "false" | "";
  q?: string;
  page: number;
  pageSize: number;
};

function qs(params: Record<string, string | number | null | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** "all" is not sent: the server then lists every module. */
const moduleParam = (m: HrAutomationModuleFilter | undefined) => (m && m !== "all" ? m : undefined);

/** Every query of the engine starts with this, so one call refreshes them all after a send. */
export const isHrAutomationQuery = (q: { queryKey: readonly unknown[] }) =>
  typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(BASE);

export const invalidateHrAutomation = (client: QueryClient) =>
  client.invalidateQueries({ predicate: isHrAutomationQuery });

/** The server's own sentence for a refusal ({error} on the body), else `fallback`. */
export function hrAutomationErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown } | null;
    if (data && typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (data && typeof data.detail === "string" && data.detail.trim()) return data.detail.trim();
    if (err.status === 403) return "Your role may not do this.";
  }
  return fallback;
}

/** The refusal's machine code ({code} on the body), or null. */
export function hrAutomationErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { code?: unknown } | null;
  return data && typeof data.code === "string" ? data.code : null;
}

// ── Emails ────────────────────────────────────────────────────────────────────

export const hrEmailsQueryKey = (filters: HrEmailFilters) => [`${BASE}/emails`, filters] as const;

export const useHrEmails = (filters: HrEmailFilters, enabled = true) =>
  useQuery<HrEmailList>({
    queryKey: hrEmailsQueryKey(filters),
    queryFn: () =>
      customFetch<HrEmailList>(
        `${BASE}/emails${qs({
          module: moduleParam(filters.module),
          refType: filters.refType,
          refId: filters.refId,
          status: filters.status,
          manual: filters.manual,
          q: filters.q?.trim(),
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
    placeholderData: (previous) => previous,
  });

export const useHrEmail = (id: number | null) =>
  useQuery<HrEmailDetail>({
    queryKey: [`${BASE}/emails/detail`, id],
    queryFn: () => customFetch<HrEmailDetail>(`${BASE}/emails/${id}`),
    enabled: id != null && id > 0,
  });

/** Saves one attachment of a logged email (served only to a signed-in HR login). */
export async function downloadHrEmailAttachment(emailId: number, attachment: HrEmailAttachment): Promise<void> {
  const blob = await customFetch<Blob>(`${BASE}/emails/${emailId}/attachments/${attachment.id}`, {
    responseType: "blob",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = attachment.filename || "attachment";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export type HrEmailPreviewInput = {
  module: HrAutomationModule;
  refType: string;
  refId: number | null;
  subject: string;
  body: string;
  heading?: string;
};

export type HrEmailPreview = {
  subject: string;
  text: string;
  html: string;
  variablesUsed: string[];
  /** Variables written in the email that have no value for this record (they are sent empty). */
  unknownVariables: string[];
};

/** The email as it will go out, with this record's values filled in. */
export const useHrEmailPreview = () =>
  useMutation({
    mutationFn: (input: HrEmailPreviewInput) =>
      customFetch<HrEmailPreview>(`${BASE}/emails/preview`, { method: "POST", body: JSON.stringify(input) }),
  });

export type HrComposeInput = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  heading?: string;
  module: HrAutomationModule;
  refType: string;
  refId: number | null;
  employeeId?: number | null;
  letterIds: number[];
  files: File[];
};

/** A send that went out (201). A blocked / failed send is thrown as an ApiError whose body is {error, code, log}. */
export type HrComposeResult = { log: HrEmailRow };

/** The log row a refused send still kept ({error, code, log} on the ApiError's body), or null. */
export function hrRefusedLog(err: unknown): HrEmailRow | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { log?: unknown } | null;
  return data && data.log && typeof data.log === "object" ? (data.log as HrEmailRow) : null;
}

/** multipart/form-data: the address lists and the letter ids as comma lists, every file as its own "files" part. */
export function composeFormData(input: HrComposeInput): FormData {
  const form = new FormData();
  form.append("to", input.to.join(", "));
  form.append("cc", input.cc.join(", "));
  form.append("bcc", input.bcc.join(", "));
  form.append("subject", input.subject);
  form.append("body", input.body);
  if (input.heading) form.append("heading", input.heading);
  form.append("module", input.module);
  form.append("refType", input.refType);
  if (input.refId != null) form.append("refId", String(input.refId));
  if (input.employeeId != null) form.append("employeeId", String(input.employeeId));
  if (input.letterIds.length > 0) form.append("letterIds", input.letterIds.join(","));
  for (const file of input.files) form.append("files", file, file.name);
  return form;
}

export const useComposeHrEmail = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: HrComposeInput) =>
      customFetch<HrComposeResult>(`${BASE}/emails/compose`, { method: "POST", body: composeFormData(input) }),
    // a refused send is logged too, so the lists change either way
    onSettled: () => invalidateHrAutomation(client),
  });
};

export const useResendHrEmail = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, to, cc }: { id: number; to?: string[]; cc?: string[] }) =>
      customFetch<HrComposeResult>(`${BASE}/emails/${id}/resend`, {
        method: "POST",
        body: JSON.stringify({
          ...(to ? { to: to.join(", ") } : {}),
          ...(cc ? { cc: cc.join(", ") } : {}),
        }),
      }),
    onSettled: () => invalidateHrAutomation(client),
  });
};

export type HrEmailStats = {
  sent: number;
  failed: number;
  blocked: number;
  scheduled: number;
  cancelled: number;
  last7Days: { date: string; sent: number; failed: number }[];
  provider: string;
  /** False when nothing can be sent from this server (blockReason says why). */
  sendingAllowed: boolean;
  blockReason: string | null;
};

export const useHrEmailStats = (module: HrAutomationModuleFilter) =>
  useQuery<HrEmailStats>({
    queryKey: [`${BASE}/stats`, module],
    queryFn: () => customFetch<HrEmailStats>(`${BASE}/stats${qs({ module: moduleParam(module) })}`),
  });

// ── The email queue ───────────────────────────────────────────────────────────

export type HrQueueStatus = "scheduled" | "sending" | "sent" | "failed" | "cancelled" | "skipped";

export type HrQueueJob = {
  id: number;
  module: string;
  refType: string;
  refId: number | null;
  /** The step this reminder belongs to (completing the step cancels it). */
  stage: string;
  eventKey: string;
  emailType: string;
  emailTypeLabel: string;
  to: string[] | string;
  recipientName: string;
  dueAt: string | null;
  status: HrQueueStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string;
  sentLogId: number | null;
  cancelledReason: string;
  createdAt: string | null;
};

export type HrQueueFilters = {
  module: HrAutomationModuleFilter;
  refType?: string;
  refId?: number | null;
  status?: HrQueueStatus | "";
  page: number;
  /** Not in the contract's reply; sent so the server can page by it (it answers {items, total}). */
  pageSize: number;
};

export type HrQueueList = { items: HrQueueJob[]; total: number };

export const useHrQueue = (filters: HrQueueFilters, enabled = true) =>
  useQuery<HrQueueList>({
    queryKey: [`${BASE}/queue`, filters],
    queryFn: () =>
      customFetch<HrQueueList>(
        `${BASE}/queue${qs({
          module: moduleParam(filters.module),
          refType: filters.refType,
          refId: filters.refId,
          status: filters.status,
          page: filters.page,
          pageSize: filters.pageSize,
        })}`,
      ),
    enabled,
    placeholderData: (previous) => previous,
  });

export type HrQueueAction = "cancel" | "send-now" | "retry";

export const useHrQueueAction = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action, reason }: { id: number; action: HrQueueAction; reason?: string }) =>
      customFetch<HrQueueJob>(`${BASE}/queue/${id}/${action}`, {
        method: "POST",
        body: JSON.stringify(action === "cancel" ? { reason: reason ?? "" } : {}),
      }),
    onSettled: () => invalidateHrAutomation(client),
  });
};

// ── Variables ─────────────────────────────────────────────────────────────────

export type HrVariable = { name: string; label: string; sample: string };

export const useHrVariables = (module: HrAutomationModule, refType?: string, enabled = true) =>
  useQuery<HrVariable[]>({
    queryKey: [`${BASE}/variables`, module, refType ?? ""],
    queryFn: () => customFetch<HrVariable[]>(`${BASE}/variables${qs({ module, refType })}`),
    enabled,
    staleTime: 5 * 60_000,
  });

// ── Letter templates ──────────────────────────────────────────────────────────

export type LetterTemplateRow = {
  id: number;
  module: string;
  key: string;
  name: string;
  description: string;
  /** The letter's heading ("OFFER LETTER"). */
  title: string;
  /** The reference number's code ("OFR" -> UKT/HR/OFR/2026/0001). */
  refPrefix: string;
  requiresAck: boolean;
  salaryRelated: boolean;
  isActive: boolean;
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
};

export type LetterTemplateDetail = LetterTemplateRow & { body: string };

export type LetterTemplateInput = {
  module: string;
  key: string;
  name: string;
  title: string;
  body: string;
  refPrefix: string;
  requiresAck: boolean;
  salaryRelated: boolean;
  description: string;
  isActive?: boolean;
};

export type LetterTemplateVersion = {
  version: number;
  title: string;
  body: string;
  savedBy: string | null;
  savedAt: string | null;
};

export const letterTemplatesQueryKey = (module: HrAutomationModuleFilter) =>
  [`${BASE}/letter-templates`, module] as const;

export const useLetterTemplates = (module: HrAutomationModuleFilter) =>
  useQuery<LetterTemplateRow[]>({
    queryKey: letterTemplatesQueryKey(module),
    queryFn: () => customFetch<LetterTemplateRow[]>(`${BASE}/letter-templates${qs({ module: moduleParam(module) })}`),
  });

export const useLetterTemplate = (id: number | null) =>
  useQuery<LetterTemplateDetail>({
    queryKey: [`${BASE}/letter-templates/detail`, id],
    queryFn: () => customFetch<LetterTemplateDetail>(`${BASE}/letter-templates/${id}`),
    enabled: id != null && id > 0,
  });

export const useLetterTemplateVersions = (id: number | null) =>
  useQuery<LetterTemplateVersion[]>({
    queryKey: [`${BASE}/letter-templates/versions`, id],
    queryFn: () => customFetch<LetterTemplateVersion[]>(`${BASE}/letter-templates/${id}/versions`),
    enabled: id != null && id > 0,
  });

export const useCreateLetterTemplate = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: LetterTemplateInput) =>
      customFetch<LetterTemplateDetail>(`${BASE}/letter-templates`, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => invalidateHrAutomation(client),
  });
};

/** Saves a template: a change of the wording is a new version (with a history row). */
export const useUpdateLetterTemplate = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<LetterTemplateInput> }) =>
      customFetch<LetterTemplateDetail>(`${BASE}/letter-templates/${id}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    onSuccess: () => invalidateHrAutomation(client),
  });
};

/** Only a template never issued can be deleted (409 otherwise: deactivate it instead). */
export const useDeleteLetterTemplate = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => customFetch<unknown>(`${BASE}/letter-templates/${id}`, { method: "DELETE" }),
    onSuccess: () => invalidateHrAutomation(client),
  });
};

/** The letter as a PDF (sample values when no record is given), for the editor's live preview. */
export const useLetterTemplatePreview = () =>
  useMutation({
    mutationFn: ({ id, ...body }: { id: number; body?: string; title?: string; refType?: string; refId?: number }) =>
      customFetch<Blob>(`${BASE}/letter-templates/${id}/preview`, {
        method: "POST",
        body: JSON.stringify(body),
        responseType: "blob",
      }),
  });

// ── Issued letters ────────────────────────────────────────────────────────────

export type IssuedLetterAck = "pending" | "accepted" | "declined" | "not_required";

export type IssuedLetter = {
  id: number;
  refNo: string;
  title: string;
  templateKey: string;
  version: number;
  issuedBy: string | null;
  issuedAt: string | null;
  ackStatus: IssuedLetterAck;
  acknowledgedAt: string | null;
  revokedAt: string | null;
  sentLogId: number | null;
  /** Additive keys of the real server. */
  templateId?: number | null;
  templateName?: string | null;
  module?: string;
  refType?: string;
  refId?: number | null;
  employeeId?: number | null;
  requiresAck?: boolean;
  ackName?: string | null;
  ackRemark?: string | null;
  revokedReason?: string | null;
  supersededById?: number | null;
  hasPdf?: boolean;
};

export const useIssuedLetters = (params: { module?: string; refType: string; refId: number | null }, enabled = true) =>
  useQuery<IssuedLetter[]>({
    queryKey: [`${BASE}/letters`, params],
    queryFn: () => customFetch<IssuedLetter[]>(`${BASE}/letters${qs(params)}`),
    enabled: enabled && params.refId != null,
  });

/** One issued letter's PDF, as a Blob (served only to a signed-in HR login). */
/** Issues a letter now from a template, for a record (the record's values, HR's `values` on top). 409 `inactive` for a
 *  switched-off template. */
export const useIssueLetter = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      templateId: number;
      refType: string;
      refId: number;
      employeeId?: number | null;
      values?: Record<string, string>;
    }) => customFetch<IssuedLetter>(`${BASE}/letters`, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: () => invalidateHrAutomation(client),
  });
};

/** Revokes an issued letter (a reason is required; 409 `revoked` when it already is). */
export const useRevokeLetter = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) =>
      customFetch<IssuedLetter>(`${BASE}/letters/${id}/revoke`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: () => invalidateHrAutomation(client),
  });
};

export const fetchIssuedLetterPdf = (id: number) =>
  customFetch<Blob>(`${BASE}/letters/${id}/pdf`, { responseType: "blob" });

// ── Activity ──────────────────────────────────────────────────────────────────

export type AutomationActivityActor = "hr" | "system" | "candidate" | "employee" | "department" | "hod" | "md";

export type AutomationActivityEntry = {
  id: number;
  event: string;
  title: string;
  detail: string;
  actorType: AutomationActivityActor | string;
  actorName: string;
  data: Record<string, unknown> | null;
  createdAt: string | null;
};

export const useAutomationActivity = (
  params: { module?: HrAutomationModuleFilter; refType: string; refId: number | null },
  enabled = true,
) =>
  useQuery<AutomationActivityEntry[]>({
    queryKey: [`${BASE}/activity`, params],
    queryFn: () =>
      customFetch<AutomationActivityEntry[]>(
        `${BASE}/activity${qs({ module: moduleParam(params.module), refType: params.refType, refId: params.refId })}`,
      ),
    enabled: enabled && params.refId != null,
  });

// ── Settings ──────────────────────────────────────────────────────────────────

export type HrAutomationSettings = {
  /** Scheduled (automatic) emails go out; off holds the queue. */
  queueEnabled: boolean;
  /** Minutes to wait before trying a failed email again. */
  retryMinutes: number;
  /** Tries before an email is marked failed. */
  maxAttempts: number;
  /** "HH:MM" or null (any time): scheduled reminders outside the window wait for it. */
  sendingHoursStart: string | null;
  sendingHoursEnd: string | null;
  portalLinkDays: number;
  otpMinutes: number;
  otpMaxAttempts: number;
  sessionHours: number;
  /** Comma list copied on every automation email. */
  defaultCc: string;
  /** Comma list that gets HR notices. */
  hrNotifyEmails: string;
  /** The Gmail Control module switches of the two new modules (additive; an older server leaves them out). */
  onboardingEmailsEnabled?: boolean;
  offboardingEmailsEnabled?: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
  /** Each number's allowed range, from the server (additive). */
  limits?: Record<string, { min: number; max: number }>;
  /** This login may change the settings (Edit on recruitment.settings, not a branch login). */
  canChange?: boolean;
};

export type HrAutomationSettingsInput = Omit<HrAutomationSettings, "updatedBy" | "updatedAt" | "limits" | "canChange">;

export const HR_AUTOMATION_SETTINGS_KEY = [`${BASE}/settings`] as const;

export const useHrAutomationSettings = () =>
  useQuery<HrAutomationSettings>({
    queryKey: HR_AUTOMATION_SETTINGS_KEY,
    queryFn: () => customFetch<HrAutomationSettings>(`${BASE}/settings`),
  });

export const useUpdateHrAutomationSettings = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<HrAutomationSettingsInput>) =>
      customFetch<HrAutomationSettings>(`${BASE}/settings`, { method: "PUT", body: JSON.stringify(data) }),
    onSuccess: (data) => client.setQueryData(HR_AUTOMATION_SETTINGS_KEY, data),
  });
};

/** A "test" portal link (1 day) to try the one-time-code screens: only the code is emailed. Answers the address to open. */
export type PortalTestLink = { url: string; expiresAt: string | null; email: string };

export const useCreatePortalTestLink = () =>
  useMutation({
    mutationFn: (email: string) =>
      customFetch<PortalTestLink>(`${BASE}/portal-test-link`, { method: "POST", body: JSON.stringify({ email }) }),
  });

// ── The public portal (no HR login) ──────────────────────────────────────────

export type PortalPurpose = "onboarding" | "offboarding" | "exit_clearance" | "test";

export type PortalLinkInfo = {
  purpose: PortalPurpose | string;
  /** Partly hidden: "a***n@gmail.com". */
  email: string;
  expiresAt: string | null;
  otpRequired: boolean;
  /** The session sent with the request is valid: the code was already checked. */
  verified: boolean;
  company: { name: string; logoUrl?: string | null };
};

export type PortalOtpSent = {
  sent: boolean;
  resendInSeconds: number;
  expiresInMinutes: number;
  /** Only on a development machine that does not send email: where the code went instead (the server log). */
  devNote?: string;
};
export type PortalVerified = { session: string; expiresAt: string | null };

const portalBase = (purpose: string, token: string) =>
  `/api/portal/${encodeURIComponent(purpose)}/${encodeURIComponent(token)}`;

/**
 * The portal's own fetch: the e-mailed token (and, after the code, the portal session in X-Portal-Session) is the only
 * key. NO Authorization header and no cookies go with it, so an HR session open in the same browser never rides along to
 * the public endpoints. A refusal is thrown as the same ApiError the HR pages read ({error, code, ...}).
 */
export async function portalFetch<T>(
  path: string,
  init: { method?: string; body?: BodyInit; session?: string | null } = {},
): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (typeof init.body === "string") headers["content-type"] = "application/json";
  if (init.session) headers["X-Portal-Session"] = init.session;
  const url = `${getApiOrigin()}${path}`;
  const response = await fetch(url, { method, body: init.body, headers, credentials: "omit", cache: "no-store" });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) throw new ApiError(response, data, { method, url });
  return data as T;
}

/** The session is kept in sessionStorage only as a convenience (this tab, until it closes); the server decides. */
const sessionKey = (purpose: string, token: string) => `ukt.portal.${purpose}.${token}`;

export function readPortalSession(purpose: string, token: string): string | null {
  try {
    return sessionStorage.getItem(sessionKey(purpose, token));
  } catch {
    return null;
  }
}

export function storePortalSession(purpose: string, token: string, session: string | null): void {
  try {
    if (session) sessionStorage.setItem(sessionKey(purpose, token), session);
    else sessionStorage.removeItem(sessionKey(purpose, token));
  } catch {
    // private window / storage blocked: the session just lasts until the page is reloaded
  }
}

export const portalLinkQueryKey = (purpose: string, token: string) => ["portal-link", purpose, token] as const;

/** The link's own facts; `verified` is true when `session` is still good. */
export const usePortalLink = (purpose: string, token: string, session: string | null) =>
  useQuery<PortalLinkInfo>({
    queryKey: [...portalLinkQueryKey(purpose, token), session ?? ""],
    queryFn: () => portalFetch<PortalLinkInfo>(portalBase(purpose, token), { session }),
    enabled: token.length > 0,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export const useSendPortalOtp = (purpose: string, token: string) =>
  useMutation({
    mutationFn: () => portalFetch<PortalOtpSent>(`${portalBase(purpose, token)}/otp`, { method: "POST", body: "{}" }),
  });

export const useVerifyPortalOtp = (purpose: string, token: string) =>
  useMutation({
    mutationFn: (code: string) =>
      portalFetch<PortalVerified>(`${portalBase(purpose, token)}/verify`, {
        method: "POST",
        body: JSON.stringify({ code }),
      }),
  });

export const portalLogout = (purpose: string, token: string, session: string | null) =>
  portalFetch<unknown>(`${portalBase(purpose, token)}/logout`, { method: "POST", body: "{}", session });
