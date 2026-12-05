// The Employee Profile's server answers, read defensively (the API was built alongside this page): a part the server left
// out is empty, a key spelled a second way is still found, so a partial answer never breaks the page. Pure.

import {
  categoryOf,
  fieldLabel,
  toOptions,
  EDUCATION_LEVELS,
  type DocumentCategory,
  type ListRow,
  type MissingItem,
  type ScalarSectionKey,
  type SectionKey,
  type ServerOptions,
  type Values,
} from "./logic";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : null;
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const first = (o: Obj | null | undefined, ...keys: string[]): unknown => {
  if (!o) return undefined;
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};
/** A name given as text or as {name} / {title}. */
const nameOf = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() || null;
  if (isObj(v)) return str(v.name) ?? str(v.title) ?? str(v.fullName);
  return null;
};
const listOf = (v: unknown, ...keys: string[]): unknown[] => {
  if (Array.isArray(v)) return v;
  if (isObj(v)) for (const k of keys) if (Array.isArray(v[k])) return v[k] as unknown[];
  return [];
};

// ── Profile ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ProfileHeader = {
  id: number;
  employeeCode: string;
  name: string;
  firstName: string;
  lastName: string;
  photoUrl: string | null;
  designation: string | null;
  department: string | null;
  branch: string | null;
  unitCode: string | null;
  employmentType: string | null;
  status: string | null;
  joinDate: string | null;
  hod: string | null;
  reportingManager: string | null;
  confirmationDate: string | null;
  /** The server's own yes / no (null: it did not say). */
  isConfirmed: boolean | null;
  isFactory: boolean;
  phone: string | null;
  email: string | null;
};

export type ProfileSections = Record<ScalarSectionKey, Values | null> & {
  education: ListRow[] | null;
  experience: ListRow[] | null;
  family: ListRow[] | null;
  /** Parents' names, wherever the server keeps them (family object or personal). */
  parents: Values | null;
  /** Which section a Save of the parents' names goes to. */
  parentsSection: "family" | "personal";
};

export type Completeness = {
  percent: number | null;
  filled: number | null;
  total: number | null;
  missing: MissingItem[];
};

export type ProfilePermissions = {
  canEdit: Partial<Record<SectionKey | "documents", boolean>>;
  canView: Partial<Record<SectionKey | "documents", boolean>>;
  /** False when the answer carried no permissions (the old employee endpoint): nothing is editable from here then. */
  provided: boolean;
};

/** Where the education, experience and government-ID rows came from (profile, the onboarding form, nothing yet). */
export type ProfileMeta = {
  educationSource: string | null;
  experienceSource: string | null;
  governmentIdsSource: string | null;
  onboardingCandidateId: number | null;
  onboardingRef: string | null;
};

const NO_META: ProfileMeta = {
  educationSource: null,
  experienceSource: null,
  governmentIdsSource: null,
  onboardingCandidateId: null,
  onboardingRef: null,
};

export type ProfileData = {
  header: ProfileHeader;
  sections: ProfileSections;
  completeness: Completeness;
  permissions: ProfilePermissions;
  /** The latest five History rows (recentActivity). */
  activity: HistoryEntry[];
  /** What each section's dialog may send (`editable`); null when the server did not say (nothing is editable). */
  editable: Record<string, string[]> | null;
  /** The server's dropdown choices (`options`). */
  options: ServerOptions | null;
  meta: ProfileMeta;
  /** "profile": GET /profile answered; "employee": built from GET /employees/<id> while the profile API is missing. */
  source: "profile" | "employee";
};

