// Compensation request details (owner brief 2026-12-02): the ONE `compDetail` block the server adds to every compensation
// request it sends (backend api/compensation_detail.py), read the same way on every HRMS screen that reviews one: the
// Requests hub, Compensation -> Claims and its decision dialogs, Birthday Compensation, the MD portal's HOD approvals.
//
// Pure: it reads whatever the server sent (a key missing, a number sent as text, an older server with no block at all) and
// never invents a value. No block, or one that says nothing about what it is, reads as null: the screen then keeps the view
// it had before. The words and dates the panel shows are worked out here too, so they can be tested on their own.

// ── the shape ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Every kind of compensation request, in the order the brief lists them. */
export const COMP_DETAIL_TYPES = [
  "ot_allowance",
  "ot_shift",
  "sunday_work",
  "holiday_work",
  "birthday_credit",
  "birthday_compensation",
  "use_balance",
] as const;
export type CompDetailType = (typeof COMP_DETAIL_TYPES)[number];

/** The server's own words for each kind (used only when it sends no `typeLabel`). */
export const COMP_TYPE_LABELS: Record<CompDetailType, string> = {
  ot_allowance: "OT allowance (Type 1)",
  ot_shift: "OT shift compensation (Type 2)",
  sunday_work: "Sunday work",
  holiday_work: "Holiday work",
  birthday_credit: "Birthday credit",
  birthday_compensation: "Birthday Compensation",
  use_balance: "Compensation day off (from balance)",
};

export type CompPortion = "full" | "first_half" | "second_half";
export type CompStatus = "pending" | "approved" | "rejected" | "withdrawn" | "expired";

/** One punch of a day, as the attendance calendar shows it: "HH:MM", in / out / ot, and where it came from. */
export type CompPunch = {
  time: string;
  /** "in" | "out" | "ot" (another word is kept as sent). */
  type: string;
  source: string | null;
  sourceLabel: string | null;
  /** false: the day is not counted on it (an On-Duty punch still with HR or turned down, an On-Duty OT punch); drawn
   *  dimmed. null when the server does not say. */
  counted: boolean | null;
};

export type CompShift = { name: string | null; start: string | null; end: string | null };

/** The day the compensation was earned on (the OT day, the Sunday / holiday worked, the birthday). */
export type CompEarnedDay = {
  date: string | null;
  shift: CompShift | null;
  status: string | null;
  statusLabel: string | null;
  firstPunch: string | null;
  lastPunch: string | null;
  punches: CompPunch[];
  /** Minutes worked past the shift end. */
  extraMinutes: number | null;
  note: string | null;
};

/** The day the compensation is asked for (a future day says so in `note`: "Still to come"). */
export type CompRequestedDay = {
  date: string | null;
  /** The shift in force that day. */
  shift: CompShift | null;
  status: string | null;
  statusLabel: string | null;
  firstPunch: string | null;
  lastPunch: string | null;
  punches: CompPunch[];
  isLate: boolean | null;
  lateMinutes: number | null;
  /** What the day earns as it stands (a shift value, the server's words, or yes / no). */
  earns: number | string | boolean | null;
  note: string | null;
};

/** A credit a day off from the balance draws on. */
export type CompSource = { date: string | null; label: string | null; shifts: number | null };

export type CompTrailEntry = {
  role: string | null;
  roleLabel: string | null;
  name: string | null;
  /** submitted | approved | rejected | assigned | withdrawn | cancelled */
  action: string | null;
  at: string | null;
  comment: string | null;
};

