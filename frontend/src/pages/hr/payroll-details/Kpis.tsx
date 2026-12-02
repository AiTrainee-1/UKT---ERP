import { CalendarCheck, Coins, Factory, MinusCircle, TrendingUp, Wallet } from "lucide-react";
import { KpiTile } from "@/components/payroll/kit/parts";
import { inr, inr2 } from "@/components/payroll/kit/format";
import type { PayrollDetails, PayrollKind } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import type { Accent } from "./accent";
import { LoanTile, loanCardsOf } from "./LoanCards";
import { DetailRow, DetailTile } from "./DetailTile";
import {
  daysBreakdown,
  deductionParts,
  grossLine,
  latePermissionDeductions,
  netBridge,
  trimNumber,
  workTile,
} from "./logic";

/**
 * The dashboard of one payroll, left to right: the employee's monthly salary (staff), the gross earned for the days paid, what
 * one day (or shift) pays, the deductions and the days or shifts worked. (The Issues tile went with the Issues section,
 * owner 2026-11-24.) The net payable is the last figure of the gross-to-net bar under the tiles. Staff payrolls have their own
 * tiles (StaffKpiStrip, owner 2026-12-02); a production payroll keeps these.
 */
export function KpiStrip({ details, kind }: { details: PayrollDetails; kind: PayrollKind; accent: Accent }) {
  if (kind === "staff") return <StaffKpiStrip details={details} />;
  const { money } = details;
  const work = workTile(details, kind);
  // What one shift pays: the salary the period was worked out from, shown on its own
  const perDay = perDayTile(details, kind, work.outOf, work.holidaysPaid);
  const deductionShare = money.gross > 0 ? Math.round((money.deductions / money.gross) * 1000) / 10 : 0;
  const count = 3 + (perDay ? 1 : 0);
  const layout = stripLayout(count, false);

  return (
    <div className={cn("grid gap-3", layout.grid)} data-testid="pd-kpis" data-tiles={count}>
      <KpiTile
        label="Gross"
        value={inr(money.gross)}
        sub={details.employee.salaryPerShift ? `at ${inr(details.employee.salaryPerShift)} a shift` : undefined}
        icon={TrendingUp}
        tone="bg-blue-50 text-blue-800"
        testId="pd-kpi-gross"
      />
      {perDay && (
        <KpiTile
          label={perDay.label}
          value={perDay.value}
          sub={perDay.sub}
          icon={Coins}
          tone="bg-violet-50 text-violet-800"
          testId="pd-kpi-perday"
        />
      )}
      <KpiTile
        label="Deductions"
        value={inr(money.deductions)}
        sub={money.gross > 0 ? `${deductionShare}% of gross` : undefined}
        icon={MinusCircle}
        tone="bg-red-50 text-red-800"
        testId="pd-kpi-deductions"
      />
      <KpiTile
        label={work.label}
        value={work.value}
        sub={work.sub || undefined}
        icon={Factory}
        tone="bg-sky-50 text-sky-800"
        testId="pd-kpi-days"
      />
    </div>
  );
}

/**
 * The staff tiles (owner 2026-12-02, in the look of the owner's mock-up: DetailTile): Monthly salary (its two portions),
 * Gross (days paid), Per day salary (salary / days), Deductions (late attendance + permissions only), Days worked (working
 * days, actually worked, holidays, paid leave, loss of pay) and, when there are, the Salary Advance and the Term Loan:
 * 5, 6 or 7 tiles in one row on a wide screen (stripLayout).
 */
