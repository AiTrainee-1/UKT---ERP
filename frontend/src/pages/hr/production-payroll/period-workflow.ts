/**
 * The Production Payroll period workflow as the cycle pages show it (owner 2026-11-16, backend
 * production_period_workflow.py): the status of a pay period (Not generated / Generated / Payroll Done / Paid; the
 * Confirm step is gone since 2026-12-04), the owner's questions, the paid day, the New Joiners rows (workers who joined
 * during the period or moved here from another cycle) and the Moved out rows, in plain words. The workflow card itself
 * (Generate -> Finalize -> Mark as Paid) is This Period's: this-period/logic.ts. Pure functions only: the components
 * draw what these say, and logic tests cover them.
 */

import { dateShort, inr, plural } from "@/components/payroll/kit/format";
import type { Tone } from "@/lib/statusTones";
import type { CycleMove, DraftPayslip, MovedOutRow, NewJoinerRow, PeriodState } from "@/lib/api-client/custom-hooks";

// ── the period's state ─────────────────────────────────────────────────────────

export const PERIOD_STATE_META: Record<PeriodState, { label: string; tone: Tone; hint: string }> = {
  not_generated: {
    label: "Not generated",
    tone: "neutral",
    hint: "No payroll has been generated for this period yet.",
  },
  generated: {
    label: "Generated",
    tone: "info",
    hint: "Generated and still open: it can be generated again, held and adjusted until Finalize (Payroll Done).",
  },
  // no period is in this state since 2026-12-04 (the Confirm step is gone); kept so an old answer still reads
  confirmed: {
    label: "Generated",
    tone: "info",
    hint: "Generated and still open: it can be generated again, held and adjusted until Finalize (Payroll Done).",
  },
  finalized: {
    label: "Payroll Done",
    tone: "warning",
    hint: "Finalized and locked for good: waiting for the wages to be marked as paid.",
  },
  paid: { label: "Paid", tone: "success", hint: "Finalized and marked as paid." },
};

/** The state of a period as the pages show it ("confirmed", gone since 2026-12-04, reads as Generated). */
export const periodStateOf = (state: string | null | undefined): PeriodState =>
  state === "confirmed"
    ? "generated"
    : state === "generated" || state === "finalized" || state === "paid"
      ? state
      : "not_generated";

/** The owner's question for Finalize (Payroll Done), for a pay period. */
export const FINALIZE_QUESTION =
  "Are you sure you want to finalize this pay period's payroll? Once finalized, payroll generation and recomputation will be locked for this period.";

export const MARK_PAID_QUESTION =
  "Confirm that the wages have been paid. The workers counted below will be marked Paid with the date you enter, and one numbered payment batch is made for them. No message is sent to the workers.";

export const WHOLE_COMPANY_ONLY =
  "Only a whole-company login can do this: a pay period is one schedule for every unit. A unit login sees the status but cannot change it.";

/** Today in the browser's calendar as YYYY-MM-DD (the default "paid on" day). */
export function todayIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Why a "paid on" day cannot be used (null = it can): not empty, not in the future, not before the period's last day. */
export function paidOnProblem(value: string, periodEnd: string, today: string = todayIso()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Enter the date the wages were paid.";
  if (value > today) return "The paid date cannot be in the future.";
  if (value < periodEnd) return `The paid date cannot be before the period's last day (${dateShort(periodEnd)}).`;
  return null;
}

// ── New Joiners ────────────────────────────────────────────────────────────────

/** "Weekly → BiWeekly" (Unassigned in between named when the worker came that way). */
export function moveRoute(move: Pick<CycleMove, "fromCycle" | "fromLabel" | "cameFromLabel" | "toLabel">): string {
  const from = move.fromCycle
    ? move.fromLabel
    : move.cameFromLabel !== "Unassigned"
      ? move.cameFromLabel
      : "Unassigned";
  return `${from} → ${move.toLabel}`;
}