export type CompDetail = {
  type: CompDetailType | string;
  typeLabel: string;
  earned: { date: string | null; label: string | null; sources: CompSource[] } | null;
  /** `shifts`: how much of the day it asks for (a Birthday Compensation use: days); `portion` "full" only for 1.00
   *  (a claim does not say which half), a Birthday Compensation use its real part. */
  requested: { date: string | null; label: string | null; portion: CompPortion | null; shifts: number | null } | null;
  submittedAt: string | null;
  submittedBy: { name: string | null; role: string | null } | null;
  raisedByRole: string | null;
  /** The employee's / HR's reason, as written. */
  reason: string | null;
  /** The system's sentence of why it was earned. */
  why: string | null;
  value: { shifts: number | null; minutes: number | null; text: string | null } | null;
  evidence: { earnedDay: CompEarnedDay | null; requestedDay: CompRequestedDay | null };
  status: CompStatus | string | null;
  statusLabel: string | null;
  /** "Waiting for the Department Head" | "Waiting for HR" while it waits; null once decided. */
  stage: string | null;
  trail: CompTrailEntry[];
  decidedAt: string | null;
  /** The latest decision remark. */
  remarks: string | null;
  /** The last day of the claim window, when one applies. */
  expiresOn: string | null;
};

// ── reading loosely ─────────────────────────────────────────────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;

const obj = (value: unknown): Raw | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null;

/** A non-empty string, trimmed; anything else is null. */
const str = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text === "" ? null : text;
};

/** A finite number (a numeric string counts); anything else is null. */
const num = (value: unknown): number | null => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

const bool = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

/** The first key the server spelled (camelCase first, then snake_case). */
const pick = (raw: Raw, ...keys: string[]): unknown => {
  for (const key of keys) if (raw[key] !== undefined && raw[key] !== null) return raw[key];
  return undefined;
};

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** "09:02" from "09:02", "9:02" or "09:02:41"; any other text is kept as sent ("21:40 (next day)"). */
export function hhmm(value: unknown): string | null {
  const text = str(value);
  if (!text) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : text;
}

/** "2026-11-16" from a date or the date part of a datetime; null for anything else. */
const ymd = (value: unknown): string | null => {
  const text = str(value);
  return text && /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
};

const lower = (value: unknown): string | null => str(value)?.toLowerCase() ?? null;

function portionOf(value: unknown): CompPortion | null {
  const p = lower(value);
  return p === "full" || p === "first_half" || p === "second_half" ? p : null;
}

function punchOf(value: unknown): CompPunch | null {
  const raw = obj(value);
  if (!raw) return null;
  const time = hhmm(pick(raw, "time", "at"));
  if (!time) return null;
  return {
    time,
    type: lower(pick(raw, "type", "direction")) ?? "",
    source: str(raw.source),
    sourceLabel: str(pick(raw, "sourceLabel", "source_label")),
    counted: bool(raw.counted),
  };
}

const punchesOf = (value: unknown): CompPunch[] =>
  list(value)
    .map(punchOf)
    .filter((p): p is CompPunch => p !== null);

function shiftOf(value: unknown): CompShift | null {
  if (typeof value === "string") return str(value) ? { name: str(value), start: null, end: null } : null;
  const raw = obj(value);
  if (!raw) return null;
  const shift = {
    name: str(raw.name),
    start: hhmm(pick(raw, "start", "startTime", "start_time")),
    end: hhmm(pick(raw, "end", "endTime", "end_time")),
  };
  return shift.name || shift.start || shift.end ? shift : null;
}

function earnedDayOf(value: unknown): CompEarnedDay | null {
  const raw = obj(value);
  if (!raw) return null;
  const day: CompEarnedDay = {
    date: ymd(raw.date),
    shift: shiftOf(raw.shift),
    status: lower(raw.status),
    statusLabel: str(pick(raw, "statusLabel", "status_label")),
    firstPunch: hhmm(pick(raw, "firstPunch", "first_punch")),
    lastPunch: hhmm(pick(raw, "lastPunch", "last_punch")),
    punches: punchesOf(raw.punches),
    extraMinutes: num(pick(raw, "extraMinutes", "extra_minutes")),
    note: str(raw.note),
  };
  return dayHasContent(day) ? day : null;
}

