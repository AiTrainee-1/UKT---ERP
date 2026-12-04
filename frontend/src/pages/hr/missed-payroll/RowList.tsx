import { CalendarDays, ExternalLink, Eye, PenLine, Wand2 } from "lucide-react";
import { Link } from "wouter";
import { Avatar } from "@/components/payroll/kit/parts";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MissedCategory, MissedKind, MissedRow } from "@/lib/api-client/custom-hooks/missed-payroll";
import { cn } from "@/lib/utils";
import type { Selection } from "../salary-slip-center/logic";
import { CardField, FIRST, FROM, LAST, Pill, RowAction, RowActions } from "../settlement/table-kit";
import { isActive, isWaiting, payrollLink, profileEditPath, type Stage } from "./logic";
import { HeaderTick, RowTick, ViewInButton, rowTone } from "./list-kit";
import { BankCell, CategoryChip, EntryCell, PayDaysCell, SalaryCell } from "./parts";

type Props = {
  kind: MissedKind;
  /** The tab's stage: the rows waiting at it can be ticked and worked on; the ones that moved on are only shown. */
  stage: Stage;
  /** The rows of the current page. */
  rows: MissedRow[];
  /** The whole filtered list (every page): "Tick all" ticks its selectable rows. */
  allRows: MissedRow[];
  /** Why a row cannot be ticked in this tab (null = it can): moved on, paid, Not cleared, cannot be generated yet. */
  tickBlock: (row: MissedRow) => string | null;
  selection: Selection;
  onToggle: (row: MissedRow) => void;
  onToggleAll: () => void;
  /** "View in <stage>": a row that moved on, opened in its current tab. */
  onViewIn: (row: MissedRow) => void;
  /** The row glowing after a "View in" (null = none). */
  flashId: number | null;
  onFigures: (row: MissedRow) => void;
  onAttendance: (row: MissedRow) => void;
  /** Generate one employee (edit rights only; undefined hides the button). */
  onGenerate?: (row: MissedRow) => void;
  categoryLabels: Record<MissedCategory, string>;
  /** Show the unit under the department (more than one unit listed). */
  showUnit: boolean;
  busy: boolean;
};

const LINK_CLASS =
  "inline-flex items-center gap-1 rounded-md text-xs font-semibold text-indigo-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Initials, the name (Inactive pill), then the code, department and designation on one muted line. */
function Person({ row, showUnit, size = 32 }: { row: MissedRow; showUnit: boolean; size?: number }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={row.name} size={size} />
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
          <span className="truncate" title={row.name}>
            {row.name}
          </span>
          {!isActive(row) && <Pill tone="neutral">Inactive</Pill>}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-mono">{row.code}</span>
          {row.department && <span> · {row.department}</span>}
          {row.designation && <span> · {row.designation}</span>}
          {showUnit && row.unit && <span> · {row.unit}</span>}
        </p>
      </div>
    </div>
  );
}

/** Why the payroll missed them: the reason pill, the sentence (two lines; the rest on hover), and where to fix it. */
function Reason({
  row,
  kind,
  labels,
  prefix,
  card,
}: {
  row: MissedRow;
  kind: MissedKind;
  labels: Record<MissedCategory, string>;
  prefix: string;
  card?: boolean;
}) {
  const link = row.category === "not_cleared" ? payrollLink(row, kind) : null;
  const tip = [row.reason, row.detail].filter(Boolean).join(" ");
  return (
    <div className={cn("min-w-0 space-y-1 leading-snug", !card && "max-w-[12rem] 2xl:max-w-[17rem]")}>
      <CategoryChip category={row.category} label={labels[row.category] ?? row.categoryLabel} />
      <p className={cn("text-xs text-slate-600", !card && "line-clamp-2")} title={tip || undefined}>
        {row.reason}
        {card && row.detail && <span className="text-muted-foreground"> {row.detail}</span>}
      </p>
      {row.category === "no_salary" && !row.salary && (
        <Link
          href={profileEditPath(row.id)}
          className={LINK_CLASS}
          aria-label={`Set the salary of ${row.name} on the profile`}
          data-testid={`${prefix}-set-salary-${row.code}`}
        >
          <PenLine size={12} /> Set salary
        </Link>
      )}
      {link && (
        <Link
          href={link}
          className={LINK_CLASS}
          aria-label={`Open the payroll details of ${row.name}`}
          data-testid={`${prefix}-open-payroll-${row.code}`}
        >
          <ExternalLink size={12} /> {row.payroll?.id ? "Open Payroll Details" : "Open Production Payroll"}
        </Link>
      )}
    </div>
  );
}

