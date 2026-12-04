// forms: Forms - employee data collection & verification (owner brief 2026-12-01).
//
// HR side: /api/forms/... (require_hr; permission key `reports.forms` View reads / Edit writes, the approval right
// `forms_verify` for decisions and "Apply to profile"). The page is /hr/Forms-creation (pages/hr/forms-creation).
// Employee side: the public link /f/<token> (pages/public-form), called WITHOUT the HR login (credentials "omit", no
// Authorization header) through /api/public/forms/<token>/...; after the identity check the short-lived session goes in
// the X-Form-Session header (and as a `session` field of the multipart submit).
//
// The backend was written in parallel with these screens, so every reader below is tolerant: camelCase first, the
// snake_case spelling second, a list as an array or {results|items|rows}, a total as {count|total}. Nothing here
// invents a value: a figure the server did not send stays null and the screens show a dash.
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError, customFetch, getApiOrigin } from "../custom-fetch";

const BASE = "/api/forms";
const PUBLIC = "/api/public/forms";

// ── The vocabulary ───────────────────────────────────────────────────────────────

export type FormKind = "master_data" | "custom";
export type FormMode = "missing_only" | "verify_existing" | "custom_fields";
export type FormStatus = "draft" | "open" | "closed";
export type FormFieldType =
  "text" | "textarea" | "number" | "date" | "dropdown" | "checkbox" | "multi_checkbox" | "file" | "phone" | "email";
export type AudienceMode = "all" | "filters" | "selected";
export type SubmissionStatus =
  "pending" | "approved" | "rejected" | "partially_approved" | "correction_requested" | "applied" | "partially_applied";
export type ChangeKind = "added" | "modified" | "same" | "custom";
export type FieldDecision = "pending" | "approved" | "rejected";

export const FORM_FIELD_TYPES: readonly FormFieldType[] = [
  "text",
  "textarea",
  "number",
  "date",
  "dropdown",
  "checkbox",
  "multi_checkbox",
  "file",
  "phone",
  "email",
];
export const SUBMISSION_STATUSES: readonly SubmissionStatus[] = [
  "pending",
  "approved",
  "rejected",
  "partially_approved",
  "correction_requested",
  "applied",
  "partially_applied",
];

// ── Shapes ─────────────────────────────────────────────────────────────────────

export type FieldValidation = {
  min: number | null;
  max: number | null;
  minLength: number | null;
  maxLength: number | null;
  regex: string | null;
  regexMessage: string | null;
};

export type FormFieldDef = {
  /** The saved field's id (null for a field not saved yet). */
  id: number | null;
  label: string;
  help: string;
  type: FormFieldType;
  options: string[];
  required: boolean;
  order: number;
  /** The employee profile field it fills (field catalog key); null = a custom field kept only in the submission. */
  mapping: string | null;
  validation: FieldValidation;
};

export type FormSectionDef = {
  id: number | null;
  title: string;
  description: string;
  order: number;
  fields: FormFieldDef[];
};

export type FormAudience = {
  mode: AudienceMode;
  /** "" = staff and production. */
  employmentType: "" | "staff" | "production";
  branchIds: number[];
  departmentIds: number[];
  employeeIds: number[];
};

/** A form's figures (GET /api/forms/<id>/stats; the list rows may carry them too). */
export type FormStats = {
  audience: number | null;
  submitted: number | null;
  pending: number | null;
  approved: number | null;
  rejected: number | null;
  partiallyApproved: number | null;
  correctionRequested: number | null;
  applied: number | null;
  notResponded: number | null;
};

export type FormPerson = { id: number | null; name: string };

export type FormDefinition = {
  id: number;
  title: string;
  description: string;
  kind: FormKind;
  mode: FormMode;
  status: FormStatus;
  enabled: boolean;
  opensAt: string | null;
  closesAt: string | null;
  audience: FormAudience;
  allowResubmitWhilePending: boolean;
  /** The unguessable part of the public link (/f/<token>). */
  token: string;
  /** The link as the server builds it (else the screens build it from the token). */
  publicUrl: string | null;
  sections: FormSectionDef[];
  sectionCount: number;
  fieldCount: number;
  stats: FormStats | null;
  /** The server's "takes answers right now" (open, switched on and inside its dates); null when not sent. */
  isOpenNow: boolean | null;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: FormPerson | null;
  updatedBy: FormPerson | null;
};

/** One entry of the employee field catalog (the mapping targets; GET /api/forms/field-catalog). */
export type CatalogField = {
  key: string;
  label: string;
  section: string;
  sectionLabel: string;
  type: FormFieldType;
  choices: string[];
  /** Shown masked (last 4) to the employee and in the review. */
  sensitive: boolean;
  /** False = shown only (HR-only employment details, or a field no form may write): never collected. */
  employeeEditable: boolean;
  help: string;
  validation: FieldValidation;
};

export type FieldCatalog = { fields: CatalogField[]; sections: { key: string; label: string }[] };

export type FormEmployeeRef = {
  id: number | null;
  name: string;
  code: string;
  department: string | null;
  designation: string | null;
  branch: string | null;
  photoUrl: string | null;
  phone: string | null;
};

export type SubmissionRow = {
  id: number;
  formId: number | null;
  formTitle: string;
  employee: FormEmployeeRef;
  status: SubmissionStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewedBy: FormPerson | null;
  version: number;
  /** Fields with a new value (added + modified + custom). */
  changedCount: number | null;
  fieldCount: number | null;
  approvedCount: number | null;
  rejectedCount: number | null;
  remark: string;
};

