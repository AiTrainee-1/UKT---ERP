import { useState, type ReactNode } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  Hourglass,
  Landmark,
  MessageSquareText,
  ReceiptText,
  Wallet,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Chip, SectionCard } from "@/components/payroll/kit/parts";
import { dateShort, dateTime, dayMonth, inr2 } from "@/components/payroll/kit/format";
import type {
  PayrollDetails,
  PayrollOtClaim,
  PayrollOtRecord,
  PayrollOtState,
  PayrollOvertime,
  PayrollSalaryBreakup,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { cn } from "@/lib/utils";
import { isDegraded, payStatement, sectionDomId, type StatementLine } from "./logic";

/**
 * Staff Pay & deductions (owner 2026-12-02, "completely redesign it, transparent"): the result (earnings - deductions =
 * net payable), the whole salary as one statement line by line, the salary split-up, HR's note, and the month's overtime
 * with its claims (details collapsed). It only reads what payroll stored; nothing is worked out again.
 */
export function PaySection({ details }: { details: PayrollDetails }) {
  const statement = payStatement(details);
  const month = details.period.label;
  const notes = isDegraded(details) ? null : details.notes;
  return (
    <SectionCard
      id={sectionDomId("pay")}
      testId="pd-section-pay"
      className="scroll-mt-16"
      icon={Wallet}
      title="Pay & deductions"
      description={`How the net salary of ${month} was worked out, line by line, and the month's overtime.`}
    >
      <div className="space-y-4">
        <ResultBand statement={statement} month={month} status={details.status} />
        <div className="grid gap-4 xl:grid-cols-5">
          <StatementCard statement={statement} month={month} className="xl:col-span-3" />
          <div className="space-y-4 xl:col-span-2">
            {details.salary && <SplitCard salary={details.salary} summary={details.summary} />}
            {notes && (
              <Panel icon={MessageSquareText} title="Note from HR" testId="pd-adjustment">
                <p
                  className="whitespace-pre-line rounded-xl bg-slate-50 px-3 py-2 text-sm leading-snug text-slate-700"
                  data-testid="pd-adjustment-note"
                >
                  {notes}
                </p>
              </Panel>
            )}
          </div>
        </div>
        <OvertimeCard overtime={details.overtime ?? null} month={month} />
      </div>
    </SectionCard>
  );
}

function Panel({
  icon: Icon,
  title,
  sub,
  action,
  children,
  testId,
  className,
}: {
  icon: typeof Wallet;
  title: string;
  sub?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  testId: string;
  className?: string;
}) {
  return (
    <div
      className={cn("min-w-0 rounded-2xl border border-slate-100 bg-white p-4 sm:p-5", className)}
      data-testid={testId}
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="rounded-xl bg-slate-50 p-2 text-slate-600 ring-1 ring-slate-100">
            <Icon size={16} />
          </span>
          <div className="min-w-0">
            <h4 className="text-sm font-bold text-slate-900">{title}</h4>
            {sub && <p className="text-xs text-slate-500">{sub}</p>}
          </div>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

// ── the result: earnings - deductions = net payable ──

function ResultBand({
  statement,
  month,
  status,
}: {
  statement: ReturnType<typeof payStatement>;
  month: string;
  status: string;
}) {
  const op = (sign: string) => (
    <span
      className="hidden h-8 w-8 shrink-0 items-center justify-center self-center rounded-full bg-white text-lg font-bold text-slate-400 shadow-sm ring-1 ring-slate-100 md:flex"
      aria-hidden="true"
    >
      {sign}
    </span>
  );
  return (
    <div
      className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.15fr)] md:items-stretch"
      data-testid="pd-pay-result"
    >
      <div className="rounded-2xl border border-emerald-100 bg-gradient-to-br from-white to-emerald-50 p-4">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
          <ArrowUpRight size={14} /> Total earnings
        </p>
        <p className="mt-1 text-2xl font-black tabular-nums text-emerald-900" data-testid="pd-pay-earnings">
          {inr2(statement.earningsTotal)}
        </p>
        <p className="mt-0.5 text-xs text-emerald-800/70">Salary earned + overtime + additions</p>
      </div>
      {op("−")}
      <div className="rounded-2xl border border-rose-100 bg-gradient-to-br from-white to-rose-50 p-4">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-700">
          <ArrowDownRight size={14} /> Total deductions
        </p>
        <p className="mt-1 text-2xl font-black tabular-nums text-rose-900" data-testid="pd-pay-deductions">
          {inr2(statement.deductionsTotal)}
        </p>
        <p className="mt-0.5 text-xs text-rose-800/70">Late, permissions, loans, PF / ESI and others</p>
      </div>
      {op("=")}
      <div className="rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-fuchsia-600 p-4 text-white shadow-[0_14px_30px_-18px_rgba(79,70,229,0.9)]">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-white/80">
          <Wallet size={14} /> Net payable · {month}
        </p>
        <p className="mt-1 text-3xl font-black tabular-nums" data-testid="pd-pay-net">
          {inr2(statement.net)}
        </p>
        <p className="mt-0.5 text-xs capitalize text-white/75">{status === "paid" ? "Cleared" : status}</p>
      </div>
    </div>
  );
}

// ── the statement ──

function Amount({ line }: { line: StatementLine }) {
  const zero = line.amount < 0.005;
  return (
    <span
      className={cn(
        "shrink-0 text-right font-semibold tabular-nums",
        line.strong && "text-base font-bold text-slate-900",
        !line.strong && line.sign === "-" && !zero && "text-rose-700",
        !line.strong && line.sign === "+" && !zero && "text-emerald-700",
        !line.strong && line.sign === "=" && "text-slate-900",
        zero && "text-slate-400",
      )}
    >
      {line.sign === "-" && !zero ? "− " : line.sign === "+" && !zero ? "+ " : ""}
      {inr2(line.amount)}
    </span>
  );
}

function Line({ line }: { line: StatementLine }) {
  return (
    <li
      className={cn("flex items-start justify-between gap-4 px-4 py-2.5", line.strong && "bg-slate-50/80")}
      data-testid={`pd-pay-line-${line.key}`}
    >
      <div className="min-w-0">
        <p className={cn("text-sm text-slate-800", line.strong ? "font-bold" : "font-medium")}>{line.label}</p>
        {line.note && <p className="mt-0.5 text-xs leading-snug text-slate-500">{line.note}</p>}
      </div>
      <Amount line={line} />
    </li>
  );
}

function Group({
  title,
  tone,
  lines,
  total,
  totalLabel,
  footer,
  testId,
}: {
  title: string;
  tone: "emerald" | "rose";
  lines: StatementLine[];
  total: number;
  totalLabel: string;
  footer?: ReactNode;
  testId: string;
}) {
  const head = tone === "emerald" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800";
  const foot =
    tone === "emerald"
      ? "border-emerald-100 bg-emerald-50/70 text-emerald-900"
      : "border-rose-100 bg-rose-50/70 text-rose-900";
  return (
    <div className="overflow-hidden rounded-xl border border-slate-100" data-testid={testId}>
      <p className={cn("flex items-center gap-2 px-4 py-2 text-xs font-bold", head)}>
        {tone === "emerald" ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />} {title}
      </p>
      <ul className="divide-y divide-slate-100">
        {lines.map((l) => (
          <Line key={l.key} line={l} />
        ))}
        {footer}
      </ul>
      <p className={cn("flex items-center justify-between border-t px-4 py-2.5 text-sm font-bold", foot)}>
        <span>{totalLabel}</span>
        <span className="tabular-nums" data-testid={`${testId}-total`}>
          {inr2(total)}
        </span>
      </p>
    </div>
  );
}

function StatementCard({
  statement,
  month,
  className,
}: {
  statement: ReturnType<typeof payStatement>;
  month: string;
  className?: string;
}) {
  return (
    <Panel
      icon={ReceiptText}
      title="Salary statement"
      sub="Every amount that made the net salary, in order"
      testId="pd-pay-statement"
      className={className}
    >
      <div className="space-y-3">
        <Group
          title="Earnings"
          tone="emerald"
          lines={statement.earnings}
          total={statement.earningsTotal}
          totalLabel="Total earnings"
          testId="pd-pay-earnings-group"
        />
        <Group
          title="Deductions"
          tone="rose"
          lines={statement.deductions}
          total={statement.deductionsTotal}
          totalLabel="Total deductions"
          testId="pd-pay-deductions-group"
          footer={
            statement.statutoryApplies ? null : (
              <li className="px-4 py-2.5 text-xs text-slate-500" data-testid="pd-pay-line-statutory">
                PF / ESI / TDS: not deducted for this employee
              </li>
            )
          }
        />
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-gradient-to-r from-indigo-50 via-violet-50 to-fuchsia-50 px-4 py-3 ring-1 ring-indigo-100"
          data-testid="pd-pay-net-line"
        >
          <div className="min-w-0">
            <p className="text-sm font-bold text-indigo-950">Net payable for {month}</p>
            <p className="text-xs text-indigo-900/70">
              Total earnings − total deductions
              {statement.rounding
                ? ` ${statement.rounding.amount > 0 ? "+" : "−"} ${inr2(Math.abs(statement.rounding.amount))} (${statement.rounding.label.toLowerCase()})`
                : ""}
            </p>
          </div>
          <span className="text-2xl font-black tabular-nums text-indigo-900">{inr2(statement.net)}</span>
        </div>
      </div>
    </Panel>
  );
}

// ── the salary split-up ──

function SplitCard({ salary, summary }: { salary: PayrollSalaryBreakup; summary: PayrollDetails["summary"] }) {
  const paid = summary.effectivePaidDays;
  const working = summary.totalWorkingDays;
  const row = (c: PayrollSalaryBreakup["components"][number]) => (
    <TableRow key={c.key} data-testid={`pd-salary-${c.key}`}>
      <TableCell className="py-1.5 pl-4 text-slate-700">{c.label}</TableCell>
      <TableCell className="py-1.5 text-right tabular-nums text-slate-600">{inr2(c.full)}</TableCell>
      <TableCell className="py-1.5 pr-4 text-right font-medium tabular-nums text-slate-900">{inr2(c.earned)}</TableCell>
    </TableRow>
  );
  const subtotal = (label: string, v: { full: number; earned: number }, testId: string) => (
    <TableRow className="bg-slate-50 font-semibold hover:bg-slate-50" data-testid={testId}>
      <TableCell className="py-1.5 pl-4 text-slate-800">{label}</TableCell>
      <TableCell className="py-1.5 text-right tabular-nums">{inr2(v.full)}</TableCell>
      <TableCell className="py-1.5 pr-4 text-right tabular-nums">{inr2(v.earned)}</TableCell>
    </TableRow>
  );
  return (
    <Panel
      icon={Landmark}
      title="Salary split-up"
      sub={
        paid != null && working != null
          ? `Earned for ${paid} of ${working} ${summary.workingDays != null ? "days, holidays included" : "working days"}`
          : undefined
      }
      testId="pd-salary-split"
    >
      <div className="mb-3 grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-slate-50 px-3 py-2">
          <p className="text-[11px] font-medium text-slate-500">Full monthly salary</p>
          <p className="text-lg font-black tabular-nums text-slate-900" data-testid="pd-salary-monthly">
            {inr2(salary.monthly)}
          </p>
        </div>
        <div className="rounded-xl bg-emerald-50 px-3 py-2">
          <p className="text-[11px] font-medium text-emerald-700">Earned this period</p>
          <p className="text-lg font-black tabular-nums text-emerald-900" data-testid="pd-salary-earned">
            {inr2(salary.earned)}
          </p>
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-100">
        <Table className="text-[13px]">
          <TableHeader>
            <TableRow>
              <TableHead className="h-9 pl-4">Component</TableHead>
              <TableHead className="h-9 text-right">Monthly</TableHead>
              <TableHead className="h-9 pr-4 text-right">Earned</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {salary.components.filter((c) => c.portion === "first").map(row)}
            {subtotal("First portion", salary.firstPortion, "pd-salary-first")}
            {salary.components.filter((c) => c.portion === "second").map(row)}
            {subtotal("Second portion", salary.secondPortion, "pd-salary-second")}
            <TableRow className="font-bold hover:bg-transparent" data-testid="pd-salary-total">
              <TableCell className="py-2 pl-4 text-slate-900">Total salary</TableCell>
              <TableCell className="py-2 text-right tabular-nums">{inr2(salary.monthly)}</TableCell>
              <TableCell className="py-2 pr-4 text-right tabular-nums">{inr2(salary.earned)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
      {!salary.recorded && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="pd-salary-automatic">
          No split is recorded for this employee, so the automatic 50% + 50% split of the full salary is shown.
        </p>
      )}
    </Panel>
  );
}

// ── overtime ──

const OT_STATE: Record<PayrollOtState, { label: string; tone: Tone }> = {
  pending: { label: "Claimed · waiting", tone: "warning" },
  approved: { label: "Claimed · approved", tone: "success" },
  rejected: { label: "Claim rejected", tone: "danger" },
  unclaimed: { label: "Not claimed", tone: "info" },
  expired: { label: "Expired", tone: "neutral" },
  decided: { label: "Decided by HR", tone: "accent" },
  none: { label: "Nothing to claim", tone: "neutral" },
};

const TYPE_LABEL: Record<PayrollOtRecord["type"], string> = {
  type1: "Type 1 · Allowance",
  type2: "Type 2 · Shift",
  legacy: "Older record",
};

function OtStat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone: string }) {
  return (
    <div className={cn("min-w-0 rounded-xl px-3 py-2.5", tone)}>
      <p className="text-[11px] font-semibold opacity-75">{label}</p>
      <p className="text-lg font-black leading-tight tabular-nums">{value}</p>
      {sub && <p className="text-[11px] opacity-70">{sub}</p>}
    </div>
  );
}

