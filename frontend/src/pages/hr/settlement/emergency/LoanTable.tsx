import { Check, CheckCircle2, Eye, MoreHorizontal, Pencil, RotateCcw, Send, Trash2, XCircle } from "lucide-react";
import type { EmergencyForwardTarget, EmergencyLoan } from "@/lib/api-client/custom-hooks/emergency-loans";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { allState, SelectBox } from "../bulk";
import { SortHead, Chip } from "../parts";
import { formatDate, formatMoney, formatDateTime } from "../shared";
import { CardField, FIRST, Figure, PersonCell, Pill, RowAction, RowActions, muted } from "../table-kit";
import {
  DEDUCTION_LABEL,
  DEDUCTION_TONE,
  FORWARD_TARGETS,
  STATUS_LABEL,
  STATUS_TONE,
  canForward,
  canReopen,
  isPending,
  monthsText,
  ymLabel,
  type Sort,
  type SortKey,
} from "./logic";

type Props = {
  rows: EmergencyLoan[];
  sort: Sort;
  onSort: (key: SortKey) => void;
  /** "This month" or "Nov 2026": the deduction column's heading. */
  deductionHeading: string;
  onOpen: (loan: EmergencyLoan) => void;
  onApprove: (loan: EmergencyLoan) => void;
  onReject: (loan: EmergencyLoan) => void;
  onReopen: (loan: EmergencyLoan) => void;
  onEdit: (loan: EmergencyLoan) => void;
  onDelete: (loan: EmergencyLoan) => void;
  onForward: (loan: EmergencyLoan, to: EmergencyForwardTarget) => void;
  /** This login may approve / reject / reopen (the approval right advance_emergency). */
  canDecide: boolean;
  /** May change loans (settlement.emergency at Edit): Edit, Delete and the forwarding marks. */
  canWrite?: boolean;
  busyId?: number | null;
  selected: ReadonlySet<number>;
  selectable: (loan: EmergencyLoan) => boolean;
  onToggle: (id: number, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
};

/** The sticky last column: it stays in view while the table scrolls sideways (a soft edge marks it). */
const STICKY =
  "sticky right-0 z-10 bg-white shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.25)] group-hover/row:bg-slate-50 group-data-[state=selected]/row:bg-sky-50";

/** The MD / Auditor / Accounts marks: a filled chip once forwarded (its hover says when, by whom, with the note). */
export function ForwardChips({ loan, compact }: { loan: EmergencyLoan; compact?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid={`etl-forwarded-${loan.id}`}>
      {FORWARD_TARGETS.map((t) => {
        const mark = loan.forwarding?.[t.key];
        const hover = mark
          ? `Forwarded to ${t.label} ${formatDateTime(mark.at)}${mark.by ? ` by ${mark.by}` : ""}${
              mark.note ? `: ${mark.note}` : ""
            }`
          : `Not forwarded to ${t.label} yet`;
        return (
          <span
            key={t.key}
            title={hover}
            data-forwarded={mark ? "true" : "false"}
            data-testid={`etl-forward-chip-${loan.id}-${t.key}`}
            className={cn(
              "inline-flex items-center gap-0.5 whitespace-nowrap rounded-full border px-1.5 py-px text-[10.5px] font-semibold",
              mark
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-dashed border-slate-300 bg-white text-slate-400",
              compact && "px-1",
            )}
          >
            {mark && <Check size={10} aria-hidden />}
            {t.label}
          </span>
        );
      })}
    </div>
  );
}

/** The deduction month's state: deducted (green), due (amber), paid directly (blue), none. */
export function DeductionPill({ loan }: { loan: EmergencyLoan }) {
  const d = loan.monthDeduction;
  if (!d || (d.status === "none" && loan.status !== "approved")) return muted;
  return (
    <div className="whitespace-nowrap leading-tight">
      <Pill tone={DEDUCTION_TONE[d.status]} testId={`etl-month-${loan.id}`}>
        {DEDUCTION_LABEL[d.status]}
      </Pill>
      {d.amount > 0 && <p className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">{formatMoney(d.amount)}</p>}
    </div>
  );
}

function Repaid({ loan }: { loan: EmergencyLoan }) {
  if (loan.status === "pending" || loan.status === "rejected") return muted;
  return <Figure value={formatMoney(loan.totalRepaid)} sub={`${loan.repaidEmis} of ${loan.scheduledEmis} EMIs`} />;
}

function Outstanding({ loan }: { loan: EmergencyLoan }) {
  if (loan.status === "pending" || loan.status === "rejected") return muted;
  return (
    <Figure
      value={formatMoney(loan.outstanding)}
      strong={loan.outstanding > 0}
      tone={loan.outstanding > 0 ? undefined : "muted"}
      sub={
        loan.nextDue
          ? `next ${ymLabel(`${loan.nextDue.year}-${String(loan.nextDue.month).padStart(2, "0")}`)}`
          : undefined
      }
    />
  );
}

function Remaining({ loan }: { loan: EmergencyLoan }) {
  if (loan.status === "pending" || loan.status === "rejected") return muted;
  return <span className="text-sm tabular-nums text-slate-700">{loan.remainingEmis}</span>;
}

/** Approve / Reject (waiting, may decide), View, and More (Edit, Forward, Reopen, Delete). */
function Actions({
  loan,
  props,
  prefix = "etl",
}: {
  loan: EmergencyLoan;
  props: Props;
  /** The table and the phone cards both draw these buttons: each gets its own test ids. */
  prefix?: string;
}) {
  const busy = props.busyId === loan.id;
  const write = props.canWrite ?? true;
  const pending = isPending(loan);
  const editable = pending && write;
  const reopen = props.canDecide && canReopen(loan);
  const forward = write && canForward(loan);
  return (
    <RowActions>
      {pending && props.canDecide && (
        <>
          <RowAction
            label="Approve"
            icon={<CheckCircle2 size={15} />}
            color="emerald"
            onClick={() => props.onApprove(loan)}
            busy={busy}
            aria={`Approve ${loan.loanNumber} for ${loan.employeeName}`}
            testId={`${prefix}-approve-${loan.id}`}
          />
          <RowAction
            label="Reject"
            icon={<XCircle size={15} />}
            color="red"
            onClick={() => props.onReject(loan)}
            disabled={busy}
            aria={`Reject ${loan.loanNumber} for ${loan.employeeName}`}
            testId={`${prefix}-reject-${loan.id}`}
          />
        </>
      )}
      <RowAction
        label="View details"
        icon={<Eye size={15} />}
        color="blue"
        onClick={() => props.onOpen(loan)}
        aria={`View ${loan.loanNumber} of ${loan.employeeName}`}
        testId={`${prefix}-view-${loan.id}`}
      />
      {(editable || forward || reopen) && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              aria-label={`More actions for ${loan.loanNumber}`}
              data-testid={`${prefix}-more-${loan.id}`}
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal size={15} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52" onClick={(e) => e.stopPropagation()}>
            {editable && (
              <DropdownMenuItem onSelect={() => props.onEdit(loan)} data-testid={`${prefix}-edit-${loan.id}`}>
                <Pencil size={14} className="mr-2" /> Edit
              </DropdownMenuItem>
            )}
            {forward && (
              <>
                <DropdownMenuLabel className="text-[11px] font-semibold text-muted-foreground">
                  Forward to
                </DropdownMenuLabel>
                {FORWARD_TARGETS.map((t) => (
                  <DropdownMenuItem
                    key={t.key}
                    onSelect={() => props.onForward(loan, t.key)}
                    data-testid={`${prefix}-forward-${t.key}-${loan.id}`}
                  >
                    <Send size={14} className="mr-2" /> {t.label}
                    {loan.forwarding?.[t.key] && <Check size={13} className="ml-auto text-emerald-600" />}
                  </DropdownMenuItem>
                ))}
              </>
            )}
            {reopen && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => props.onReopen(loan)} data-testid={`${prefix}-reopen-${loan.id}`}>
                  <RotateCcw size={14} className="mr-2" /> Reopen
                </DropdownMenuItem>
              </>
            )}
            {editable && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => props.onDelete(loan)}
                  className="text-red-600 focus:text-red-700"
                  data-testid={`${prefix}-delete-${loan.id}`}
                >
                  <Trash2 size={14} className="mr-2" /> Delete
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </RowActions>
  );
}

/**
 * The Emergency Term Loans in the HRMS table style (All Employees is the reference): a checkbox per loan with Select all,
 * the loan number, the employee (initials, name, code and department), the amount, issue date, tenure and EMI, what is
 * repaid and outstanding, the EMIs left, the deduction month's state, the MD / Auditor / Accounts marks and the status,
 * with the actions in a column that stays at the right while the table scrolls sideways. A phone or tablet gets a card
 * per loan with every value.
 */
export default function LoanTable(props: Props) {
  const { rows, sort, onSort, selected, selectable, onToggle, onToggleAll } = props;
  const tickable = rows.filter(selectable);
  const withSelect = tickable.length > 0;
  const ticked = tickable.filter((l) => selected.has(l.id)).length;
  const box = (l: EmergencyLoan, prefix: string) =>
    selectable(l) ? (
      <SelectBox
        checked={selected.has(l.id)}
        onChange={(v) => onToggle(l.id, v)}
        label={`Select ${l.loanNumber} of ${l.employeeName}`}
        testId={`${prefix}-select-${l.id}`}
      />
    ) : null;
  const person = (l: EmergencyLoan, size?: number) => (
    <PersonCell
      name={l.employeeName}
      code={l.employeeCode}
      department={l.employeeDepartment}
      badge={l.employeeStatus && l.employeeStatus !== "active" ? <Chip tone="caution">Has left</Chip> : undefined}
      size={size}
    />
  );

  return (
    <>
      <div className="hidden border-t border-slate-100 xl:block">
        <Table data-testid="etl-table" className="min-w-[1240px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={cn(FIRST, "w-10")}>
                {withSelect && (
                  <SelectBox
                    checked={allState(ticked, tickable.length)}
                    onChange={(v) => onToggleAll(v)}
                    label="Select all the loans shown"
                    testId="etl-select-all"
                  />
                )}
              </TableHead>
              <TableHead className="whitespace-nowrap">Loan No.</TableHead>
              <SortHead label="Employee" column="employee" sort={sort} onSort={onSort} />
              <SortHead label="Amount" column="amount" sort={sort} onSort={onSort} className="text-right" />
              <SortHead label="Issued" column="issued" sort={sort} onSort={onSort} />
              <TableHead className="whitespace-nowrap">Tenure</TableHead>
              <TableHead className="whitespace-nowrap text-right">EMI</TableHead>
              <TableHead className="whitespace-nowrap text-right">Repaid</TableHead>
              <SortHead label="Outstanding" column="outstanding" sort={sort} onSort={onSort} className="text-right" />
              <SortHead label="EMIs left" column="remaining" sort={sort} onSort={onSort} className="text-right" />
              <TableHead className="whitespace-nowrap" data-testid="etl-month-heading">
                {props.deductionHeading}
              </TableHead>
              <TableHead className="whitespace-nowrap">Forwarded</TableHead>
              <SortHead label="Status" column="status" sort={sort} onSort={onSort} />
              <TableHead className={cn("whitespace-nowrap pr-4 text-right", STICKY)}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((l) => {
              const on = selected.has(l.id);
              return (
                <TableRow
                  key={l.id}
                  className={cn("group/row cursor-pointer", on && "bg-sky-50/80 hover:bg-sky-50")}
                  data-state={on ? "selected" : undefined}
                  onClick={() => props.onOpen(l)}
                  data-testid={`etl-row-${l.id}`}
                >
                  <TableCell className={cn(FIRST, "w-10")}>{box(l, "etl")}</TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs font-semibold text-slate-700">
                    {l.loanNumber}
                  </TableCell>
                  <TableCell className="max-w-[15rem] py-3">{person(l)}</TableCell>
                  <TableCell className="text-right">
                    <span
                      className={cn(
                        "text-sm font-semibold tabular-nums text-slate-900",
                        l.status === "rejected" && "font-normal text-muted-foreground line-through",
                      )}
                    >
                      {formatMoney(l.amount)}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm text-slate-700">{formatDate(l.issuedOn)}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm text-slate-700">
                    {monthsText(l.tenureMonths)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Figure value={formatMoney(l.emiAmount)} sub={`from ${ymLabel(l.firstEmi)}`} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Repaid loan={l} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Outstanding loan={l} />
                  </TableCell>
                  <TableCell className="text-right">
                    <Remaining loan={l} />
                  </TableCell>
                  <TableCell>
                    <DeductionPill loan={l} />
                  </TableCell>
                  <TableCell>
                    <ForwardChips loan={l} compact />
                  </TableCell>
                  <TableCell>
                    <Pill tone={STATUS_TONE[l.status]} testId={`etl-status-${l.id}`}>
                      {STATUS_LABEL[l.status]}
                    </Pill>
                  </TableCell>
                  <TableCell className={cn("pr-4 text-right", STICKY)} onClick={(e) => e.stopPropagation()}>
                    <Actions loan={l} props={props} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <ul className="divide-y divide-slate-100 border-t border-slate-100 xl:hidden" data-testid="etl-cards">
        {rows.map((l) => (
          <li
            key={l.id}
            onClick={() => props.onOpen(l)}
            className={cn("cursor-pointer space-y-3 px-4 py-3.5", selected.has(l.id) && "bg-sky-50/80")}
            data-testid={`etl-card-${l.id}`}
          >
            <div className="flex items-center gap-3">
              {withSelect && box(l, "etl-card")}
              <div className="min-w-0 flex-1">{person(l, 38)}</div>
              <span className="shrink-0">
                <Pill tone={STATUS_TONE[l.status]}>{STATUS_LABEL[l.status]}</Pill>
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-slate-100 bg-slate-50/60 p-3 sm:grid-cols-4">
              <CardField label="Loan No.">
                <span className="font-mono text-xs font-semibold">{l.loanNumber}</span>
              </CardField>
              <CardField label="Amount">{formatMoney(l.amount)}</CardField>
              <CardField label="Issued">{formatDate(l.issuedOn)}</CardField>
              <CardField label="Tenure / EMI">
                {monthsText(l.tenureMonths)} · {formatMoney(l.emiAmount)}
              </CardField>
              <CardField label="Repaid">
                <Repaid loan={l} />
              </CardField>
              <CardField label="Outstanding">
                <Outstanding loan={l} />
              </CardField>
              <CardField label="EMIs left">
                <Remaining loan={l} />
              </CardField>
              <CardField label={props.deductionHeading}>
                <DeductionPill loan={l} />
              </CardField>
            </dl>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2">
              <ForwardChips loan={l} />
              <Actions loan={l} props={props} prefix="etl-card" />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