export type SubmissionValue = {
  /** The value row's own id (decisions use the field id). */
  id: number | null;
  fieldId: number;
  label: string;
  section: string;
  type: FormFieldType;
  mapping: string | null;
  /** The profile's value when the employee submitted (masked when sensitive). */
  existing: string | null;
  /** What the employee sent (masked when sensitive). */
  newValue: string | null;
  changeKind: ChangeKind;
  /** HR decides on it (added, modified, custom); an unchanged value is only shown. */
  decidable: boolean;
  decision: FieldDecision;
  remark: string;
  sensitive: boolean;
  /** The full new value of a sensitive field, sent only to an account that may verify (to compare with the proof). */
  newFull: string | null;
  fileUrl: string | null;
  fileName: string | null;
  appliedAt: string | null;
  appliedBy: FormPerson | null;
};

export type SubmissionHistoryEntry = { at: string | null; by: string; action: string; detail: string };

export type SubmissionDetail = SubmissionRow & {
  values: SubmissionValue[];
  history: SubmissionHistoryEntry[];
  correctionRemark: string;
  correctionFieldIds: number[];
  formMode: FormMode | null;
  /** The server's own answers (null when not sent: the page works them out). */
  canDecide: boolean | null;
  canApply: boolean | null;
  /** The employee sent a newer version: this one is history. */
  superseded: boolean;
  versions: { id: number; version: number; status: SubmissionStatus; superseded: boolean }[];
};

export type ApplyItem = {
  fieldId: number;
  label: string;
  mapping: string | null;
  old: string | null;
  new: string | null;
  /** A custom answer: accepted into the submission, never written to the profile. */
  custom: boolean;
};
export type ApplySkip = { fieldId: number; label: string; reason: string };
export type ApplyResult = {
  items: ApplyItem[];
  skipped: ApplySkip[];
  applied: number;
  status: SubmissionStatus | null;
  message: string;
};

export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };

// ── Tolerant readers ───────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;

const isObj = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Raw => (isObj(v) ? v : {});

/** The first of the keys the object has (not undefined). */
function pick(o: Raw, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined) return o[k];
  return undefined;
}

export function str(v: unknown, fallback = ""): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return fallback;
}

export function strOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map((x) => str(x)).join(", ");
  return null;
}

export function numOrNull(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

const bool = (v: unknown, fallback = false): boolean => (typeof v === "boolean" ? v : fallback);

const ids = (v: unknown): number[] =>
  Array.isArray(v) ? v.map((x) => numOrNull(isObj(x) ? x.id : x)).filter((x): x is number => x !== null) : [];

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** A list as the server sends it: an array, or {results | items | rows | data}. */
export function listOf(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  const o = obj(data);
  for (const k of ["results", "items", "rows", "data", "forms", "submissions", "employees"]) {
    if (Array.isArray(o[k])) return o[k] as unknown[];
  }
  return [];
}

/** A paged list: its rows and the total ({count | total}; the rows' length when neither came). */
export function pagedOf<T>(data: unknown, read: (raw: unknown) => T, page = 1, pageSize = 25): Paged<T> {
  const rows = listOf(data).map(read);
  const o = obj(data);
  const total = numOrNull(pick(o, "count", "total", "totalCount")) ?? rows.length;
  return {
    items: rows,
    total,
    page: numOrNull(o.page) ?? page,
    pageSize: numOrNull(pick(o, "pageSize", "page_size")) ?? pageSize,
  };
}

function person(v: unknown): FormPerson | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string") return { id: null, name: v };
  const o = obj(v);
  const name = str(pick(o, "name", "fullName", "full_name", "username"));
  if (!name) return null;
  return { id: numOrNull(o.id), name };
}

const CHOICE_SPLIT = /\r?\n|,/;

