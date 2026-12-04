import type {
  AutoGenerationConfig,
  AutoGenerationRun,
  AutoGenerationRunMonth,
  AutoGenerationRunStatus,
  PayrollMonthStatus,
  PayrollRulesResponse,
  PolicyGroup,
  PolicyItem,
  RuleGroup,
  RuleItem,
} from "@/lib/api-client/custom-hooks";
import { ApiError } from "@/lib/api-client/custom-fetch";
import type { Tone } from "@/lib/statusTones";
import { appPath } from "@/components/payroll/panels/issues/lists";

// Everything the Rules page decides, kept free of React so it can be tested on its own: its sections, which rules each
// one shows, where a rule is changed, and how the automatic generation's times and runs read.

// ── Sections ──────────────────────────────────────────────────────────────────

export type RulesSectionId =
  | "auto"
  | "eligibility"
  | "workflow"
  | "pay_days"
  | "attendance"
  | "overtime"
  | "advances"
  | "statutory"
  | "excess"
  | "rounding"
  | "employees"
  | "other";

export type RulesSectionDef = { id: RulesSectionId; label: string; purpose: string };

/** The page's sections, in the order the list on the left shows them. */
export const RULES_SECTIONS: readonly RulesSectionDef[] = [
  {
    id: "auto",
    label: "Automatic generation",
    purpose: "Work the draft payroll out again every day at a set time, with the run history.",
  },
  {
    id: "eligibility",
    label: "Who is paid",
    purpose: "Which staff employees are in the month's payroll, and who is not.",
  },
  { id: "workflow", label: "Workflow", purpose: "Generate, Confirm, Finalize and Paid: what each step locks." },
  {
    id: "pay_days",
    label: "Pay days & salary",
    purpose: "The days the salary is divided by, the per-day salary, holidays and paid leave.",
  },
  {
    id: "attendance",
    label: "Attendance deductions",
    purpose: "Late and Early Out marks, permissions, half days and leaving early.",
  },
  { id: "overtime", label: "Overtime & compensation", purpose: "The OT and compensation switches payroll follows." },
  { id: "advances", label: "Advances & loans", purpose: "Salary Advance and Term Loan, and how they are deducted." },
  { id: "statutory", label: "PF, ESI & TDS", purpose: "Who has PF, ESI or TDS deducted, and at what rate." },
  { id: "excess", label: "Excess / Detection", purpose: "Amounts HR adds to or takes off a month by hand." },
  { id: "rounding", label: "Rounding", purpose: "How the ESI and the net salary are rounded." },
  { id: "employees", label: "Each employee", purpose: "The shift, salary and statutory rules of each employee." },
  { id: "other", label: "Other rules", purpose: "Rules payroll uses that have no section of their own yet." },
];

const SECTION_IDS = new Set<string>(RULES_SECTIONS.map((s) => s.id));

/** The section an address asks for (`?rsec=`), else Automatic generation. */
export function resolveSection(raw: string | null | undefined): RulesSectionId {
  return raw && SECTION_IDS.has(raw) ? (raw as RulesSectionId) : "auto";
}

// The Settings page groups of GET /api/payroll/rules (backend/api/payroll_insights_rules.py GROUP_*), by the section that
// shows them; the page's own groups (`policies`) come with a key.
export const SETTINGS_GROUP_SECTION: Readonly<Record<string, RulesSectionId>> = {
  "Attendance & late detection": "attendance",
  "Half day & permissions": "attendance",
  "Statutory (PF / ESI)": "statutory",
  "Pay basis": "pay_days",
  "Overtime / Compensation switch": "overtime",
};

export const POLICY_SECTION: Readonly<Record<string, RulesSectionId>> = {
  eligibility: "eligibility",
  workflow: "workflow",
  pay_days: "pay_days",
  early_exit: "attendance",
  leave: "pay_days",
  advances: "advances",
  excess: "excess",
  rounding: "rounding",
};

/** One block of rules a section shows: a heading and its rules. */
export type RuleBlock = { key: string; title: string; items: PolicyItem[] };

