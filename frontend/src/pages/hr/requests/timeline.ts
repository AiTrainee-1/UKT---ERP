// Requests hub (owner brief 2026-12-02): where every request stands, in one shape for the list's status line and for the
// detail view's approval timeline.
//
// The server sends two additive blocks on each item (backend/api/request_timeline.py; api-database-reference.md "Requests
// hub: contact + approval timeline"):
//   contact  { employeePhone, hod: { id, code, managerId, name, phone, designation } | null, hodNote }
//   timeline { status, statusLabel, submitted, steps[], current, totalSeconds, totalText, finishedAt, remarks }
// They are read loosely here: a missing or malformed part is null, never a crash (the server itself sends a block as null
// when it could not build it). An older server sends neither, and the same shape is then built from the item's own
// `approval` / `decided` / `queue` / `submittedAt`, as far as they go. A time is never invented: a step whose moment is
// unknown has none, and a delay that depends on it is unknown too.

import type { ApprovalProgressStep, ApprovalRole } from "@/lib/approval-workflow";
import type { HubItem } from "./logic";

export type TimelineStatus = "pending" | "approved" | "rejected" | "withdrawn" | "cancelled" | "expired";
export type StepState = "approved" | "rejected" | "pending" | "waiting" | "skipped" | "not_required";
export type ActorRole = "employee" | "hr" | "hod" | "md" | "system" | "other";

/** Who must act: the HOD (name + phone), "HR", "<HOD> or HR", "Management", "Managing Director". `role` is the server's
 *  ("hod", "hr", "hod_or_hr", "md", "auditor"), null when it sent none. */
export type Person = { name: string; phone: string | null; role: string | null };
/** Who acted. The name can be unknown on an old row (the role is still known). */
export type Actor = { name: string | null; role: ActorRole };

export type ContactHod = {
  id: number | null;
  code: string | null;
  managerId: number | null;
  name: string;
  phone: string | null;
  designation: string | null;
};
export type RequestContact = {
  employeePhone: string | null;
  hod: ContactHod | null;
  /** Why there is no Department Head ("No Department Head is assigned to this employee."). */
  hodNote: string | null;
};

export type TimelineStep = {
  /** "hod" | "hr" | "hod_or_hr" (one shared step) | "md" | "system" | another step's key. */
  key: string;
  /** "Department Head", "HR", "Department Head or HR", "Management", "System". */
  label: string;
  /** The roles that may decide it (["hod"], ["hr"], ["hod","hr"]); empty when unknown. */
  roles: string[];
  /** false: an optional step (HR may decide without waiting for it); null when unknown. */
  mandatory: boolean | null;
  state: StepState;
  /** Who decided it (null while it waits, or when it was never decided). */
  actor: Actor | null;
  /** Who must act on it now or next. */
  expected: Person | null;
  /** When it was decided. */
  at: string | null;
  /** From the event before it (the submission or the step before) to its decision, or to now while it waits. */
  waitedSeconds: number | null;
  waitedText: string | null;
  /** The remark; or why it was skipped / not required / not reached; or a note on who acts. */
  comment: string | null;
};

export type TimelineCurrent = {
  stepKey: string;
  /** "Waiting for the Department Head", "Waiting for HR", "In the settlement workflow · MD Review & Approval". */
  label: string;
  expected: Person | null;
  /** When the request reached this step. */
  since: string | null;
  /** The wait at this step (null on an old row whose stamps are unknown). */
  pendingSeconds: number | null;
  pendingText: string | null;
  pendingDays: number | null;
  /** The whole wait since the request was submitted. */
  openSeconds: number | null;
  openText: string | null;
  openDays: number | null;
};

export type RequestTimeline = {
  status: TimelineStatus;
  /** "Waiting for HR · In review", "Rejected by the Department Head", "Expired (its claim window ended)" ... */
  statusLabel: string;
  submitted: { at: string | null; by: (Actor & { via: string | null }) | null };
  steps: TimelineStep[];
  /** The step it waits at; null once it is finished. */
  current: TimelineCurrent | null;
  /** Submission to the final decision; null while it waits or when either moment is unknown. */
  totalSeconds: number | null;
  totalText: string | null;
  /** When it reached its final state (null while it waits or when unknown). */
  finishedAt: string | null;
  /** The latest approval / rejection remark. */
  remarks: string | null;
  /** "server": the item's own `timeline`; "derived": built here from `approval` / `decided` (an older server). */
  source: "server" | "derived";
};