/** Options as a clean list (an array of strings or {value,label}, or one comma / line separated string). */
export function optionsOf(v: unknown): string[] {
  const raw: unknown[] = Array.isArray(v) ? v : typeof v === "string" ? v.split(CHOICE_SPLIT) : [];
  const out: string[] = [];
  for (const item of raw) {
    const s = (isObj(item) ? str(pick(item, "label", "value")) : str(item)).trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

export function readValidation(v: unknown): FieldValidation {
  const o = obj(v);
  return {
    min: numOrNull(o.min),
    max: numOrNull(o.max),
    minLength: numOrNull(pick(o, "minLength", "min_length", "minLen", "min_len")),
    maxLength: numOrNull(pick(o, "maxLength", "max_length", "maxLen", "max_len", "len")),
    regex: strOrNull(pick(o, "regex", "pattern")) || null,
    regexMessage: strOrNull(pick(o, "regexMessage", "regex_message", "message")) || null,
  };
}

/** A field type from the server, or the closest one (a catalog "choice" is a dropdown, "bool" a checkbox ...). */
export function fieldTypeOf(v: unknown): FormFieldType {
  const s = str(v).toLowerCase();
  if ((FORM_FIELD_TYPES as readonly string[]).includes(s)) return s as FormFieldType;
  const alias: Record<string, FormFieldType> = {
    choice: "dropdown",
    select: "dropdown",
    enum: "dropdown",
    bool: "checkbox",
    boolean: "checkbox",
    multi: "multi_checkbox",
    multiselect: "multi_checkbox",
    multi_select: "multi_checkbox",
    integer: "number",
    int: "number",
    decimal: "number",
    float: "number",
    long_text: "textarea",
    longtext: "textarea",
    tel: "phone",
    mobile: "phone",
    image: "file",
    upload: "file",
    document: "file",
    datetime: "date",
  };
  return alias[s] ?? "text";
}

export function readField(v: unknown, index = 0): FormFieldDef {
  const o = obj(v);
  return {
    id: numOrNull(o.id),
    label: str(o.label),
    help: str(pick(o, "help", "helpText", "help_text")),
    type: fieldTypeOf(pick(o, "type", "fieldType", "field_type")),
    options: optionsOf(pick(o, "options", "choices")),
    required: bool(o.required),
    order: numOrNull(o.order) ?? index,
    mapping: strOrNull(pick(o, "mapping", "mappingKey", "mapping_key", "profileField", "profile_field")) || null,
    validation: readValidation(o.validation),
  };
}

export function readSection(v: unknown, index = 0): FormSectionDef {
  const o = obj(v);
  const fields = listOf(pick(o, "fields")).map(readField);
  fields.sort((a, b) => a.order - b.order);
  return {
    id: numOrNull(o.id),
    title: str(pick(o, "title", "label", "name")),
    description: str(pick(o, "description", "help")),
    order: numOrNull(o.order) ?? index,
    fields,
  };
}

export function readAudience(v: unknown): FormAudience {
  const o = obj(v);
  const employeeIds = ids(pick(o, "employeeIds", "employee_ids", "employees"));
  const branchIds = ids(pick(o, "branchIds", "branch_ids", "branches"));
  const departmentIds = ids(pick(o, "departmentIds", "department_ids", "departments"));
  const filters = obj(o.filters);
  const employmentType = str(pick(o, "employmentType", "employment_type") ?? pick(filters, "employmentType"));
  const fBranches = ids(pick(filters, "branchIds", "branch_ids"));
  const fDepartments = ids(pick(filters, "departmentIds", "department_ids"));
  const declared = str(pick(o, "mode", "type", "kind"));
  const mode: AudienceMode =
    declared === "all" || declared === "all_active"
      ? "all"
      : declared === "filters" || declared === "filter"
        ? "filters"
        : declared === "selected" || declared === "employees"
          ? "selected"
          : employeeIds.length
            ? "selected"
            : employmentType || branchIds.length || departmentIds.length || fBranches.length || fDepartments.length
              ? "filters"
              : "all";
  return {
    mode,
    employmentType: employmentType === "staff" || employmentType === "production" ? employmentType : "",
    branchIds: branchIds.length ? branchIds : fBranches,
    departmentIds: departmentIds.length ? departmentIds : fDepartments,
    employeeIds,
  };
}

export function readStats(v: unknown): FormStats | null {
  if (!isObj(v)) return null;
  const n = (...keys: string[]) => numOrNull(pick(v, ...keys));
  return {
    audience: n("audience", "audienceCount", "audience_count", "total"),
    submitted: n("submitted", "submissions", "totalSubmissions", "total_submissions"),
    pending: n("pending"),
    approved: n("approved"),
    rejected: n("rejected"),
    partiallyApproved: n("partiallyApproved", "partially_approved"),
    correctionRequested: n("correctionRequested", "correction_requested"),
    applied: n("applied"),
    notResponded: n("notResponded", "not_responded"),
  };
}

export function readForm(v: unknown): FormDefinition {
  const o = obj(v);
  const sections = listOf(o.sections).map(readSection);
  sections.sort((a, b) => a.order - b.order);
  const kind = oneOf<FormKind>(o.kind, ["master_data", "custom"], "custom");
  const mode = oneOf<FormMode>(
    pick(o, "mode", "masterDataMode", "master_data_mode"),
    ["missing_only", "verify_existing", "custom_fields"],
    kind === "master_data" ? "missing_only" : "custom_fields",
  );
  const status = str(o.status);
  const fieldsInSections = sections.reduce((n, s) => n + s.fields.length, 0);
  return {
    id: numOrNull(o.id) ?? 0,
    title: str(o.title),
    description: str(o.description),
    kind,
    mode,
    status: status === "open" || status === "closed" ? status : "draft",
    enabled: bool(o.enabled, true),
    opensAt: strOrNull(pick(o, "opensAt", "opens_at")) || null,
    closesAt: strOrNull(pick(o, "closesAt", "closes_at")) || null,
    audience: readAudience(o.audience),
    allowResubmitWhilePending: bool(pick(o, "allowResubmitWhilePending", "allow_resubmit_while_pending")),
    token: str(pick(o, "token", "slug")),
    publicUrl: strOrNull(pick(o, "publicUrl", "public_url", "link", "url")) || null,
    sections,
    sectionCount: numOrNull(pick(o, "sectionCount", "section_count")) ?? sections.length,
    fieldCount: numOrNull(pick(o, "fieldCount", "field_count")) ?? fieldsInSections,
    stats: readStats(pick(o, "stats", "counts")),
    isOpenNow:
      typeof pick(o, "open", "isOpen", "is_open") === "boolean" ? bool(pick(o, "open", "isOpen", "is_open")) : null,
    createdAt: strOrNull(pick(o, "createdAt", "created_at")) || null,
    updatedAt: strOrNull(pick(o, "updatedAt", "updated_at")) || null,
    createdBy: person(pick(o, "createdBy", "created_by")),
    updatedBy: person(pick(o, "updatedBy", "updated_by")),
  };
}

export function readCatalog(data: unknown): FieldCatalog {
  const o = obj(data);
  const declared = listOf(o.sections).map((s) => {
    const so = obj(s);
    return { key: str(pick(so, "key", "id")), label: str(pick(so, "label", "title", "name")) };
  });
  const sectionLabel = (key: string) =>
    declared.find((s) => s.key === key)?.label || key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  const rows = Array.isArray(data) ? data : listOf(o.fields).length ? listOf(o.fields) : listOf(data);
  const fields: CatalogField[] = rows
    .map((r) => {
      const ro = obj(r);
      const section = str(ro.section, "other");
      const readOnly = bool(
        pick(ro, "readOnly", "read_only"),
        !(bool(pick(ro, "employeeEditable", "employee_editable"), true) && bool(ro.writable, true)),
      );
      return {
        key: str(ro.key),
        label: str(ro.label, str(ro.key)),
        section,
        sectionLabel: str(pick(ro, "sectionLabel", "section_label")) || sectionLabel(section),
        type: fieldTypeOf(ro.type),
        choices: optionsOf(pick(ro, "choices", "options")),
        sensitive: bool(ro.sensitive),
        employeeEditable: !readOnly,
        help: str(ro.help),
        validation: readValidation(ro.validation),
      };
    })
    .filter((f) => f.key);
  const sections = declared.length
    ? declared
    : [...new Set(fields.map((f) => f.section))].map((key) => ({ key, label: sectionLabel(key) }));
  return { fields, sections };
}

export function readEmployee(v: unknown): FormEmployeeRef {
  const o = obj(v);
  const first = str(pick(o, "firstName", "first_name"));
  const last = str(pick(o, "lastName", "last_name"));
  return {
    id: numOrNull(pick(o, "id", "employeeId", "employee_id")),
    name: str(pick(o, "name", "fullName", "full_name", "employeeName", "employee_name")) || `${first} ${last}`.trim(),
    code: str(pick(o, "code", "employeeCode", "employee_code")),
    department: strOrNull(pick(o, "department", "departmentName", "department_name")) || null,
    designation: strOrNull(pick(o, "designation", "designationName", "designation_name")) || null,
    branch: strOrNull(pick(o, "branch", "branchName", "branch_name", "unit")) || null,
    photoUrl: strOrNull(pick(o, "photoUrl", "photo_url", "photo")) || null,
    phone: strOrNull(o.phone) || null,
  };
}

const submissionStatus = (v: unknown): SubmissionStatus => oneOf(v, SUBMISSION_STATUSES, "pending");

export function readSubmissionRow(v: unknown): SubmissionRow {
  const o = obj(v);
  const form = obj(o.form);
  // the employee as an object, or flat on the row
  const employee = isObj(o.employee) ? readEmployee(o.employee) : readEmployee({ ...o, id: o.employeeId ?? null });
  return {
    id: numOrNull(o.id) ?? 0,
    formId: numOrNull(pick(o, "formId", "form_id")) ?? numOrNull(form.id),
    formTitle: str(pick(o, "formTitle", "form_title")) || str(form.title),
    employee,
    status: submissionStatus(o.status),
    submittedAt: strOrNull(pick(o, "submittedAt", "submitted_at", "createdAt")) || null,
    reviewedAt: strOrNull(pick(o, "reviewedAt", "reviewed_at")) || null,
    reviewedBy: person(pick(o, "reviewedBy", "reviewed_by")),
    version: numOrNull(o.version) ?? 1,
    changedCount: numOrNull(pick(o, "changedCount", "changed_count", "changes")),
    fieldCount: numOrNull(pick(o, "fieldCount", "field_count")),
    approvedCount: numOrNull(pick(o, "approvedCount", "approved_count")),
    rejectedCount: numOrNull(pick(o, "rejectedCount", "rejected_count")),
    remark: str(o.remark),
  };
}

export function readValue(v: unknown): SubmissionValue {
  const o = obj(v);
  const field = obj(o.field);
  const fieldId = numOrNull(pick(o, "fieldId", "field_id")) ?? numOrNull(field.id) ?? numOrNull(o.field) ?? 0;
  const decision = oneOf<FieldDecision>(o.decision, ["pending", "approved", "rejected"], "pending");
  const kind = str(pick(o, "changeKind", "change_kind"));
  const existing = strOrNull(pick(o, "existing", "existingValue", "existing_value", "old"));
  const newValue = strOrNull(pick(o, "new", "newValue", "new_value", "value"));
  const mapping = strOrNull(pick(o, "mapping", "mappingKey", "mapping_key") ?? field.mapping) || null;
  const changeKind: ChangeKind =
    kind === "added" || kind === "modified" || kind === "same" || kind === "custom"
      ? kind
      : changeKindOf(existing, newValue, mapping);
  return {
    id: numOrNull(pick(o, "valueId", "id")),
    fieldId,
    label: str(o.label) || str(field.label) || `Field ${fieldId}`,
    section: str(o.section) || str(field.section),
    type: fieldTypeOf(pick(o, "type", "fieldType") ?? field.type),
    mapping,
    existing,
    newValue,
    changeKind,
    decidable: bool(o.decidable, changeKind !== "same"),
    decision,
    remark: str(o.remark),
    sensitive: bool(o.sensitive) || bool(o.masked),
    newFull: strOrNull(pick(o, "newFull", "new_full")) || null,
    fileUrl: strOrNull(pick(o, "fileUrl", "file_url", "downloadUrl", "download_url")) || null,
    fileName: strOrNull(pick(o, "fileName", "file_name")) || null,
    appliedAt: strOrNull(pick(o, "appliedAt", "applied_at")) || null,
    appliedBy: person(pick(o, "appliedBy", "applied_by")),
  };
}

/** The change a value makes when the server did not say: unmapped = custom, nothing on record = added. */
export function changeKindOf(existing: string | null, next: string | null, mapping: string | null): ChangeKind {
  if (!mapping) return "custom";
  const was = (existing ?? "").trim();
  const now = (next ?? "").trim();
  if (!was) return now ? "added" : "same";
  return was === now || !now ? "same" : "modified";
}

export function readSubmission(v: unknown): SubmissionDetail {
  const o = obj(v);
  const row = readSubmissionRow(o);
  const correction = obj(o.correction);
  const mode = str(pick(o, "formMode", "form_mode") ?? obj(o.form).mode);
  return {
    ...row,
    values: listOf(o.values).map(readValue),
    history: listOf(pick(o, "history", "decisions", "log")).map((h) => {
      const ho = obj(h);
      return {
        at: strOrNull(pick(ho, "at", "createdAt", "created_at", "time")) || null,
        by: person(pick(ho, "by", "actor", "user"))?.name ?? "",
        action: str(pick(ho, "action", "event", "kind")),
        detail: str(pick(ho, "detail", "remark", "message", "text")),
      };
    }),
    correctionRemark: str(pick(o, "correctionRemark", "correction_remark") ?? correction.remark),
    correctionFieldIds: ids(pick(o, "correctionFieldIds", "correction_field_ids") ?? correction.fieldIds),
    formMode:
      mode === "missing_only" || mode === "verify_existing" || mode === "custom_fields" ? (mode as FormMode) : null,
    canDecide: typeof o.canDecide === "boolean" ? o.canDecide : null,
    canApply: typeof o.canApply === "boolean" ? o.canApply : null,
    superseded: bool(o.superseded) || !!strOrNull(pick(o, "supersededAt", "superseded_at")),
    versions: listOf(o.versions).map((r) => {
      const ro = obj(r);
      return {
        id: numOrNull(ro.id) ?? 0,
        version: numOrNull(ro.version) ?? 1,
        status: submissionStatus(ro.status),
        superseded: bool(ro.superseded),
      };
    }),
  };
}

export function readApply(data: unknown): ApplyResult {
  const o = obj(data);
  const items = listOf(pick(o, "items", "changes", "fields") ?? data).map((r) => {
    const ro = obj(r);
    return {
      fieldId: numOrNull(pick(ro, "fieldId", "field_id")) ?? 0,
      label: str(ro.label),
      mapping: strOrNull(pick(ro, "mapping", "key")) || null,
      old: strOrNull(pick(ro, "old", "oldValue", "old_value", "from")),
      new: strOrNull(pick(ro, "new", "newValue", "new_value", "to")),
      custom: bool(ro.custom),
    };
  });
  const status = str(o.status);
  return {
    items,
    skipped: listOf(o.skipped).map((r) => {
      const ro = obj(r);
      return {
        fieldId: numOrNull(pick(ro, "fieldId", "field_id")) ?? 0,
        label: str(ro.label),
        reason: str(pick(ro, "reason", "message")),
      };
    }),
    applied: numOrNull(pick(o, "applied", "appliedCount", "applied_count")) ?? items.length,
    status: (SUBMISSION_STATUSES as readonly string[]).includes(status) ? (status as SubmissionStatus) : null,
    message: str(pick(o, "message", "detail")),
  };
}

/** The server's own sentence for a refusal ({error} / {detail} / {message}), else `fallback`. */
export function formsErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const own = formsServerText(err);
    if (own) return own;
    if (err.status === 403) return "Your role may not do this.";
    if (err.status === 429) return "Too many tries in a short time. Please wait a few minutes and try again.";
  }
  return fallback;
}

