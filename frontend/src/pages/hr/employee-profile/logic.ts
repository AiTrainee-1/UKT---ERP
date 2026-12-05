// The Employee Profile page (/hr/employees/:id, owner brief 2026-12-01): its tabs, the sections each tab shows, the field
// catalogue of every section (label, how a value is shown, how it is edited and checked), and the small pure rules the
// page and its dialogs share. Pure, so the tests read it without a page.

// ── Tabs ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** ONE row of tabs (owner rule: never nested), kept in the address as ?tab=. */
export const PROFILE_TABS = [
  "overview",
  "personal",
  "contact",
  "employment",
  "education",
  "family",
  "bank",
  "salary",
  "documents",
  "history",
] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

export const TAB_LABEL: Record<ProfileTab, string> = {
  overview: "Overview",
  personal: "Personal",
  contact: "Contact & Emergency",
  employment: "Employment",
  education: "Education & Experience",
  family: "Family",
  bank: "Bank & IDs",
  salary: "Salary & Statutory",
  documents: "Documents",
  history: "History",
};

/** The tab an address names (?tab=...), or the Overview for a missing or unknown one. */
export function parseTab(value: string | null | undefined): ProfileTab {
  const v = (value ?? "").toLowerCase();
  return (PROFILE_TABS as readonly string[]).includes(v) ? (v as ProfileTab) : "overview";
}

// ── Sections ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The sections of GET /api/employees/<id>/profile (`sections.<key>`); each has its own Edit and its own view right. */
export type SectionKey =
  | "personal"
  | "contact"
  | "emergency"
  | "employment"
  | "education"
  | "experience"
  | "family"
  | "bank"
  | "governmentIds"
  | "salary"
  | "statutory"
  | "other";

export type ScalarSectionKey = Exclude<SectionKey, "education" | "experience" | "family">;
export type ListSectionKey = Extract<SectionKey, "education" | "experience" | "family">;

export const SECTION_LABEL: Record<SectionKey, string> = {
  personal: "Personal details",
  contact: "Contact",
  emergency: "Emergency contact",
  employment: "Employment",
  education: "Education",
  experience: "Work experience",
  family: "Family & dependents",
  bank: "Bank account",
  governmentIds: "Government IDs",
  salary: "Salary",
  statutory: "Statutory (PF / ESI / TDS)",
  other: "Other details",
};

/** What each tab shows. Overview, Documents and History are drawn from their own data. */
export const TAB_SECTIONS: Record<ProfileTab, SectionKey[]> = {
  overview: [],
  personal: ["personal"],
  contact: ["contact", "emergency"],
  employment: ["employment", "other"],
  education: ["education", "experience"],
  family: ["family"],
  bank: ["bank", "governmentIds"],
  salary: ["salary", "statutory"],
  documents: [],
  history: [],
};

/** The tab a section lives on (the completeness meter's "missing" links open it). */
export function tabOfSection(section: string | null | undefined): ProfileTab | null {
  if (!section) return null;
  if (section === "documents") return "documents";
  for (const tab of PROFILE_TABS) if ((TAB_SECTIONS[tab] as string[]).includes(section)) return tab;
  return null;
}

/**
 * The permission key of each section (backend permission_tree.py, Employees -> Employee profile). The server's
 * `permissions.canView/canEdit` decide; the key is only the screen's own fallback (a hidden key hides the tab, as the old
 * page's <Gate>s did), so a role that never set one sees what it saw before.
 */
export const SECTION_PERMISSION_KEY: Record<SectionKey | "documents", string> = {
  personal: "employees.profile.personal",
  other: "employees.profile.employment",
  contact: "employees.profile.contact",
  emergency: "employees.profile.contact",
  employment: "employees.profile.employment",
  education: "employees.profile.education",
  experience: "employees.profile.education",
  family: "employees.profile.family",
  bank: "employees.profile.bank",
  governmentIds: "employees.profile.government_ids",
  salary: "employees.profile.salary",
  statutory: "employees.profile.government_ids",
  documents: "employees.profile.documents",
};

export const LETTERS_KEY = "employees.letters";
export const ID_CARD_KEY = "employees.profile.id_card";
export const EDIT_PAGE_KEY = "employees.edit";

/** Sections the owner called sensitive: masked (or hidden) for a login without their own view key. */
export const SENSITIVE_SECTIONS: ReadonlySet<SectionKey> = new Set(["bank", "governmentIds", "salary", "statutory"]);

type Level = "hidden" | "view" | "edit";

/** The tabs the login may open: a tab whose every section key is hidden is left out (Overview and History always stay). */
export function visibleTabs(level: (key: string) => Level): ProfileTab[] {
  return PROFILE_TABS.filter((tab) => {
    if (tab === "overview" || tab === "history") return true;
    if (tab === "documents") return level(SECTION_PERMISSION_KEY.documents) !== "hidden";
    const keys = TAB_SECTIONS[tab].map((s) => SECTION_PERMISSION_KEY[s]);
    return keys.some((k) => level(k) !== "hidden");
  });
}

