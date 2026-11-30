import type { ReactNode } from "react";
import { Avatar } from "@/components/payroll/kit/parts";
import { cn } from "@/lib/utils";
import { Pill } from "@/pages/hr/settlement/table-kit";
import type { ClearanceStatus, ResignationRow, SettlementStatus } from "@/lib/api-client/custom-hooks";
import {
  CLEARANCE_LABEL,
  CLEARANCE_TONE,
  HANDOVER_LABEL,
  HANDOVER_TONE,
  HIDDEN_SALARY,
  SETTLEMENT_LABEL,
  SETTLEMENT_TONE,
  STAGE_LABEL,
  STAGE_TONE,
  employeeName,
} from "./logic";

// The small parts the Staff Offboarding pages share, in the HRMS house style (the All Employees table, the Staff Onboarding
// pages): stage pills from lib/statusTones, the avatar with the name over one muted line, the notice progress bar, the
// clearance chips. The form parts (select, field label, figure, details, the server's sentence) are Staff Onboarding's.
export { Detail, Figure, FormRow, NativeSelect, ServerProblem } from "../onboarding/parts";

export function StagePill({ stage, testId }: { stage: string; testId?: string }) {
  const tone = STAGE_TONE[stage as keyof typeof STAGE_TONE] ?? "neutral";
  return (
    <Pill tone={tone} testId={testId}>
      {STAGE_LABEL[stage as keyof typeof STAGE_LABEL] ?? stage}
    </Pill>
  );
}

export function OverduePill({ testId, children = "Overdue" }: { testId?: string; children?: ReactNode }) {
  return (
    <Pill tone="danger" testId={testId}>
      {children}
    </Pill>
  );
}

export function ClearancePill({ status, testId }: { status: ClearanceStatus; testId?: string }) {
  return (
    <Pill tone={CLEARANCE_TONE[status] ?? "neutral"} testId={testId}>
      {CLEARANCE_LABEL[status] ?? status}
    </Pill>
  );
}

export function SettlementPill({ status, testId }: { status: SettlementStatus | null | undefined; testId?: string }) {
  if (!status)
    return (
      <Pill tone="neutral" testId={testId}>
        Not prepared
      </Pill>
    );
  return (
    <Pill tone={SETTLEMENT_TONE[status] ?? "neutral"} testId={testId}>
      {SETTLEMENT_LABEL[status] ?? status}
    </Pill>
  );
}

export function HandoverPill({ status, testId }: { status: string | null | undefined; testId?: string }) {
  const s = status ?? "not_started";
  return (
    <Pill tone={HANDOVER_TONE[s] ?? "neutral"} testId={testId}>
      Handover {(HANDOVER_LABEL[s] ?? s).toLowerCase()}
    </Pill>
  );
}

/** The "Hidden: needs salary access" note where an amount would be. */
export function SalaryHidden({ testId, className }: { testId?: string; className?: string }) {
  return (
    <span className={cn("text-xs font-medium text-slate-500", className)} data-testid={testId}>
      {HIDDEN_SALARY}
    </span>
  );
}

/** The employee: initials, the name, then the RES number and the code on one muted line. */
export function EmployeeCell({ row, extra }: { row: ResignationRow; extra?: ReactNode }) {
  const name = employeeName(row);
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={name} size={32} />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-slate-900">{name}</p>
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-mono">{row.refNo}</span>
          {row.employee?.code ? (
            <span>
              {" "}
              · <span className="font-mono">{row.employee.code}</span>
            </span>
          ) : null}
        </p>
        {extra}
      </div>
    </div>
  );
}

/** The notice period as a bar: served / total, the percentage on the right. */
export function NoticeBar({
  percent,
  served,
  days,
  testId,
  className,
}: {
  percent: number;
  served: number;
  days: number;
  testId?: string;
  className?: string;
}) {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className={cn("min-w-0", className)} data-testid={testId}>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="tabular-nums">
          {served} of {days} {days === 1 ? "day" : "days"}
        </span>
        <span
          className="font-semibold tabular-nums text-slate-700"
          data-testid={testId ? `${testId}-percent` : undefined}
        >
          {p}%
        </span>
      </div>
      <div
        className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={p}
        aria-label="Notice served"
      >
        <div
          className={cn("h-full rounded-full", p >= 100 ? "bg-emerald-500" : "bg-[#006496]")}
          style={{ width: `${p}%` }}
        />
      </div>
    </div>
  );
}

const CHIP: Record<ClearanceStatus, string> = {
  pending: "border-amber-200 bg-amber-50 text-amber-800",
  cleared: "border-emerald-200 bg-emerald-50 text-emerald-800",
  issue_found: "border-red-200 bg-red-50 text-red-800",
  not_applicable: "border-slate-200 bg-slate-50 text-slate-500",
};

/** A row's departments as small chips coloured by their answer (the Clearance board). */
export function ClearanceChips({
  tasks,
  testId,
}: {
  tasks: { id: number; deptKey: string; label: string; status: ClearanceStatus }[];
  testId?: string;
}) {
  if (tasks.length === 0) return <span className="text-xs text-muted-foreground">No clearance tasks yet</span>;
  return (
    <ul className="flex flex-wrap gap-1" data-testid={testId}>
      {tasks.map((t) => (
        <li
          key={t.id}
          className={cn("whitespace-nowrap rounded-lg border px-1.5 py-0.5 text-[11px] font-semibold", CHIP[t.status])}
          title={`${t.label}: ${CLEARANCE_LABEL[t.status] ?? t.status}`}
          data-testid={testId ? `${testId}-${t.deptKey}` : undefined}
          data-status={t.status}
        >
          {t.label}
        </li>
      ))}
    </ul>
  );
}