/** The server's own sentence of a refusal, or null (no fallback words). */
export function formsServerText(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = obj(err.data);
  for (const v of [data.error, data.detail, data.message]) if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}

/** The refusal's machine code ({code}), or null. */
export function formsErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const code = obj(err.data).code;
  return typeof code === "string" ? code : null;
}

/** How many identity checks are left before the lock ({attemptsLeft} of a wrong try), or null. */
export function formsAttemptsLeft(err: unknown): number | null {
  return err instanceof ApiError ? numOrNull(pick(obj(err.data), "attemptsLeft", "attempts_left")) : null;
}

/** Per-field problems of a refusal ({errors: {fieldId: message}} or [{fieldId, message}]). */
export function formsFieldErrors(err: unknown): Record<string, string> {
  if (!(err instanceof ApiError)) return {};
  const data = obj(err.data);
  const raw = pick(data, "errors", "fieldErrors", "field_errors", "fields");
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const io = obj(item);
      const id = str(pick(io, "fieldId", "field_id", "field", "key"));
      const msg = str(pick(io, "message", "error", "detail"));
      if (id && msg) out[id] = msg;
    }
  } else if (isObj(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      const msg = Array.isArray(v) ? v.map((x) => str(x)).join(" ") : str(v);
      if (msg) out[k] = msg;
    }
  }
  return out;
}

