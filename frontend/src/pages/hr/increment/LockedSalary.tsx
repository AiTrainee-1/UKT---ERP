import { Link } from "wouter";
import { ArrowRight, Lock } from "lucide-react";
import {
  OTHERS_LABEL,
  OVERALL_LABEL,
  SHIFT_SALARY_LABEL,
  productionSplitOrDefault,
  type ProductionSplitJson,
} from "@/lib/production-split";
import { SPLIT_FIELDS, type SalaryBreakup } from "@/lib/salary-split";
import { cn } from "@/lib/utils";
import type { RevisionKind } from "./requests/api";
import { kindPath, rupees } from "./requests/logic";

/**
 * Owner 2026-12-04: the salary entered when an employee is created is fixed. After that it changes only through Promotion &
 * Increment (a request its approver approves), never on an edit form, a profile, Factory Employees or a bulk upload. The
 * server refuses a change anyway (409 salary_locked); this is what the forms show instead of the input. A salary that is
 * still empty can be filled in once.
 */
export const salaryIsSet = (amount: number | string | null | undefined): boolean =>
  amount != null && amount !== "" && Number(amount) > 0;

export const LOCKED_TEXT = "Fixed salary: it changes only through an approved Promotion & Increment request.";

export default function LockedSalary({
  kind,
  employeeId,
  amount,
  label,
  split,
  productionSplit,
  className,
  testId = "locked-salary",
}: {
  kind: RevisionKind;
  employeeId: number | null | undefined;
  amount: number | string | null | undefined;
  label?: string;
  /** The split to show under the amount (read-only), when there is one. */
  split?: Partial<SalaryBreakup> | null;
  /** Production: the Overall Shift Salary's two parts as the API sends them (null = nothing entered: whole rate). Shown
   *  only when given. */
  productionSplit?: ProductionSplitJson | null;
  className?: string;
  testId?: string;
}) {
  const production = kind === "production";
  const parts = split && !production ? SPLIT_FIELDS.filter((f) => Number(split[f.key] ?? 0) !== 0) : [];
  const shiftParts =
    production && productionSplit !== undefined ? productionSplitOrDefault(productionSplit, amount ?? null) : null;
  const notEntered = !!shiftParts && productionSplit?.recorded !== true;
  return (
    <div
      className={cn("space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3", className)}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] text-muted-foreground">{label ?? (production ? OVERALL_LABEL : "Salary")}</p>
          <p className="text-lg font-bold tabular-nums text-slate-900" data-testid={`${testId}-amount`}>
            {rupees(Number(amount))}
            {production && <span className="text-xs font-normal text-muted-foreground">/shift</span>}
          </p>
        </div>
        <Link
          href={kindPath(kind, employeeId ?? null)}
          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50"
          data-testid={`${testId}-link`}
        >
          Change through Promotion &amp; Increment <ArrowRight size={12} aria-hidden />
        </Link>
      </div>
      {parts.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4" data-testid={`${testId}-split`}>
          {parts.map((f) => (
            <div key={f.key} className="min-w-0">
              <dt className="truncate text-muted-foreground">{f.label}</dt>
              <dd className="tabular-nums text-slate-800">{rupees(Number(split?.[f.key] ?? 0))}</dd>
            </div>
          ))}
        </dl>
      )}
      {shiftParts && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4" data-testid={`${testId}-split`}>
          <div className="min-w-0">
            <dt className="truncate text-muted-foreground">{SHIFT_SALARY_LABEL}</dt>
            <dd className="tabular-nums text-slate-800">{rupees(Number(shiftParts.shiftSalary))}</dd>
          </div>
          <div className="min-w-0">
            <dt className="truncate text-muted-foreground">{OTHERS_LABEL}</dt>
            <dd className="tabular-nums text-slate-800">{rupees(Number(shiftParts.others))}</dd>
          </div>
          {notEntered && (
            <p className="col-span-2 self-end text-[11px] text-muted-foreground" data-testid={`${testId}-not-entered`}>
              Not entered: the whole rate is counted as the {SHIFT_SALARY_LABEL}.
            </p>
          )}
        </dl>
      )}
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Lock size={11} aria-hidden /> {LOCKED_TEXT}
      </p>
    </div>
  );
}