/** Generate (only on a row waiting at this tab's stage), View figures and Attendance: icon buttons with hover labels. */
function Actions({
  row,
  waiting,
  prefix,
  busy,
  onFigures,
  onAttendance,
  onGenerate,
}: { row: MissedRow; waiting: boolean; prefix: string } & Pick<
  Props,
  "busy" | "onFigures" | "onAttendance" | "onGenerate"
>) {
  const again = row.entry !== null;
  return (
    <RowActions>
      {waiting && onGenerate && row.canGenerate && (
        <RowAction
          label={again ? "Generate again" : "Generate"}
          icon={<Wand2 size={15} />}
          color="emerald"
          onClick={() => onGenerate(row)}
          disabled={busy}
          aria={`${again ? "Generate again" : "Generate"} ${row.name}`}
          testId={`${prefix}-generate-${row.code}`}
        />
      )}
      {row.entry && (
        <RowAction
          label="View figures"
          icon={<Eye size={15} />}
          color="blue"
          onClick={() => onFigures(row)}
          aria={`View the figures of ${row.name}`}
          testId={`${prefix}-figures-${row.code}`}
        />
      )}
      <RowAction
        label="Attendance"
        icon={<CalendarDays size={15} />}
        color="violet"
        onClick={() => onAttendance(row)}
        aria={`Check or change the attendance of ${row.name}`}
        testId={`${prefix}-attendance-${row.code}`}
      />
    </RowActions>
  );
}

/**
 * Production's rows of a stage tab in the HRMS table style (All Employees). The tab lists everyone who reached its stage
 * (owner 2026-12-03): the ones waiting at it first (a tick box, the stage's actions), then the ones that moved on (muted,
 * the tick box off with the reason on hover, their current status and "View in <stage>"). Columns: a tick; the worker;
 * why they were missed; the salary per shift; the days to pay; the status and net; the bank (from 1536 px); the row
 * actions. Paid has no tick column. Below 1280 px a card per worker; nothing scrolls sideways.
 */