// ── HR: queries ────────────────────────────────────────────────────────────────

export const isFormsQuery = (q: { queryKey: readonly unknown[] }) =>
  typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(BASE);

export const invalidateForms = (client: QueryClient) => client.invalidateQueries({ predicate: isFormsQuery });

function qs(params: Record<string, string | number | null | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

export const formsListKey = () => [BASE] as const;
export const formKey = (id: number) => [`${BASE}/${id}`] as const;

export const useForms = (enabled = true) =>
  useQuery({
    queryKey: formsListKey(),
    queryFn: async () => listOf(await customFetch<unknown>(BASE)).map(readForm),
    enabled,
  });

export const useForm = (id: number | null) =>
  useQuery({
    queryKey: formKey(id ?? 0),
    queryFn: async () => readForm(await customFetch<unknown>(`${BASE}/${id}`)),
    enabled: id != null && id > 0,
  });

export const useFieldCatalog = (enabled = true) =>
  useQuery({
    queryKey: [`${BASE}/field-catalog`],
    queryFn: async () => readCatalog(await customFetch<unknown>(`${BASE}/field-catalog`)),
    enabled,
    staleTime: 5 * 60_000,
  });

export const useFormStats = (id: number | null) =>
  useQuery({
    queryKey: [`${BASE}/${id}/stats`],
    queryFn: async () => readStats(await customFetch<unknown>(`${BASE}/${id}/stats`)),
    enabled: id != null && id > 0,
  });

export type SubmissionFilters = { status?: string; q?: string; page?: number; pageSize?: number };

export const useSubmissions = (formId: number | null, f: SubmissionFilters) => {
  const url = `${BASE}/${formId}/submissions${qs({ status: f.status, q: f.q, page: f.page, pageSize: f.pageSize })}`;
  return useQuery({
    queryKey: [url],
    queryFn: async () => pagedOf(await customFetch<unknown>(url), readSubmissionRow, f.page, f.pageSize),
    enabled: formId != null && formId > 0,
    placeholderData: (prev) => prev,
  });
};

export const useNotResponded = (formId: number | null, f: { q?: string; page?: number; pageSize?: number }) => {
  const url = `${BASE}/${formId}/not-responded${qs({ q: f.q, page: f.page, pageSize: f.pageSize })}`;
  return useQuery({
    queryKey: [url],
    queryFn: async () => pagedOf(await customFetch<unknown>(url), readEmployee, f.page, f.pageSize),
    enabled: formId != null && formId > 0,
    placeholderData: (prev) => prev,
  });
};

/**
 * Every audience member of a form who has not responded yet, under the search (for the Not responded tab's Excel / PDF
 * export): the list is paged on the server (at most 200 a page), so the pages are read one after another.
 */
export async function fetchAllNotResponded(formId: number, q?: string): Promise<FormEmployeeRef[]> {
  const pageSize = 200;
  const out: FormEmployeeRef[] = [];
  for (let page = 1; page <= 500; page += 1) {
    const url = `${BASE}/${formId}/not-responded${qs({ q, page, pageSize })}`;
    const chunk = pagedOf(await customFetch<unknown>(url), readEmployee, page, pageSize);
    out.push(...chunk.items);
    if (chunk.items.length < pageSize || out.length >= chunk.total) break;
  }
  return out;
}

export const submissionKey = (sid: number) => [`${BASE}/submissions/${sid}`] as const;

export const useSubmission = (sid: number | null) =>
  useQuery({
    queryKey: submissionKey(sid ?? 0),
    queryFn: async () => readSubmission(await customFetch<unknown>(`${BASE}/submissions/${sid}`)),
    enabled: sid != null && sid > 0,
  });

// ── HR: changes ────────────────────────────────────────────────────────────────

/** What the builder saves (POST /api/forms, PATCH /api/forms/<id>). */
export type FormInput = {
  title: string;
  description: string;
  kind: FormKind;
  mode: FormMode;
  opensAt: string | null;
  closesAt: string | null;
  audience: FormAudience;
  allowResubmitWhilePending: boolean;
  sections: (Omit<FormSectionDef, "fields"> & { fields: FormFieldDef[] })[];
};

const json = (body: unknown) => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" } });

export function useSaveForm() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, input }: { id: number | null; input: FormInput }) =>
      readForm(
        await customFetch<unknown>(id ? `${BASE}/${id}` : BASE, { method: id ? "PATCH" : "POST", ...json(input) }),
      ),
    onSuccess: () => invalidateForms(client),
  });
}