// ─── reading loosely ───────────────────────────────────────────────────────────────────────────────────────────────

type Raw = Record<string, unknown>;

const obj = (v: unknown): Raw | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** A moment the browser can read, or null. */
const moment = (v: unknown): string | null => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
};
const days = (seconds: number | null) => (seconds === null ? null : Math.floor(seconds / 86_400));

const STATUSES: readonly TimelineStatus[] = ["pending", "approved", "rejected", "withdrawn", "cancelled", "expired"];
const STATES: readonly StepState[] = ["approved", "rejected", "pending", "waiting", "skipped", "not_required"];

const roleOf = (v: unknown): ActorRole => {
  const s = str(v)?.toLowerCase();
  if (s === "employee" || s === "hr" || s === "hod" || s === "md" || s === "system") return s;
  if (s === "department_head" || s === "dept_head" || s === "manager") return "hod";
  if (s === "management" || s === "managing_director") return "md";
  return "other";
};

function personOf(v: unknown): Person | null {
  const p = obj(v);
  const name = str(p?.name);
  return p && name ? { name, phone: str(p.phone), role: str(p.role) } : null;
}

function actorOf(v: unknown): Actor | null {
  const a = obj(v);
  if (!a) return null;
  const name = str(a.name);
  const role = roleOf(a.role);
  return name || role !== "other" ? { name, role } : null;
}

/** Seconds from one moment to another (never below 0), or null when either is unknown. */
export function secondsBetween(from: string | null | undefined, to: string | Date | null | undefined): number | null {
  if (!from || !to) return null;
  const a = Date.parse(from);
  const b = typeof to === "string" ? Date.parse(to) : to.getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.max(0, Math.round((b - a) / 1000));
}

// ─── words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A wait in words, to the minute (the server's own words): "under a minute", "25 min", "5 h 20 min", "1 day 3 h". */
export function durationText(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null;
  const s = Math.round(seconds);
  if (s < 60) return "under a minute";
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const m = minutes % 60;
    return m ? `${hours} h ${m} min` : `${hours} h`;
  }
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  return h ? `${plural(d, "day")} ${h} h` : plural(d, "day");
}

