import type { PayrollMonthStatus } from "@/lib/api-client/custom-hooks";
import { plural } from "@/components/payroll/kit/format";
import { statementQuery } from "../logic";

// The Staff Payroll month workflow's words and timers (owner 2026-11-10, reworked 2026-12-03): the owner's Finalize and
// Mark as Paid questions, what Finalize points out, and the payment-pending timer (Production Payroll uses it too). The
// This Month page's stepper (../this-month) draws them. Pure functions only.

/** The owner's own words for the Finalize (the old Payroll Done) confirmation. */
export const FINALIZE_QUESTION =
  "Are you sure you want to finalize this month's payroll? Once confirmed, payroll generation and recomputation will be permanently locked for this month.";

export const MARK_PAID_QUESTION =
  "Confirm that this month's salaries have been paid. Every employee in the payroll will be marked Paid with today's date and told on their phone that their salary has been paid (the message never shows the amount).";

// ── the live timer ────────────────────────────────────────────────────────────

export type Elapsed = { days: number; hours: number; minutes: number };

/** Whole days, hours and minutes from `fromIso` to `now` (never negative). */
export function elapsedSince(fromIso: string | null | undefined, now: Date = new Date()): Elapsed | null {
  if (!fromIso) return null;
  const from = new Date(fromIso).getTime();
  if (Number.isNaN(from)) return null;
  const total = Math.max(0, Math.floor((now.getTime() - from) / 60000));
  return { days: Math.floor(total / 1440), hours: Math.floor((total % 1440) / 60), minutes: total % 60 };
}

/** "2 days 4 h 12 min", "4 h 12 min", "12 min", "under a minute". */
export function elapsedLabel(fromIso: string | null | undefined, now: Date = new Date()): string {
  const e = elapsedSince(fromIso, now);
  if (!e) return "—";
  const parts: string[] = [];
  if (e.days > 0) parts.push(plural(e.days, "day"));
  if (e.days > 0 || e.hours > 0) parts.push(`${e.hours} h`);
  parts.push(`${e.minutes} min`);
  if (e.days === 0 && e.hours === 0 && e.minutes === 0) return "under a minute";
  return parts.join(" ");
}

/** "2d 4h 12m": the timer on the button itself. */
export function elapsedShort(fromIso: string | null | undefined, now: Date = new Date()): string {
  const e = elapsedSince(fromIso, now);
  if (!e) return "";
  return e.days > 0 ? `${e.days}d ${e.hours}h ${e.minutes}m` : `${e.hours}h ${e.minutes}m`;
}

/** "the same day as finalizing" / "1 day after finalizing" / "3 days after finalizing". */
export function daysAfterFinalizing(days: number | null | undefined): string {
  if (days === null || days === undefined) return "";
  if (days <= 0) return "the same day as finalizing";
  return `${plural(days, "day")} after finalizing`;
}

export const WHOLE_COMPANY_ONLY =
  "Only a whole-company login with payroll edit rights can do this. A unit login sees the status but cannot change it.";

/** What the Finalize popup points out before HR says Yes (it never blocks). */
export function finalizeWarnings(status: PayrollMonthStatus): string[] {
  const c = status.counts;
  const out: string[] = [];
  if (!status.monthEnded) out.push(`${status.label} has not ended yet: days still to come are counted as absent.`);
  if (c.notCleared > 0)
    out.push(
      `${plural(c.notCleared, "employee")} in the payroll ${c.notCleared === 1 ? "is" : "are"} not Cleared yet.`,
    );
  if (c.onHold > 0)
    out.push(
      `${plural(c.onHold, "salary", "salaries")} ${c.onHold === 1 ? "is" : "are"} on hold: not in the statement or the bank file; after finalizing they can be paid through Missed Payroll.`,
    );
  if (c.newJoiners > 0)
    out.push(
      `${plural(c.newJoiners, "new joiner")} ${c.newJoiners === 1 ? "is" : "are"} not added to the payroll: after finalizing they can only be paid through Missed Payroll.`,
    );
  return out;
}

/** The skipped employees' own statement: the Report Center's Salary Statement with `section=skipped` (same files). */
export const skippedStatementQuery = (p: { month: number; year: number }): URLSearchParams => {
  const query = statementQuery(p);
  query.set("section", "skipped");
  return query;
};