function OvertimeCard({ overtime, month }: { overtime: PayrollOvertime | null; month: string }) {
  const [open, setOpen] = useState(false);
  if (!overtime) return null;
  const has = overtime.days > 0;
  const claimBy = overtime.records.map((r) => r.claimBy).find(Boolean) ?? null;
  return (
    <Panel
      icon={Clock}
      title="Overtime"
      sub={
        has
          ? `${overtime.totalText} over ${overtime.days} ${overtime.days === 1 ? "day" : "days"} in ${month}`
          : `No overtime in ${month}`
      }
      testId="pd-overtime"
      action={
        has ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            data-testid="pd-overtime-toggle"
          >
            {open ? "Hide details" : "Show details"}
            <ChevronDown size={14} className={cn("transition-transform", open && "rotate-180")} />
          </Button>
        ) : null
      }
    >
      {has ? (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6" data-testid="pd-overtime-stats">
            <OtStat
              label="Total overtime"
              value={overtime.totalText}
              sub={`${overtime.days} days`}
              tone="bg-sky-50 text-sky-900"
            />
            <OtStat
              label="Type 1 · Late-in allowance"
              value={`${overtime.type1.days} ${overtime.type1.days === 1 ? "day" : "days"}`}
              sub={`${overtime.type1.allowanceMinutes} min in all`}
              tone="bg-violet-50 text-violet-900"
            />
            <OtStat
              label="Type 2 · Shift compensation"
              value={`${overtime.type2.days} ${overtime.type2.days === 1 ? "day" : "days"}`}
              sub={`${overtime.type2.shifts.toFixed(2)} shifts in all`}
              tone="bg-indigo-50 text-indigo-900"
            />
            <OtStat
              label="Claimed"
              value={String(overtime.claimed)}
              sub={`${overtime.approved} approved · ${overtime.pending} waiting`}
              tone="bg-emerald-50 text-emerald-900"
            />
            <OtStat
              label="Not claimed"
              value={String(overtime.unclaimed)}
              sub={
                overtime.expired
                  ? `${overtime.expired} expired`
                  : claimBy && overtime.unclaimed
                    ? `claim by ${dateShort(claimBy)}`
                    : "nothing left to claim"
              }
              tone="bg-amber-50 text-amber-900"
            />
            <OtStat
              label="Paid in this salary"
              value={inr2(overtime.paidInSalary)}
              sub="Type 2 days HR set as Pay"
              tone="bg-slate-50 text-slate-800"
            />
          </div>
          {open && (
            <div className="mt-4 space-y-4" data-testid="pd-overtime-details">
              <OtRecords records={overtime.records} />
              <OtClaims claims={overtime.claims} />
            </div>
          )}
        </>
      ) : (
        <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-500" data-testid="pd-overtime-empty">
          No overtime was detected for this employee in {month}.
        </p>
      )}
    </Panel>
  );
}