function StaffKpiStrip({ details }: { details: PayrollDetails }) {
  const { money } = details;
  const work = workTile(details, "staff");
  const perDay = perDayTile(details, "staff", work.outOf, work.holidaysPaid);
  const monthly = money.monthlySalary;
  const days = daysBreakdown(details);
  const latePermission = latePermissionDeductions(details);
  const loans = loanCardsOf(details);
  const base = 3 + [monthly, perDay].filter(Boolean).length;
  const count = base + loans.length;
  const layout = stripLayout(count, !!monthly && !!perDay);
  const teal = "text-teal-700";

  return (
    <div className={cn("grid gap-3 2xl:gap-4", layout.grid)} data-testid="pd-kpis" data-tiles={count}>
      {monthly ? (
        <DetailTile
          label="Monthly salary"
          value={inr(monthly)}
          rows={
            details.salary ? (
              <div className="space-y-1.5" data-testid="pd-kpi-salary-parts">
                <DetailRow label="First portion" value={inr(details.salary.firstPortion.full)} />
                <DetailRow label="Second portion" value={inr(details.salary.secondPortion.full)} />
              </div>
            ) : (
              <DetailRow label="For the month" value="Full salary" />
            )
          }
          icon={Wallet}
          theme="violet"
          className={layout.salary}
          testId="pd-kpi-salary"
        />
      ) : null}
      <DetailTile
        label="Gross"
        value={inr(money.gross)}
        rows={
          work.outOf ? (
            <div className="space-y-1.5" data-testid="pd-kpi-gross-parts" title={grossLine(work)}>
              <DetailRow label="Days paid" value={`${work.paid ?? work.value} of ${work.outOf}`} />
              {work.paidHolidays > 0 && <DetailRow label="Holidays paid" value={String(work.paidHolidays)} />}
            </div>
          ) : undefined
        }
        icon={TrendingUp}
        theme="blue"
        testId="pd-kpi-gross"
      />
      {perDay && (
        <DetailTile
          label={perDay.label}
          value={perDay.value}
          rows={
            monthly && work.outOf ? (
              <div className="space-y-1.5" data-testid="pd-kpi-perday-parts" title={perDay.sub}>
                <DetailRow label="Monthly salary" value={inr(monthly)} />
                <DetailRow label="Divided by" value={`${work.outOf} days`} />
              </div>
            ) : undefined
          }
          icon={Coins}
          theme="fuchsia"
          testId="pd-kpi-perday"
        />
      )}
      {/* only what late attendance and permissions took off: the salary advance and the term loan have tiles of their
          own, PF / ESI / TDS its own section */}
      <DetailTile
        label="Deductions"
        value={inr(latePermission.total)}
        rows={
          <div className="space-y-1.5" data-testid="pd-kpi-deductions-parts">
            <DetailRow label="Late attendance" value={inr(latePermission.late)} testId="pd-kpi-deductions-late" />
            <DetailRow
              label="Permissions"
              value={inr(latePermission.permission)}
              testId="pd-kpi-deductions-permission"
            />
          </div>
        }
        icon={MinusCircle}
        theme="red"
        testId="pd-kpi-deductions"
      />
      <DetailTile
        label="Days worked"
        value={
          <>
            {days.worked === null ? "—" : trimNumber(days.worked)}
            {days.company !== null && (
              <span className="text-lg font-extrabold text-teal-600/80"> / {trimNumber(days.company)}</span>
            )}
          </>
        }
        rows={
          <div className="space-y-1.5" data-testid="pd-kpi-days-breakdown">
            {days.company !== null && (
              <DetailRow
                label="Working days"
                value={trimNumber(days.company)}
                testId="pd-kpi-company-days"
                valueClassName={teal}
              />
            )}
            <DetailRow
              label="Actually worked"
              value={days.worked === null ? "—" : trimNumber(days.worked)}
              testId="pd-kpi-worked-days"
              valueClassName={teal}
            />
            <DetailRow
              label={days.company !== null ? "Holidays (included)" : "Holidays"}
              value={trimNumber(days.holidays)}
              testId="pd-kpi-holidays"
              valueClassName={teal}
            />
            {days.paidLeave > 0 && (
              <DetailRow
                label="Paid leave"
                value={trimNumber(days.paidLeave)}
                testId="pd-kpi-paid-leave"
                valueClassName={teal}
              />
            )}
            {days.lop > 0 && (
              <DetailRow label="Loss of pay" value={trimNumber(days.lop)} testId="pd-kpi-lop" valueClassName={teal} />
            )}
          </div>
        }
        icon={CalendarCheck}
        theme="teal"
        className={layout.days}
        testId="pd-kpi-days"
      />
      {loans.map((card) => (
        <LoanTile key={card.type} card={card} />
      ))}
    </div>
  );
}

/**
 * The grid of the dashboard tiles (owner 2026-12-02: "5 cards with no Salary Advance or Term Loan, 6 with one, 7 with
 * both, no empty spaces"). A wide screen shows them in ONE row of 5, 6 or 7 (seven from 2xl: below it seven tiles are too
 * narrow for their figures). Smaller screens use rows that are always full: the monthly salary takes a whole row when the
 * count needs it, and with seven tiles on a laptop Days worked takes two cells (4 + 4). `standard` = the staff set
 * (monthly salary and per-day rate both there); anything else keeps the plain responsive grid.
 */