// ── Field catalogue ───────────────────────────────────────────────────────────────────────────────────────────────────

export type FieldKind =
  | "text"
  | "textarea"
  | "date"
  | "email"
  | "tel"
  | "number"
  | "money"
  | "select"
  | "bool"
  | "department"
  | "designation"
  | "branch"
  | "employee"
  | "photo"
  | "datetime";

export type Option = { value: string; label: string };

export type FieldDef = {
  key: string;
  label: string;
  kind: FieldKind;
  /** The key the Edit sends when it differs from the one shown (Department shows departmentName, edits departmentId). */
  editKey?: string;
  /** Other spellings a server may use for the same value ("department" for departmentName). */
  aliases?: string[];
  options?: Option[];
  /** Shown in a fixed-width font (numbers people read out: account, IFSC, PAN). */
  mono?: boolean;
  required?: boolean;
  /** Takes the card's whole width (an address). */
  wide?: boolean;
  /** Shown but never edited here (status, the reporting manager: their own pages change them). */
  readOnly?: boolean;
  /** Drawn even when the server sent no such key (the section's core fields). */
  core?: boolean;
  /** A rule of its own: returns the problem, or null. Only runs on a filled value. */
  check?: (value: string) => string | null;
  placeholder?: string;
  /** Edited in its section's dialog but not drawn on the card (the photo is in the header). */
  hideOnCard?: boolean;
};

export const GENDERS: Option[] = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "other", label: "Other" },
];
export const BLOOD_GROUPS: Option[] = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"].map((v) => ({
  value: v,
  label: v,
}));
export const MARITAL: Option[] = [
  { value: "single", label: "Single" },
  { value: "married", label: "Married" },
  { value: "divorced", label: "Divorced" },
  { value: "widowed", label: "Widowed" },
  { value: "other", label: "Other" },
];
export const EMPLOYMENT_TYPES: Option[] = [
  { value: "staff", label: "Staff" },
  { value: "production", label: "Production" },
];
export const SALARY_TYPES: Option[] = [
  { value: "monthly", label: "Monthly" },
  { value: "weekly", label: "Weekly" },
];
export const PAY_CYCLES: Option[] = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Bi-weekly" },
  { value: "monthly", label: "Monthly" },
];
export const STATUSES: Option[] = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "terminated", label: "Terminated" },
  { value: "resigned", label: "Resigned" },
];
export const RELATIONS: Option[] = [
  { value: "spouse", label: "Spouse" },
  { value: "child", label: "Child" },
  { value: "father", label: "Father" },
  { value: "mother", label: "Mother" },
  { value: "sibling", label: "Sibling" },
  { value: "other", label: "Other" },
];
export const EDUCATION_LEVELS: Option[] = [
  { value: "10th", label: "10th" },
  { value: "12th", label: "12th" },
  { value: "diploma", label: "Diploma" },
  { value: "ug", label: "Degree (UG)" },
  { value: "pg", label: "Post-graduate (PG)" },
  { value: "other", label: "Other" },
];

const digits = (v: string) => v.replace(/\D/g, "");

export const CHECKS = {
  email: (v: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? null : "Enter a valid email address."),
  phone: (v: string) => {
    const d = digits(v);
    return d.length === 10 || (d.length === 12 && d.startsWith("91")) ? null : "Enter a 10-digit mobile number.";
  },
  ifsc: (v: string) =>
    /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.trim().toUpperCase()) ? null : "IFSC is 11 characters, e.g. SBIN0001234.",
  pan: (v: string) => (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.trim().toUpperCase()) ? null : "PAN looks like ABCDE1234F."),
  aadhaar: (v: string) => (digits(v).length === 12 ? null : "Aadhaar has 12 digits."),
  uan: (v: string) => (digits(v).length === 12 ? null : "UAN has 12 digits."),
  account: (v: string) => (/^\d{6,20}$/.test(v.replace(/\s/g, "")) ? null : "Account number is 6 to 20 digits."),
  esi: (v: string) => (/^\d{10}(\d{7})?$/.test(digits(v)) ? null : "ESI number has 10 or 17 digits."),
  pincode: (v: string) => (/^\d{6}$/.test(v.trim()) ? null : "PIN code has 6 digits."),
  year: (v: string) => (/^(19|20)\d{2}$/.test(v.trim()) ? null : "Enter a year like 2018."),
  percent: (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? null : "Enter a percentage from 0 to 100.";
  },
  amount: (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? null : "Enter an amount.";
  },
};

