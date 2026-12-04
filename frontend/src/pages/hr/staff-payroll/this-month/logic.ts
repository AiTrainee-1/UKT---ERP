import type { PayrollMonthStatus, PayrollRunItem, PermissionLevel } from "@/lib/api-client/custom-hooks";
import type { TableColumn } from "@/components/payroll/kit/export-table";
import { dateTime, plural } from "@/components/payroll/kit/format";
import { daysAfterFinalizing, elapsedLabel, WHOLE_COMPANY_ONLY } from "../month-workflow/logic";

// The This Month page of Staff Payroll (owner 2026-12-03): the month's workflow Generate -> Confirm -> Finalize -> Paid as
// a stepper with ONE next action, who may hold a salary from a row, and the payroll report's columns. Pure functions
// only: the components in this folder draw what these say.

// ── the workflow stepper ─────────────────────────────────────────────────────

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

/** Confirm was pressed (an older server sends no `confirmed`: a finalized month was confirmed in effect). */
const isConfirmed = (s: PayrollMonthStatus) => !!s.confirmed || !!s.confirmedAt;

/** Confirmed or finalized: the month may not be generated again, held or changed (an older server: finalized only). */
export const isFrozen = (s: PayrollMonthStatus | undefined): boolean => !!(s?.frozen ?? s?.locked);

/** The four steps of the month, each done / current (the first not done) / upcoming, with when and by whom. */
export function workflowSteps(status: PayrollMonthStatus | undefined, now: Date = new Date()): WorkflowStep[] {
  const s = status;
  const generated = !!s?.firstGeneratedAt;
  const regenerated = generated && !!s?.lastComputedAt && s.lastComputedAt !== s.firstGeneratedAt;
  const confirmed = !!s && (isConfirmed(s) || !!s.finalizedAt);
  const finalized = !!s?.finalizedAt;
  const paid = !!s?.paidAt;

  const steps: Omit<WorkflowStep, "state">[] = [
    {
      key: "generated",
      title: "Generated",
      when: generated ? dateTime(s!.firstGeneratedAt) : null,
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
        ? `By ${s.confirmedBy || "HR"} · every record Cleared`
        : confirmed
          ? "Finalized before the Confirm step existed"
          : "HR checks the month: every record is marked Cleared",
    },
    {
      key: "finalized",
      title: "Finalized",
      when: finalized ? dateTime(s!.finalizedAt) : null,
      detail: finalized ? `By ${s!.finalizedBy || "HR"} · locked for good` : "Locks the month's payroll for good",
    },
    {
      key: "paid",
      title: "Paid",
      when: paid ? dateTime(s!.paidAt) : null,
      detail: paid
        ? `By ${s!.paidBy || "HR"} · ${daysAfterFinalizing(s!.daysToPay)}`
        : finalized
          ? `Waiting for payment: ${elapsedLabel(s!.finalizedAt, now)} so far`
          : "Everyone on This Month is marked Paid and told on their phone",
    },
  ];
  const done = [generated, confirmed, finalized, paid];
  const current = done.indexOf(false);
  return steps.map((step, i) => ({
    ...step,
    state: done[i] ? "done" : i === current ? "current" : "upcoming",
  }));
}

export type WorkflowAction = "confirm" | "finalize" | "markPaid";

export type WorkflowNext = {
  /** The next step's button (null: nothing to press - not generated, or paid). */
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
  confirm: "Your role cannot confirm payroll (it needs payroll edit rights and the Mark as Cleared approval).",
  finalize: "Your role cannot finalize payroll (it needs payroll edit rights and the Finalize approval).",
  markPaid: "Your role cannot mark payroll as paid (it needs payroll edit rights and the Mark as Paid approval).",
};

/** The ONE next action of the month for this login, and the way back it may take. */
export function workflowNext(status: PayrollMonthStatus | undefined): WorkflowNext {
  const none: WorkflowNext = { action: null, allowed: false, blocked: "", undo: null };
  if (!status) return none;
  const can = status.can;
  let action: WorkflowAction | null = null;
  let allowed = false;
  let undo: WorkflowNext["undo"] = null;
  if (status.state === "paid") return none;
  if (status.state === "finalized") {
    action = "markPaid";
    allowed = !!can.markPaid;
    undo = can.unlock ? "unlock" : null;
  } else if (status.state === "confirmed") {
    action = "finalize";
    allowed = !!can.finalize;
    undo = can.unconfirm ? "unconfirm" : null;
  } else {
    // open: nothing to confirm until This Month has records
    if (status.counts.inPayroll === 0) return none;
    action = "confirm";
    allowed = !!can.confirm;
  }
  const blocked = allowed ? "" : !status.wholeCompany ? WHOLE_COMPANY_ONLY : NO_RIGHT[action];
  return { action, allowed, blocked, undo };
}

/** Why Generate Payroll is off for the month ("" = it is not). */
export function generateBlocked(status: PayrollMonthStatus | undefined): string {
  if (!status || !isFrozen(status)) return "";
  if (status.locked) return `${status.label} is finalized: its payroll is locked for good`;
  return `${status.label} is confirmed: press Undo confirm before generating it again`;
}

/** What Confirm does, in the words of its dialog. */
export function confirmPoints(status: PayrollMonthStatus): string[] {
  const c = status.counts;
  return [
    `All ${plural(c.inPayroll, "record")} on This Month are marked Cleared${
      c.notCleared > 0 ? ` (${c.notCleared} ${c.notCleared === 1 ? "is" : "are"} not Cleared yet)` : ""
    }.`,
    "The month is frozen: Generate Payroll, Hold, Add to Payroll and Excess / Detection are refused until someone presses Undo confirm and gives a reason.",
    "Next, Finalize locks the month for good; then Mark as Paid once the salaries are paid.",
  ];
}

// ── Hold from a row ──────────────────────────────────────────────────────────

/** May this login hold a salary from This Month's rows? Never in a frozen month, never without the right or edit. */
export function mayHoldFromRows(status: PayrollMonthStatus | undefined, recordsLevel: PermissionLevel): boolean {
  return !!status && !isFrozen(status) && !!status.can.hold && recordsLevel === "edit";
}

// ── the payroll report (Export -> Payroll report) ────────────────────────────

/** The shown records as a sheet: who, the days, the money, Cleared and the payment status. */
export const PAYROLL_REPORT_COLUMNS: TableColumn<PayrollRunItem>[] = [
  { key: "code", label: "Code", width: 12, value: (r) => r.employeeCode ?? "" },
  { key: "name", label: "Name", width: 26, value: (r) => r.employeeName ?? "" },
  { key: "department", label: "Department", width: 20, value: (r) => r.departmentName ?? "" },
  { key: "workingDays", label: "Working days", width: 13, type: "number", value: (r) => r.totalWorkingDays },
  { key: "presentDays", label: "Present days", width: 13, type: "number", value: (r) => r.presentDays },
  { key: "gross", label: "Gross", width: 14, type: "money", value: (r) => r.grossSalary },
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