function earnsOf(value: unknown): number | string | boolean | null {
  if (typeof value === "boolean") return value;
  const n = typeof value === "number" ? num(value) : null;
  return n ?? str(value);
}

function requestedDayOf(value: unknown): CompRequestedDay | null {
  const raw = obj(value);
  if (!raw) return null;
  const day: CompRequestedDay = {
    date: ymd(raw.date),
    shift: shiftOf(raw.shift),
    status: lower(raw.status),
    statusLabel: str(pick(raw, "statusLabel", "status_label")),
    firstPunch: hhmm(pick(raw, "firstPunch", "first_punch")),
    lastPunch: hhmm(pick(raw, "lastPunch", "last_punch")),
    punches: punchesOf(raw.punches),
    isLate: bool(pick(raw, "isLate", "is_late")),
    lateMinutes: num(pick(raw, "lateMinutes", "late_minutes")),
    earns: earnsOf(raw.earns),
    note: str(raw.note),
  };
  return dayHasContent(day) ? day : null;
}

/** Whether a day says anything at all (a day with only nulls is left out, not drawn empty). */
export function dayHasContent(day: CompEarnedDay | CompRequestedDay | null | undefined): boolean {
  if (!day) return false;
  return Object.entries(day).some(([key, value]) =>
    key === "punches" ? (value as CompPunch[]).length > 0 : value !== null && value !== undefined,
  );
}

function trailEntryOf(value: unknown): CompTrailEntry | null {
  const raw = obj(value);
  if (!raw) return null;
  const entry: CompTrailEntry = {
    role: lower(raw.role),
    roleLabel: str(pick(raw, "roleLabel", "role_label")),
    name: str(pick(raw, "name", "by")),
    action: lower(pick(raw, "action", "state")),
    at: str(raw.at),
    comment: str(pick(raw, "comment", "remarks")),
  };
  return entry.action || entry.name || entry.comment ? entry : null;
}

function earnedOf(value: unknown): CompDetail["earned"] {
  const raw = obj(value);
  if (!raw) return null;
  const sources = list(raw.sources)
    .map((s) => {
      const src = obj(s);
      return src ? { date: ymd(src.date), label: str(src.label), shifts: num(src.shifts) } : null;
    })
    .filter((s): s is CompSource => s !== null && (s.date !== null || s.label !== null || s.shifts !== null));
  const earned = { date: ymd(raw.date), label: str(raw.label), sources };
  return earned.date || earned.label || sources.length > 0 ? earned : null;
}

function requestedOf(value: unknown): CompDetail["requested"] {
  const raw = obj(value);
  if (!raw) return null;
  const requested = {
    date: ymd(raw.date),
    label: str(raw.label),
    portion: portionOf(raw.portion),
    shifts: num(raw.shifts),
  };
  return requested.date || requested.label ? requested : null;
}

function valueOf(value: unknown): CompDetail["value"] {
  const raw = obj(value);
  if (!raw) return null;
  const shifts = num(raw.shifts);
  const minutes = num(raw.minutes);
  const text = str(raw.text) ?? (shifts !== null ? shiftsText(shifts) : minutes !== null ? minutesText(minutes) : null);
  return shifts === null && minutes === null && text === null ? null : { shifts, minutes, text };
}

function submittedByOf(value: unknown): CompDetail["submittedBy"] {
  if (typeof value === "string") return str(value) ? { name: str(value), role: null } : null;
  const raw = obj(value);
  if (!raw) return null;
  const by = { name: str(raw.name), role: lower(raw.role) };
  return by.name || by.role ? by : null;
}

/**
 * The `compDetail` block as the panel reads it, or null when there is none (an older server) or it does not say what kind
 * of compensation it is. Every other part is optional: what the server leaves out is null (or an empty list), never made up.
 */