export function useDeleteForm() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => customFetch<unknown>(`${BASE}/${id}`, { method: "DELETE" }),
    onSuccess: () => invalidateForms(client),
  });
}

/** Open / close / back to draft, or switch the link on / off. `status` and its verb both go (the server reads one). */
export type FormStatusChange = { status?: FormStatus; enabled?: boolean };

export const statusVerb = (s: FormStatus) => (s === "closed" ? "close" : s);

export function useFormStatus() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, change }: { id: number; change: FormStatusChange }) => {
      const body: Record<string, unknown> = {};
      if (change.status) {
        body.status = change.status;
        body.action = statusVerb(change.status);
      }
      if (change.enabled !== undefined) body.enabled = change.enabled;
      return customFetch<unknown>(`${BASE}/${id}/status`, { method: "POST", ...json(body) });
    },
    onSuccess: () => invalidateForms(client),
  });
}

export function useRegenerateLink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      const data = obj(await customFetch<unknown>(`${BASE}/${id}/regenerate-link`, { method: "POST" }));
      return {
        token: str(pick(data, "token", "slug")),
        publicUrl: strOrNull(pick(data, "publicUrl", "public_url", "link", "url")) || null,
      };
    },
    onSuccess: () => invalidateForms(client),
  });
}

export type DecisionInput = {
  fields?: { fieldId: number; decision: "approved" | "rejected"; remark?: string }[];
  all?: "approve" | "reject";
  remark?: string;
};