export function headerOf(raw: Obj | null | undefined, id: number): ProfileHeader {
  const e = raw ?? {};
  const firstName = str(e.firstName) ?? "";
  const lastName = str(e.lastName) ?? "";
  const name = str(e.name) ?? str(e.fullName) ?? (`${firstName} ${lastName}`.trim() || "Employee");
  return {
    id: num(e.id) ?? id,
    employeeCode: str(first(e, "employeeCode", "code")) ?? "",
    name,
    firstName,
    lastName,
    photoUrl: str(e.photoUrl),
    designation: nameOf(first(e, "designationTitle", "designation")),
    department: nameOf(first(e, "departmentName", "department")),
    branch: nameOf(first(e, "branchName", "branch")),
    unitCode: str(e.unitCode),
    employmentType: str(e.employmentType),
    status: str(e.status),
    joinDate: str(first(e, "joinDate", "joiningDate", "dateOfJoining")),
    hod: nameOf(first(e, "hod", "hodName", "headOfDepartment")),
    reportingManager: nameOf(first(e, "reportingManager", "reportingManagerName", "supervisor")),
    confirmationDate: str(e.confirmationDate),
    isConfirmed: typeof e.isConfirmed === "boolean" ? e.isConfirmed : null,
    isFactory: e.isFactory === true,
    phone: str(e.phone),
    email: str(e.email),
  };
}

const pick = (e: Obj, keys: string[]): Values => {
  const out: Values = {};
  for (const k of keys) if (k in e) out[k] = e[k];
  return out;
};

/** The sections drawn from the flat employee record (GET /api/employees/<id>), for when the profile API is not there. */
export function sectionsFromEmployee(e: Obj): ProfileSections {
  return {
    personal: pick(e, ["firstName", "lastName", "gender", "dateOfBirth", "bloodGroup", "nationality"]),
    contact: pick(e, ["phone", "email", "address"]),
    emergency: pick(e, ["emergencyContact"]),
    employment: {
      ...pick(e, [
        "employeeCode",
        "employmentType",
        "departmentId",
        "departmentName",
        "designationId",
        "designationTitle",
        "branchId",
        "branchName",
        "unitCode",
        "joinDate",
        "confirmationDate",
        "status",
        "reportingManager",
        "workstation",
        "zone",
        "staffTier",
        "productionPayCycle",
        "biometricDeviceId",
      ]),
    },
    bank: pick(e, ["bankName", "bankAccount", "bankIfsc"]),
    governmentIds: pick(e, ["idProof"]),
    salary: pick(e, ["salaryType", "salaryAmount", "salaryPerShift", "salaryBreakup", "productionSplit"]),
    statutory: pick(e, ["pfNumber", "esiNumber", "uanNumber", "coEmpEnabled", "tdsEnabled", "tdsPercent"]),
    other: null,
    education: null,
    experience: null,
    family: null,
    parents: pick(e, ["fatherName", "motherName"]),
    parentsSection: "personal",
  };
}

const scalar = (v: unknown): Values | null => (isObj(v) ? (v as Values) : null);
const rows = (v: unknown, ...keys: string[]): ListRow[] | null =>
  v === null || v === undefined ? null : (listOf(v, "items", "rows", ...keys).filter(isObj) as ListRow[]);

export function sectionsOf(raw: unknown): ProfileSections {
  const s = isObj(raw) ? raw : {};
  const personal = scalar(s.personal);
  const familyRaw = s.family ?? s.dependents;
  const familyObj = isObj(familyRaw) ? familyRaw : null;
  const parentsFromFamily = familyObj && ("fatherName" in familyObj || "motherName" in familyObj);
  const parentsSource = parentsFromFamily ? familyObj : personal;
  return {
    personal,
    contact: scalar(s.contact),
    emergency: scalar(first(s, "emergency", "emergencyContact")),
    employment: scalar(s.employment),
    bank: scalar(s.bank),
    governmentIds: scalar(first(s, "governmentIds", "government_ids", "ids")),
    salary: scalar(s.salary),
    statutory: scalar(s.statutory),
    other: scalar(s.other),
    education: rows(s.education),
    experience: rows(s.experience),
    family: rows(familyRaw, "dependents", "members"),
    parents: parentsSource
      ? {
          fatherName: parentsSource.fatherName ?? null,
          motherName: parentsSource.motherName ?? null,
          ...(parentsSource.spouseName !== undefined ? { spouseName: parentsSource.spouseName } : {}),
        }
      : null,
    parentsSection: parentsFromFamily ? "family" : "personal",
  };
}