export function parseCompDetail(value: unknown): CompDetail | null {
  const raw = obj(value);
  if (!raw) return null;
  const type = lower(raw.type);
  const typeLabel = str(pick(raw, "typeLabel", "type_label"));
  if (!type && !typeLabel) return null;
  const evidence = obj(raw.evidence) ?? {};
  const status = lower(raw.status);
  return {
    type: type ?? "",
    typeLabel: typeLabel ?? COMP_TYPE_LABELS[type as CompDetailType] ?? "Compensation",
    earned: earnedOf(raw.earned),
    requested: requestedOf(raw.requested),
    submittedAt: str(pick(raw, "submittedAt", "submitted_at")),
    submittedBy: submittedByOf(pick(raw, "submittedBy", "submitted_by")),
    raisedByRole: lower(pick(raw, "raisedByRole", "raised_by_role")),
    reason: str(raw.reason),
    why: str(raw.why),
    value: valueOf(raw.value),
    evidence: {
      earnedDay: earnedDayOf(pick(evidence, "earnedDay", "earned_day")),
      requestedDay: requestedDayOf(pick(evidence, "requestedDay", "requested_day")),
    },
    status,
    statusLabel: str(pick(raw, "statusLabel", "status_label")) ?? (status ? statusWord(status) : null),
    stage: str(raw.stage),
    trail: list(raw.trail)
      .map(trailEntryOf)
      .filter((t): t is CompTrailEntry => t !== null),
    decidedAt: str(pick(raw, "decidedAt", "decided_at")),
    remarks: str(raw.remarks),
    expiresOn: ymd(pick(raw, "expiresOn", "expires_on")),
  };
}

/**
 * The details of a compensation request, wherever the row keeps them: its own `compDetail` (claims, the MD portal's HOD
 * approvals, placements, Birthday Compensation uses), the Requests hub's `extra.compDetail`, or an OT row's `claim`. Null
 * when the row has none (the screen keeps its old view).
 */
export function compDetailOf(row: unknown): CompDetail | null {
  const raw = obj(row);
  if (!raw) return null;
  const candidates = [raw.compDetail, raw.comp_detail, obj(raw.extra)?.compDetail, obj(raw.claim)?.compDetail];
  for (const candidate of candidates) {
    const detail = parseCompDetail(candidate);
    if (detail) return detail;
  }
  return null;
}

// ── words and dates ─────────────────────────────────────────────────────────────────────────────────────────────────

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const pad2 = (n: number) => String(n).padStart(2, "0");

