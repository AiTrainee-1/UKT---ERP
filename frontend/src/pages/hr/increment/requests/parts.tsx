import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import {
  OTHERS_LABEL,
  OVERALL_LABEL,
  SHIFT_SALARY_LABEL,
  productionSplitOrDefault,
  type ProductionSplitValues,
} from "@/lib/production-split";
import { SPLIT_FIELDS, type SplitKey } from "@/lib/salary-split";
import { cn } from "@/lib/utils";
import { Pill } from "@/pages/hr/settlement/table-kit";
import type { RevisionKind, RevisionStatus, ShiftSplit, Split } from "./api";
import { STATUS_TONE, STATUS_WORD, changeText, rupees, unitSuffix } from "./logic";

/** A request's status as the shared pill (lib/statusTones). */
export function StatusPill({
  status,
  label,
  testId,
}: {
  status: RevisionStatus;
  label?: string | null;
  testId?: string;
}) {
  return (
    <Pill tone={STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {label || STATUS_WORD[status] || status}
    </Pill>
  );
}

/** "₹20,000.00 → ₹22,000.00" with the unit, right-aligned in tabular figures. */
export function AmountChange({
  from,
  to,
  unit,
  changeAmount,
  changePercent,
  className,
}: {
  from: number | null;
  to: number;
  unit: "month" | "shift";
  changeAmount: number;
  changePercent: number | null;
  className?: string;
}) {
  const up = changeAmount > 0;
  const down = changeAmount < 0;
  return (
    <div className={cn("whitespace-nowrap text-right leading-tight", className)}>
      <p className="text-sm tabular-nums">
        <span className="text-muted-foreground">{rupees(from)}</span>
        <ArrowRight size={12} className="mx-1 inline text-slate-400" aria-label="becomes" />
        <span className="font-semibold text-slate-900">{rupees(to)}</span>
        {unit === "shift" && <span className="text-xs text-muted-foreground">{unitSuffix(unit)}</span>}
      </p>
      <p
        className={cn(
          "mt-0.5 text-[11px] font-semibold tabular-nums",
          up ? "text-emerald-700" : down ? "text-red-600" : "text-muted-foreground",
        )}
      >
        {changeAmount === 0 ? "Amount unchanged" : changeText(changeAmount, changePercent)}
      </p>
    </div>
  );
}

/** Production (owner 2026-12-05): the Per-Day Shift Salary and Others, now beside new; the total is the Overall Shift
 *  Salary. A side with no split recorded counts its whole amount as the Per-Day Shift Salary. */
function ShiftSplitCompare({
  before,
  after,
  testId,
}: {
  before: ProductionSplitValues | null;
  after: ProductionSplitValues | null;
  testId: string;
}) {
  const rows: { key: keyof ProductionSplitValues; label: string }[] = [
    { key: "shiftSalary", label: SHIFT_SALARY_LABEL },
    { key: "others", label: OTHERS_LABEL },
  ];
  const cell = (s: ProductionSplitValues | null, key: keyof ProductionSplitValues) =>
    s ? rupees(Number(s[key] || 0)) : "—";
  const total = (s: ProductionSplitValues | null) =>
    s ? Math.round((Number(s.shiftSalary || 0) + Number(s.others || 0)) * 100) / 100 : null;
  return (
    <div className="overflow-hidden rounded-xl border" data-testid={testId}>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium">Component</th>
            <th className="px-3 py-2 text-right font-medium">Now</th>
            <th className="px-3 py-2 text-right font-medium">New</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map(({ key, label }) => {
            const changed = Number(before?.[key] || 0) !== Number(after?.[key] || 0);
            return (
              <tr key={key} data-testid={`${testId}-${key}`}>
                <td className="px-3 py-1.5 text-slate-700">{label}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{cell(before, key)}</td>
                <td
                  className={cn(
                    "px-3 py-1.5 text-right tabular-nums",
                    changed ? "font-semibold text-slate-900" : "text-slate-700",
                  )}
                >
                  {cell(after, key)}
                </td>
              </tr>
            );
          })}
          <tr className="bg-slate-50/70 font-semibold" data-testid={`${testId}-overall`}>
            <td className="px-3 py-1.5">{OVERALL_LABEL}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{rupees(total(before))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{rupees(total(after))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** The current split beside the new one, component by component (a row only where either has an amount). Production:
 *  the Per-Day Shift Salary and Others (`beforeAmount` / `afterAmount` stand in when a side has no split recorded). */
export function SplitCompare({
  before: rawBefore,
  after: rawAfter,
  testId = "split-compare",
  kind = "staff",
  beforeAmount = null,
  afterAmount = null,
}: {
  before: Split | ShiftSplit | null;
  after: Split | ShiftSplit | null;
  testId?: string;
  kind?: RevisionKind;
  beforeAmount?: number | null;
  afterAmount?: number | null;
}) {
  if (kind === "production") {
    const shiftBefore = productionSplitOrDefault(rawBefore, beforeAmount);
    const shiftAfter = productionSplitOrDefault(rawAfter, afterAmount);
    if (!shiftBefore && !shiftAfter) return null;
    return <ShiftSplitCompare before={shiftBefore} after={shiftAfter} testId={testId} />;
  }
  const before = rawBefore as Split | null;
  const after = rawAfter as Split | null;
  if (!before && !after) return null;
  const rows = SPLIT_FIELDS.filter(({ key }) => Number(before?.[key] ?? 0) !== 0 || Number(after?.[key] ?? 0) !== 0);
  const total = (s: Split | null) => (s ? SPLIT_FIELDS.reduce((n, f) => n + Number(s[f.key] ?? 0), 0) : null);
  const cell = (s: Split | null, key: SplitKey) => (s ? rupees(Number(s[key] ?? 0)) : "—");
  return (
    <div className="overflow-hidden rounded-xl border" data-testid={testId}>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium">Component</th>
            <th className="px-3 py-2 text-right font-medium">Now</th>
            <th className="px-3 py-2 text-right font-medium">New</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map(({ key, label }) => {
            const changed = Number(before?.[key] ?? 0) !== Number(after?.[key] ?? 0);
            return (
              <tr key={key} data-testid={`${testId}-${key}`}>
                <td className="px-3 py-1.5 text-slate-700">{label}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{cell(before, key)}</td>
                <td
                  className={cn(
                    "px-3 py-1.5 text-right tabular-nums",
                    changed ? "font-semibold text-slate-900" : "text-slate-700",
                  )}
                >
                  {cell(after, key)}
                </td>
              </tr>
            );
          })}
          <tr className="bg-slate-50/70 font-semibold">
            <td className="px-3 py-1.5">Total</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{rupees(total(before))}</td>
            <td className="px-3 py-1.5 text-right tabular-nums">{rupees(total(after))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** A label over a value, for the detail sheet. */
export function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-800" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}
