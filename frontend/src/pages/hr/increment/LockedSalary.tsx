import { Link } from "wouter";
import { ArrowRight, Lock } from "lucide-react";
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
  className,
  testId = "locked-salary",
}: {
  kind: RevisionKind;
  employeeId: number | null | undefined;
  amount: number | string | null | undefined;
  label?: string;
  /** The split to show under the amount (read-only), when there is one. */
  split?: Partial<SalaryBreakup> | null;
  className?: string;
  testId?: string;
}) {
  const production = kind === "production";
  const parts = split ? SPLIT_FIELDS.filter((f) => Number(split[f.key] ?? 0) !== 0) : [];
  return (
    <div
      className={cn("space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3", className)}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] text-muted-foreground">{label ?? (production ? "Salary per shift" : "Salary")}</p>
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
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Lock size={11} aria-hidden /> {LOCKED_TEXT}
      </p>
    </div>
  );
}
