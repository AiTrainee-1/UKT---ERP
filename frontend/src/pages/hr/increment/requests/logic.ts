// Promotion & Increment requests: the rules behind the Staff / Production pages and the raise form, apart from the
// screens so they can be tested on their own. The server decides (and refuses with its own words); these are the same
// checks done early so the form can say what is missing before anything is sent.

import {
  EMPTY_PRODUCTION_SPLIT,
  checkProductionSplit,
  defaultProductionSplit,
  overallOf,
  productionSplitFrom,
  sameProductionSplit,
  toProductionSplitBody,
  type ProductionSplitValues,
} from "@/lib/production-split";
import { checkSplit, fromPaise, splitPayload, toPaise, type SplitKey, type SplitValues } from "@/lib/salary-split";
import type { Tone } from "@/lib/statusTones";
import { matchesWords } from "../../career/common";
import { parseYmd } from "../../career/dates";
import type { ListFilter, Revision, RevisionInput, RevisionKind, RevisionStatus, RevisionType } from "./api";

// ─── the two pages ─────────────────────────────────────────────────────────────────────────────────────────────────

export const KIND_META: Record<
  RevisionKind,
  {
    title: string;
    short: string;
    path: string;
    permission: string;
    unit: "month" | "shift";
    amountLabel: string;
    approverWord: string;
    approverRule: string;
  }
> = {
  staff: {
    title: "Staff increments",
    short: "Staff",
    path: "/hr/increment/staff",
    permission: "increment.staff",
    unit: "month",
    amountLabel: "Monthly salary",
    approverWord: "Department Head",
    approverRule: "The employee's own Department Head approves every staff salary change.",
  },
  production: {
    title: "Production increments",
    short: "Production",
    path: "/hr/increment/production",
    permission: "increment.production",
    unit: "shift",
    amountLabel: "Overall Shift Salary",
    approverWord: "Factory Manager",
    approverRule: "The Factory Manager approves every production rate change.",
  },
};

/** The page of a kind, with an employee picked for the raise form when given. */
export const kindPath = (kind: RevisionKind, employeeId?: number | null): string =>
  employeeId ? `${KIND_META[kind].path}?employee=${employeeId}` : KIND_META[kind].path;

/** The page an employee's salary is changed on: production workers on the Production page, everyone else on Staff. */
export const kindOfEmployment = (employmentType: string | null | undefined): RevisionKind =>
  employmentType === "production" ? "production" : "staff";

/** The employee picked in the address (?employee=12), or null. */
export function employeeFromSearch(search: string): number | null {
  const raw = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("employee");
  const id = raw ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

// ─── statuses ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const STATUS_TONE: Record<RevisionStatus, Tone> = {
  draft: "neutral",
  pending: "warning",
  approved: "info",
  rejected: "danger",
  applied: "success",
  cancelled: "neutral",
};

export const STATUS_WORD: Record<RevisionStatus, string> = {
  draft: "Draft",
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
  applied: "Applied",
  cancelled: "Cancelled",
};

export const OPEN_STATUSES: readonly RevisionStatus[] = ["draft", "pending", "approved"];

export const isOpen = (status: RevisionStatus) => OPEN_STATUSES.includes(status);

/** The History tab's status choices (the select). */
export const HISTORY_FILTERS: { value: ListFilter; label: string }[] = [
  { value: "all", label: "Every status" },
  { value: "pending", label: "Waiting for approval" },
  { value: "approved", label: "Approved, not in effect yet" },
  { value: "applied", label: "Applied" },
  { value: "rejected", label: "Rejected" },
  { value: "cancelled", label: "Cancelled" },
  { value: "draft", label: "Draft" },
];

export const TYPE_OPTIONS: { value: RevisionType; label: string; help: string }[] = [
  { value: "increment", label: "Increment", help: "Raises the amount." },
  {
    value: "promotion",
    label: "Promotion with a salary change",
    help: "A new designation or department and a new amount. A promotion without a salary change is done on the Promotion page.",
  },
  {
    value: "correction",
    label: "Salary correction",
    help: "Fixes a wrong figure (it may lower it) or changes only the split (production: the Per-Day Shift Salary / Others of the same Overall Shift Salary).",
  },
];

