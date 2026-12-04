import type { TableColumn } from "@/components/payroll/kit/export-table";
import { dateShort, dateTime, inr, plural } from "@/components/payroll/kit/format";
import type {
  PermissionLevel,
  ProductionBankCheck,
  ProductionPaymentBatch,
  ProductionPayrollItem,
  ProductionPeriodPagesStatus,
} from "@/lib/api-client/custom-hooks";
import { daysAfterFinalizing, elapsedLabel } from "../../staff-payroll/month-workflow/logic";
import { WHOLE_COMPANY_ONLY } from "../period-workflow";

// This Period of a Production Payroll cycle page (owner 2026-12-03, Staff Payroll's This Month per pay period): the
// period's workflow Generate -> Confirm -> Finalize (the old Payroll Done) -> Paid as a card with ONE next action, who may
// hold a salary from a row, the payroll report's columns and the payment batches (one per Mark as Paid). Pure functions
// only: the components in this folder draw what these say.

type Status = ProductionPeriodPagesStatus;

// ── the workflow card ────────────────────────────────────────────────────────

export type WorkflowStepKey = "generated" | "confirmed" | "finalized" | "paid";
export type WorkflowStepState = "done" | "current" | "upcoming";

export type WorkflowStep = {
  key: WorkflowStepKey;
  title: string;
  state: WorkflowStepState;
  /** "13 Oct 2026, 10:42" once the step happened, else null. */
  when: string | null;
  /** Who did it, or (not done yet) what the step does. */
  detail: string;
};

/** Confirmed or finalized: the period may not be generated again, held or changed (an older server: finalized only). */
export const isFrozen = (s: Pick<Status, "frozen" | "locked"> | undefined): boolean => !!(s?.frozen ?? s?.locked);

/** The four steps of the period, each done / current (the first not done) / upcoming, with when and by whom. */
export function workflowSteps(s: Status | undefined, now: Date = new Date()): WorkflowStep[] {
  const finalized = !!s?.finalizedAt;
  const generated = !!s?.firstGeneratedAt || finalized;
  const regenerated = !!s?.firstGeneratedAt && !!s?.lastComputedAt && s.lastComputedAt !== s.firstGeneratedAt;
  const confirmed = !!s && (!!s.confirmed || !!s.confirmedAt || finalized);
  const paid = !!s?.paidAt;
  const backfill = !!s?.snapshot?.backfill;
  const batches = s?.batches?.length ?? 0;

  const steps: Omit<WorkflowStep, "state">[] = [
    {
      key: "generated",
      title: "Generated",
      when: s?.firstGeneratedAt ? dateTime(s.firstGeneratedAt) : null,
      detail: generated
        ? regenerated
          ? `Last computed ${dateTime(s!.lastComputedAt)}`
          : "Computed once"
        : "Not generated yet: press Generate Payroll",
    },
    {
      key: "confirmed",
      title: "Confirmed",
      when: s?.confirmedAt ? dateTime(s.confirmedAt) : null,
      detail: s?.confirmedAt
        ? s.confirmSnapshot?.fromUnlock
          ? `Back from Unlock by ${s.confirmedBy || "HR"}${s.confirmSnapshot.reason ? `: ${s.confirmSnapshot.reason}` : ""}`
          : `By ${s.confirmedBy || "HR"} · every record Cleared`
        : confirmed
          ? backfill
            ? "Cleared before the period workflow existed"
            : "Finalized before the Confirm step existed"
          : "HR checks the period: every record is marked Cleared",
    },
    {
      key: "finalized",
      title: "Finalized",
      when: finalized ? dateTime(s!.finalizedAt) : null,
      detail: finalized
        ? backfill
          ? "Every payroll was Cleared before the period workflow existed"
          : `Payroll Done by ${s!.finalizedBy || "HR"} · locked for good`
        : "Payroll Done: locks the period's payroll for good",
    },
    {
      key: "paid",
      title: "Paid",
      when: s?.paidOn ? dateShort(s.paidOn) : s?.paidAt ? dateTime(s.paidAt) : null,
      detail: paid
        ? backfill
          ? "Counted as paid: Cleared before the period workflow"
          : `Recorded by ${s!.paidBy || "HR"}${s!.daysToPay !== null ? ` · ${daysAfterFinalizing(s!.daysToPay)}` : ""}${
              batches > 0 ? ` · ${plural(batches, "payment batch", "payment batches")}` : ""
            }`
        : finalized
          ? `Waiting for payment: ${elapsedLabel(s!.finalizedAt, now)} so far`
          : "Mark as Paid records the day and makes the payment batch",
    },
  ];
  const done = [generated, confirmed, finalized, paid];
  const current = done.indexOf(false);
  return steps.map((step, i) => ({ ...step, state: done[i] ? "done" : i === current ? "current" : "upcoming" }));
}