export function completenessOf(raw: unknown): Completeness {
  if (typeof raw === "number") return { percent: clampPercent(raw), filled: null, total: null, missing: [] };
  const c = isObj(raw) ? raw : {};
  const filled = num(first(c, "filled", "done", "complete"));
  const total = num(first(c, "total", "of"));
  let percent = num(first(c, "percent", "percentage", "score", "value"));
  if (percent === null && filled !== null && total) percent = (filled / total) * 100;
  const missing = listOf(first(c, "missing", "missingFields", "pending")).map((m): MissingItem => {
    if (typeof m === "string") return { section: null, field: m, label: m };
    const o = isObj(m) ? m : {};
    return {
      section: str(o.section),
      field: str(first(o, "field", "key")),
      label: str(first(o, "label", "name", "field", "key")) ?? "Field",
    };
  });
  return { percent: percent === null ? null : clampPercent(percent), filled, total, missing };
}

const clampPercent = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

const SECTION_ALIASES: Record<string, SectionKey | "documents"> = {
  government_ids: "governmentIds",
  governmentids: "governmentIds",
  ids: "governmentIds",
};

/** {canEdit: {bank: true, ...}, canView: {...}}, or flat lists (canEdit: ["bank"]), with snake_case section names too. */
export function permissionsOf(raw: unknown): ProfilePermissions {
  if (!isObj(raw)) return { canEdit: {}, canView: {}, provided: false };
  const read = (v: unknown): ProfilePermissions["canEdit"] => {
    const out: ProfilePermissions["canEdit"] = {};
    const put = (k: string, on: boolean) => {
      const key = (SECTION_ALIASES[k] ?? SECTION_ALIASES[k.toLowerCase()] ?? k) as SectionKey | "documents";
      out[key] = on;
    };
    if (Array.isArray(v)) for (const k of v) if (typeof k === "string") put(k, true);
    if (isObj(v)) for (const [k, on] of Object.entries(v)) put(k, on === true || on === "edit" || on === "view");
    return out;
  };
  return {
    canEdit: read(first(raw, "canEdit", "edit")),
    canView: read(first(raw, "canView", "view")),
    provided: true,
  };
}

/** {section: [field]} from the server (snake_case section names too). */
export function editableOf(raw: unknown): Record<string, string[]> | null {
  if (!isObj(raw)) return null;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = SECTION_ALIASES[k] ?? SECTION_ALIASES[k.toLowerCase()] ?? k;
    if (Array.isArray(v)) out[key] = v.filter((x): x is string => typeof x === "string");
  }
  return out;
}

export function optionsOf(raw: unknown): ServerOptions | null {
  if (!isObj(raw)) return null;
  const out: ServerOptions = {};
  for (const [k, v] of Object.entries(raw)) {
    const list = toOptions(v, k === "educationLevels" ? EDUCATION_LEVELS : []);
    if (list.length) out[k] = list;
  }
  return out;
}

export function metaOf(raw: unknown): ProfileMeta {
  if (!isObj(raw)) return NO_META;
  return {
    educationSource: str(raw.educationSource),
    experienceSource: str(raw.experienceSource),
    governmentIdsSource: str(raw.governmentIdsSource),
    onboardingCandidateId: num(raw.onboardingCandidateId),
    onboardingRef: str(raw.onboardingRef),
  };
}

/** GET /api/employees/<id>/profile, read. `employee` may be the header block or the whole flat record. */
export function profileOf(raw: unknown, id: number): ProfileData {
  const r = isObj(raw) ? raw : {};
  const employee = isObj(first(r, "employee", "header")) ? (first(r, "employee", "header") as Obj) : r;
  const sections = isObj(r.sections) ? sectionsOf(r.sections) : sectionsFromEmployee(employee);
  return {
    header: withEmployment(headerOf(employee, id), sections.employment, sections.contact),
    sections,
    completeness: completenessOf(r.completeness),
    permissions: permissionsOf(r.permissions),
    activity: historyOf(first(r, "recentActivity", "activity") ?? []),
    editable: editableOf(r.editable),
    options: optionsOf(r.options),
    meta: metaOf(r.meta),
    source: "profile",
  };
}