export function useDecideSubmission(sid: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: DecisionInput) =>
      customFetch<unknown>(`${BASE}/submissions/${sid}/decide`, { method: "POST", ...json(input) }),
    onSuccess: () => invalidateForms(client),
  });
}

export function useRequestCorrection(sid: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: { remark: string; fieldIds?: number[] }) =>
      customFetch<unknown>(`${BASE}/submissions/${sid}/request-correction`, { method: "POST", ...json(input) }),
    onSuccess: () => invalidateForms(client),
  });
}

/** The dry run (the exact old -> new list) and the real write; only the real one refreshes the lists. */
export function useApplySubmission(sid: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ dryRun }: { dryRun: boolean }) =>
      readApply(
        await customFetch<unknown>(`${BASE}/submissions/${sid}/apply`, { method: "POST", ...json({ dryRun }) }),
      ),
    onSuccess: (_data, vars) => {
      if (!vars.dryRun) void invalidateForms(client);
    },
  });
}

/** A submitted file for HR: the value's signed short link, else asked for by its field (GET .../file/<fieldId>). */
export async function submissionFileUrl(sid: number, value: SubmissionValue): Promise<string | null> {
  // a fresh signed link (they last 15 minutes; the page may have been open longer), else the one the page has
  let url: string | null = null;
  try {
    const data = obj(await customFetch<unknown>(`${BASE}/submissions/${sid}/file/${value.fieldId}`));
    url = strOrNull(pick(data, "url", "fileUrl", "downloadUrl")) || null;
  } catch (err) {
    if (!value.fileUrl) throw err;
  }
  return apiFileUrl(url ?? value.fileUrl);
}

/**
 * A file link of the API on the API's own origin: the server may build it with a host the browser cannot reach (on
 * dev "http://localhost/api/..." without the port), so an /api/ path is always re-based on getApiOrigin().
 */
export function apiFileUrl(url: string | null): string | null {
  if (!url) return null;
  const at = url.indexOf("/api/");
  if (url.startsWith("/api/")) return `${getApiOrigin()}${url}`;
  if (/^https?:\/\//i.test(url) && at > 0 && url.slice(0, at).split("/").length === 3) {
    return `${getApiOrigin()}${url.slice(at)}`;
  }
  return url;
}

// ── Public: the employee's link (no HR login) ─────────────────────────────────

export type PublicCompany = { name: string; logoUrl: string | null };

export type PublicFormInfo = {
  title: string;
  description: string;
  open: boolean;
  closedMessage: string;
  company: PublicCompany | null;
  closesAt: string | null;
};

export type PublicField = {
  id: number;
  label: string;
  help: string;
  type: FormFieldType;
  options: string[];
  required: boolean;
  section: string;
  sectionDescription: string;
  /** The value on the profile (masked when sensitive); null/"" = nothing on record. */
  existing: string | null;
  sensitive: boolean;
  mapped: boolean;
  validation: FieldValidation;
  /** HR's remark when this field was sent back for correction. */
  correctionRemark: string;
  /** Shown only (an HR-only profile field): the employee reads it, never changes it. */
  readOnly: boolean;
  /** Verification: the value on record is shown with Correct / Change (else it is only a hint over the box). */
  verify: boolean;
  /** What the employee sent last time (a correction; never for a sensitive field or a file). */
  previousValue: string | null;
};

export type PreviousSubmission = {
  status: SubmissionStatus;
  submittedAt: string | null;
  version: number;
  remark: string;
  correctionFieldIds: number[];
  /** Field id -> HR's remark on that field (a rejection or a correction). */
  fieldRemarks: Record<string, string>;
};

export type IdentifyResult = {
  session: string;
  expiresAt: string | null;
  employee: FormEmployeeRef;
  mode: FormMode;
  fields: PublicField[];
  previous: PreviousSubmission | null;
  /** False when the employee may not send now (one is waiting for HR and re-sending is not allowed). */
  canSubmit: boolean;
  /** Missing-data mode with nothing missing on the record ("Your details are complete, thank you"). */
  complete: boolean;
  message: string;
};

export type SubmitResult = { submissionId: number | null; message: string };

export function readPublicInfo(data: unknown): PublicFormInfo {
  const o = obj(data);
  const company = obj(o.company);
  return {
    title: str(o.title),
    description: str(o.description),
    open: bool(pick(o, "open", "isOpen", "is_open"), true),
    closedMessage: str(pick(o, "closedMessage", "closed_message")),
    company: isObj(o.company)
      ? { name: str(company.name), logoUrl: strOrNull(pick(company, "logoUrl", "logo_url", "logo")) || null }
      : null,
    closesAt: strOrNull(pick(o, "closesAt", "closes_at")) || null,
  };
}

