import type { ReactNode } from "react";
import { inr } from "@/components/payroll/kit/format";
import { MissedPill, PageNote } from "@/components/payroll/kit/people-kit";
import { Figure } from "@/pages/hr/settlement/table-kit";
import type { StaffPagePayroll, StaffPageRow } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";

// The parts the Hold / New Joiners / Skipped / Not Included pages share live in components/payroll/kit/people-kit.tsx
// since 2026-12-03 (the Production Payroll cycle pages use them too, in amber): re-exported here so this folder's
// imports stay as they were. Only the Staff-specific parts are written here.
export {
  BulkBar,
  BulkButton,
  ConfirmDialog,
  DepartmentCell,
  FilterRow,
  FilterSelect,
  LinkActions,
  ListSkeleton,
  LoadError,
  MissedPill,
  PAGE_SIZE,
  PageCard,
  PeopleList,
  PersonLink,
  ResultNote,
  SelectBox,
  departmentChoices,
  tableExports,
  useActionRunner,
  usePageFilters,
  usePaging,
  useSelection,
} from "@/components/payroll/kit/people-kit";
export type { CellCtx, PeopleColumn } from "@/components/payroll/kit/people-kit";

/** A quiet line under the page's header about where the month stands (finalized: only Move is left). */
export function MonthNote({ children, testId }: { children: ReactNode; testId: string }) {
  return <PageNote testId={testId}>{children}</PageNote>;
}

/** A quiet line under the page's header: why Move to Missed Payroll is not open yet. */
export function MoveNote({ periodLabel, testId }: { periodLabel: string; testId: string }) {
  return (
    <MonthNote testId={testId}>
      Move to Missed Payroll opens once {periodLabel} is finalized (Payroll Done). Their salary is then generated and
      paid on its own on the Missed Payroll page.
    </MonthNote>
  );
}

/** The month's payroll of the person (net, with gross or days under it), and their Missed Payroll entry. */
export function PayCell({
  row,
  empty = "Not worked out",
  emptySub,
  card,
  viaMissed,
  testId,
}: {
  row: StaffPageRow;
  empty?: string;
  emptySub?: string;
  /** On a phone card: left-aligned. */
  card?: boolean;
  /** The payroll row is the Missed Payroll's own (paid there): only its Missed Payroll net and status are shown. */
  viaMissed?: boolean;
  testId: string;
}) {
  const p: StaffPagePayroll | null = row.payroll;
  const days =
    p && p.presentDays !== null && p.workingDays !== null ? `${p.presentDays} of ${p.workingDays} days` : null;
  return (
    <div className={cn("flex flex-col gap-1", card ? "items-start" : "items-end")} data-testid={testId}>
      {viaMissed && row.missed ? null : p ? (
        <Figure value={inr(p.net)} strong sub={days ?? (p.gross !== null ? `Gross ${inr(p.gross)}` : undefined)} />
      ) : (
        <Figure value={empty} tone="muted" sub={emptySub} />
      )}
      {row.missed && <MissedPill row={row} align={card ? "start" : "end"} testId={`${testId}-missed`} />}
    </div>
  );
}
