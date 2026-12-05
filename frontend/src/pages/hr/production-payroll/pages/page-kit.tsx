import { inr, num } from "@/components/payroll/kit/format";
import { MissedPill, PageNote } from "@/components/payroll/kit/people-kit";
import { partsText, profileSplit } from "@/components/payroll/kit/rate-split";
import { Figure } from "@/pages/hr/settlement/table-kit";
import type { ProductionPageRow } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";

// The Production-only cells of the Hold / New Joiners / Skipped / Not Included pages; the rest of their look is the
// shared people kit (components/payroll/kit/people-kit.tsx), the same as Staff Payroll's pages, in amber.

/** A quiet line under the page's header: why Move to Missed Payroll is not open yet. */
export function MoveNote({ label, testId }: { label: string; testId: string }) {
  return (
    <PageNote testId={testId}>
      Move to Missed Payroll opens once {label} is finalized. Their salary of the period is then worked out and paid on
      its own on the Missed Payroll page.
    </PageNote>
  );
}

/** "6.5 shifts · 7 days" of a period's payroll. */
export function shiftsLine(p: NonNullable<ProductionPageRow["payroll"]>): string | null {
  const parts: string[] = [];
  if (p.shifts !== null)
    parts.push(`${num(p.shifts, p.shifts % 1 === 0 ? 0 : 2)} ${p.shifts === 1 ? "shift" : "shifts"}`);
  if (p.days) parts.push(`${p.days} ${p.days === 1 ? "day" : "days"}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The period's payroll of the worker (net, with the shifts and days under it), and their Missed Payroll entry. */
export function PayCell({
  row,
  empty = "Not worked out",
  emptySub,
  card,
  viaMissed,
  testId,
}: {
  row: ProductionPageRow;
  empty?: string;
  emptySub?: string;
  /** On a phone card: left-aligned. */
  card?: boolean;
  /** The payroll row was paid through the Missed Payroll page: only its Missed Payroll net and status are shown. */
  viaMissed?: boolean;
  testId: string;
}) {
  const p = row.payroll;
  return (
    <div className={cn("flex flex-col gap-1", card ? "items-start" : "items-end")} data-testid={testId}>
      {viaMissed && row.missed ? null : p ? (
        <Figure
          value={inr(p.net)}
          strong
          sub={shiftsLine(p) ?? (p.gross !== null ? `Gross ${inr(p.gross)}` : undefined)}
        />
      ) : (
        <Figure value={empty} tone="muted" sub={emptySub} />
      )}
      {row.missed && <MissedPill row={row} align={card ? "start" : "end"} testId={`${testId}-missed`} />}
    </div>
  );
}

/** The worker's Overall Shift Salary (with "350 + 100" under it when Others is not 0), or "No rate" in red. */
export function RateCell({ row }: { row: Pick<ProductionPageRow, "salaryPerShift" | "productionSplit"> }) {
  if (!row.salaryPerShift) return <Figure value="No rate" tone="red" />;
  const rate = profileSplit(row.productionSplit, row.salaryPerShift);
  const parts = (rate.others ?? 0) !== 0 ? partsText(rate.shiftSalary, rate.others) : null;
  return <Figure value={`${inr(rate.overall)} / shift`} sub={parts ?? undefined} />;
}