/** The header's facts the header block left out, from the Employment section (HOD, manager, confirmation ...) and the
 *  Contact section (mobile, email). */
export function withEmployment(
  header: ProfileHeader,
  employment: Values | null,
  contact: Values | null = null,
): ProfileHeader {
  const e = (employment ?? {}) as Obj;
  const c = (contact ?? {}) as Obj;
  return {
    ...header,
    phone: header.phone ?? str(c.phone),
    email: header.email ?? str(c.email),
    isConfirmed: header.isConfirmed ?? (typeof e.isConfirmed === "boolean" ? e.isConfirmed : null),
    designation: header.designation ?? nameOf(first(e, "designationTitle", "designation")),
    department: header.department ?? nameOf(first(e, "departmentName", "department")),
    branch: header.branch ?? nameOf(first(e, "branchName", "branch")),
    unitCode: header.unitCode ?? str(e.unitCode),
    employmentType: header.employmentType ?? str(e.employmentType),
    status: header.status ?? str(e.status),
    joinDate: header.joinDate ?? str(first(e, "joinDate", "joiningDate", "dateOfJoining")),
    hod: header.hod ?? nameOf(first(e, "hod", "hodName")),
    reportingManager:
      header.reportingManager ?? nameOf(first(e, "reportingManager", "reportingManagerName", "supervisor")),
    confirmationDate: header.confirmationDate ?? str(e.confirmationDate),
  };
}

/** The flat employee record as a profile (the fallback while GET /profile is not on the server). */
export function profileFromEmployee(raw: unknown, id: number): ProfileData {
  const e = isObj(raw) ? raw : {};
  const sections = sectionsFromEmployee(e);
  return {
    header: headerOf(e, id),
    sections,
    completeness: localCompleteness(e),
    permissions: { canEdit: {}, canView: {}, provided: false },
    activity: [],
    editable: null,
    options: null,
    meta: NO_META,
    source: "employee",
  };
}

/** The Employee Web App's own 16-field "record complete" count, for the fallback. */
const WEB_APP_FIELDS: [string, string, SectionKey][] = [
  ["gender", "Gender", "personal"],
  ["dateOfBirth", "Date of birth", "personal"],
  ["bloodGroup", "Blood group", "personal"],
  ["emergencyContact", "Emergency contact", "emergency"],
  ["phone", "Mobile", "contact"],
  ["email", "Email", "contact"],
  ["address", "Address", "contact"],
  ["fatherName", "Father's name", "family"],
  ["motherName", "Mother's name", "family"],
  ["bankName", "Bank", "bank"],
  ["bankAccount", "Account number", "bank"],
  ["bankIfsc", "IFSC", "bank"],
  ["pfNumber", "PF number", "statutory"],
  ["esiNumber", "ESI number", "statutory"],
  ["uanNumber", "UAN", "statutory"],
  ["photoUrl", "Photo", "personal"],
];

export function localCompleteness(e: Obj): Completeness {
  const missing = WEB_APP_FIELDS.filter(([k]) => !str(e[k])).map(([field, label, section]) => ({
    section,
    field,
    label,
  }));
  const total = WEB_APP_FIELDS.length;
  const filled = total - missing.length;
  return { percent: clampPercent((filled / total) * 100), filled, total, missing };
}

// ── History ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Change = { field: string; label: string; before: string | null; after: string | null };
export type HistoryEntry = {
  id: string;
  at: string | null;
  by: string | null;
  section: string | null;
  /** The server's own name of the section ("Bank account"). */
  sectionLabel: string | null;
  /** profile | document | activity */
  kind: string | null;
  action: string | null;
  note: string | null;
  changes: Change[];
};

const valueText = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "object") return nameOf(v) ?? JSON.stringify(v);
  return String(v);
};

const changeOf = (c: Obj): Change => {
  const field = str(first(c, "field", "key", "name")) ?? "";
  return {
    field,
    label: str(first(c, "label", "fieldLabel")) ?? (field ? fieldLabel(field) : "Field"),
    before: valueText(first(c, "old", "oldValue", "before", "from")),
    after: valueText(first(c, "new", "newValue", "after", "to")),
  };
};