export type WorkflowAction = "confirm" | "finalize" | "markPaid";

export type WorkflowNext = {
  /** The next step's button (null: nothing to press - nothing in This Period yet, or paid). */
  action: WorkflowAction | null;
  /** This login may press it now. */
  allowed: boolean;
  /** Why it may not ("" when it may, or there is no action). */
  blocked: string;
  /** The way back this login may take now: Undo confirm (confirmed) or Unlock (finalized, nothing paid). */
  undo: "unconfirm" | "unlock" | null;
};

export const WORKFLOW_ACTION_LABEL: Record<WorkflowAction, string> = {
  confirm: "Confirm",
  finalize: "Finalize",
  markPaid: "Mark as Paid",
};

const NO_RIGHT: Record<WorkflowAction, string> = {
  confirm:
    "Your role cannot confirm production payroll (Production Payroll -> Confirm needs Edit, and the login the Mark a salary as cleared approval).",
  finalize: "Your role cannot finalize production payroll (Production Payroll -> Payroll Done needs Edit).",
  markPaid: "Your role cannot mark production payroll as paid (Production Payroll -> Mark as Paid needs Edit).",
};

/** Each step's own permission key (Account Management -> Roles & Permissions): Edit presses it, View only sees it. */
export const WORKFLOW_KEY: Record<WorkflowAction | "unconfirm" | "unlock", string> = {
  confirm: "production_payroll.confirm",
  unconfirm: "production_payroll.confirm",
  finalize: "production_payroll.finalize",
  unlock: "production_payroll.finalize",
  markPaid: "production_payroll.mark_paid",
};

/**
 * The ONE next action of the period for this login, why it is closed, and the way back it may take. `mayEdit` says
 * whether the role may press a step on this screen (its key is Edit); the server's `can` says the rest.
 */
export function workflowNext(
  s: Status | undefined,
  mayEdit: (step: WorkflowAction | "unconfirm" | "unlock") => boolean = () => true,
): WorkflowNext {
  const none: WorkflowNext = { action: null, allowed: false, blocked: "", undo: null };
  if (!s || s.state === "paid") return none;
  let action: WorkflowAction;
  let allowed: boolean;
  let undo: WorkflowNext["undo"] = null;
  let problems: string[] = [];
  if (s.state === "finalized") {
    action = "markPaid";
    allowed = !!s.can.markPaid;
    undo = s.can.unlock && mayEdit("unlock") ? "unlock" : null;
  } else if (s.state === "confirmed") {
    action = "finalize";
    allowed = !!s.can.finalize;
    undo = s.can.unconfirm && mayEdit("unconfirm") ? "unconfirm" : null;
    problems = s.finalizeBlockers ?? [];
  } else {
    // open: nothing to confirm until This Period has records
    if (s.counts.inPayroll === 0) return none;
    action = "confirm";
    allowed = !!s.can.confirm;
    problems = s.confirmBlockers ?? [];
  }
  const viewOnly = allowed && !mayEdit(action);
  const blocked =
    allowed && !viewOnly
      ? ""
      : !s.wholeCompany
        ? WHOLE_COMPANY_ONLY
        : viewOnly
          ? NO_RIGHT[action]
          : problems.length > 0
            ? problems.join(" ")
            : NO_RIGHT[action];
  return { action, allowed: allowed && !viewOnly, blocked, undo };
}

/** Why Generate Payroll is off for the period ("" = it is not). */
export function generateBlocked(s: Status | undefined, label: string): string {
  if (!s || !isFrozen(s)) return "";
  if (s.locked) return `${label} is finalized (Payroll Done): its payroll is locked for good`;
  return `${label} is confirmed: press Undo confirm before generating it again`;
}

/** What Confirm does, in the words of its dialog. */
export function confirmPoints(s: Status): string[] {
  const c = s.counts;
  return [
    `All ${plural(c.inPayroll, "record")} on This Period are marked Cleared${
      c.notCleared > 0 ? ` (${c.notCleared} ${c.notCleared === 1 ? "is" : "are"} not Cleared yet)` : ""
    }.`,
    "The period is frozen: Generate Payroll, Hold, Unhold, Add to Payroll, adjustments and Excess / Detection are refused until someone presses Undo confirm and gives a reason.",
    "Next, Finalize (Payroll Done) locks the period for good; then Mark as Paid once the wages are paid.",
  ];
}

