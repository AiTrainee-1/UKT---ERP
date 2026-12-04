import { CalendarDays, Eye, Trash2, Wand2 } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { dateShort, inr } from "@/components/payroll/kit/format";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MissedRow } from "@/lib/api-client/custom-hooks/missed-payroll";
import { cn } from "@/lib/utils";
import type { Selection } from "../salary-slip-center/logic";
import { CardField, FIRST, FROM, Figure, LAST, Pill, RowAction, RowActions, muted } from "../settlement/table-kit";
import { isActive, isWaiting, type Stage } from "./logic";
import { HeaderTick, RowTick, ViewInButton, rowTone } from "./list-kit";
import { MovedFromPill, StatusPill, entryTrail } from "./parts";

type Props = {
  /** The tab's stage: the rows waiting at it can be ticked and worked on; the ones that moved on are only shown. */
  stage: Stage;
  /** The rows of the current page. */
  rows: MissedRow[];
  /** The whole filtered list (every page): "Tick all" ticks its selectable rows. */
  allRows: MissedRow[];
  /** Why a row cannot be ticked in this tab (null = it can): moved on, paid, nothing to do. */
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
  /** Generate one person (edit rights only; undefined hides it). */
  onGenerate?: (row: MissedRow) => void;
  /** Remove one person from Missed Payroll (edit rights only; undefined hides it). */
  onRemove?: (row: MissedRow) => void;
  /** Show the unit (more than one unit listed). */
  showUnit: boolean;
  busy: boolean;
};

const hasFigures = (row: MissedRow): boolean => row.entry !== null && row.entry.status !== "moved";
const removable = (row: MissedRow): boolean => row.entry?.status === "moved" || row.entry?.status === "generated";

/** Initials, the name (Inactive pill), then the code and designation (and, where the Department column is hidden, the
 *  department) on one muted line. */
function Person({
  row,
  size = 32,
  card,
  showUnit,
}: {
  row: MissedRow;
  size?: number;
  card?: boolean;
  showUnit?: boolean;
}) {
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
          {row.designation && <span> · {row.designation}</span>}
          {row.department && <span className={card ? undefined : "min-[1680px]:hidden"}> · {row.department}</span>}
          {showUnit && row.unit && <span className={card ? undefined : "min-[1680px]:hidden"}> · {row.unit}</span>}
        </p>
      </div>
    </div>
  );
}

/** The Staff Payroll page they came from and why the regular payroll missed them (two lines; the rest on hover). */
function Reason({ row, card }: { row: MissedRow; card?: boolean }) {
  const tip = [row.reason, row.detail].filter(Boolean).join(" ");
  return (
    <div className={cn("min-w-0 space-y-1", !card && "max-w-[13rem] 2xl:max-w-[17rem]")}>
      <MovedFromPill row={row} />
      <p className={cn("text-xs leading-snug text-slate-600", !card && "line-clamp-2")} title={tip || undefined}>
        {row.reason}
        {card && row.detail && <span className="text-muted-foreground"> {row.detail}</span>}
      </p>
    </div>
  );
}

function Salary({ row }: { row: MissedRow }) {
  if (!row.salary) {
    return (
      <span title="No monthly salary on the profile: set it before generating" className="inline-flex">
        <Pill tone="warning">Not set</Pill>
      </span>
    );
  }
  return <Figure value={inr(row.salary, Number.isInteger(row.salary) ? 0 : 2)} sub="a month" />;
}

const money = (row: MissedRow, key: "gross" | "deductions" | "net") =>
  hasFigures(row) && row.entry?.[key] != null ? inr(row.entry[key], 2) : null;
/** The same in whole rupees (the short line under the net). */
const whole = (row: MissedRow, key: "gross" | "deductions") =>
  hasFigures(row) && row.entry?.[key] != null ? inr(row.entry[key]) : null;

/** The net, with the earnings and deductions under it where their own columns are hidden (below 1536 px). */
function Net({ row, card }: { row: MissedRow; card?: boolean }) {
  const net = money(row, "net");
  if (net === null) return <span className="text-xs text-muted-foreground">Not generated</span>;
  return (
    <Figure
      value={net}
      strong
      sub={
        card ? undefined : (
          <span className="2xl:hidden">
            {whole(row, "gross")} − {whole(row, "deductions")}
          </span>
        )
      }
    />
  );
}

/** The current status pill (its trail on hover), the one fact under it that matters, and - for a row that moved on past
 *  this tab - "View in <its stage>". */
function Status({
  row,
  waiting,
  onViewIn,
  prefix,
}: {
  row: MissedRow;
  waiting: boolean;
  onViewIn: (row: MissedRow) => void;
  prefix: string;
}) {
  const e = row.entry;
  if (!e) return muted;
  const moved = row.movedAt ?? e.movedAt;
  return (
    <div className="space-y-1 leading-tight">
      <StatusPill status={e.status} title={entryTrail(row, "staff")} testId={`${prefix}-status-${row.code}`} />
      {e.status === "moved" && moved && <p className="text-[11px] text-muted-foreground">Moved {dateShort(moved)}</p>}
      {e.status === "paid" && e.paidOn && <p className="text-[11px] text-muted-foreground">on {dateShort(e.paidOn)}</p>}
      {e.batchCode && (
        <p className="font-mono text-[11px] text-slate-500" data-testid={`${prefix}-batch-of-${row.code}`}>
          {e.batchCode}
        </p>
      )}
      {e.status !== "paid" && row.bankIssue && <p className="text-[11px] font-medium text-red-600">{row.bankIssue}</p>}
      {!waiting && <ViewInButton row={row} onViewIn={onViewIn} testId={`${prefix}-view-in-${row.code}`} />}
    </div>
  );
}

