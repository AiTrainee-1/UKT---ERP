import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { cn } from "@/lib/utils";
import { Pill } from "@/pages/hr/settlement/table-kit";
import type { DocumentStatus, OnboardingCandidateRow, SectionStatus } from "@/lib/api-client/custom-hooks";
import {
  DOCUMENT_STATUS_LABEL,
  DOCUMENT_STATUS_TONE,
  SECTION_STATUS_LABEL,
  SECTION_STATUS_TONE,
  STATUS_LABEL,
  STATUS_TONE,
  candidateName,
} from "./logic";

// The small parts the Staff Onboarding pages share, in the HRMS house style (the All Employees table, the Loan & Advance
// table kit): status pills from lib/statusTones, the avatar with the name over one muted line, a native select dressed
// like the other filters, a quiet field label.

export function StatusPill({ status, testId }: { status: string; testId?: string }) {
  const tone = STATUS_TONE[status as keyof typeof STATUS_TONE] ?? "neutral";
  return (
    <Pill tone={tone} testId={testId}>
      {STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? status}
    </Pill>
  );
}

export function OverduePill({ testId }: { testId?: string }) {
  return (
    <Pill tone="danger" testId={testId}>
      Overdue
    </Pill>
  );
}

export function DocumentStatusPill({ status, testId }: { status: DocumentStatus; testId?: string }) {
  return (
    <Pill tone={DOCUMENT_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {DOCUMENT_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

export function SectionStatusPill({ status, testId }: { status: SectionStatus; testId?: string }) {
  return (
    <Pill tone={SECTION_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {SECTION_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

/** The candidate: initials, the name, then the onboarding number and the email on one muted line. */
export function CandidateCell({ row, extra }: { row: OnboardingCandidateRow; extra?: ReactNode }) {
  const name = candidateName(row);
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={name} size={32} />
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
          <span className="truncate">{name}</span>
          {row.rejoining && (
            <span title="Possible rejoiner: an employee with the same mobile, email or Aadhaar exists">
              <AlertTriangle size={13} className="shrink-0 text-amber-500" aria-label="Possible rejoiner" />
            </span>
          )}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-mono">{row.refNo}</span>
          {row.email ? <span> · {row.email}</span> : null}
        </p>
        {extra}
      </div>
    </div>
  );
}

/** A native select dressed like the HRMS filters (h-9, rounded-xl). */
export function NativeSelect({
  value,
  onChange,
  label,
  children,
  testId,
  className,
  disabled,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  children: ReactNode;
  testId?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      disabled={disabled}
      className={cn(
        "h-9 min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 outline-none focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/15 disabled:opacity-60",
        className,
      )}
      data-testid={testId}
    >
      {children}
    </select>
  );
}

/** A label over its control, with the problem under it (the forms of these pages). */
export function FormRow({
  label,
  htmlFor,
  required,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <label htmlFor={htmlFor} className="block text-xs font-semibold text-slate-600">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-slate-500">{hint}</p>
      ) : null}
    </div>
  );
}

/** A figure of the candidate header (Profile completion 100%, Documents verified 8/10 ...). */
export function Figure({
  label,
  value,
  sub,
  testId,
  tone = "slate",
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  testId?: string;
  tone?: "slate" | "emerald" | "amber" | "blue" | "violet";
}) {
  const tones = {
    slate: "bg-slate-50 text-slate-800",
    emerald: "bg-emerald-50 text-emerald-800",
    amber: "bg-amber-50 text-amber-800",
    blue: "bg-blue-50 text-blue-800",
    violet: "bg-violet-50 text-violet-800",
  } as const;
  return (
    <div className={cn("min-w-0 rounded-2xl px-3.5 py-2.5", tones[tone])} data-testid={testId}>
      <p className="text-[11px] font-medium opacity-70">{label}</p>
      <p className="text-lg font-black leading-tight tabular-nums" data-testid={testId ? `${testId}-value` : undefined}>
        {value}
      </p>
      {sub && <p className="mt-0.5 truncate text-[11px] opacity-70">{sub}</p>}
    </div>
  );
}

/** A label / value pair of a details card. */
export function Detail({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-800 [overflow-wrap:anywhere]">{children || "—"}</dd>
    </div>
  );
}

/** The red line under a form or dialog with the server's own sentence (and the reasons it listed). */
export function ServerProblem({ text, reasons, testId }: { text: string | null; reasons?: string[]; testId?: string }) {
  if (!text) return null;
  return (
    <div role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid={testId}>
      <p>{text}</p>
      {reasons && reasons.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
          {reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