export function RowList({
  kind,
  stage,
  rows,
  allRows: listed,
  tickBlock,
  selection,
  onToggle,
  onToggleAll,
  onViewIn,
  flashId,
  categoryLabels,
  showUnit,
  ...actions
}: Props) {
  const allRows = listed.filter((r) => tickBlock(r) === null);
  const ticks = stage !== "paid";
  const tone = (row: MissedRow) =>
    rowTone({ waiting: isWaiting(row, stage), ticked: selection.has(row.id), focused: flashId === row.id });
  return (
    <Card data-testid="mp-list">
      <CardContent className="p-0">
        {/* laptops and up: the table */}
        <div className="hidden xl:block">
          <Table data-testid="mp-table">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                {ticks && (
                  <TableHead className={cn(FIRST, "w-10")}>
                    <HeaderTick rows={allRows} selection={selection} onToggleAll={onToggleAll} testId="mp-select-all" />
                  </TableHead>
                )}
                <TableHead className={ticks ? undefined : FIRST}>Employee</TableHead>
                <TableHead className="whitespace-nowrap">Why missed</TableHead>
                <TableHead className="text-right">Salary</TableHead>
                <TableHead className="whitespace-nowrap">Days to pay</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={FROM["2xl"]}>Bank</TableHead>
                <TableHead className={cn("text-right", LAST)}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const waiting = isWaiting(row, stage);
                return (
                  <TableRow
                    key={row.id}
                    className={cn("align-top", tone(row))}
                    data-state={selection.has(row.id) ? "selected" : undefined}
                    data-waiting={waiting ? "true" : "false"}
                    data-focused={flashId === row.id ? "true" : undefined}
                    data-focus-row={row.id}
                    data-testid={`mp-row-${row.code}`}
                  >
                    {ticks && (
                      <TableCell className={cn(FIRST, "w-10 pt-4")}>
                        <RowTick
                          row={row}
                          block={tickBlock(row)}
                          selection={selection}
                          onToggle={onToggle}
                          testId={`mp-select-${row.code}`}
                        />
                      </TableCell>
                    )}
                    <TableCell className={cn("max-w-[13rem] py-3 2xl:max-w-[15rem]", !ticks && FIRST)}>
                      <Person row={row} showUnit={showUnit} />
                    </TableCell>
                    <TableCell className="py-3">
                      <Reason row={row} kind={kind} labels={categoryLabels} prefix="mp" />
                    </TableCell>
                    <TableCell className="py-3 text-right">
                      <SalaryCell row={row} kind={kind} />
                    </TableCell>
                    <TableCell className="max-w-[10rem] py-3">
                      <PayDaysCell row={row} />
                    </TableCell>
                    <TableCell className="py-3">
                      <div className="space-y-1">
                        <EntryCell row={row} />
                        {!waiting && <ViewInButton row={row} onViewIn={onViewIn} testId={`mp-view-in-${row.code}`} />}
                      </div>
                    </TableCell>
                    <TableCell className={cn("py-3", FROM["2xl"])}>
                      <BankCell row={row} />
                    </TableCell>
                    <TableCell className={cn("py-2.5 text-right", LAST)}>
                      <Actions row={row} waiting={waiting} prefix="mp" {...actions} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        {/* phones and tablets: a card for each worker */}
        <div className="xl:hidden" data-testid="mp-cards">
          {ticks && (
            <label className="flex items-center gap-2 border-b border-slate-100 px-4 py-2.5 text-xs font-medium text-muted-foreground">
              <HeaderTick rows={allRows} selection={selection} onToggleAll={onToggleAll} testId="mp-card-select-all" />
              Tick all {allRows.length} waiting in this list
            </label>
          )}
          <ul className="divide-y divide-slate-100">
            {rows.map((row) => {
              const waiting = isWaiting(row, stage);
              return (
                <li
                  key={row.id}
                  className={cn("space-y-3 px-4 py-3.5", tone(row))}
                  data-focus-row={row.id}
                  data-testid={`mp-card-${row.code}`}
                >
                  <div className="flex items-center gap-3">
                    {ticks && (
                      <RowTick
                        row={row}
                        block={tickBlock(row)}
                        selection={selection}
                        onToggle={onToggle}
                        testId={`mp-card-select-${row.code}`}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <Person row={row} size={38} showUnit={showUnit} />
                    </div>
                  </div>
                  <Reason row={row} kind={kind} labels={categoryLabels} prefix="mp-card" card />
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-slate-100 bg-white/60 p-3 sm:grid-cols-4">
                    <CardField label="Salary">
                      <SalaryCell row={row} kind={kind} />
                    </CardField>
                    <CardField label="Days to pay">
                      <PayDaysCell row={row} />
                    </CardField>
                    <CardField label="Status">
                      <EntryCell row={row} />
                    </CardField>
                    <CardField label="Bank">
                      <BankCell row={row} />
                    </CardField>
                  </dl>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                    {waiting ? (
                      <span />
                    ) : (
                      <ViewInButton row={row} onViewIn={onViewIn} testId={`mp-card-view-in-${row.code}`} />
                    )}
                    <Actions row={row} waiting={waiting} prefix="mp-card" {...actions} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}