function readPublicField(v: unknown, sectionTitle = "", sectionDescription = ""): PublicField {
  const o = obj(v);
  const existing = strOrNull(pick(o, "existing", "existingValue", "existing_value", "current", "value"));
  return {
    id: numOrNull(pick(o, "id", "fieldId", "field_id")) ?? 0,
    label: str(o.label),
    help: str(pick(o, "help", "helpText", "help_text")),
    type: fieldTypeOf(o.type),
    options: optionsOf(pick(o, "options", "choices")),
    required: bool(o.required),
    section: str(pick(o, "sectionTitle", "section_title", "section")) || sectionTitle,
    sectionDescription: str(pick(o, "sectionDescription", "section_description")) || sectionDescription,
    // a placeholder on record ("-", "NA") is nothing on record: the server says so with hasExisting
    existing: existing && existing.trim() && pick(o, "hasExisting", "has_existing") !== false ? existing : null,
    sensitive: bool(o.sensitive) || bool(o.masked),
    mapped: bool(o.mapped, !!strOrNull(pick(o, "mapping", "mappingKey"))),
    validation: readValidation(o.validation),
    correctionRemark: str(pick(o, "correctionRemark", "correction_remark", "remark")),
    readOnly: bool(pick(o, "readOnly", "read_only")),
    // an older reply without the flag: whatever is on record is verified
    verify: bool(o.verify, !!(existing && existing.trim())),
    previousValue: strOrNull(pick(o, "previousValue", "previous_value")) || null,
  };
}

export function readIdentify(data: unknown): IdentifyResult {
  const o = obj(data);
  // the fields flat (each naming its section), or grouped as sections
  const fields: PublicField[] = listOf(o.fields).length
    ? listOf(o.fields).map((f) => readPublicField(f))
    : listOf(o.sections).flatMap((s) => {
        const so = obj(s);
        const title = str(pick(so, "title", "label"));
        const description = str(so.description);
        return listOf(so.fields).map((f) => readPublicField(f, title, description));
      });
  const prev = obj(pick(o, "previous", "previousSubmission", "previous_submission"));
  const remarks: Record<string, string> = {};
  const rawRemarks = pick(prev, "fieldRemarks", "field_remarks", "remarks");
  if (isObj(rawRemarks)) {
    for (const [k, v] of Object.entries(rawRemarks)) if (str(v)) remarks[k] = str(v);
  } else if (Array.isArray(rawRemarks)) {
    for (const r of rawRemarks) {
      const ro = obj(r);
      const id = str(pick(ro, "fieldId", "field_id"));
      if (id && str(ro.remark)) remarks[id] = str(ro.remark);
    }
  }
  const previous: PreviousSubmission | null = isObj(pick(o, "previous", "previousSubmission", "previous_submission"))
    ? {
        status: submissionStatus(prev.status),
        submittedAt: strOrNull(pick(prev, "submittedAt", "submitted_at")) || null,
        version: numOrNull(prev.version) ?? 1,
        remark: str(pick(prev, "remark", "correctionRemark", "correction_remark")),
        correctionFieldIds: ids(pick(prev, "correctionFieldIds", "correction_field_ids", "fieldIds")),
        fieldRemarks: remarks,
      }
    : null;
  return {
    session: str(pick(o, "session", "sessionToken", "session_token", "token")),
    expiresAt: strOrNull(pick(o, "expiresAt", "expires_at")) || null,
    employee: readEmployee(o.employee),
    mode: oneOf<FormMode>(o.mode, ["missing_only", "verify_existing", "custom_fields"], "custom_fields"),
    fields,
    previous,
    canSubmit: bool(pick(o, "canSubmit", "can_submit"), true),
    complete: bool(o.complete),
    message: str(o.message),
  };
}

/** The public calls' own fetch: no Authorization header and no cookies (an HR session never rides along). */
async function publicFetch<T>(path: string, init: { method?: string; body?: BodyInit; session?: string } = {}) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (typeof init.body === "string") headers["content-type"] = "application/json";
  if (init.session) headers["X-Form-Session"] = init.session;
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

export const publicFormKey = (token: string) => [`${PUBLIC}/${token}`] as const;

export const usePublicForm = (token: string) =>
  useQuery({
    queryKey: publicFormKey(token),
    queryFn: async () => readPublicInfo(await publicFetch<unknown>(`${PUBLIC}/${encodeURIComponent(token)}`)),
    enabled: !!token,
    retry: false,
    staleTime: 60_000,
  });

export async function identifyForForm(
  token: string,
  input: { employeeCode: string; dateOfBirth: string },
): Promise<IdentifyResult> {
  return readIdentify(
    await publicFetch<unknown>(`${PUBLIC}/${encodeURIComponent(token)}/identify`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  );
}

export async function submitForm(token: string, session: string, body: FormData): Promise<SubmitResult> {
  if (!body.has("session")) body.append("session", session);
  const data = obj(
    await publicFetch<unknown>(`${PUBLIC}/${encodeURIComponent(token)}/submit`, { method: "POST", body, session }),
  );
  return {
    submissionId: numOrNull(pick(data, "submissionId", "submission_id", "id")),
    message: str(pick(data, "message", "detail")),
  };
}