/**
 * GET /api/employees/<id>/profile/history: a list (or {rows|items|results}) of audit rows. A row is one change
 * (field/old/new) or one save with its `changes`; rows of one save (same time, same person, same section) are joined.
 */
export function historyOf(raw: unknown): HistoryEntry[] {
  const list = listOf(raw, "rows", "items", "results", "history", "entries").filter(isObj);
  const out: HistoryEntry[] = [];
  list.forEach((r, i) => {
    const at = str(first(r, "at", "changedAt", "createdAt", "timestamp", "when"));
    const by = nameOf(first(r, "by", "changedBy", "actor", "user", "editedBy"));
    const section = str(first(r, "section", "sectionKey", "module"));
    const nested = listOf(first(r, "changes", "fields"))
      .filter(isObj)
      .map(changeOf);
    const changes = nested.length ? nested : str(first(r, "field", "key")) ? [changeOf(r)] : [];
    const prev = out[out.length - 1];
    if (!nested.length && prev && prev.at === at && prev.by === by && prev.section === section && changes.length) {
      prev.changes.push(...changes);
      return;
    }
    out.push({
      id: String(first(r, "id", "uuid") ?? `row-${i}`),
      at,
      by,
      section,
      sectionLabel: str(first(r, "sectionLabel", "sectionName")),
      kind: str(r.kind),
      action: str(first(r, "action", "event")),
      note: str(first(r, "summary", "note", "remark", "reason")),
      changes,
    });
  });
  return out;
}

export type HistoryPage = { entries: HistoryEntry[]; total: number; page: number; pageSize: number };

/** GET .../profile/history?page=&pageSize=&section= -> {items, total, page, pageSize}. */
export function historyPageOf(raw: unknown, asked: { page: number; pageSize: number }): HistoryPage {
  const r = isObj(raw) ? raw : {};
  const entries = historyOf(raw);
  return {
    entries,
    total: num(r.total) ?? entries.length,
    page: num(r.page) ?? asked.page,
    pageSize: num(r.pageSize) ?? asked.pageSize,
  };
}

// ── Documents ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type DocumentItem = {
  key: string;
  source: string | null;
  title: string;
  typeLabel: string | null;
  docType: string | null;
  category: DocumentCategory;
  categoryLabel: string | null;
  fileType: string | null;
  filename: string | null;
  size: number | null;
  date: string | null;
  by: string | null;
  version: number | null;
  previewUrl: string | null;
  downloadUrl: string | null;
  canReplace: boolean;
  canShare: boolean;
  historyCount: number;
  status: string | null;
  /** A letter made from the current details (generated-offer / generated-experience): no versions, no share. */
  generated: boolean;
  activeShares: number;
  note: string | null;
};

export type DocumentsData = {
  items: DocumentItem[];
  canUpload: boolean;
  /** The kinds an upload may be filed as (the server's list), else the page's own. */
  uploadTypes: { value: string; label: string }[];
  canShare: boolean;
  /** Documents left out because the login may not open them. */
  hiddenCount: number;
  limits: { maxBytes: number | null; extensions: string[] | null };
  shareDays: { default: number; min: number; max: number };
};

