// The Forms page's rules, apart from the screens (tested in logic.test.ts): the words and tones of every status, the
// builder's draft (sections and fields with their order, the mapping picker's rules, the checks before a save and the
// payload), the audience in words and the review's "what can be decided / applied".
import type {
  AudienceMode,
  CatalogField,
  ChangeKind,
  FieldDecision,
  FieldValidation,
  FormAudience,
  FormDefinition,
  FormFieldDef,
  FormFieldType,
  FormInput,
  FormKind,
  FormMode,
  FormSectionDef,
  FormStats,
  PublicField,
  SubmissionStatus,
  SubmissionValue,
} from "@/lib/api-client/custom-hooks/forms";
import type { Tone } from "@/lib/statusTones";

// ── Words and tones ─────────────────────────────────────────────────────────────

export const MODE_LABEL: Record<FormMode, string> = {
  missing_only: "Missing data only",
  verify_existing: "Existing data verification",
  custom_fields: "Custom data collection",
};

export const MODE_HELP: Record<FormMode, string> = {
  missing_only:
    "Each employee sees only the fields that are empty on their own profile. Nothing missing: a thank-you note.",
  verify_existing:
    "Each employee sees what is on record (bank and ID numbers masked) and marks it Correct or Change. Only changes are sent.",
  custom_fields: "The fields you pick: profile fields and questions of your own.",
};

export const KIND_LABEL: Record<FormKind, string> = {
  master_data: "Employee master data",
  custom: "Custom form",
};

export const FIELD_TYPE_LABEL: Record<FormFieldType, string> = {
  text: "Short text",
  textarea: "Long text",
  number: "Number",
  date: "Date",
  dropdown: "Dropdown",
  checkbox: "Checkbox",
  multi_checkbox: "Multiple choice",
  file: "File upload",
  phone: "Phone",
  email: "Email",
};

/** Field types that need a list of options. */
export const NEEDS_OPTIONS: ReadonlySet<FormFieldType> = new Set(["dropdown", "multi_checkbox"]);
/** Field types whose answers are text (length and pattern checks apply). */
export const TEXTUAL: ReadonlySet<FormFieldType> = new Set(["text", "textarea", "phone", "email"]);

export type Meta = { label: string; tone: Tone };

export function formStatusMeta(
  form: Pick<FormDefinition, "status" | "enabled"> & { isOpenNow?: boolean | null },
): Meta {
  if (form.status === "open" && !form.enabled) return { label: "Link off", tone: "warning" };
  // open and switched on, but before its opening time or after its closing time (the server's word)
  if (form.status === "open" && form.isOpenNow === false) return { label: "Outside dates", tone: "caution" };
  if (form.status === "open") return { label: "Open", tone: "success" };
  if (form.status === "closed") return { label: "Closed", tone: "neutral" };
  return { label: "Draft", tone: "info" };
}