export function stripLayout(count: number, standard: boolean): { grid: string; salary: string; days: string } {
  if (standard && count === 7) {
    return {
      grid: "grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-7",
      salary: "col-span-2 sm:col-span-3 xl:col-span-1",
      days: "xl:col-span-2 2xl:col-span-1",
    };
  }
  if (standard && count === 6) {
    return { grid: "grid-cols-2 sm:grid-cols-3 xl:grid-cols-6", salary: "", days: "" };
  }
  if (standard && count === 5) {
    return { grid: "grid-cols-2 xl:grid-cols-5", salary: "col-span-2 xl:col-span-1", days: "" };
  }
  const wide =
    count >= 7
      ? "xl:grid-cols-7"
      : count === 6
        ? "xl:grid-cols-6"
        : count === 5
          ? "xl:grid-cols-5"
          : count === 4
            ? "xl:grid-cols-4"
            : "xl:grid-cols-3";
  return { grid: cn("grid-cols-2 sm:grid-cols-3", wide), salary: "col-span-2 sm:col-span-1", days: "" };
}

/**
 * The "per day salary" card: a staff payroll's daily rate (the monthly salary over the month's working days, which is what
 * every paid day is worth) or a production payroll's salary per shift. Null when the payroll has no such rate (an old one).
 */
export function perDayTile(
  details: PayrollDetails,
  kind: PayrollKind,
  workingDays: string | null,
  holidaysIncluded = false,
): { label: string; value: string; sub: string | undefined } | null {
  if (kind === "production") {
    const rate = details.employee.salaryPerShift;
    return rate ? { label: "Salary per shift", value: inr2(rate), sub: "paid for each shift worked" } : null;
  }
  const { monthlySalary, dailyRate } = details.money;
  const rate =
    dailyRate ?? (monthlySalary && workingDays && Number(workingDays) > 0 ? monthlySalary / Number(workingDays) : null);
  if (!rate) return null;
  return {
    label: "Per day salary",
    value: inr2(rate),
    sub:
      monthlySalary && workingDays
        ? holidaysIncluded
          ? `${inr(monthlySalary)} over ${workingDays} days, holidays included`
          : `${inr(monthlySalary)} over ${workingDays} working days`
        : "paid for each day worked",
  };
}

/** Gross -> Deductions -> Net as one bar: how much of the gross went on deductions, and what is left to pay. */
export function NetBridge({ details, kind = "staff" }: { details: PayrollDetails; kind?: PayrollKind }) {
  const { money } = details;
  const bridge = netBridge(money);
  const summary = `Gross ${inr2(money.gross)}, deductions ${inr2(money.deductions)}, net payable ${inr2(money.net)}`;
  // staff (owner 2026-12-02): the deductions by kind, so the salary advance and the term loan are never lumped in
  const parts = kind === "staff" ? deductionParts(details) : null;
  return (
    <div className="clay-card rounded-2xl border border-slate-100 px-5 py-4" data-testid="pd-net-bridge">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-sm font-bold text-gray-900">From gross to net</h3>
        <p className="text-xs text-muted-foreground" data-testid="pd-net-bridge-text">
          Gross <strong className="tabular-nums text-slate-700">{inr2(money.gross)}</strong>
          {parts && parts.length > 0 ? (
            parts.map((p) => (
              <span key={p.key} data-testid={`pd-bridge-part-${p.key}`}>
                {p.amount < 0 ? ` + ${p.label} ` : ` - ${p.label} `}
                <strong className="tabular-nums text-red-700">{inr2(Math.abs(p.amount))}</strong>
              </span>
            ))
          ) : (
            <>
              {" - deductions "}
              <strong className="tabular-nums text-red-700">{inr2(money.deductions)}</strong>
            </>
          )}
          {bridge.bonus ? (
            <>
              {" + bonus "}
              <strong className="tabular-nums text-emerald-700">{inr2(bridge.bonus)}</strong>
            </>
          ) : null}
          {bridge.other ? (
            <>
              {bridge.other > 0 ? " + " : " - "}
              {bridge.otherIsOvertime ? "overtime " : "other adjustments "}
              <strong className="tabular-nums text-slate-700">{inr2(Math.abs(bridge.other))}</strong>
            </>
          ) : null}
          {" = net "}
          <strong className="tabular-nums text-emerald-700">{inr2(money.net)}</strong>
        </p>
      </div>
      <div
        className="mt-3 flex h-4 w-full overflow-hidden rounded-full bg-slate-100"
        role="img"
        aria-label={summary}
        data-testid="pd-net-bridge-bar"
      >
        <div
          className="h-full bg-emerald-500 transition-[width]"
          style={{ width: `${bridge.netPct}%` }}
          data-testid="pd-bridge-net"
        />
        <div
          className="h-full bg-red-400 transition-[width]"
          style={{ width: `${bridge.deductionsPct}%` }}
          data-testid="pd-bridge-deductions"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-500" /> Net payable {Math.round(bridge.netPct * 10) / 10}%
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-red-400" /> Deductions {Math.round(bridge.deductionsPct * 10) / 10}%
        </span>
      </div>
    </div>
  );
}