export function documentOf(raw: Obj, fallbackCategory?: unknown, i = 0): DocumentItem {
  const file = isObj(raw.file) ? raw.file : {};
  const history = first(raw, "historyCount", "history");
  const categoryRaw = first(raw, "category", "group") ?? fallbackCategory;
  return {
    key: String(first(raw, "key", "id", "uid") ?? `doc-${i}`),
    source: str(first(raw, "source", "kind")),
    title:
      str(first(raw, "title", "label", "name", "typeLabel")) ??
      str(first(raw, "filename", "originalFilename")) ??
      "Document",
    typeLabel: str(first(raw, "docTypeLabel", "typeLabel", "letterType")),
    docType: str(raw.docType),
    category: categoryOf(categoryRaw),
    categoryLabel: str(first(raw, "categoryLabel")),
    fileType: str(first(raw, "fileType", "contentType", "mimeType")) ?? str(file.type),
    filename: str(first(raw, "filename", "fileName", "originalFilename")) ?? str(file.name),
    size: num(first(raw, "size", "fileSize")) ?? num(file.size),
    date: str(first(raw, "uploadedAt", "issuedAt", "date", "createdAt")),
    by: nameOf(first(raw, "by", "uploadedBy", "issuedBy", "createdBy")),
    version: num(raw.version),
    previewUrl: str(first(raw, "previewUrl", "viewUrl", "fileUrl", "url")),
    downloadUrl: str(first(raw, "downloadUrl", "fileUrl", "url")),
    canReplace: raw.canReplace === true,
    canShare: raw.canShare !== false,
    historyCount: Array.isArray(history) ? history.length : (num(history) ?? 0),
    status: str(raw.status),
    generated: raw.generated === true || String(raw.source ?? "") === "generated",
    activeShares: num(raw.activeShares) ?? 0,
    note: str(raw.note),
  };
}

/**
 * GET /api/employees/<id>/documents: a list of documents, {items|documents: [...]}, or {categories: [{key, items}]} /
 * {categories: {onboarding: [...]}}; plus canUpload and the upload kinds when the server says them.
 */
export function documentsOf(raw: unknown): DocumentsData {
  const r = isObj(raw) ? raw : {};
  const items: DocumentItem[] = [];
  const push = (list: unknown[], category?: unknown) =>
    list.filter(isObj).forEach((d) => items.push(documentOf(d, category, items.length)));
  if (Array.isArray(raw)) push(raw);
  else {
    push(listOf(first(r, "items", "documents")));
    const cats = r.categories;
    if (Array.isArray(cats))
      for (const c of cats.filter(isObj))
        push(listOf(first(c, "items", "documents")), first(c, "key", "category", "label"));
    else if (isObj(cats)) for (const [k, v] of Object.entries(cats)) push(listOf(v, "items", "documents"), k);
  }
  const perms = isObj(r.permissions) ? r.permissions : {};
  const types = listOf(first(r, "uploadTypes", "uploadCategories", "docTypes"))
    .map((t) =>
      typeof t === "string"
        ? { value: t, label: t }
        : isObj(t)
          ? { value: str(first(t, "value", "key")) ?? "", label: str(first(t, "label", "name")) ?? "" }
          : null,
    )
    .filter((t): t is { value: string; label: string } => !!t && !!t.value);
  const limits = isObj(r.limits) ? r.limits : {};
  const days = isObj(r.shareDays) ? r.shareDays : {};
  const extensions = Array.isArray(limits.extensions)
    ? limits.extensions.filter((x): x is string => typeof x === "string").map((x) => x.replace(/^\./, "").toLowerCase())
    : null;
  return {
    items,
    canUpload: (first(r, "canUpload") ?? perms.canUpload) === true,
    uploadTypes: types,
    canShare: (first(r, "canShare") ?? perms.canShare) !== false,
    hiddenCount: num(r.hiddenCount) ?? 0,
    limits: { maxBytes: num(limits.maxBytes), extensions: extensions && extensions.length ? extensions : null },
    shareDays: { default: num(days.default) ?? 7, min: num(days.min) ?? 1, max: num(days.max) ?? 30 },
  };
}

export type DocVersion = {
  version: number | null;
  at: string | null;
  by: string | null;
  filename: string | null;
  size: number | null;
  fileType: string | null;
  current: boolean;
  previewUrl: string | null;
  downloadUrl: string | null;
};
export type DocView = { at: string | null; by: string | null; via: string | null };
/** One logged action: view | download | upload | replace | share | share_revoked | shared_open | shared_refused. */
export type DocEvent = {
  id: string;
  action: string;
  by: string | null;
  public: boolean;
  at: string | null;
  detail: string | null;
};
export type DocShare = {
  id: string;
  at: string | null;
  by: string | null;
  days: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  opens: number | null;
  url: string | null;
  active: boolean;
};
export type DocHistory = { versions: DocVersion[]; views: DocView[]; shares: DocShare[]; events: DocEvent[] };