/** Why a worker is in New Joiners: "Joined on 21 Jan 2026" or "Moved from Weekly → BiWeekly on 10 Nov 2026". */
export function newJoinerReason(row: Pick<NewJoinerRow, "parkedReason" | "joinedOn" | "move">): string {
  if (row.move && (row.parkedReason === "transfer" || !row.joinedOn)) {
    return `Moved from ${moveRoute(row.move)} on ${dateShort(row.move.changedOn)}`;
  }
  if (row.joinedOn) return `Joined on ${dateShort(row.joinedOn)}`;
  return row.parkedReason === "transfer" ? "Moved here from another pay cycle" : "Joined during this period";
}

/** "7 of 14 days paid here · 7 already paid on Weekly · 3 catch-up days" (only the parts that apply). */
export function newJoinerDays(days: NewJoinerRow["days"]): string {
  const paidHere = days.eligibleDays - days.catchUpDays;
  const parts = [`${plural(days.eligibleDays, "eligible day")}`];
  if (paidHere !== days.periodDays) parts[0] = `${plural(paidHere, "day")} of ${days.periodDays} in the period`;
  if (days.excludedDays > 0) {
    const where = [...new Set(days.alreadyPaid.map((p) => p.label).filter(Boolean))].join(", ") || "another payroll";
    parts.push(`${plural(days.excludedDays, "day")} already paid on ${where}, left out`);
  }
  if (days.catchUpDays > 0) parts.push(`+ ${plural(days.catchUpDays, "catch-up day")} no cycle had paid`);
  return parts.join(" · ");
}

// ── Moved out ──────────────────────────────────────────────────────────────────

/** "Moved to BiWeekly on 10 Nov 2026 by Priya" / "Taken off the cycle on ..." */
export function movedOutHeadline(row: Pick<MovedOutRow, "toCycle" | "toLabel" | "changedOn" | "changedBy">): string {
  const where = row.toCycle ? `Moved to ${row.toLabel}` : "Taken off the pay cycle (Unassigned)";
  return `${where} on ${dateShort(row.changedOn)}${row.changedBy ? ` by ${row.changedBy}` : ""}`;
}

/** "Paid here up to 8 Nov 2026: 6 pay periods, ₹12,345 net" (or "Nothing was paid on this cycle"). */
export function movedOutPaid(row: Pick<MovedOutRow, "lastPaidThrough" | "paidPeriods" | "paidNet">): string {
  if (!row.paidPeriods) return "Nothing was paid on this cycle before the move";
  const upTo = row.lastPaidThrough ? ` up to ${dateShort(row.lastPaidThrough)}` : "";
  return `Paid here${upTo}: ${plural(row.paidPeriods, "pay period")}, ${inr(row.paidNet)} net`;
}

// ── draft payslips of other periods (owner 2026-11-16: a Generated payslip is a draft) ──

export type DraftGroup = {
  key: string;
  periodStart: string;
  periodLabel: string;
  /** "BiWeekly" (the cycle the draft was generated on). */
  label: string;
  workers: number;
  cleared: number;
};

/**
 * The draft payslips a run would replace, grouped by their period (and cycle), oldest first, with how many workers have
 * one there and how many of those are marked Cleared.
 */
export function draftGroups(people: readonly { drafts?: DraftPayslip[] | null }[]): DraftGroup[] {
  const groups = new Map<string, DraftGroup>();
  for (const person of people) {
    for (const d of person.drafts ?? []) {
      const key = `${d.periodStart}|${d.periodEnd}|${d.cycle ?? ""}`;
      const g = groups.get(key) ?? {
        key,
        periodStart: d.periodStart,
        periodLabel: d.periodLabel,
        label: d.label,
        workers: 0,
        cleared: 0,
      };
      g.workers += 1;
      if (d.cleared) g.cleared += 1;
      groups.set(key, g);
    }
  }
  return [...groups.values()].sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.key.localeCompare(b.key));
}