/** Every scalar section's fields, in the order they are shown. */
export const SECTION_FIELDS: Record<ScalarSectionKey, FieldDef[]> = {
  personal: [
    { key: "firstName", label: "First name", kind: "text", required: true, core: true },
    { key: "lastName", label: "Last name", kind: "text", required: true, core: true },
    { key: "gender", label: "Gender", kind: "select", options: GENDERS, core: true },
    { key: "dateOfBirth", label: "Date of birth", kind: "date", core: true },
    { key: "bloodGroup", label: "Blood group", kind: "select", options: BLOOD_GROUPS, core: true },
    { key: "maritalStatus", label: "Marital status", kind: "select", options: MARITAL },
    { key: "nationality", label: "Nationality", kind: "text", core: true },
    { key: "religion", label: "Religion", kind: "text" },
    { key: "motherTongue", label: "Mother tongue", kind: "text" },
    { key: "languages", label: "Languages known", kind: "text" },
    { key: "identificationMark", label: "Identification mark", kind: "text", wide: true },
    { key: "photoUrl", label: "Photo", kind: "photo", hideOnCard: true },
  ],
  contact: [
    {
      key: "phone",
      aliases: ["mobile"],
      label: "Mobile",
      kind: "tel",
      required: true,
      core: true,
      check: CHECKS.phone,
    },
    { key: "alternatePhone", label: "Alternate mobile", kind: "tel", check: CHECKS.phone },
    { key: "email", label: "Email", kind: "email", core: true, check: CHECKS.email },
    { key: "personalEmail", label: "Personal email", kind: "email", check: CHECKS.email },
    { key: "address", label: "Current address", kind: "textarea", wide: true, core: true },
    { key: "permanentAddress", label: "Permanent address", kind: "textarea", wide: true },
    { key: "city", label: "City", kind: "text" },
    { key: "state", label: "State", kind: "text" },
    { key: "pincode", label: "PIN code", kind: "text", check: CHECKS.pincode },
    { key: "branchAddress", label: "Branch address", kind: "textarea", wide: true, readOnly: true },
  ],
  emergency: [
    { key: "emergencyName", label: "Contact name", kind: "text" },
    { key: "emergencyRelation", label: "Relation", kind: "text" },
    { key: "emergencyPhone", label: "Contact phone", kind: "tel", check: CHECKS.phone },
    { key: "emergencyContact", label: "Emergency contact", kind: "text", wide: true, core: true },
  ],
  employment: [
    { key: "employeeCode", label: "Employee code", kind: "text", mono: true, required: true, core: true },
    { key: "employmentType", label: "Employment type", kind: "select", options: EMPLOYMENT_TYPES, core: true },
    {
      key: "departmentName",
      aliases: ["department"],
      editKey: "departmentId",
      label: "Department",
      kind: "department",
      core: true,
    },
    {
      key: "designationTitle",
      aliases: ["designation"],
      editKey: "designationId",
      label: "Designation",
      kind: "designation",
      core: true,
    },
    { key: "branchName", aliases: ["branch"], editKey: "branchId", label: "Branch", kind: "branch", core: true },
    { key: "unitCode", label: "Unit", kind: "text", mono: true, readOnly: true },
    { key: "joinDate", aliases: ["joiningDate", "dateOfJoining"], label: "Date of joining", kind: "date", core: true },
    { key: "confirmationDate", label: "Confirmed on", kind: "date" },
    { key: "status", label: "Status", kind: "select", options: STATUSES, readOnly: true, core: true },
    { key: "hod", aliases: ["hodName"], label: "HOD", kind: "text", readOnly: true },
    {
      key: "reportingManager",
      aliases: ["reportingManagerName", "supervisor"],
      editKey: "reportingManagerId",
      label: "Reporting manager",
      kind: "employee",
    },
    { key: "role", label: "Role", kind: "text" },
    { key: "shift", label: "Shift", kind: "text", readOnly: true },
    { key: "workstation", label: "Workstation", kind: "text" },
    { key: "zone", label: "Zone", kind: "text" },
    { key: "staffTier", label: "Tier", kind: "text" },
    { key: "productionPayCycle", label: "Production pay cycle", kind: "select", options: PAY_CYCLES, readOnly: true },
    { key: "biometricDeviceId", label: "Biometric enrolment ID", kind: "text", mono: true, core: true },
    { key: "probationEndDate", label: "Probation ends", kind: "date" },
    { key: "exitDate", label: "Last working day", kind: "date", readOnly: true },
    { key: "isFactory", label: "Factory employee", kind: "bool", readOnly: true },
    { key: "factoryLabel", label: "Factory label", kind: "text", readOnly: true },
  ],
  bank: [
    { key: "accountHolder", label: "Account holder", kind: "text" },
    { key: "bankName", label: "Bank", kind: "text", core: true },
    { key: "bankBranch", label: "Bank branch", kind: "text" },
    {
      key: "bankAccount",
      aliases: ["accountNumber"],
      label: "Account number",
      kind: "text",
      mono: true,
      core: true,
      check: CHECKS.account,
    },
    { key: "bankIfsc", aliases: ["ifsc"], label: "IFSC", kind: "text", mono: true, core: true, check: CHECKS.ifsc },
  ],
  governmentIds: [
    {
      key: "aadhaarNumber",
      aliases: ["aadhaar"],
      label: "Aadhaar",
      kind: "text",
      mono: true,
      core: true,
      check: CHECKS.aadhaar,
    },
    { key: "panNumber", aliases: ["pan"], label: "PAN", kind: "text", mono: true, core: true, check: CHECKS.pan },
    { key: "voterId", label: "Voter ID", kind: "text", mono: true },
    { key: "passportNumber", label: "Passport", kind: "text", mono: true },
    { key: "drivingLicence", label: "Driving licence", kind: "text", mono: true },
    { key: "idProof", label: "ID proof (note)", kind: "text", core: true },
  ],
  salary: [
    { key: "salaryType", label: "Salary type", kind: "select", options: SALARY_TYPES, core: true },
    { key: "salaryAmount", label: "Salary", kind: "money", core: true },
    { key: "salaryPerShift", label: "Overall Shift Salary", kind: "money" },
    { key: "initialSalary", label: "Starting salary", kind: "money", readOnly: true },
    { key: "grossSalary", label: "Gross salary", kind: "money", readOnly: true },
    { key: "ctc", label: "CTC", kind: "money", readOnly: true },
  ],
  statutory: [
    { key: "pfNumber", label: "PF number", kind: "text", mono: true, core: true },
    { key: "esiNumber", label: "ESI number", kind: "text", mono: true, core: true, check: CHECKS.esi },
    { key: "uanNumber", aliases: ["uan"], label: "UAN", kind: "text", mono: true, core: true, check: CHECKS.uan },
    { key: "coEmpEnabled", label: "Co Emp", kind: "bool", readOnly: true },
    { key: "tdsEnabled", label: "TDS", kind: "bool", readOnly: true },
    { key: "tdsPercent", label: "TDS %", kind: "number", readOnly: true },
    {
      key: "pfEsiCategory",
      label: "PF / ESI category",
      kind: "select",
      options: [
        { value: "co_emp", label: "Co Emp" },
        { value: "tds", label: "TDS" },
        { value: "none", label: "None" },
      ],
      readOnly: true,
    },
  ],
  other: [
    { key: "hasPassword", label: "App password set", kind: "bool", readOnly: true },
    { key: "passwordUpdatedAt", label: "Password changed", kind: "datetime", readOnly: true },
    { key: "lastMobileLoginAt", label: "Last app sign-in", kind: "datetime", readOnly: true },
    { key: "locationTrackingEnabled", label: "Location tracking", kind: "bool", readOnly: true },
    { key: "createdAt", label: "Record created", kind: "datetime", readOnly: true },
    { key: "updatedAt", label: "Last updated", kind: "datetime", readOnly: true },
  ],
};