/** A file address with ?download=1 (or &download=1) added. */
export const withDownload = (url: string | null): string | null =>
  url ? (/[?&]download=1/.test(url) ? url : `${url}${url.includes("?") ? "&" : "?"}download=1`) : null;

export function shareOf(s: Obj, now: number): DocShare {
  const expiresAt = str(first(s, "expiresAt", "expires", "validUntil"));
  const revokedAt = str(s.revokedAt);
  const expired = expiresAt ? new Date(expiresAt).getTime() <= now : false;
  const status = str(s.status);
  const active = typeof s.active === "boolean" ? s.active : status ? status === "active" : !revokedAt && !expired;
  return {
    id: String(first(s, "id", "token") ?? ""),
    at: str(first(s, "at", "createdAt", "sharedAt")),
    by: nameOf(first(s, "by", "createdBy", "sharedBy")),
    days: num(s.days),
    expiresAt,
    revokedAt,
    revokedBy: nameOf(s.revokedBy),
    opens: num(first(s, "opens", "openCount", "views", "viewCount")),
    url: str(s.url),
    active,
  };
}

const eventOf = (e: Obj, i: number): DocEvent => ({
  id: String(first(e, "id") ?? `ev-${i}`),
  action: String(first(e, "action", "type", "event", "kind") ?? ""),
  by: nameOf(first(e, "by", "actor", "actorName", "user")),
  public: first(e, "actorType") === "public",
  at: str(first(e, "at", "createdAt", "viewedAt")),
  detail: str(e.detail),
});

/**
 * GET /api/employees/<id>/documents/<key>/history: {versions: [{version, current, fileName, size, uploadedAt, by,
 * replacedAt, replacedBy, fileUrl}], views: [EVENT], shares: [SHARE], events: [EVENT]}.
 */
export function docHistoryOf(raw: unknown, now = Date.now()): DocHistory {
  const r = isObj(raw) ? raw : {};
  const events = listOf(first(r, "events", "items"))
    .filter(isObj)
    .map(eventOf);
  const vs = listOf(r.versions)
    .filter(isObj)
    .map((v): DocVersion => {
      const fileUrl = str(first(v, "fileUrl", "previewUrl", "viewUrl"));
      return {
        version: num(v.version),
        at: str(first(v, "uploadedAt", "at", "createdAt")),
        by: nameOf(first(v, "by", "uploadedBy", "createdBy")),
        filename: str(first(v, "fileName", "filename", "originalFilename")),
        size: num(first(v, "size", "fileSize")),
        fileType: str(first(v, "fileType", "contentType")),
        current: v.current === true || v.isCurrent === true,
        previewUrl: fileUrl,
        downloadUrl: str(v.downloadUrl) ?? withDownload(fileUrl),
      };
    });
  if (vs.length && !vs.some((v) => v.current)) {
    const top = vs.reduce((a, b) => ((b.version ?? 0) > (a.version ?? 0) ? b : a));
    top.current = true;
  }
  const views = listOf(first(r, "views", "viewLog"))
    .filter(isObj)
    .map((v, i) => {
      const e = eventOf(v, i);
      const via =
        str(first(v, "via", "channel")) ??
        [e.action === "download" ? "downloaded" : null, e.public ? "through a shared link" : null]
          .filter(Boolean)
          .join(", ");
      return { at: e.at, by: e.by, via: via || null };
    });
  return {
    versions: vs.sort((a, b) => (b.version ?? 0) - (a.version ?? 0)),
    views,
    shares: listOf(first(r, "shares", "links"))
      .filter(isObj)
      .map((x) => shareOf(x, now)),
    events,
  };
}

/** POST .../share -> {url, expiresAt, id}. */
export function shareResultOf(raw: unknown): { url: string | null; expiresAt: string | null; id: string | null } {
  const r = isObj(raw) ? raw : {};
  const link = isObj(r.share) ? r.share : r;
  return {
    url: str(first(link, "url", "link", "shareUrl")),
    expiresAt: str(first(link, "expiresAt", "expires")),
    id: str(first(link, "id", "token")),
  };
}