/** Generate and Remove (only on a row waiting at this tab's stage), View figures and Attendance: ghost icon buttons with
 *  their hover labels (as on All Employees). */
function Actions({
  row,
  waiting,
  prefix,
  busy,
  onFigures,
  onAttendance,
  onGenerate,
  onRemove,
}: { row: MissedRow; waiting: boolean; prefix: string } & Pick<
  Props,
  "busy" | "onFigures" | "onAttendance" | "onGenerate" | "onRemove"
>) {
  // at most three icons a row (the table fits a laptop): Generate only for someone still waiting to generate; once
  // generated, Generate again is in the figures sheet and the bulk bar
  return (
    <RowActions>
      {waiting && onGenerate && row.canGenerate && row.entry?.status === "moved" && (
        <RowAction
          label="Generate"
          icon={<Wand2 size={15} />}
          color="emerald"
          onClick={() => onGenerate(row)}
          disabled={busy}
          aria={`Generate ${row.name}`}
          testId={`${prefix}-generate-${row.code}`}
        />
      )}
      {hasFigures(row) && (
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
      {waiting && onRemove && removable(row) && (
        <RowAction
          label="Remove from Missed Payroll"
          icon={<Trash2 size={15} />}
          color="red"
          onClick={() => onRemove(row)}
          disabled={busy}
          aria={`Remove ${row.name} from Missed Payroll`}
          testId={`${prefix}-remove-${row.code}`}
        />
      )}
    </RowActions>
  );
}

/**
 * The staff entries of a stage tab in the HRMS table style (All Employees). The tab lists everyone who reached its stage
 * (owner 2026-12-03): the ones waiting at it first (a tick box, the stage's actions), then the ones that moved on (muted,
 * the tick box off with the reason on hover, their current status and "View in <stage>"). Columns: a tick; the person;
 * the department (from 1680 px; before that on the person's line); the Staff Payroll page they came from and why; the
 * salary; the earnings and deductions (from 1536 px; before that under the net); the net; the status; the row actions.
 * Paid has no tick column (nothing there is ever processed again). Below 1280 px a card per person; nothing scrolls
 * sideways.
 */
export function StaffList(props: Props) {
  const {
    stage,
    rows,
    allRows: listed,
    tickBlock,
    selection,
    onToggle,
    onToggleAll,
    onViewIn,
    flashId,
    showUnit,
    ...actions
  } = props;
  // "Tick all" ticks only the rows waiting at this stage that a next step can take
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
                <TableHead className={FROM["3xl"]}>Department</TableHead>
                <TableHead className="whitespace-nowrap">Moved from</TableHead>
                <TableHead className="text-right">Salary</TableHead>
                <TableHead className={cn("text-right", FROM["2xl"])}>Earnings</TableHead>
                <TableHead className={cn("text-right", FROM["2xl"])}>Deductions</TableHead>
                <TableHead className="text-right">Net</TableHead>
                <TableHead>Status</TableHead>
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
                    <TableCell className={cn("py-3 text-sm text-slate-700", FROM["3xl"])}>
                      <p>{row.department || muted}</p>
                      {showUnit && row.unit && <p className="text-xs text-muted-foreground">{row.unit}</p>}
                    </TableCell>
                    <TableCell className="py-3">
                      <Reason row={row} />
                    </TableCell>
                    <TableCell className="py-3 text-right">
                      <Salary row={row} />
                    </TableCell>
                    <TableCell className={cn("py-3 text-right", FROM["2xl"])}>
                      {money(row, "gross") !== null ? <Figure value={money(row, "gross")} /> : muted}
                    </TableCell>
                    <TableCell className={cn("py-3 text-right", FROM["2xl"])}>
                      {money(row, "deductions") !== null ? <Figure value={money(row, "deductions")} /> : muted}
                    </TableCell>
                    <TableCell className="py-3 text-right">
                      <Net row={row} />
                    </TableCell>
                    <TableCell className="py-3">
                      <Status row={row} waiting={waiting} onViewIn={onViewIn} prefix="mp" />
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

        {/* phones and tablets: a card for each person */}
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
                      <Person row={row} size={38} card showUnit={showUnit} />
                    </div>
                    {row.entry && (
                      <span className="shrink-0">
                        <StatusPill status={row.entry.status} title={entryTrail(row, "staff")} />
                      </span>
                    )}
                  </div>
                  <Reason row={row} card />
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-slate-100 bg-white/60 p-3 sm:grid-cols-4">
                    <CardField label="Salary">
                      <Salary row={row} />
                    </CardField>
                    <CardField label="Earnings">
                      <span className="tabular-nums">{money(row, "gross") ?? muted}</span>
                    </CardField>
                    <CardField label="Deductions">
                      <span className="tabular-nums">{money(row, "deductions") ?? muted}</span>
                    </CardField>
                    <CardField label="Net">
                      <Net row={row} card />
                    </CardField>
                  </dl>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
                    {waiting ? (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {row.bankIssue
                          ? row.bankIssue
                          : row.movedAt
                            ? `Moved ${dateShort(row.movedAt)}${row.movedBy ? ` by ${row.movedBy}` : ""}`
                            : ""}
                      </span>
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