export const SUBMISSION_STATUS_META: Record<SubmissionStatus, Meta> = {
  pending: { label: "To review", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  partially_approved: { label: "Partly approved", tone: "caution" },
  correction_requested: { label: "Correction asked", tone: "info" },
  applied: { label: "Applied", tone: "accent" },
  partially_applied: { label: "Partly applied", tone: "accent" },
};

/** Added = green, modified = amber, unchanged = grey (owner brief), a custom answer = blue. */
export const CHANGE_META: Record<ChangeKind, Meta> = {
  added: { label: "Added", tone: "success" },
  modified: { label: "Changed", tone: "warning" },
  same: { label: "Unchanged", tone: "neutral" },
  custom: { label: "Custom", tone: "info" },
};

export const DECISION_META: Record<FieldDecision, Meta> = {
  pending: { label: "To decide", tone: "neutral" },
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
};

// ── Dates ───────────────────────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const only = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = only ? new Date(Number(only[1]), Number(only[2]) - 1, Number(only[3])) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "1 Dec 2026" (a bad or missing date: ""). */
export function dateText(value: string | null | undefined): string {
  const d = parseDate(value);
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : "";
}

/** "1 Dec 2026, 09:05". */
export function dateTimeText(value: string | null | undefined): string {
  const d = parseDate(value);
  if (!d) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${dateText(value)}, ${hh}:${mm}`;
}

/** An ISO time as the value of a datetime-local input ("2026-12-05T09:00"), in the browser's time. */
export function toLocalInput(value: string | null | undefined): string {
  const d = parseDate(value);
  if (!d) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A datetime-local value as an ISO time for the server (empty: null). */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** When the link takes answers, in words ("Until 15 Dec 2026", "From 5 Dec 2026", "No dates"). */
export function windowText(form: Pick<FormDefinition, "opensAt" | "closesAt">): string {
  const from = dateText(form.opensAt);
  const to = dateText(form.closesAt);
  if (from && to) return `${from} – ${to}`;
  if (to) return `Until ${to}`;
  if (from) return `From ${from}`;
  return "No dates";
}

// ── Audience ────────────────────────────────────────────────────────────────────

export const AUDIENCE_LABEL: Record<AudienceMode, string> = {
  all: "All active employees",
  filters: "By type, unit and department",
  selected: "Selected employees",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Who the form is for, in a few words (names when the lookups have them, else counts). */
export function audienceText(
  a: FormAudience,
  lookups: { branches?: Map<number, string>; departments?: Map<number, string> } = {},
): string {
  if (a.mode === "selected") return plural(a.employeeIds.length, "selected employee");
  if (a.mode === "all") return AUDIENCE_LABEL.all;
  const parts: string[] = [];
  parts.push(a.employmentType === "staff" ? "Staff" : a.employmentType === "production" ? "Production" : "All types");
  const names = (list: number[], map: Map<number, string> | undefined, one: string) =>
    list.length === 0
      ? ""
      : list.length <= 2 && map && list.every((id) => map.has(id))
        ? list.map((id) => map.get(id)).join(", ")
        : plural(list.length, one);
  const b = names(a.branchIds, lookups.branches, "unit");
  const d = names(a.departmentIds, lookups.departments, "department");
  if (b) parts.push(b);
  if (d) parts.push(d);
  return parts.join(" · ");
}

// ── The builder's draft ─────────────────────────────────────────────────────────

export type DraftField = FormFieldDef & { key: string };
export type DraftSection = Omit<FormSectionDef, "fields"> & { key: string; fields: DraftField[] };
export type FormDraft = {
  id: number | null;
  title: string;
  description: string;
  kind: FormKind;
  mode: FormMode;
  /** datetime-local values ("" = none). */
  opensAt: string;
  closesAt: string;
  audience: FormAudience;
  allowResubmitWhilePending: boolean;
  sections: DraftSection[];
};

let seq = 0;
/** A key for a new section / field (React keys and drag and drop only; never sent). */
export const newKey = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq += 1)}`;

export const EMPTY_VALIDATION: FieldValidation = {
  min: null,
  max: null,
  minLength: null,
  maxLength: null,
  regex: null,
  regexMessage: null,
};

export const EMPTY_AUDIENCE: FormAudience = {
  mode: "all",
  employmentType: "",
  branchIds: [],
  departmentIds: [],
  employeeIds: [],
};

export function newField(patch: Partial<FormFieldDef> = {}): DraftField {
  return {
    key: newKey("f"),
    id: null,
    label: "",
    help: "",
    type: "text",
    options: [],
    required: false,
    order: 0,
    mapping: null,
    validation: { ...EMPTY_VALIDATION },
    ...patch,
  };
}

export function newSection(patch: Partial<Omit<DraftSection, "key">> = {}): DraftSection {
  return { key: newKey("s"), id: null, title: "", description: "", order: 0, fields: [], ...patch };
}

/** A field filled from a catalog entry: its label, type, choices and the mapping. */
export function fieldFromCatalog(entry: CatalogField): DraftField {
  return newField({
    label: entry.label,
    type: entry.type,
    options: [...entry.choices],
    mapping: entry.key,
    help: entry.help || (entry.sensitive ? "Shown masked: only the last 4 characters." : ""),
    validation: { ...EMPTY_VALIDATION, ...entry.validation },
  });
}

/** The default master-data form: every field an employee may fill, one section per catalog section. */
export function masterSectionsFromCatalog(catalog: {
  fields: CatalogField[];
  sections: { key: string; label: string }[];
}) {
  const editable = catalog.fields.filter((f) => f.employeeEditable);
  const order = catalog.sections.map((s) => s.key);
  for (const f of editable) if (!order.includes(f.section)) order.push(f.section);
  return order
    .map((key) => {
      const fields = editable.filter((f) => f.section === key).map(fieldFromCatalog);
      const label = catalog.sections.find((s) => s.key === key)?.label ?? fields[0]?.label ?? key;
      return newSection({ title: label, fields });
    })
    .filter((s) => s.fields.length > 0);
}

export function emptyDraft(kind: FormKind = "custom"): FormDraft {
  return {
    id: null,
    title: "",
    description: "",
    kind,
    mode: kind === "master_data" ? "missing_only" : "custom_fields",
    opensAt: "",
    closesAt: "",
    audience: { ...EMPTY_AUDIENCE },
    allowResubmitWhilePending: false,
    sections: [newSection({ title: "Section 1" })],
  };
}

export function formToDraft(form: FormDefinition): FormDraft {
  return {
    id: form.id,
    title: form.title,
    description: form.description,
    kind: form.kind,
    mode: form.kind === "custom" ? "custom_fields" : form.mode,
    opensAt: toLocalInput(form.opensAt),
    closesAt: toLocalInput(form.closesAt),
    audience: {
      ...form.audience,
      branchIds: [...form.audience.branchIds],
      departmentIds: [...form.audience.departmentIds],
      employeeIds: [...form.audience.employeeIds],
    },
    allowResubmitWhilePending: form.allowResubmitWhilePending,
    sections: form.sections.map((s) => ({
      ...s,
      key: newKey("s"),
      fields: s.fields.map((f) => ({
        ...f,
        options: [...f.options],
        validation: { ...f.validation },
        key: newKey("f"),
      })),
    })),
  };
}

/** What the server is sent: orders from the list positions, the audience trimmed to its mode. */
export function draftToInput(d: FormDraft): FormInput {
  const a = d.audience;
  return {
    title: d.title.trim(),
    description: d.description.trim(),
    kind: d.kind,
    mode: d.kind === "custom" ? "custom_fields" : d.mode,
    opensAt: fromLocalInput(d.opensAt),
    closesAt: fromLocalInput(d.closesAt),
    audience: {
      mode: a.mode,
      employmentType: a.mode === "filters" ? a.employmentType : "",
      branchIds: a.mode === "filters" ? [...a.branchIds] : [],
      departmentIds: a.mode === "filters" ? [...a.departmentIds] : [],
      employeeIds: a.mode === "selected" ? [...a.employeeIds] : [],
    },
    allowResubmitWhilePending: d.allowResubmitWhilePending,
    sections: d.sections.map((s, si) => ({
      id: s.id,
      title: s.title.trim(),
      description: s.description.trim(),
      order: si,
      fields: s.fields.map((f, fi) => ({
        id: f.id,
        label: f.label.trim(),
        help: f.help.trim(),
        type: f.type,
        options: NEEDS_OPTIONS.has(f.type) ? cleanOptions(f.options) : [],
        required: f.required,
        order: fi,
        mapping: f.mapping,
        validation: { ...f.validation, regex: f.validation.regex?.trim() || null },
      })),
    })),
  };
}

/** Options without blanks and repeats. */
export function cleanOptions(options: readonly string[]): string[] {
  const out: string[] = [];
  for (const o of options) {
    const t = o.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

// ── Draft edits (pure: each returns a new draft) ────────────────────────────────

const mapSection = (d: FormDraft, key: string, fn: (s: DraftSection) => DraftSection): FormDraft => ({
  ...d,
  sections: d.sections.map((s) => (s.key === key ? fn(s) : s)),
});

export const addSection = (d: FormDraft, s: DraftSection = newSection()): FormDraft => ({
  ...d,
  sections: [...d.sections, { ...s, title: s.title || `Section ${d.sections.length + 1}` }],
});

export const updateSection = (d: FormDraft, key: string, patch: Partial<DraftSection>): FormDraft =>
  mapSection(d, key, (s) => ({ ...s, ...patch }));

export const removeSection = (d: FormDraft, key: string): FormDraft => ({
  ...d,
  sections: d.sections.filter((s) => s.key !== key),
});

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, item);
  return out;
}

export function moveSection(d: FormDraft, key: string, delta: -1 | 1): FormDraft {
  const at = d.sections.findIndex((s) => s.key === key);
  if (at < 0 || at + delta < 0 || at + delta >= d.sections.length) return d;
  return { ...d, sections: move(d.sections, at, at + delta) };
}

export const addField = (d: FormDraft, sectionKey: string, f: DraftField = newField()): FormDraft =>
  mapSection(d, sectionKey, (s) => ({ ...s, fields: [...s.fields, f] }));

export function updateField(d: FormDraft, sectionKey: string, fieldKey: string, patch: Partial<DraftField>): FormDraft {
  return mapSection(d, sectionKey, (s) => ({
    ...s,
    fields: s.fields.map((f) => (f.key === fieldKey ? { ...f, ...patch } : f)),
  }));
}

export const removeField = (d: FormDraft, sectionKey: string, fieldKey: string): FormDraft =>
  mapSection(d, sectionKey, (s) => ({ ...s, fields: s.fields.filter((f) => f.key !== fieldKey) }));

/** Up / down within its section; at the edge it moves into the next / previous section (end / start). */
export function moveFieldBy(d: FormDraft, sectionKey: string, fieldKey: string, delta: -1 | 1): FormDraft {
  const si = d.sections.findIndex((s) => s.key === sectionKey);
  if (si < 0) return d;
  const fi = d.sections[si].fields.findIndex((f) => f.key === fieldKey);
  if (fi < 0) return d;
  const target = fi + delta;
  if (target >= 0 && target < d.sections[si].fields.length) {
    return mapSection(d, sectionKey, (s) => ({ ...s, fields: move(s.fields, fi, target) }));
  }
  const nextSection = d.sections[si + delta];
  if (!nextSection) return d;
  return moveField(
    d,
    { section: sectionKey, field: fieldKey },
    { section: nextSection.key, index: delta < 0 ? -1 : 0 },
  );
}

/** Drag and drop: the field goes to `index` of `to.section` (-1 = the end), in its own or another section. */
export function moveField(
  d: FormDraft,
  from: { section: string; field: string },
  to: { section: string; index: number },
): FormDraft {
  const source = d.sections.find((s) => s.key === from.section);
  const field = source?.fields.find((f) => f.key === from.field);
  if (!source || !field || !d.sections.some((s) => s.key === to.section)) return d;
  if (from.section === to.section) {
    const fi = source.fields.indexOf(field);
    const target = to.index < 0 ? source.fields.length - 1 : to.index > fi ? to.index - 1 : to.index;
    return mapSection(d, from.section, (s) => ({ ...s, fields: move(s.fields, fi, target) }));
  }
  const without = removeField(d, from.section, from.field);
  return mapSection(without, to.section, (s) => {
    const fields = [...s.fields];
    fields.splice(to.index < 0 ? fields.length : Math.min(to.index, fields.length), 0, field);
    return { ...s, fields };
  });
}

/** The profile fields already used by the form (a mapping is used once). */
export function usedMappings(d: FormDraft, exceptFieldKey?: string): Set<string> {
  const out = new Set<string>();
  for (const s of d.sections) for (const f of s.fields) if (f.mapping && f.key !== exceptFieldKey) out.add(f.mapping);
  return out;
}

export const fieldCount = (d: Pick<FormDraft, "sections">) => d.sections.reduce((n, s) => n + s.fields.length, 0);

// ── The checks before a save ────────────────────────────────────────────────────

export type DraftProblems = {
  /** By place: "title", "audience", "dates", "section:<key>", "field:<key>". */
  byKey: Record<string, string>;
  /** In reading order, for the summary at the top. */
  list: string[];
};

export function validRegex(pattern: string | null | undefined): boolean {
  if (!pattern || !pattern.trim()) return true;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export function checkDraft(d: FormDraft, catalog?: CatalogField[]): DraftProblems {
  const byKey: Record<string, string> = {};
  const list: string[] = [];
  const add = (key: string, message: string) => {
    if (!byKey[key]) byKey[key] = message;
    list.push(message);
  };
  if (!d.title.trim()) add("title", "Give the form a title.");
  if (d.opensAt && d.closesAt && new Date(d.closesAt) <= new Date(d.opensAt)) {
    add("dates", "The closing time must be after the opening time.");
  }
  if (d.audience.mode === "selected" && d.audience.employeeIds.length === 0) {
    add("audience", "Pick at least one employee, or choose another audience.");
  }
  if (fieldCount(d) === 0) add("fields", "Add at least one field.");
  const byCatalog = new Map((catalog ?? []).map((c) => [c.key, c]));
  const seen = new Map<string, string>();
  const profileOnly = d.kind === "master_data" && d.mode !== "custom_fields";
  d.sections.forEach((s, si) => {
    const where = s.title.trim() || `Section ${si + 1}`;
    if (!s.title.trim()) add(`section:${s.key}`, `Section ${si + 1} needs a title.`);
    s.fields.forEach((f, fi) => {
      const name = f.label.trim() || `field ${fi + 1}`;
      if (!f.label.trim()) add(`field:${f.key}`, `${where}: field ${fi + 1} needs a label.`);
      else if (NEEDS_OPTIONS.has(f.type) && cleanOptions(f.options).length === 0) {
        add(`field:${f.key}`, `${where}: "${name}" needs at least one option.`);
      } else if (f.mapping && seen.has(f.mapping)) {
        add(`field:${f.key}`, `${where}: "${name}" fills the same profile field as "${seen.get(f.mapping)}".`);
      } else if (f.mapping && catalog && !byCatalog.has(f.mapping)) {
        add(`field:${f.key}`, `${where}: "${name}" points to a profile field that no longer exists.`);
      } else if (profileOnly && !f.mapping) {
        add(`field:${f.key}`, `${where}: "${name}" must come from the employee profile in this mode.`);
      } else if (!validRegex(f.validation.regex)) {
        add(`field:${f.key}`, `${where}: the pattern of "${name}" is not a valid regular expression.`);
      } else if (f.validation.min !== null && f.validation.max !== null && f.validation.min > f.validation.max) {
        add(`field:${f.key}`, `${where}: the smallest value of "${name}" is above its largest.`);
      } else if (
        f.validation.minLength !== null &&
        f.validation.maxLength !== null &&
        f.validation.minLength > f.validation.maxLength
      ) {
        add(`field:${f.key}`, `${where}: the shortest length of "${name}" is above its longest.`);
      }
      if (f.mapping && !seen.has(f.mapping)) seen.set(f.mapping, name);
    });
  });
  return { byKey, list };
}

// ── Stats and the review ────────────────────────────────────────────────────────

/** The tiles of the page, in order: what they count and which list filter they open. */
export const STAT_TILES: { key: keyof FormStats; label: string; status: string | null }[] = [
  { key: "submitted", label: "Total submissions", status: "" },
  { key: "pending", label: "Pending", status: "pending" },
  { key: "approved", label: "Approved", status: "approved" },
  { key: "rejected", label: "Rejected", status: "rejected" },
  { key: "partiallyApproved", label: "Partially approved", status: "partially_approved" },
  { key: "notResponded", label: "Not responded", status: null },
];

/** The figures of several forms added up (the Forms tab's tiles); a figure no form sent stays null. */
export function sumStats(list: (FormStats | null)[]): FormStats {
  const keys: (keyof FormStats)[] = [
    "audience",
    "submitted",
    "pending",
    "approved",
    "rejected",
    "partiallyApproved",
    "correctionRequested",
    "applied",
    "notResponded",
  ];
  const out = Object.fromEntries(keys.map((k) => [k, null])) as FormStats;
  for (const s of list) {
    if (!s) continue;
    for (const k of keys) {
      const v = s[k];
      if (v !== null) out[k] = (out[k] ?? 0) + v;
    }
  }
  return out;
}

/** A value HR decides on: it brings something new (an unchanged one is only shown). */
export const isDecidable = (v: SubmissionValue) => v.decidable;

/**
 * Approved, something new, not applied yet: what "Apply to profile" takes. A profile field is written; a custom answer
 * is accepted into the submission (marked applied) and never touches the profile.
 */
export const isApplicable = (v: SubmissionValue) => v.decision === "approved" && v.decidable && !v.appliedAt;

export function reviewCounts(values: SubmissionValue[]) {
  const decidable = values.filter(isDecidable);
  return {
    decidable: decidable.length,
    undecided: decidable.filter((v) => v.decision === "pending").length,
    approved: decidable.filter((v) => v.decision === "approved").length,
    rejected: decidable.filter((v) => v.decision === "rejected").length,
    applicable: values.filter(isApplicable).length,
    applied: values.filter((v) => !!v.appliedAt).length,
  };
}

/** The review's rows in the form's order, grouped under their section's title (first appearance keeps the order). */
export function groupBySection<T extends { section: string }>(rows: T[]): { section: string; rows: T[] }[] {
  const out: { section: string; rows: T[] }[] = [];
  for (const row of rows) {
    const group = out.find((g) => g.section === row.section);
    if (group) group.rows.push(row);
    else out.push({ section: row.section, rows: [row] });
  }
  return out;
}

/** A shown value: the text, or a dash for nothing (a sensitive one comes masked from the server already). */
export const shown = (v: string | null | undefined) => (v && v.trim() ? v : "—");

// ── The builder's live preview ──────────────────────────────────────────────────

/** A sample value "on record" for the verification preview (a sensitive one masked like the employee will see it). */
export const SAMPLE_RECORD = "Value on record";
export const SAMPLE_MASKED = "XXXX1234";

/**
 * The draft as the employee's page draws it: each field with a preview id (its position), and - in verification - a
 * sample value on record for the profile fields, so HR sees the Correct / Change buttons.
 */
export function previewFields(d: FormDraft, catalog: CatalogField[] = []): PublicField[] {
  const byKey = new Map(catalog.map((c) => [c.key, c]));
  const verify = d.kind === "master_data" && d.mode === "verify_existing";
  let n = 0;
  return d.sections.flatMap((s, si) =>
    s.fields.map((f) => {
      n += 1;
      const sensitive = !!f.mapping && !!byKey.get(f.mapping)?.sensitive;
      const readOnly = !!f.mapping && byKey.get(f.mapping)?.employeeEditable === false;
      return {
        id: n,
        label: f.label.trim() || "Untitled field",
        help: f.help,
        type: f.type,
        options: cleanOptions(f.options),
        required: f.required,
        section: s.title.trim() || `Section ${si + 1}`,
        sectionDescription: s.description,
        existing:
          (verify || readOnly) && f.mapping && f.type !== "file" ? (sensitive ? SAMPLE_MASKED : SAMPLE_RECORD) : null,
        sensitive,
        mapped: !!f.mapping,
        validation: f.validation,
        correctionRemark: "",
        readOnly,
        verify: verify && !!f.mapping && !readOnly,
        previousValue: null,
      };
    }),
  );
}

/** The catalog grouped by section, for the mapping picker (shown-only HR fields included). */
export function catalogGroups(catalog: { fields: CatalogField[]; sections: { key: string; label: string }[] }) {
  const out: { key: string; label: string; fields: CatalogField[] }[] = [];
  for (const s of catalog.sections) out.push({ key: s.key, label: s.label, fields: [] });
  for (const f of catalog.fields) {
    let g = out.find((x) => x.key === f.section);
    if (!g) {
      g = { key: f.section, label: f.sectionLabel, fields: [] };
      out.push(g);
    }
    g.fields.push(f);
  }
  return out.filter((g) => g.fields.length > 0);
}