function OtRecords({ records }: { records: PayrollOtRecord[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-100">
      <p className="flex items-center gap-2 bg-slate-50 px-4 py-2 text-xs font-bold text-slate-700">
        <CalendarClock size={14} /> Day by day
      </p>
      <div className="overflow-x-auto">
        <Table className="text-[13px]" data-testid="pd-overtime-records">
          <TableHeader>
            <TableRow>
              <TableHead className="h-9 pl-4">Date</TableHead>
              <TableHead className="h-9">Overtime</TableHead>
              <TableHead className="h-9">Type</TableHead>
              <TableHead className="h-9">Value</TableHead>
              <TableHead className="h-9">Claim</TableHead>
              <TableHead className="hidden h-9 pr-4 lg:table-cell">Claim by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map((r) => {
              const look = OT_STATE[r.state] ?? OT_STATE.none;
              return (
                <TableRow key={r.id} data-testid={`pd-ot-${r.date}`}>
                  <TableCell className="py-2 pl-4 font-medium text-slate-800">{dayMonth(r.date)}</TableCell>
                  <TableCell className="py-2">
                    <span className="font-semibold tabular-nums text-slate-900">{r.otText}</span>
                    {r.shiftEnd && r.lastPunch && (
                      <span className="block text-[11px] text-slate-500">
                        {r.shiftEnd} → {r.lastPunch}
                        {r.lastPunchNextDay ? " (next day)" : ""}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="py-2 text-slate-600">{TYPE_LABEL[r.type]}</TableCell>
                  <TableCell className="py-2 font-medium text-slate-800">{r.valueText}</TableCell>
                  <TableCell className="py-2">
                    <Chip tone={look.tone} className="font-bold">
                      {r.state === "decided" && r.decision ? r.decision : (r.claim?.statusLabel ?? look.label)}
                    </Chip>
                  </TableCell>
                  <TableCell className="hidden py-2 pr-4 text-slate-500 lg:table-cell">
                    {r.claimBy ? dateShort(r.claimBy) : "—"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

const STEP_ICON: Record<string, typeof CheckCircle2> = {
  approved: CheckCircle2,
  rejected: XCircle,
  pending: Hourglass,
};

function OtClaims({ claims }: { claims: PayrollOtClaim[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-100" data-testid="pd-overtime-claims">
      <p className="flex items-center gap-2 bg-slate-50 px-4 py-2 text-xs font-bold text-slate-700">
        <ReceiptText size={14} /> Compensation claims and approvals
      </p>
      {claims.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-500">No claim was raised for this month's overtime yet.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {claims.map((c) => {
            const tone: Tone = c.status === "approved" ? "success" : c.status === "rejected" ? "danger" : "warning";
            return (
              <li key={c.id} className="space-y-2 px-4 py-3" data-testid={`pd-ot-claim-${c.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">{c.what ?? c.kindLabel}</p>
                    <p className="text-xs text-slate-500">
                      Raised by {c.raisedByRole === "employee" ? "the employee" : "HR"}
                      {c.requestedBy ? ` (${c.requestedBy})` : ""}
                      {c.createdAt ? ` · ${dateTime(c.createdAt)}` : ""}
                    </p>
                  </div>
                  <Chip tone={tone} className="font-bold">
                    {c.statusLabel ?? c.status}
                  </Chip>
                </div>
                {c.steps.length > 0 && (
                  <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    {c.steps.map((s, i) => {
                      const Icon = STEP_ICON[s.state ?? ""] ?? Circle;
                      return (
                        <li key={`${c.id}-${i}`} className="flex items-center gap-1.5">
                          {i > 0 && <span className="text-slate-300">→</span>}
                          <Icon
                            size={13}
                            className={cn(
                              s.state === "approved"
                                ? "text-emerald-600"
                                : s.state === "rejected"
                                  ? "text-rose-600"
                                  : s.state === "pending"
                                    ? "text-amber-600"
                                    : "text-slate-400",
                            )}
                          />
                          <span className="font-medium text-slate-700">{s.label}</span>
                          <span className="text-slate-500">
                            {s.state === "approved" || s.state === "rejected"
                              ? `${s.state}${s.by ? ` by ${s.by}` : ""}${s.at ? `, ${dateTime(s.at)}` : ""}`
                              : s.state === "pending"
                                ? "waiting"
                                : (s.state ?? "")}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {c.reviewComment && <p className="text-xs italic text-slate-500">“{c.reviewComment}”</p>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