const settingsBlock = (group: RuleGroup, i: number): RuleBlock => ({
  key: `settings-${i}`,
  title: group.group,
  items: group.items,
});
const policyBlock = (group: PolicyGroup): RuleBlock => ({ key: group.key, title: group.group, items: group.items });

/**
 * The rule blocks of one section, in the order the page draws them: the page's own groups first where they explain the
 * section (who is paid, the workflow, pay days), the Settings page groups after. A Settings group this page does not know
 * yet lands in "Other rules", so nothing the server sends is ever hidden.
 */
export function blocksFor(section: RulesSectionId, data: PayrollRulesResponse | undefined): RuleBlock[] {
  if (!data) return [];
  const settings = data.settings
    .map((g, i) => ({ g, i }))
    .filter(({ g }) => (SETTINGS_GROUP_SECTION[g.group] ?? "other") === section)
    .map(({ g, i }) => settingsBlock(g, i));
  const own = (data.policies ?? []).filter((g) => (POLICY_SECTION[g.key] ?? "other") === section).map(policyBlock);
  // Attendance: the Settings page's rules lead, leaving early follows them
  return section === "attendance" ? [...settings, ...own] : [...own, ...settings];
}

/** The sections the list shows: every one, except "Other rules" while there is nothing in it. */
export function visibleSections(data: PayrollRulesResponse | undefined): RulesSectionDef[] {
  const hasOther = blocksFor("other", data).length > 0;
  return RULES_SECTIONS.filter((s) => s.id !== "other" || hasOther);
}

// ── Where a rule is changed ───────────────────────────────────────────────────

export type RuleLink = { href: string; label: string };

/** The Settings block that changes a rule ("Change in Settings"), else the page that manages it ("Open Holidays"). */
export function ruleLink(item: RuleItem & Partial<Pick<PolicyItem, "pagePath" | "pageLabel">>): RuleLink | null {
  const settings = appPath(item.settingsPath);
  if (settings) return { href: settings, label: "Change in Settings" };
  const page = appPath(item.pagePath ?? null);
  if (page) return { href: page, label: item.pageLabel || "Open" };
  return null;
}

// ── The month's workflow ──────────────────────────────────────────────────────

export type WorkflowStep = { key: "generate" | "confirm" | "finalize" | "paid"; label: string; done: boolean };

/** Generate -> Confirm -> Finalize -> Paid, each marked done as far as the month has come. */
export function workflowSteps(status: PayrollMonthStatus | undefined): WorkflowStep[] {
  const state = status?.state ?? "open";
  const generated = (status?.firstGeneratedAt ?? null) !== null || state !== "open";
  const confirmed = state === "confirmed" || state === "finalized" || state === "paid";
  const finalized = state === "finalized" || state === "paid";
  return [
    { key: "generate", label: "Generate", done: generated },
    { key: "confirm", label: "Confirm", done: confirmed },
    { key: "finalize", label: "Finalize", done: finalized },
    { key: "paid", label: "Paid", done: state === "paid" },
  ];
}

const STATE_WORDS: Record<string, string> = {
  open: "Open: Generate works it out again",
  confirmed: "Confirmed: nothing in it changes until Undo confirm",
  finalized: "Finalized: locked",
  paid: "Paid: locked for good",
};

export const monthStateText = (status: PayrollMonthStatus | undefined): string =>
  STATE_WORDS[status?.state ?? "open"] ?? STATE_WORDS.open;

// ── Automatic generation: times ───────────────────────────────────────────────

export const IST = "Asia/Kolkata";
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type IstParts = { y: number; m: number; d: number; hh: string; mm: string };

function istParts(date: Date): IstParts | null {
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: IST,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { y: Number(get("year")), m: Number(get("month")), d: Number(get("day")), hh: get("hour"), mm: get("minute") };
}

/** "3 Dec 2026, 23:30" in India time (the schedule is India time, whatever the viewer's own clock says). */
export function istDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const p = istParts(new Date(iso));
  if (!p) return "—";
  return `${p.d} ${MONTHS_SHORT[p.m - 1]} ${p.y}, ${p.hh}:${p.mm}`;
}