export const TYPE_WORD: Record<RevisionType, string> = {
  increment: "Increment",
  promotion: "Promotion",
  correction: "Salary correction",
};

export const TRAIL_WORD: Record<string, string> = {
  created: "Raised",
  edited: "Edited",
  submitted: "Sent for approval",
  link_sent: "Approval link sent",
  link_resent: "Approval link sent again",
  opened: "Link opened by the approver",
  approved: "Approved",
  rejected: "Rejected",
  applied: "Took effect",
  cancelled: "Cancelled",
};

export const trailWord = (action: string): string =>
  TRAIL_WORD[action] ?? action.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

// ─── money ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "₹12,500.00" (always paise, as payroll figures are read). */
export const rupees = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n)
    ? "—"
    : `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The unit after an amount: "/shift" for a production rate, nothing for a monthly salary. */
export const unitSuffix = (unit: "month" | "shift"): string => (unit === "shift" ? "/shift" : "");

/** "+₹1,200.00 (+10%)" or "−₹500.00 (−4.17%)". */
export function changeText(amount: number, percent: number | null): string {
  const sign = amount > 0 ? "+" : amount < 0 ? "−" : "";
  const pct =
    percent == null ? "" : ` (${sign}${Math.abs(percent).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%)`;
  return `${sign}${rupees(Math.abs(amount))}${pct}`;
}

/** The change from the current amount to a typed new one: amount and percent (of the current), or null. */
export function changeOf(
  current: number | null | undefined,
  newAmount: string,
): { amount: number; percent: number | null } | null {
  const next = toPaise(newAmount);
  if (next === null || current == null) return null;
  const now = Math.round(current * 100);
  const diff = next - now;
  const percent = now > 0 ? Math.round((diff / now) * 10000) / 100 : null;
  return { amount: diff / 100, percent };
}

/** The new amount for a percentage of the current one, to the paisa (half up), as text; null when it cannot be worked out. */
export function amountForPercent(current: number | null | undefined, percent: string): string | null {
  const text = percent.trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(text) || current == null || !(current > 0)) return null;
  const now = Math.round(current * 100);
  const next = Math.round((now * (100 + Number(text))) / 100);
  return next > 0 ? fromPaise(next) : null;
}

// ─── the raise form ────────────────────────────────────────────────────────────────────────────────────────────────

export type RaiseForm = {
  employeeId: number | null;
  type: RevisionType;
  /** Type the new amount, or a percentage of the current one. */
  by: "amount" | "percent";
  newAmount: string;
  percent: string;
  /** Staff only. Null = not set by hand: the server keeps the current proportions. */
  split: SplitValues | null;
  /** Production (owner 2026-12-05): the new Per-Day Shift Salary and Others; their total is the new Overall Shift Salary
   *  (`newAmount` / `by` / `percent` are not used for production). */
  production: ProductionSplitValues;
  effectiveDate: string;
  reason: string;
  newDepartmentId: string;
  newDesignationId: string;
};

export const EMPTY_FORM: RaiseForm = {
  employeeId: null,
  type: "increment",
  by: "amount",
  newAmount: "",
  percent: "",
  split: null,
  production: EMPTY_PRODUCTION_SPLIT,
  effectiveDate: "",
  reason: "",
  newDepartmentId: "",
  newDesignationId: "",
};

export type RaiseField = "employeeId" | "approver" | "newAmount" | "split" | "effectiveDate" | "reason" | "promotion";

export type RaiseContext = {
  kind: RevisionKind;
  currentAmount: number | null;
  /** The current split as form text (to tell a split-only correction from no change at all). Staff. */
  currentSplit: SplitValues | null;
  /** Production: the current Per-Day Shift Salary and Others as form text. */
  currentProduction?: ProductionSplitValues | null;
  currentDepartmentId: number | null;
  currentDesignationId: number | null;
  /** The first date the server accepts (the later of the earliest open period and the last approved change). */
  minDate: string | null;
  /** Why no request can be raised for this employee now (no approver, an open request ...), or null. */
  blocked: string | null;
};

export const REASON_MIN = 3;

/** The new amount the form stands for (typed, or worked out from the percentage; production: the new Per-Day Shift
 *  Salary + Others), as text. */
export const formAmount = (form: RaiseForm, current: number | null, kind: RevisionKind = "staff"): string =>
  kind === "production"
    ? overallOf(form.production)
    : form.by === "percent"
      ? (amountForPercent(current, form.percent) ?? "")
      : form.newAmount.trim();

/** The later of two "YYYY-MM-DD" dates (either may be missing). */
export const laterDate = (a: string | null | undefined, b: string | null | undefined): string | null =>
  !a ? (b ?? null) : !b ? a : a > b ? a : b;

const sameSplit = (a: SplitValues | null, b: SplitValues | null): boolean =>
  !!a && !!b && (Object.keys(a) as SplitKey[]).every((k) => toPaise(a[k]) === toPaise(b[k]));

/** What stops the form from being sent: one plain sentence per field. */
export function raiseProblems(form: RaiseForm, ctx: RaiseContext): Partial<Record<RaiseField, string>> {
  const out: Partial<Record<RaiseField, string>> = {};
  if (form.employeeId == null) {
    out.employeeId = "Choose the employee.";
    return out;
  }
  if (ctx.blocked) out.approver = ctx.blocked;
  const production = ctx.kind === "production";
  const amountText = formAmount(form, ctx.currentAmount, ctx.kind);
  const amount = toPaise(amountText);
  const current = ctx.currentAmount == null ? null : Math.round(ctx.currentAmount * 100);
  const word = production ? "Overall Shift Salary" : "salary";
  const productionCheck = production ? checkProductionSplit(form.production) : null;
  if (productionCheck && !productionCheck.ok) {
    out.split = productionCheck.message ?? "Enter the new Per-Day Shift Salary and Others.";
  } else if (production) {
    if (form.type === "increment" && current !== null && amount !== null && amount <= current) {
      out.newAmount = `An increment must raise the ${word}. For a lower figure, or only a new Per-Day Shift Salary / Others split, raise a salary correction.`;
    } else if (form.type === "promotion" && current !== null && amount === current) {
      out.newAmount = `The ${word} does not change: a promotion without a salary change is done on the Promotion page.`;
    } else if (
      form.type === "correction" &&
      current !== null &&
      amount === current &&
      sameProductionSplit(form.production, ctx.currentProduction ?? defaultProductionSplit(ctx.currentAmount))
    ) {
      out.newAmount = "Nothing changes: give a different Per-Day Shift Salary or Others.";
    }
  } else if (form.by === "percent" && !amountText) {
    out.newAmount = "Enter the percentage (up to two decimals).";
  } else if (amount === null || amount <= 0) {
    out.newAmount = `Enter the new ${word} (more than 0, up to two decimals).`;
  } else if (form.type === "increment" && current !== null && amount <= current) {
    out.newAmount = `An increment must raise the ${word}. For a lower figure raise a salary correction.`;
  } else if (form.type === "promotion" && current !== null && amount === current) {
    out.newAmount = `The ${word} does not change: a promotion without a salary change is done on the Promotion page.`;
  } else if (
    form.type === "correction" &&
    current !== null &&
    amount === current &&
    (form.split === null || sameSplit(form.split, ctx.currentSplit))
  ) {
    out.newAmount = `Nothing changes: give a different ${word}, or set a different split.`;
  }
  if (!production && form.split && amount !== null && amount > 0 && !out.newAmount) {
    const check = checkSplit(amountText, form.split);
    if (!check.ok) out.split = check.message ?? "The split is not valid.";
  }
  if (form.type === "promotion") {
    const dept = form.newDepartmentId ? Number(form.newDepartmentId) : ctx.currentDepartmentId;
    const desig = form.newDesignationId ? Number(form.newDesignationId) : ctx.currentDesignationId;
    if (dept === ctx.currentDepartmentId && desig === ctx.currentDesignationId) {
      out.promotion = "Choose the new designation or department.";
    }
  }
  if (!parseYmd(form.effectiveDate)) out.effectiveDate = "Pick the effective date.";
  else if (ctx.minDate && form.effectiveDate < ctx.minDate) {
    out.effectiveDate = "This date is earlier than the first date allowed (shown under the box).";
  }
  if (form.reason.trim().length < REASON_MIN) out.reason = `Write the reason (at least ${REASON_MIN} characters).`;
  return out;
}

/** The request body (POST, or a draft's PATCH without employeeId). */
export function raisePayload(
  form: RaiseForm,
  ctx: Pick<RaiseContext, "currentAmount"> & { kind?: RevisionKind },
  opts: { submit: boolean; withEmployee: boolean },
): RevisionInput {
  const production = ctx.kind === "production";
  const amount = formAmount(form, ctx.currentAmount, ctx.kind);
  const paise = toPaise(amount);
  const body: RevisionInput = {
    type: form.type,
    newAmount: paise === null ? amount : fromPaise(paise),
    effectiveDate: form.effectiveDate,
    reason: form.reason.trim(),
    submit: opts.submit,
  };
  if (opts.withEmployee && form.employeeId != null) body.employeeId = form.employeeId;
  // production: the new Overall Shift Salary always goes with its two parts
  if (production) body.newSplit = toProductionSplitBody(form.production);
  else if (form.split) body.newSplit = splitPayload(form.split);
  if (form.type === "promotion") {
    body.newDepartmentId = form.newDepartmentId ? Number(form.newDepartmentId) : null;
    body.newDesignationId = form.newDesignationId ? Number(form.newDesignationId) : null;
  }
  return body;
}

/** A draft back into the form, to edit it. */
export function formFromRevision(r: Revision): RaiseForm {
  const production = r.kind === "production";
  const staffSplit = !production && r.newSplit ? (r.newSplit as Record<SplitKey, number>) : null;
  const split = staffSplit
    ? (Object.fromEntries(
        (Object.keys(staffSplit) as SplitKey[]).map((k) => [k, fromPaise(Math.round(Number(staffSplit[k]) * 100))]),
      ) as SplitValues)
    : null;
  return {
    employeeId: r.employee.id,
    type: r.type,
    by: "amount",
    newAmount: fromPaise(Math.round(r.newAmount * 100)),
    percent: "",
    split,
    production: production
      ? (productionSplitFrom(r.newSplit) ?? defaultProductionSplit(r.newAmount) ?? EMPTY_PRODUCTION_SPLIT)
      : EMPTY_PRODUCTION_SPLIT,
    effectiveDate: r.effectiveDate,
    reason: r.reason,
    newDepartmentId: r.promotion?.newDepartmentId ? String(r.promotion.newDepartmentId) : "",
    newDesignationId: r.promotion?.newDesignationId ? String(r.promotion.newDesignationId) : "",
  };
}

// ─── the lists ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Search over the employee, the type, the reason and who asked. */
export const matchesRevision = (r: Revision, query: string): boolean =>
  matchesWords(
    query,
    r.employee.name,
    r.employee.code,
    r.employee.department,
    r.employee.designation,
    r.typeLabel,
    r.reason,
    r.requestedBy,
    r.approver?.name,
  );

/** Waiting ones first (they need someone), then approved, then drafts; newest first inside each. */
export function sortOpen(rows: Revision[]): Revision[] {
  const rank: Record<RevisionStatus, number> = {
    pending: 0,
    approved: 1,
    draft: 2,
    rejected: 3,
    applied: 4,
    cancelled: 5,
  };
  return [...rows].sort(
    (a, b) => rank[a.status] - rank[b.status] || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.id - a.id,
  );
}

/** One line about how the approval link went out: "Email sent to a***@x.com · WhatsApp queued". */
export function deliveryText(r: Revision): string | null {
  const link = r.link;
  if (!link) return null;
  const words: Record<string, string> = {
    sent: "sent",
    queued: "queued",
    blocked: "not sent",
    failed: "failed",
    skipped: "not sent",
  };
  const parts: string[] = [];
  const { email, whatsapp } = link.channels ?? {};
  if (email) parts.push(`Email ${words[email.status] ?? email.status}${email.to ? ` to ${email.to}` : ""}`);
  if (whatsapp)
    parts.push(`WhatsApp ${words[whatsapp.status] ?? whatsapp.status}${whatsapp.to ? ` to ${whatsapp.to}` : ""}`);
  return parts.length ? parts.join(" · ") : null;
}

/** Did the link reach the approver by at least one channel? */
export const linkDelivered = (r: Revision): boolean =>
  !!r.link &&
  [r.link.channels?.email?.status, r.link.channels?.whatsapp?.status].some((s) => s === "sent" || s === "queued");