/** Shown on another tab, or not a value at all: never drawn as an extra field of a section. */
const NOT_EXTRA = new Set([
  "id",
  "employeeId",
  "masked",
  "hidden",
  "maskedFields",
  "fullName",
  "age",
  "isConfirmed",
  "currentShift",
  "promotions",
  "increments",
  "relationLabel",
  "photoUrl",
  "fatherName",
  "motherName",
  "spouseName",
  "salaryBreakup",
  // a production worker's Per-Day Shift Salary + Others: drawn under the Salary grid (tabs.tsx)
  "productionSplit",
  "departmentId",
  "designationId",
  "branchId",
  "reportingManagerId",
  "hodId",
  "editable",
  "editableFields",
  "updatedAt",
  "updatedBy",
]);

export type Values = Record<string, unknown>;

const has = (data: Values | null | undefined, key: string) => !!data && Object.prototype.hasOwnProperty.call(data, key);

/**
 * The fields to draw for a section: every catalogue field the server sent (even empty), plus the section's core fields
 * (so "Not provided" still says what is missing). The server's own keys decide; a field it never sends is not invented.
 */
export function fieldsFor(section: ScalarSectionKey, data: Values | null | undefined): FieldDef[] {
  return SECTION_FIELDS[section].filter(
    (f) =>
      !f.hideOnCard &&
      (f.core || has(data, f.key) || (f.editKey && has(data, f.editKey)) || f.aliases?.some((a) => has(data, a))),
  );
}

/** A field's value in a record: under its key, else under the first alias the server used. */
export function rawOf(f: FieldDef, data: Values | null | undefined): unknown {
  if (!data) return undefined;
  if (data[f.key] !== undefined) return data[f.key];
  for (const a of f.aliases ?? []) if (data[a] !== undefined) return data[a];
  return undefined;
}