const dayNumber = (p: IstParts) => Date.UTC(p.y, p.m - 1, p.d) / 86_400_000;

/** When the next run starts, in words: "Today at 23:30", "Tomorrow at 23:30", "Within a minute", or the date. */
export function nextRunText(
  config: Pick<AutoGenerationConfig, "enabled" | "nextRunAt">,
  now: Date = new Date(),
): string {
  if (!config.enabled || !config.nextRunAt) return "Switched off";
  const at = new Date(config.nextRunAt);
  if (Number.isNaN(at.getTime())) return "—";
  if (at.getTime() - now.getTime() <= 60_000) return "Within a minute";
  const p = istParts(at);
  const today = istParts(now);
  if (!p || !today) return istDateTime(config.nextRunAt);
  const days = dayNumber(p) - dayNumber(today);
  if (days === 0) return `Today at ${p.hh}:${p.mm}`;
  if (days === 1) return `Tomorrow at ${p.hh}:${p.mm}`;
  return istDateTime(config.nextRunAt);
}

/** A daily time as the server takes it: "HH:MM", 24-hour. */
export const isRunAt = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** "23:30" -> "11:30 PM" (said next to the 24-hour box). */
export function twelveHour(value: string): string {
  if (!isRunAt(value)) return "";
  const [h, m] = value.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

export type AutoForm = { enabled: boolean; runAt: string };

/** What a Save sends: only what changed (nothing when nothing did). */
export function changedFields(
  form: AutoForm,
  saved: Pick<AutoGenerationConfig, "enabled" | "runAt">,
): Partial<AutoForm> {
  const out: Partial<AutoForm> = {};
  if (form.enabled !== saved.enabled) out.enabled = form.enabled;
  if (form.runAt !== saved.runAt) out.runAt = form.runAt;
  return out;
}

// ── Automatic generation: runs ────────────────────────────────────────────────

export const RUN_STATUS: Record<AutoGenerationRunStatus, { label: string; tone: Tone; hint: string }> = {
  running: { label: "Running", tone: "info", hint: "Working the months out now." },
  success: { label: "Done", tone: "success", hint: "Every eligible employee was worked out." },
  partial: { label: "Done, some skipped", tone: "caution", hint: "Some employees were skipped: see why below." },
  skipped: {
    label: "Nothing done",
    tone: "neutral",
    hint: "Every month was frozen, or another payroll run was working.",
  },
  failed: {
    label: "Failed",
    tone: "danger",
    hint: "The run stopped with an error: the months were not all worked out.",
  },
};

export const runStatusMeta = (status: string) =>
  RUN_STATUS[status as AutoGenerationRunStatus] ?? { label: status, tone: "neutral" as Tone, hint: "" };

/** "Scheduled" or "Run now by Meena". */
export function runByText(run: Pick<AutoGenerationRun, "trigger" | "runBy">): string {
  if (run.trigger === "schedule") return "Scheduled";
  return run.runBy ? `Run now by ${run.runBy}` : "Run now";
}

/** "Sep 2026" from a month entry. */
export const shortMonth = (m: Pick<AutoGenerationRunMonth, "month" | "year">): string =>
  `${MONTHS_SHORT[m.month - 1] ?? m.month} ${m.year}`;

/** One month of a run in a few words: "140 worked out, 2 skipped" / "Left alone". */
export function runMonthText(m: AutoGenerationRunMonth): string {
  if (m.action !== "generated") return "Left alone";
  return m.skipped > 0 ? `${m.generated} worked out, ${m.skipped} skipped` : `${m.generated} worked out`;
}

/** "45 s", "2 min 5 s", "1 h 3 min". */
export function durationText(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || seconds < 0) return "";
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

/** The server's own words for a failed request ("error" / "message"), else the error's text. */
export function serverMessage(e: unknown): string {
  if (e instanceof ApiError && e.data && typeof e.data === "object") {
    const data = e.data as Record<string, unknown>;
    if (typeof data.error === "string" && data.error) return data.error;
    if (typeof data.message === "string" && data.message) return data.message;
  }
  return e instanceof Error && e.message ? e.message : "Something went wrong. Try again.";
}