/** "Mon 16 Nov 2026" for "2026-11-16" (the day as written, never shifted by the browser's zone); "" for nothing. */
export function dayText(value: string | null | undefined): string {
  if (!value) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(Date.UTC(y, mo - 1, d));
  if (at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return value;
  return `${WEEKDAYS[at.getUTCDay()]} ${d} ${MONTHS[mo - 1]} ${y}`;
}

/** A moment in factory time (India): "25 Nov 2026, 10:00:08 am", or without the seconds. "" for nothing. */
export function momentText(value: string | null | undefined, opts: { seconds?: boolean } = {}): string {
  if (!value) return "";
  const t = Date.parse(value);
  if (Number.isNaN(t)) return value;
  const at = new Date(t + IST_OFFSET_MS);
  const h = at.getUTCHours();
  const clock = `${h % 12 || 12}:${pad2(at.getUTCMinutes())}${opts.seconds === false ? "" : `:${pad2(at.getUTCSeconds())}`}`;
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${clock} ${h < 12 ? "am" : "pm"}`;
}

/** "0.50 shift", "1.00 shift". */
export const shiftsText = (shifts: number): string => `${shifts.toFixed(2)} shift`;

/** "40 min", "2 h", "2 h 40 min". */
export function minutesText(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  if (whole < 60) return `${whole} min`;
  const rest = whole % 60;
  return rest ? `${Math.floor(whole / 60)} h ${rest} min` : `${Math.floor(whole / 60)} h`;
}

export const PORTION_TEXT: Record<CompPortion, string> = {
  full: "Full day",
  first_half: "First half",
  second_half: "Second half",
};

const STATUS_WORDS: Record<string, string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  expired: "Expired",
  cancelled: "Cancelled",
};

const capitalise = (word: string) => (word ? word[0].toUpperCase() + word.slice(1).replace(/_/g, " ") : word);

/** "Approved" for "approved"; another word is capitalised as sent. */
export const statusWord = (status: string): string => STATUS_WORDS[status] ?? capitalise(status);

/** The colour of a status, in the drawers' five tones (indigo = waiting, teal = done, rose = refused, amber = ran out). */
export type CompTone = "teal" | "amber" | "rose" | "indigo" | "slate";
export function statusTone(status: string | null | undefined): CompTone {
  switch (status) {
    case "pending":
      return "indigo";
    case "approved":
      return "teal";
    case "rejected":
      return "rose";
    case "expired":
      return "amber";
    default:
      return "slate";
  }
}

/** The colour of a day's attendance verdict (present, half day, absent ...). */
export function dayTone(status: string | null | undefined): CompTone {
  if (!status) return "slate";
  if (status === "present" || status === "worked") return "teal";
  if (status === "absent") return "rose";
  if (status.includes("half") || status === "late") return "amber";
  if (status === "future" || status === "today") return "indigo";
  return "slate";
}

const ROLE_WORDS: Record<string, string> = {
  employee: "Employee",
  hr: "HR",
  hod: "Department Head",
  md: "MD",
  system: "System",
  admin: "Admin",
};

/** "Department Head" for "hod" (the server's own `roleLabel` first). */
export const roleText = (role: string | null | undefined, label?: string | null): string =>
  label ?? (role ? (ROLE_WORDS[role] ?? capitalise(role)) : "");

const ACTION_WORDS: Record<string, string> = {
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
  assigned: "Assigned",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled",
  expired: "Expired",
  pending: "Waiting",
};

export const actionText = (action: string | null | undefined): string =>
  action ? (ACTION_WORDS[action] ?? capitalise(action)) : "";

/** "In", "Out", "OT" for a punch's type. */
export const punchTypeText = (type: string): string =>
  type === "in" ? "In" : type === "out" ? "Out" : type === "ot" ? "OT" : capitalise(type);

/** Where a punch came from, for its chip colour: the device, the phone (geo), On-Duty, an approved missing punch, HR. */
export type PunchOrigin = "device" | "geo" | "on_duty" | "missing_punch" | "other";
export function punchOrigin(source: string | null | undefined): PunchOrigin {
  const s = (source ?? "").toLowerCase();
  if (!s || s.startsWith("biometric") || s.startsWith("device") || s.startsWith("adms")) return "device";
  if (s.startsWith("geo") || s.startsWith("mobile")) return "geo";
  if (s.startsWith("on_duty") || s.startsWith("onduty")) return "on_duty";
  if (s.startsWith("missing_punch")) return "missing_punch";
  return "other";
}

/** "In 09:02, Biometric device": a punch in words (its chip's accessible name); "not counted" when the day is not. */
export function punchTitle(p: CompPunch): string {
  const what = [punchTypeText(p.type), p.time].filter(Boolean).join(" ");
  const said = p.sourceLabel ? `${what}, ${p.sourceLabel}` : what;
  return p.counted === false ? `${said} (not counted on this day)` : said;
}

/** "General · 09:00 – 18:00". */
export function shiftText(shift: CompShift | null | undefined): string {
  if (!shift) return "";
  const hours = shift.start && shift.end ? `${shift.start} – ${shift.end}` : (shift.start ?? shift.end ?? "");
  return [shift.name, hours].filter(Boolean).join(" · ");
}

/** What the requested day earns, in words: "0.50 shift", the server's own words, "Yes" / "No". */
export function earnsText(earns: CompRequestedDay["earns"]): string {
  if (earns === null) return "";
  if (typeof earns === "boolean") return earns ? "Yes" : "No";
  return typeof earns === "number" ? shiftsText(earns) : earns;
}

/** The earned line: the server's "OT on Mon 16 Nov 2026", or the day in words. */
export const earnedText = (d: Pick<CompDetail, "earned">): string => d.earned?.label ?? dayText(d.earned?.date);

/** The requested line: "Thu 3 Dec 2026 · First half", "Fri 4 Dec 2026 · 0.50 shift" (no part of the day: how much). */
export function requestedLine(d: Pick<CompDetail, "requested">): string {
  const r = d.requested;
  if (!r) return "";
  const day = r.label ?? dayText(r.date);
  if (r.portion) return `${day} · ${PORTION_TEXT[r.portion]}`;
  return r.shifts !== null ? `${day} · ${shiftsText(r.shifts)}` : day;
}

/** Whether the requested day was late, in words: "Late by 12 min", "Late", "On time"; "" when it cannot say (no punch
 *  on the day: an absent or future day is neither late nor on time). */
export function lateText(day: Pick<CompRequestedDay, "isLate" | "lateMinutes" | "firstPunch">): string {
  if (day.isLate === true) return day.lateMinutes ? `Late by ${minutesText(day.lateMinutes)}` : "Late";
  if (day.isLate === false && (day.lateMinutes !== null || day.firstPunch)) return "On time";
  return "";
}

/** Who sent it: "Asha K (Employee)", "HR", "" when unknown. */
export function submittedByText(d: Pick<CompDetail, "submittedBy" | "raisedByRole">): string {
  const by = d.submittedBy;
  const role = roleText(by?.role ?? d.raisedByRole);
  if (by?.name) return role ? `${by.name} (${role})` : by.name;
  return role;
}

/** One line for a card: "OT on Mon 16 Nov 2026 · 0.50 shift". */
export function compSummaryText(d: CompDetail): string {
  return [earnedText(d), d.value?.text].filter(Boolean).join(" · ");
}

/**
 * The remark and the decision time to show under the trail, only when the trail does not already say them (the latest
 * decision is normally its last entry).
 */
export function approvalExtras(d: Pick<CompDetail, "trail" | "remarks" | "decidedAt">): {
  remarks: string | null;
  decidedAt: string | null;
} {
  const comments = new Set(d.trail.map((t) => t.comment).filter(Boolean));
  const times = new Set(d.trail.map((t) => t.at).filter(Boolean));
  return {
    remarks: d.remarks && !comments.has(d.remarks) ? d.remarks : null,
    decidedAt: d.decidedAt && !times.has(d.decidedAt) ? d.decidedAt : null,
  };
}

// ── which parts the panel draws ─────────────────────────────────────────────────────────────────────────────────────

export type CompSection = "header" | "earned" | "requested" | "submitted" | "reason" | "attendance" | "approval";

/** The parts that have something to say, in the brief's order (the header always; an empty part is left out). A compact
 *  panel (a reject dialog) keeps only what the request is: the header, Earned, Requested date and Reason. */
export function compSections(d: CompDetail, opts: { compact?: boolean } = {}): CompSection[] {
  const extras = approvalExtras(d);
  const all: [CompSection, boolean][] = [
    ["header", true],
    ["earned", !!(d.earned || d.why)],
    ["requested", !!d.requested],
    ["submitted", !opts.compact && !!(d.submittedAt || submittedByText(d))],
    ["reason", !!d.reason],
    ["attendance", !opts.compact && !!(d.evidence.earnedDay || d.evidence.requestedDay)],
    ["approval", !opts.compact && (d.trail.length > 0 || !!extras.remarks || !!extras.decidedAt || !!d.stage)],
  ];
  return all.filter(([, shown]) => shown).map(([key]) => key);
}