/** What the Finalize popup points out before HR says Yes (it never blocks: the server's blockers do). */
export function finalizeWarnings(s: Status): string[] {
  const c = s.counts;
  const out: string[] = [];
  if (c.notCleared > 0)
    out.push(`${plural(c.notCleared, "worker")} in the payroll ${c.notCleared === 1 ? "is" : "are"} not Cleared yet.`);
  if (c.onHold > 0)
    out.push(
      `${plural(c.onHold, "salary", "salaries")} ${c.onHold === 1 ? "is" : "are"} on hold: not in the statement or the payment batch; after finalizing they can be paid through Missed Payroll.`,
    );
  if (c.parked > 0)
    out.push(
      `${plural(c.parked, "new joiner")} ${c.parked === 1 ? "is" : "are"} not added to the payroll: after finalizing they can only be paid through Missed Payroll.`,
    );
  return out;
}

/** "12 workers in the payroll, total NET ₹1,20,000, 2 on hold, 1 new joiner not added." */
export function finalizeSummary(s: Status): string {
  const c = s.counts;
  const parts = [`${plural(c.inPayroll, "worker")} in the payroll, total NET ${inr(c.mainNet)}`];
  if (c.onHold > 0) parts.push(`${c.onHold} on hold`);
  if (c.parked > 0) parts.push(`${plural(c.parked, "new joiner")} not added`);
  return `${parts.join(", ")}. After this nothing in the period can be generated, recomputed, adjusted, cleared or held again; anyone left out can then be moved to Missed Payroll and paid there.`;
}

// ── Hold from a row ──────────────────────────────────────────────────────────

/** May this login hold a salary from This Period's rows? Never in a frozen period, never without the right or edit. */
export function mayHoldFromRows(s: Status | undefined, holdLevel: PermissionLevel): boolean {
  return !!s && !isFrozen(s) && !!s.can.hold && holdLevel === "edit";
}

// ── the payroll report (Export -> Payroll report) ────────────────────────────

/** The shown records as a sheet: who, the shifts, the money, Cleared and the payment status. */
export const PAYROLL_REPORT_COLUMNS: TableColumn<ProductionPayrollItem>[] = [
  { key: "code", label: "Code", width: 12, value: (r) => r.employeeCode ?? "" },
  { key: "name", label: "Name", width: 26, value: (r) => r.employeeName ?? "" },
  { key: "department", label: "Department", width: 20, value: (r) => r.departmentName ?? "" },
  { key: "shifts", label: "Shifts", width: 10, type: "number", value: (r) => r.presentDays },
  { key: "gross", label: "Gross", width: 14, type: "money", value: (r) => r.grossSalary },
  { key: "bonus", label: "Excess", width: 12, type: "money", value: (r) => r.bonus },
  { key: "deductions", label: "Deductions", width: 14, type: "money", value: (r) => r.deductions },
  { key: "net", label: "Net", width: 14, type: "money", value: (r) => r.finalSalary },
  { key: "cleared", label: "Cleared", width: 10, value: (r) => (r.status === "paid" ? "Yes" : "No") },
  {
    key: "payment",
    label: "Payment status",
    width: 15,
    value: (r) => (r.paymentStatus === "paid" ? "Paid" : "Not paid"),
  },
];

// ── payment batches (one per Mark as Paid) ───────────────────────────────────

/** "PPB-W-2026-11-001 · 3 Dec 2026, 10:42 · 12 workers · ₹1,20,000" (the batch picker's option). */
export const batchLabel = (b: ProductionPaymentBatch): string =>
  `${b.code} · ${dateTime(b.createdAt)} · ${plural(b.employeeCount, "worker")} · ${inr(b.totalNet)}`;

/** The batch the address names, else the newest (the server lists them newest first); null when there is none. */
export function pickBatch(batches: readonly ProductionPaymentBatch[] | undefined, raw: string | undefined) {
  if (!batches || batches.length === 0) return null;
  return batches.find((b) => String(b.id) === raw) ?? batches[0];
}

/** Who a bank file leaves out, grouped by reason: "No bank account number (2)". */
export function leftOutByReason(check: Pick<ProductionBankCheck, "leftOut">): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of check.leftOut) counts.set(row.reason, (counts.get(row.reason) ?? 0) + 1);
  return [...counts.entries()].map(([reason, count]) => ({ reason, count }));
}

/** The toast after Mark as Paid: how many were paid on which day, and the payment batch it made. */
export function markPaidToast(
  result: Pick<Status, "workersPaid" | "batch">,
  label: string,
  paidOn: string,
): { title: string; description: string } {
  const batch = result.batch ?? null;
  return {
    title: `${label} marked as Paid${batch ? ` · batch ${batch.code}` : ""}`,
    description: `${plural(result.workersPaid ?? 0, "worker")} marked Paid on ${dateShort(paidOn)}.${
      batch ? ` Its bank file and statements are in payment batch ${batch.code} on This Period.` : ""
    }`,
  };
}