/** The keys a server sent that the catalogue does not know (a new field): shown with a readable label, read only. */
export function extraFields(section: ScalarSectionKey, data: Values | null | undefined): FieldDef[] {
  if (!data) return [];
  const known = new Set(SECTION_FIELDS[section].flatMap((f) => [f.key, f.editKey ?? f.key, ...(f.aliases ?? [])]));
  return Object.keys(data)
    .filter((k) => !known.has(k) && !NOT_EXTRA.has(k))
    .filter((k) => {
      const v = data[k];
      return v === null || ["string", "number", "boolean"].includes(typeof v);
    })
    .map((k) => ({ key: k, label: humanize(k), kind: "text" as const, readOnly: true }));
}

/** A field's label by its key (any section's, an alias, an edit key), else the key made readable. */
export function fieldLabel(key: string): string {
  for (const fields of Object.values(SECTION_FIELDS))
    for (const f of fields) if (f.key === key || f.editKey === key || f.aliases?.includes(key)) return f.label;
  const parents: Record<string, string> = {
    fatherName: "Father's name",
    motherName: "Mother's name",
    spouseName: "Spouse's name",
  };
  return parents[key] ?? humanize(key);
}

/** "aadhaarNumber" -> "Aadhaar number", "esi_number" -> "Esi number". */
export function humanize(key: string): string {
  const words = key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

// ── Showing a value ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A value the server masked (no view right): "XXXX XXXX 1234", "••••5678", "****". */
export function isMasked(value: unknown): boolean {
  return typeof value === "string" && /([•*xX])\1{2,}/.test(value);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2024-03-12" (or a full timestamp) -> "12 Mar 2024"; null for nothing or nonsense. */
export function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${Number(m[3])} ${MONTHS[month - 1]} ${m[1]}`;
}

/** Whole years between a date of birth and `today` (both YYYY-MM-DD). */
export function ageOn(dob: string | null | undefined, today: string): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob ?? "");
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  if (!a || !b) return null;
  let years = Number(b[1]) - Number(a[1]);
  if (Number(b[2]) < Number(a[2]) || (b[2] === a[2] && Number(b[3]) < Number(a[3]))) years -= 1;
  return years >= 0 ? years : null;
}

/** "3 years 2 months" of service from the joining date to `today`; "Joins on ..." before it. */
export function serviceLength(joinDate: string | null | undefined, today: string): string | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(joinDate ?? "");
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  if (!a || !b) return null;
  let months = (Number(b[1]) - Number(a[1])) * 12 + (Number(b[2]) - Number(a[2]));
  if (Number(b[3]) < Number(a[3])) months -= 1;
  if (months < 0) return joinDate! > today ? "Not joined yet" : "Less than a month";
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y === 0 && m === 0) return "Less than a month";
  const parts = [];
  if (y) parts.push(`${y} ${y === 1 ? "year" : "years"}`);
  if (m) parts.push(`${m} ${m === 1 ? "month" : "months"}`);
  return parts.join(" ");
}

/** ₹ with Indian grouping ("₹1,25,000", "₹312.50"). */
export function rupees(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const whole = Number.isInteger(n);
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

const optionLabel = (options: Option[] | undefined, raw: string) =>
  options?.find((o) => o.value.toLowerCase() === raw.toLowerCase())?.label ??
  raw.charAt(0).toUpperCase() + raw.slice(1);

/** A person given as a name or as {name, designationTitle}: "Ravi Kumar · Supervisor". */
export function personText(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "object") {
    const v = value as { name?: unknown; designationTitle?: unknown; designation?: unknown; employeeCode?: unknown };
    const name = typeof v.name === "string" ? v.name.trim() : "";
    if (!name) return null;
    const title =
      typeof v.designationTitle === "string"
        ? v.designationTitle
        : typeof v.designation === "string"
          ? v.designation
          : "";
    return title ? `${name} · ${title}` : name;
  }
  return null;
}

/**
 * How a field's value reads on the card, or null for "Not provided". Dates read "12 Mar 2024" (a date of birth adds the
 * age, the joining date the length of service), money in rupees, a choice by its label, yes / no for a switch.
 */
export function displayValue(field: FieldDef, raw: unknown, today: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && !raw.trim()) return null;
  if (isMasked(raw)) return String(raw);
  if (Array.isArray(raw)) {
    const parts = raw.map((x) => (typeof x === "string" ? x : personText(x))).filter(Boolean);
    return parts.length ? parts.join(", ") : null;
  }
  if (typeof raw === "object") return personText(raw);
  switch (field.kind) {
    case "date": {
      const text = formatDate(String(raw));
      if (!text) return String(raw);
      if (field.key === "dateOfBirth") {
        const age = ageOn(String(raw), today);
        return age !== null ? `${text} (${age} years)` : text;
      }
      if (field.key === "joinDate") {
        const service = serviceLength(String(raw), today);
        return service ? `${text} · ${service}` : text;
      }
      return text;
    }
    case "datetime":
      return formatWhen(String(raw));
    case "money":
      return rupees(raw);
    case "bool":
      return raw === true || raw === "true" ? "Yes" : raw === false || raw === "false" ? "No" : String(raw);
    case "select":
      return optionLabel(field.options, String(raw));
    case "number":
      return String(raw);
    default:
      return typeof raw === "boolean" ? (raw ? "Yes" : "No") : String(raw);
  }
}

// ── Editing ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type FormValues = Record<string, string>;

/**
 * The key a field writes: its editKey (Department: departmentId), else the spelling the record itself uses (the key, or
 * the first alias the server sent), so a Save answers in the server's own words.
 */
export function writeKeyOf(f: FieldDef, data?: Values | null): string {
  if (f.editKey) return f.editKey;
  if (has(data, f.key)) return f.key;
  return f.aliases?.find((a) => has(data, a)) ?? f.key;
}

/** The fields a section's Edit offers: drawn and not read-only. */
export const editableFields = (fields: FieldDef[]) => fields.filter((f) => !f.readOnly);

/**
 * The fields a section's dialog may send: the server's `editable[section]` list when it gave one (in the catalogue's
 * order, a key the catalogue does not know as a text box), else the catalogue's own editable fields of what is drawn.
 * salaryBreakup / items are the salary and list dialogs' own.
 */
export function dialogFields(
  section: ScalarSectionKey,
  data: Values | null | undefined,
  editable?: string[] | null,
): FieldDef[] {
  if (!editable) return editableFields(fieldsFor(section, data));
  const wanted = editable.filter((k) => k !== "salaryBreakup" && k !== "items");
  const catalogue = SECTION_FIELDS[section];
  const known = catalogue.filter((f) => wanted.includes(f.editKey ?? f.key)).map((f) => ({ ...f, readOnly: false }));
  const knownKeys = new Set(known.map((f) => f.editKey ?? f.key));
  const unknown = wanted
    .filter((k) => !knownKeys.has(k))
    .map((k): FieldDef => ({ key: k, label: fieldLabel(k), kind: "text" }));
  return [...known, ...unknown];
}

/** The server's `options` (genders, bloodGroups, relations, educationLevels, employmentTypes, salaryTypes), as choices. */
export type ServerOptions = Partial<Record<string, Option[]>>;

const OPTION_KEY: Record<string, string> = {
  gender: "genders",
  bloodGroup: "bloodGroups",
  relation: "relations",
  level: "educationLevels",
  employmentType: "employmentTypes",
  salaryType: "salaryTypes",
};

/** A list of choices from the server (strings or {value, label}), labelled by `known` where it has the value. */
export function toOptions(raw: unknown, known: Option[] = []): Option[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((o): Option | null => {
      if (typeof o === "string") return { value: o, label: known.find((k) => k.value === o)?.label ?? humanize(o) };
      if (o && typeof o === "object") {
        const v = (o as { value?: unknown }).value;
        const l = (o as { label?: unknown }).label;
        if (typeof v === "string") return { value: v, label: typeof l === "string" && l ? l : humanize(v) };
      }
      return null;
    })
    .filter((o): o is Option => !!o);
}

/** The fields with the server's choices where it sent some (the catalogue's otherwise). */
export function withOptions(fields: FieldDef[], options: ServerOptions | null | undefined): FieldDef[] {
  if (!options) return fields;
  return fields.map((f) => {
    const list = options[OPTION_KEY[f.key] ?? ""];
    return list && list.length ? { ...f, options: list } : f;
  });
}

/** The form's starting values: the record's own, as text. A masked value starts empty ("leave blank to keep it"). */
export function initialForm(fields: FieldDef[], data: Values | null | undefined): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    const key = writeKeyOf(f, data);
    const raw = data?.[key];
    if (raw === null || raw === undefined || isMasked(raw)) out[key] = "";
    else if (typeof raw === "boolean") out[key] = raw ? "true" : "false";
    else if (f.kind === "date") out[key] = String(raw).slice(0, 10);
    else if (typeof raw === "object") out[key] = "";
    else out[key] = String(raw);
  }
  return out;
}

/** True when the record holds a masked value for the field (the form leaves it blank: blank keeps it). */
export const maskedIn = (f: FieldDef, data: Values | null | undefined) => isMasked(data?.[writeKeyOf(f, data)]);

/**
 * What a Save sends: only the fields that changed, typed for the server (ids and amounts as numbers, a switch as true /
 * false, a cleared field as null). A masked field left blank is not sent (it keeps the number on record).
 */
export function changedValues(
  fields: FieldDef[],
  initial: FormValues,
  current: FormValues,
  data?: Values | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of editableFields(fields)) {
    const key = writeKeyOf(f, data);
    const before = (initial[key] ?? "").trim();
    const now = (current[key] ?? "").trim();
    if (before === now) continue;
    if (!now && maskedIn(f, data)) continue;
    if (!now) {
      out[key] = null;
      continue;
    }
    switch (f.kind) {
      case "department":
      case "designation":
      case "branch":
      case "employee":
      case "number":
      case "money":
        out[key] = Number(now);
        break;
      case "bool":
        out[key] = now === "true";
        break;
      default:
        out[key] = ["bankIfsc", "ifsc", "panNumber", "pan"].includes(key) ? now.toUpperCase() : now;
    }
  }
  return out;
}

/** The form's problems by key (empty when it may be saved). */
export function validateForm(fields: FieldDef[], values: FormValues, data?: Values | null): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const f of editableFields(fields)) {
    const key = writeKeyOf(f, data);
    const v = (values[key] ?? "").trim();
    if (!v) {
      if (f.required && !maskedIn(f, data)) problems[key] = `${f.label} is required.`;
      continue;
    }
    const problem =
      f.check?.(v) ?? (f.kind === "email" ? CHECKS.email(v) : f.kind === "money" ? CHECKS.amount(v) : null);
    if (problem) problems[key] = problem;
  }
  return problems;
}

// ── List sections (education, experience, family) ────────────────────────────────────────────────────────────────────

export const LIST_FIELDS: Record<ListSectionKey, FieldDef[]> = {
  education: [
    { key: "level", label: "Level", kind: "select", options: EDUCATION_LEVELS, required: true },
    { key: "course", label: "Course / subject", kind: "text" },
    { key: "institution", label: "School / college", kind: "text" },
    { key: "boardUniversity", label: "Board / university", kind: "text" },
    { key: "yearOfPassing", label: "Year of passing", kind: "number", check: CHECKS.year },
    { key: "score", label: "Score / grade", kind: "text" },
  ],
  experience: [
    { key: "company", label: "Company", kind: "text", required: true },
    { key: "designation", label: "Designation", kind: "text" },
    { key: "fromDate", label: "From", kind: "date" },
    { key: "toDate", label: "To", kind: "date" },
    { key: "lastSalary", label: "Last salary", kind: "money" },
    { key: "reasonForLeaving", label: "Reason for leaving", kind: "text", wide: true },
  ],
  family: [
    { key: "name", label: "Name", kind: "text", required: true },
    { key: "relation", label: "Relation", kind: "select", options: RELATIONS, required: true },
    { key: "dateOfBirth", label: "Date of birth", kind: "date" },
    { key: "isInsuranceNominee", label: "Insurance nominee", kind: "bool" },
    { key: "coveredUnderHealthScheme", label: "Covered for health", kind: "bool" },
  ],
};

export type ListRow = Record<string, unknown>;

/** A list's rows as form text (an id is carried along, so the server updates the row instead of adding one). */
export function rowsToForm(section: ListSectionKey, rows: ListRow[]): FormValues[] {
  return rows.map((r) => {
    const out: FormValues = initialForm(LIST_FIELDS[section], r);
    if (r.id !== undefined && r.id !== null) out.id = String(r.id);
    return out;
  });
}

/** The rows a list's Save sends ({items: [...]}), typed; a row with nothing in it is dropped. */
export function formToRows(section: ListSectionKey, rows: FormValues[]): ListRow[] {
  const fields = LIST_FIELDS[section];
  return rows
    .filter((r) => fields.some((f) => (r[f.key] ?? "").trim() && !(f.kind === "bool" && r[f.key] === "false")))
    .map((r) => {
      const out: ListRow = {};
      if (r.id) out.id = Number(r.id);
      for (const f of fields) {
        const v = (r[f.key] ?? "").trim();
        if (f.kind === "bool") out[f.key] = v === "true";
        else if (!v) out[f.key] = null;
        else if (f.kind === "number" || f.kind === "money") out[f.key] = Number(v);
        else out[f.key] = v;
      }
      return out;
    });
}

/** Each row's problems (by row index, then by key). */
export function validateRows(section: ListSectionKey, rows: FormValues[]): Record<number, Record<string, string>> {
  const out: Record<number, Record<string, string>> = {};
  const fields = LIST_FIELDS[section];
  rows.forEach((r, i) => {
    const filled = fields.some((f) => (r[f.key] ?? "").trim() && !(f.kind === "bool" && r[f.key] === "false"));
    if (!filled) return;
    const problems = validateForm(fields, r);
    if (section === "experience" && r.fromDate && r.toDate && r.toDate < r.fromDate)
      problems.toDate = "The end date is before the start date.";
    if (section === "education" && !(r.course ?? "").trim() && !(r.institution ?? "").trim())
      problems.course = "Enter the course or the institution.";
    if (Object.keys(problems).length) out[i] = problems;
  });
  return out;
}

// ── Documents ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const DOCUMENT_CATEGORIES = ["onboarding", "employment", "employee", "exit"] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number] | "other";

export const DOCUMENT_CATEGORY_LABEL: Record<DocumentCategory, string> = {
  onboarding: "Onboarding",
  employment: "Employment",
  employee: "Employee documents",
  exit: "Resignation & Exit",
  other: "Other",
};

export const DOCUMENT_CATEGORY_HINT: Record<DocumentCategory, string> = {
  onboarding: "Offer letter, appointment, joining documents and agreements.",
  employment: "Confirmation, promotion, increment and other company letters.",
  employee: "Certificates, identity proofs and other uploaded documents.",
  exit: "Resignation, acceptance, relieving, experience certificate and settlement.",
  other: "Documents of no listed category.",
};

/** A server's category, in whatever words it uses, as one of the four (else "other"). */
export function categoryOf(raw: unknown): DocumentCategory {
  const v = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (!v) return "other";
  if (v.startsWith("onboard") || v === "joining") return "onboarding";
  if (v.startsWith("employment") || v === "company" || v === "letters" || v === "companyletters") return "employment";
  if (v.startsWith("employee") || v === "uploads" || v === "personal" || v === "employeedocs") return "employee";
  if (v.startsWith("resign") || v.startsWith("exit") || v.startsWith("offboard") || v.startsWith("separation"))
    return "exit";
  return "other";
}

export type FileKind = "pdf" | "image" | "word" | "sheet" | "other";

/** What kind of file it is, from its type or its name. */
export function fileKind(fileType: string | null | undefined, filename?: string | null): FileKind {
  const t = (fileType ?? "").toLowerCase();
  const name = (filename ?? "").toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  const all = `${t} ${ext}`;
  if (/pdf/.test(all)) return "pdf";
  if (/image|png|jpe?g|webp|gif|bmp/.test(all)) return "image";
  if (/word|docx?|msword|opendocument\.text/.test(all)) return "word";
  if (/sheet|excel|xlsx?|csv/.test(all)) return "sheet";
  return "other";
}

/** Shown in the page's own viewer (a PDF in a frame, an image); anything else is offered as a download. */
export const previewable = (kind: FileKind) => kind === "pdf" || kind === "image";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const UPLOAD_EXTENSIONS = ["pdf", "jpg", "jpeg", "png", "webp", "docx"] as const;
export const UPLOAD_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.docx";

/** Why a file cannot be uploaded (type, size), or null. */
export function uploadProblem(
  file: { name: string; size: number } | null | undefined,
  limits?: { maxBytes: number | null; extensions: string[] | null } | null,
): string | null {
  if (!file) return "Choose a file.";
  const extensions = limits?.extensions ?? [...UPLOAD_EXTENSIONS];
  const maxBytes = limits?.maxBytes ?? MAX_UPLOAD_BYTES;
  const ext = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (!extensions.includes(ext)) return `Only ${extensions.map((e) => e.toUpperCase()).join(", ")} files.`;
  if (file.size > maxBytes) return `The file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`;
  if (file.size === 0) return "The file is empty.";
  return null;
}

/** The file chooser's accept list for the server's extensions. */
export const acceptOf = (extensions: string[] | null | undefined) =>
  extensions && extensions.length ? extensions.map((e) => `.${e}`).join(",") : UPLOAD_ACCEPT;

export const SHARE_DAYS_DEFAULT = 7;
export const SHARE_DAYS_MIN = 1;
export const SHARE_DAYS_MAX = 30;

/** A share link's life in whole days, 1 to 30 (7 when nothing usable was chosen). */
export function clampShareDays(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n <= 0) return SHARE_DAYS_DEFAULT;
  return Math.min(SHARE_DAYS_MAX, Math.max(SHARE_DAYS_MIN, n));
}

/** A link the server returned, made whole so it works when pasted elsewhere. */
export function absoluteUrl(url: string, apiOrigin: string, pageOrigin: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const base = (apiOrigin || pageOrigin).replace(/\/+$/, "");
  return `${base}${url.startsWith("/") ? "" : "/"}${url}`;
}

// ── Completeness ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type MissingItem = { section: string | null; field: string | null; label: string };

/** The missing items by the tab that holds them, in tab order (the Overview's "complete these" links). */
export function missingByTab(items: MissingItem[]): { tab: ProfileTab; labels: string[] }[] {
  const out = new Map<ProfileTab, string[]>();
  for (const it of items) {
    const tab = tabOfSection(it.section) ?? "personal";
    out.set(tab, [...(out.get(tab) ?? []), it.label]);
  }
  return PROFILE_TABS.filter((t) => out.has(t)).map((tab) => ({ tab, labels: out.get(tab)! }));
}

export function completenessTone(percent: number | null): "emerald" | "amber" | "red" | "slate" {
  if (percent === null) return "slate";
  if (percent >= 90) return "emerald";
  if (percent >= 60) return "amber";
  return "red";
}

// ── Dates for the page ────────────────────────────────────────────────────────────────────────────────────────────────

/** Today's date as YYYY-MM-DD, local time. */
export function todayIso(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** "28 Nov 2026, 3:05 pm" for a timestamp. */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const date = d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return `${date}, ${time}`;
}

/** "3.2 MB", "820 KB" (nothing for no size). */
export function formatBytes(bytes: number | null | undefined): string | null {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