/** The same wait in one unit, for a list row: "< 1 min", "25 min", "5 h", "3 days". */
export function shortDuration(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return "< 1 min";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h`;
  return plural(Math.floor(seconds / 86_400), "day");
}

/** "2 Dec 10:05 am" (the year too when it is not this year's). */
export function whenShort(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = d.toLocaleDateString(
    "en-IN",
    d.getFullYear() === now.getFullYear()
      ? { day: "numeric", month: "short" }
      : { day: "numeric", month: "short", year: "numeric" },
  );
  return `${day} ${d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true })}`;
}

/** "2 Dec 2026, 10:05 am". */
export function whenLong(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

const STEP_LABEL: Record<ApprovalRole, string> = { hod: "Department Head", hr: "HR" };
const STEP_TAG: Record<ApprovalRole, string> = { hod: "HOD", hr: "HR" };

/** What a person's role is called beside their name. */
export const ROLE_WORD: Record<ActorRole, string> = {
  employee: "Employee",
  hr: "HR",
  hod: "Department Head",
  md: "Management",
  system: "System",
  other: "",
};

/** Who acted, in words: their name, else their role ("System"), else "Not recorded". */
export const actorName = (actor: Actor): string => actor.name ?? (ROLE_WORD[actor.role] || "Not recorded");

const labelOfKey = (key: string): string =>
  key === "hod" || key === "hr" ? STEP_LABEL[key] : key.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** "Waiting for the Department Head", "Waiting for HR", "Waiting for the Department Head or HR". */
export function waitingLabel(step: Pick<TimelineStep, "key" | "label">): string {
  if (step.key === "hr") return "Waiting for HR";
  const label = step.key === "hod" ? STEP_LABEL.hod : step.label;
  return `Waiting for ${/^Department Head/.test(label) ? "the " : ""}${label}`;
}

/** The step's short name in a list row: "HOD", "HR", or its label ("Management"). A shared "Department Head or HR" step
 *  is named after whoever decided it. */
export function stepTag(step: Pick<TimelineStep, "key" | "label" | "actor">): string {
  if (step.key === "hod" || step.key === "hr") return STEP_TAG[step.key];
  const role = step.actor?.role;
  if (role === "hod" || role === "hr") return STEP_TAG[role];
  return step.label.replace(/^Department Head\b/, "HOD");
}

/** A "skipped" step is one of three things, told apart by the server's comment: the pipeline really skipped it
 *  ("Skipped: HR decided directly."), nobody reached it before the request ended ("Not reached: rejected by HR first."),
 *  or an old row kept no record of it ("Not recorded: ..."). */
export type SkipKind = "skipped" | "not_reached" | "not_recorded";
export function skipKind(step: Pick<TimelineStep, "state" | "comment">): SkipKind | null {
  if (step.state !== "skipped") return null;
  if (/^not reached\b/i.test(step.comment ?? "")) return "not_reached";
  if (/^not recorded\b/i.test(step.comment ?? "")) return "not_recorded";
  return "skipped";
}

const STATUS_WORD: Record<Exclude<TimelineStatus, "pending">, string> = {
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled",
  expired: "Expired",
};

/** "Rejected by the Department Head", "Rejected by HR", "Rejected automatically" from the step that rejected it. */
function rejectedLabel(step: TimelineStep | undefined): string {
  const role = step?.actor?.role;
  if (role === "system") return "Rejected automatically";
  if (role === "md") return "Rejected by management";
  if (role === "hod" || (!role && step?.key === "hod")) return "Rejected by the Department Head";
  if (role === "hr" || (!role && step?.key === "hr")) return "Rejected by HR";
  return "Rejected";
}

// ─── contact ───────────────────────────────────────────────────────────────────────────────────────────────────────

type Carrier = Pick<HubItem, "contact" | "timeline"> & { extra?: Record<string, unknown> | null };

/** The employee's phone and their Department Head, or null when the server sent none (an older server, or a block it
 *  could not build). */
export function contactOf(item: Carrier): RequestContact | null {
  const raw = obj(item.contact) ?? obj(item.extra?.contact);
  if (!raw) return null;
  const hod = obj(raw.hod);
  const name = str(hod?.name);
  return {
    employeePhone: str(raw.employeePhone),
    hod:
      hod && name
        ? {
            id: num(hod.id),
            code: str(hod.code) ?? (typeof hod.code === "number" ? String(hod.code) : null),
            managerId: num(hod.managerId),
            name,
            phone: str(hod.phone),
            designation: str(hod.designation),
          }
        : null,
    hodNote: str(raw.hodNote),
  };
}

// ─── the server's timeline ─────────────────────────────────────────────────────────────────────────────────────────

function parseStep(raw: unknown, i: number): TimelineStep | null {
  const s = obj(raw);
  if (!s) return null;
  const key = str(s.key) ?? `step-${i + 1}`;
  const state = str(s.state) as StepState | null;
  const waitedSeconds = num(s.waitedSeconds);
  return {
    key,
    label: str(s.label) ?? labelOfKey(key),
    roles: Array.isArray(s.roles) ? s.roles.map(str).filter((r): r is string => r !== null) : [],
    mandatory: typeof s.mandatory === "boolean" ? s.mandatory : null,
    state: state && STATES.includes(state) ? state : "waiting",
    actor: actorOf(s.actor),
    expected: personOf(s.expected),
    at: moment(s.at),
    waitedSeconds,
    waitedText: str(s.waitedText) ?? durationText(waitedSeconds),
    comment: str(s.comment),
  };
}

/** When the step waiting now started: the latest decided step before it, else the submission (null if unknown). */
function sinceFor(steps: TimelineStep[], index: number, submittedAt: string | null): string | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    const s = steps[i];
    if (s.state === "approved" || s.state === "rejected") return s.at;
  }
  return submittedAt;
}

function currentFrom(
  raw: unknown,
  steps: TimelineStep[],
  submittedAt: string | null,
  now: Date,
): TimelineCurrent | null {
  const c = obj(raw);
  const keyed = str(c?.stepKey);
  const step = (keyed ? steps.find((s) => s.key === keyed) : undefined) ?? steps.find((s) => s.state === "pending");
  if (!c && !step) return null;
  const since = c && "since" in c ? moment(c.since) : step ? sinceFor(steps, steps.indexOf(step), submittedAt) : null;
  // the server's own figures win, null included (an old row's unknown stamps); worked out only when it sent none
  const pendingSeconds = c && "pendingSeconds" in c ? num(c.pendingSeconds) : secondsBetween(since, now);
  const openSeconds = c && "openSeconds" in c ? num(c.openSeconds) : secondsBetween(submittedAt, now);
  return {
    stepKey: keyed ?? step?.key ?? "",
    label: str(c?.label) ?? (step ? waitingLabel(step) : "Waiting for a decision"),
    expected: personOf(c?.expected) ?? step?.expected ?? null,
    since,
    pendingSeconds,
    pendingText: str(c?.pendingText) ?? durationText(pendingSeconds),
    pendingDays: num(c?.pendingDays) ?? days(pendingSeconds),
    openSeconds,
    openText: str(c?.openText) ?? durationText(openSeconds),
    openDays: num(c?.openDays) ?? days(openSeconds),
  };
}

/** The server's `timeline` block, or null when it is missing or not one (then the item's own keys are used). */
export function parseTimeline(raw: unknown, submittedAt: string | null, now: Date): RequestTimeline | null {
  const t = obj(raw);
  const status = str(t?.status) as TimelineStatus | null;
  if (!t || !Array.isArray(t.steps) || !status || !STATUSES.includes(status)) return null;
  const steps = t.steps.map(parseStep).filter((s): s is TimelineStep => s !== null);
  const sub = obj(t.submitted);
  const by = actorOf(sub?.by);
  const submitted = {
    at: moment(sub?.at) ?? submittedAt,
    by: by ? { ...by, via: str(obj(sub?.by)?.via) } : null,
  };
  const pending = status === "pending";
  const current = pending ? currentFrom(t.current, steps, submitted.at, now) : null;
  const totalSeconds = pending ? null : num(t.totalSeconds);
  const rejecting = [...steps].reverse().find((s) => s.state === "rejected");
  return {
    status,
    statusLabel:
      str(t.statusLabel) ??
      (pending
        ? (current?.label ?? "Pending")
        : status === "rejected"
          ? rejectedLabel(rejecting)
          : STATUS_WORD[status]),
    submitted,
    steps,
    current,
    totalSeconds,
    totalText: pending ? null : (str(t.totalText) ?? durationText(totalSeconds)),
    finishedAt: pending ? null : moment(t.finishedAt),
    remarks: str(t.remarks),
    source: "server",
  };
}

// ─── built from the item's own keys (an older server) ─────────────────────────────────────────────────────────────

const statusOfItem = (item: Pick<HubItem, "status" | "rawStatus">): TimelineStatus => {
  const raw = (item.rawStatus ?? "").toLowerCase();
  if (raw === "withdrawn" || raw === "cancelled" || raw === "expired") return raw;
  return item.status;
};

function submitterOf(item: Pick<HubItem, "employee" | "extra" | "details">): Actor & { via: null } {
  const role = roleOf(item.extra?.raisedByRole);
  if (role === "hr" || role === "hod") {
    const said = item.details
      ?.find((d) => d.label === "Raised by")
      ?.value?.replace(/\s*\((employee|hr|hod)\)\s*$/i, "");
    return { name: str(said) ?? ROLE_WORD[role], role, via: null };
  }
  return { name: item.employee.name, role: "employee", via: null };
}

function expectedFor(roles: ApprovalRole[], contact: RequestContact | null): Person | null {
  if (roles.length !== 1) return null;
  if (roles[0] === "hr") return { name: "HR", phone: null, role: "hr" };
  return contact?.hod ? { name: contact.hod.name, phone: contact.hod.phone, role: "hod" } : null;
}

function stepFromApproval(s: ApprovalProgressStep, i: number, contact: RequestContact | null): TimelineStep {
  const roles = Array.isArray(s.roles) ? s.roles : [];
  const key = roles.length === 1 ? roles[0] : roles.length > 1 ? roles.join("_or_") : `step-${i + 1}`;
  const decider = s.decidedBy ?? (roles.length === 1 ? roles[0] : null);
  const by = str(s.by);
  const state = STATES.includes(s.state as StepState) ? (s.state as StepState) : "waiting";
  return {
    key,
    label: roles.length > 0 ? roles.map((r) => STEP_LABEL[r]).join(" or ") : (str(s.label) ?? "Approval"),
    roles: [...roles],
    mandatory: typeof s.mandatory === "boolean" ? s.mandatory : null,
    state,
    actor: by ? { name: by, role: roleOf(decider) } : null,
    expected: state === "pending" || state === "waiting" ? expectedFor(roles, contact) : null,
    at: moment(s.at),
    waitedSeconds: null,
    waitedText: null,
    comment: str(s.comment),
  };
}

/** No pipeline sent (an older server, an outpass raised at the gate): one step from the queue or the decision. */
function stepsWithoutApproval(item: HubItem, status: TimelineStatus, contact: RequestContact | null): TimelineStep[] {
  const base = {
    mandatory: null,
    actor: null,
    expected: null,
    at: null,
    waitedSeconds: null,
    waitedText: null,
    comment: null,
  };
  if (status === "pending") {
    const role: ApprovalRole | null = item.queue === "hod" || item.queue === "hr" ? item.queue : null;
    return [
      role
        ? {
            ...base,
            key: role,
            label: STEP_LABEL[role],
            roles: [role],
            state: "pending",
            expected: expectedFor([role], contact),
          }
        : { ...base, key: "approval", label: "Approval", roles: [], state: "pending" },
    ];
  }
  if (status !== "approved" && status !== "rejected") return [];
  const role = item.decided?.role === "hod" || item.decided?.role === "hr" ? item.decided.role : null;
  return [
    {
      ...base,
      key: role ?? "approval",
      label: role ? STEP_LABEL[role] : "Approval",
      roles: role ? [role] : [],
      state: status,
    },
  ];
}

/** The timeline from `approval` / `decided` / `queue` / `submittedAt`, for an item without the server's block. */
export function deriveTimeline(item: HubItem, contact: RequestContact | null, now: Date): RequestTimeline {
  const status = statusOfItem(item);
  const finished = status !== "pending";
  const submitted = { at: moment(item.submittedAt), by: submitterOf(item) };
  const approvalSteps = item.approval?.steps ?? [];
  const steps =
    approvalSteps.length > 0
      ? approvalSteps.map((s, i) => stepFromApproval(s, i, contact))
      : stepsWithoutApproval(item, status, contact);

  if (finished) {
    for (const s of steps) {
      // a step still open on a finished request: skipped when it ended approved, never reached otherwise
      if (s.state === "pending" || s.state === "waiting") {
        s.state = status === "approved" ? "skipped" : "waiting";
        s.expected = null;
      }
    }
  }
  // the decision's own columns (decided_at, reviewed_by ...) fill what the trail left out, on the step that took it: the
  // final step of a finished request, the matching approved step of one still waiting
  const d = item.decided;
  const target = [...steps]
    .reverse()
    .find((s) =>
      finished
        ? s.state === status
        : s.state === "approved" && (s.key === d?.role || (!!d?.by && s.actor?.name === d.by)),
    );
  if (d && target) {
    if (!target.actor && d.by) target.actor = { name: d.by, role: roleOf(d.role) };
    if (!target.at && (!d.by || target.actor?.name === d.by)) target.at = moment(d.at);
    if (!target.comment) target.comment = str(d.comment);
  }

  // each decided step's delay from the event before it; the step waiting now until `now`
  let prev: string | null = submitted.at;
  let current: TimelineCurrent | null = null;
  const openSeconds = finished ? null : secondsBetween(submitted.at, now);
  const open = { openSeconds, openText: durationText(openSeconds), openDays: days(openSeconds) };
  for (const s of steps) {
    if (s.state === "approved" || s.state === "rejected") {
      s.waitedSeconds = secondsBetween(prev, s.at);
      s.waitedText = durationText(s.waitedSeconds);
      prev = s.at;
    } else if (s.state === "pending" && !finished && !current) {
      s.waitedSeconds = secondsBetween(prev, now);
      s.waitedText = durationText(s.waitedSeconds);
      current = {
        stepKey: s.key,
        label: waitingLabel(s),
        expected: s.expected,
        since: prev,
        pendingSeconds: s.waitedSeconds,
        pendingText: s.waitedText,
        pendingDays: days(s.waitedSeconds),
        ...open,
      };
    }
  }
  if (!finished && !current) {
    current = {
      stepKey: "",
      label: "Waiting for a decision",
      expected: null,
      since: submitted.at,
      pendingSeconds: openSeconds,
      pendingText: open.openText,
      pendingDays: open.openDays,
      ...open,
    };
  }

  const lastDecided = [...steps].reverse().find((s) => (s.state === "approved" || s.state === "rejected") && s.at);
  const end = finished ? (moment(item.decided?.at) ?? lastDecided?.at ?? null) : null;
  const totalSeconds = finished ? secondsBetween(submitted.at, end) : null;
  const remarks =
    str(item.decided?.comment) ??
    [...steps]
      .reverse()
      .map((s) => s.comment)
      .find((c): c is string => !!c) ??
    null;
  const rejecting = [...steps].reverse().find((s) => s.state === "rejected");

  return {
    status,
    statusLabel: !finished
      ? (current?.label ?? "Pending")
      : status === "rejected"
        ? rejectedLabel(rejecting)
        : STATUS_WORD[status],
    submitted,
    steps,
    current,
    totalSeconds,
    totalText: durationText(totalSeconds),
    finishedAt: end,
    remarks,
    source: "derived",
  };
}

/** Where the request stands: the server's `timeline` when it sent one, else built from the item's own keys. */
export function timelineOf(item: HubItem, now: Date): RequestTimeline {
  return (
    parseTimeline(item.timeline ?? item.extra?.timeline, moment(item.submittedAt), now) ??
    deriveTimeline(item, contactOf(item), now)
  );
}

/** When it reached its final state: the server's `finishedAt`, else the latest decided step with a known time. */
export function finishedAtOf(t: RequestTimeline): string | null {
  if (t.status === "pending") return null;
  return (
    t.finishedAt ??
    [...t.steps].reverse().find((s) => (s.state === "approved" || s.state === "rejected") && s.at)?.at ??
    null
  );
}

// ─── the list's status line ────────────────────────────────────────────────────────────────────────────────────────

/** The hub's "waiting too long" mark (the list said "Waiting N days" from 3 days on). */
export const OVERDUE_DAYS = 3;

export type StatusLineTone = "waiting" | "overdue" | "approved" | "rejected" | "closed";

export type StatusLine = {
  tone: StatusLineTone;
  /** "Waiting for the Department Head Suresh R", "Waiting for HR · In review", "Approved", "Rejected by HR". */
  lead: string;
  /** What follows the lead, in order; `warn` marks a wait that is too long. */
  parts: { text: string; warn?: boolean }[];
  /** On a request still waiting (or rejected), the steps already done: "HOD approved 2 Dec 10:05 am". */
  progress: string | null;
  /** The rejection's (or withdrawal's) remark. */
  remark: string | null;
  /** Whole days since it was submitted, while it waits (null when it is finished or the moment is unknown). */
  pendingDays: number | null;
};

/** The whole wait since submission, while it waits: the server's `openSeconds`, else worked out from `submitted.at`. */
export function openSecondsOf(t: RequestTimeline, now: Date): number | null {
  if (t.status !== "pending") return null;
  return t.current?.openSeconds ?? secondsBetween(t.submitted.at, now);
}

/** Days since the request was submitted, while it waits. */
export function pendingDaysOf(t: RequestTimeline, now: Date): number | null {
  if (t.status !== "pending") return null;
  return t.current?.openDays ?? days(openSecondsOf(t, now));
}

/** Whether a "who must act" is a person to name (the Department Head, "<HOD> or HR"), not "HR" or a body. */
const namesPerson = (e: Person): boolean =>
  e.role ? e.role.split("_or_").includes("hod") : e.name !== "HR" && !/^(management|managing director)$/i.test(e.name);

/** "Waiting for the Department Head Suresh R" / "Waiting for the Department Head Suresh R or HR" / "Waiting for HR · In
 *  review": the stage, the person it waits for when it is one, and the server's note after the stage. */
export function waitingLead(current: TimelineCurrent | null, statusLabel?: string | null): string {
  if (!current) return statusLabel ?? "Pending";
  let lead = current.label;
  const e = current.expected;
  if (e && namesPerson(e) && !lead.toLowerCase().includes(e.name.toLowerCase())) {
    // a shared step names both: "Waiting for the Department Head or HR" + "Suresh R or HR"
    lead =
      / or HR$/.test(e.name) && / or HR$/.test(lead) ? `${lead.replace(/ or HR$/, "")} ${e.name}` : `${lead} ${e.name}`;
  }
  if (statusLabel && statusLabel !== current.label && statusLabel.startsWith(current.label)) {
    lead += statusLabel.slice(current.label.length);
  }
  return lead;
}

const doneSoFar = (steps: TimelineStep[], now: Date): string | null => {
  const done = steps
    .filter((s) => s.state === "approved" || skipKind(s) === "skipped")
    .map((s) =>
      s.state === "approved"
        ? `${stepTag(s)} approved${s.at ? ` ${whenShort(s.at, now)}` : ""}`
        : `${stepTag(s)} skipped`,
    );
  return done.length > 0 ? done.join(" · ") : null;
};

/** One status line per request, the same for every kind: the stage and its approver with how long it has waited, or the
 *  decision with each step's time ("Approved · HOD 2 Dec 10:05 am · HR 2 Dec 11:24 am"), or who rejected it and why. */
export function statusLine(t: RequestTimeline, now: Date): StatusLine {
  if (t.status === "pending") {
    const all = pendingDaysOf(t, now);
    const overdue = all !== null && all >= OVERDUE_DAYS;
    const stage = shortDuration(t.current?.pendingSeconds) ?? t.current?.pendingText ?? null;
    const parts: StatusLine["parts"] = [];
    if (stage) {
      parts.push({ text: stage, warn: overdue });
      // the step is recent but the request is old (an earlier step took long): say how long in all
      if (overdue && (t.current?.pendingDays ?? null) !== all)
        parts.push({ text: `${plural(all, "day")} in all`, warn: true });
    } else {
      // an old row whose step started at an unknown moment: the whole wait is still known
      const open = shortDuration(openSecondsOf(t, now));
      if (open) parts.push({ text: `${open} in all`, warn: overdue });
    }
    return {
      tone: overdue ? "overdue" : "waiting",
      lead: waitingLead(t.current, t.statusLabel),
      parts,
      progress: doneSoFar(t.steps, now),
      remark: null,
      pendingDays: all,
    };
  }
  if (t.status === "approved") {
    const parts = t.steps
      .filter((s) => s.state === "approved" || skipKind(s) === "skipped")
      .map((s) => ({
        text:
          s.state === "approved"
            ? [stepTag(s), whenShort(s.at, now)].filter(Boolean).join(" ")
            : `${stepTag(s)} skipped`,
      }));
    return { tone: "approved", lead: "Approved", parts, progress: null, remark: null, pendingDays: null };
  }
  if (t.status === "rejected") {
    const step = [...t.steps].reverse().find((s) => s.state === "rejected");
    const when = whenShort(step?.at ?? t.finishedAt, now);
    return {
      tone: "rejected",
      lead: /^Rejected\b/.test(t.statusLabel) ? t.statusLabel : rejectedLabel(step),
      parts: when ? [{ text: when }] : [],
      progress: doneSoFar(t.steps, now),
      remark: t.remarks,
      pendingDays: null,
    };
  }
  const when = whenShort(finishedAtOf(t), now);
  return {
    tone: "closed",
    lead: t.statusLabel,
    parts: when ? [{ text: when }] : [],
    progress: null,
    remark: t.remarks,
    pendingDays: null,
  };
}

/** The status line as plain text (an export cell, a title). */
export const statusLineText = (line: StatusLine): string =>
  [line.lead, ...line.parts.map((p) => p.text)].join(" · ") + (line.remark ? ` · “${line.remark}”` : "");
