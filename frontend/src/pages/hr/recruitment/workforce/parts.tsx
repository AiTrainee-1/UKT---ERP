import { Fragment, type ReactNode } from "react";
import { Bot, Cpu, Star } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { cn } from "@/lib/utils";
import { Pill } from "@/pages/hr/settlement/table-kit";
import type {
  ApplicantRow,
  ApplicantStage,
  HeadcountRow,
  InterviewStatus,
  OpeningStatus,
  RequisitionPriority,
  RequisitionStatus,
  ScreeningEngine,
  ScreeningRecommendation,
} from "@/lib/api-client/custom-hooks";
import {
  HEADCOUNT_STATUS_TONE,
  HIDDEN_SALARY,
  INTERVIEW_STATUS_LABEL,
  INTERVIEW_STATUS_TONE,
  OPENING_STATUS_LABEL,
  OPENING_STATUS_TONE,
  PRIORITY_LABEL,
  PRIORITY_TONE,
  RECOMMENDATION_LABEL,
  RECOMMENDATION_TONE,
  REQUISITION_STATUS_LABEL,
  REQUISITION_STATUS_TONE,
  SCORE_BAND_CLASS,
  STAGE_LABEL,
  STAGE_TONE,
  boldRuns,
  gapText,
  notConfigured,
  parseRichText,
  scoreBand,
  sourceLabel,
} from "./logic";

// The small parts the Recruitment & Workforce pages share, in the HRMS house style (the All Employees table, the Loan &
// Advance table kit, Staff Onboarding's parts): status pills from lib/statusTones, the avatar with the name over one muted
// line, the AI score chip, the engine badge, the salary-hidden note and the job description's markdown-lite.

export { Detail, Figure, FormRow, NativeSelect, ServerProblem } from "../onboarding/parts";

export function RequisitionStatusPill({ status, testId }: { status: RequisitionStatus | string; testId?: string }) {
  const s = status as RequisitionStatus;
  return (
    <Pill tone={REQUISITION_STATUS_TONE[s] ?? "neutral"} testId={testId}>
      {REQUISITION_STATUS_LABEL[s] ?? status}
    </Pill>
  );
}

export function PriorityPill({ priority, testId }: { priority: RequisitionPriority | string; testId?: string }) {
  const p = priority as RequisitionPriority;
  return (
    <Pill tone={PRIORITY_TONE[p] ?? "neutral"} testId={testId}>
      {PRIORITY_LABEL[p] ?? priority}
    </Pill>
  );
}

export function OpeningStatusPill({ status, testId }: { status: OpeningStatus | string; testId?: string }) {
  const s = (status === "open" ? "published" : status) as OpeningStatus;
  return (
    <Pill tone={OPENING_STATUS_TONE[s] ?? "neutral"} testId={testId}>
      {OPENING_STATUS_LABEL[s] ?? status}
    </Pill>
  );
}

export function StagePill({ stage, testId }: { stage: ApplicantStage | string; testId?: string }) {
  const s = stage as ApplicantStage;
  return (
    <Pill tone={STAGE_TONE[s] ?? "neutral"} testId={testId}>
      {STAGE_LABEL[s] ?? stage}
    </Pill>
  );
}

export function InterviewStatusPill({ status, testId }: { status: InterviewStatus | string; testId?: string }) {
  const s = status as InterviewStatus;
  return (
    <Pill tone={INTERVIEW_STATUS_TONE[s] ?? "neutral"} testId={testId}>
      {INTERVIEW_STATUS_LABEL[s] ?? status}
    </Pill>
  );
}

export function RecommendationPill({ value, testId }: { value: ScreeningRecommendation | null; testId?: string }) {
  if (!value) return null;
  return (
    <Pill tone={RECOMMENDATION_TONE[value] ?? "neutral"} testId={testId}>
      {RECOMMENDATION_LABEL[value] ?? value}
    </Pill>
  );
}

/** A headcount row's verdict: Short by 3 / Balanced / Over by 1, or Not set. */
export function GapPill({
  row,
  testId,
}: {
  row: Pick<HeadcountRow, "gap" | "status" | "positionId" | "sanctioned">;
  testId?: string;
}) {
  if (notConfigured(row))
    return (
      <Pill tone="neutral" testId={testId}>
        Not set
      </Pill>
    );
  const status = row.status ?? (row.gap > 0 ? "short" : row.gap < 0 ? "over" : "balanced");
  return (
    <Pill tone={HEADCOUNT_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {gapText(row.gap)}
    </Pill>
  );
}

/** The AI score as a small ringed chip (green 70+, amber 45+, red below); a dash before any screening. */
export function ScoreChip({
  score,
  testId,
  size = "sm",
}: {
  score: number | null | undefined;
  testId?: string;
  size?: "sm" | "lg";
}) {
  if (score == null)
    return (
      <span className="text-xs text-muted-foreground" data-testid={testId}>
        Not screened
      </span>
    );
  const rounded = Math.round(score);
  return (
    <span
      className={cn(
        "inline-flex items-center justify-center rounded-full font-black tabular-nums ring-1",
        SCORE_BAND_CLASS[scoreBand(rounded)],
        size === "lg" ? "h-16 w-16 text-2xl" : "h-7 min-w-[2.25rem] px-1.5 text-xs",
      )}
      title={`AI score ${rounded} of 100`}
      data-testid={testId}
    >
      {rounded}
    </span>
  );
}

/** Which engine scored it: Gemini (blended with the local score) or the local engine alone. */
export function EngineBadge({
  engine,
  model,
  testId,
}: {
  engine: ScreeningEngine | null | undefined;
  model?: string | null;
  testId?: string;
}) {
  if (!engine) return null;
  const ai = engine === "gemini";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold",
        ai ? "border-violet-200 bg-violet-50 text-violet-700" : "border-slate-200 bg-slate-50 text-slate-600",
      )}
      title={
        ai
          ? `Scored with Gemini${model ? ` (${model})` : ""}, blended with the local score`
          : "Scored by the local engine only"
      }
      data-testid={testId}
    >
      {ai ? <Bot size={11} aria-hidden /> : <Cpu size={11} aria-hidden />}
      {ai ? "Gemini AI" : "Local engine"}
    </span>
  );
}

/** "Hidden: needs salary access" where an amount would be. */
export function SalaryHidden({ testId, className }: { testId?: string; className?: string }) {
  return (
    <span className={cn("text-xs font-medium text-slate-500", className)} data-testid={testId}>
      {HIDDEN_SALARY}
    </span>
  );
}

/** Five stars (read only, or a picker when `onChange`). */
export function Stars({
  value,
  onChange,
  testId,
  disabled,
}: {
  value: number | null | undefined;
  onChange?: (value: number) => void;
  testId?: string;
  disabled?: boolean;
}) {
  const v = value ?? 0;
  return (
    <span className="inline-flex items-center gap-0.5" data-testid={testId} aria-label={`Rating ${v} of 5`}>
      {[1, 2, 3, 4, 5].map((n) =>
        onChange ? (
          <button
            key={n}
            type="button"
            disabled={disabled}
            onClick={() => n !== v && onChange(n)}
            aria-pressed={n === v}
            className="rounded p-0.5 text-amber-400 hover:scale-110 disabled:opacity-50"
            aria-label={`${n} star${n === 1 ? "" : "s"}`}
            data-testid={testId ? `${testId}-${n}` : undefined}
          >
            <Star size={15} className={n <= v ? "fill-current" : "text-slate-300"} aria-hidden />
          </button>
        ) : (
          <Star key={n} size={13} className={n <= v ? "fill-current text-amber-400" : "text-slate-300"} aria-hidden />
        ),
      )}
    </span>
  );
}

/** The applicant: initials, the name, then the opening (or the email) on one muted line. */
export function ApplicantCell({ row, extra }: { row: ApplicantRow; extra?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={row.name} size={32} />
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
          <span className="truncate">{row.name}</span>
          {row.duplicateOf && (
            <span
              className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-800"
              title={`Also applied as ${row.duplicateOf.name}${row.duplicateOf.openingTitle ? ` for ${row.duplicateOf.openingTitle}` : ""}`}
            >
              Duplicate?
            </span>
          )}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {[row.email || row.phone, sourceLabel(row.source)].filter(Boolean).join(" · ")}
        </p>
        {extra}
      </div>
    </div>
  );
}

/** A tile of figures (the headcount totals, the dashboard's workforce). */
export function Tile({
  label,
  value,
  sub,
  tone = "slate",
  testId,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: "slate" | "emerald" | "amber" | "blue" | "violet" | "red";
  testId?: string;
}) {
  const tones = {
    slate: "text-slate-900",
    emerald: "text-emerald-700",
    amber: "text-amber-700",
    blue: "text-[#006496]",
    violet: "text-violet-700",
    red: "text-red-600",
  } as const;
  return (
    <div className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white px-3.5 py-3" data-testid={testId}>
      <p className="truncate text-[11px] font-semibold text-slate-500">{label}</p>
      <p
        className={cn("mt-0.5 text-2xl font-black leading-tight tabular-nums", tones[tone])}
        data-testid={testId ? `${testId}-value` : undefined}
      >
        {value}
      </p>
      {sub && <p className="mt-0.5 truncate text-[11px] text-slate-500">{sub}</p>}
    </div>
  );
}

/** A job description in markdown-lite ("# " heading, "- " bullet, **bold**), drawn as text: no HTML is ever injected. */
export function RichText({ text, className, testId }: { text: string; className?: string; testId?: string }) {
  const blocks = parseRichText(text);
  const inline = (t: string) =>
    boldRuns(t).map((r, i) =>
      r.bold ? (
        <strong key={i} className="font-semibold text-slate-900">
          {r.text}
        </strong>
      ) : (
        <Fragment key={i}>{r.text}</Fragment>
      ),
    );
  if (blocks.length === 0) return <p className="text-sm text-slate-400">No description yet.</p>;
  return (
    <div
      className={cn("space-y-2 text-sm leading-relaxed text-slate-700 [overflow-wrap:anywhere]", className)}
      data-testid={testId}
    >
      {blocks.map((b, i) =>
        b.kind === "heading" ? (
          <h4 key={i} className="pt-1 text-sm font-bold text-slate-900">
            {inline(b.text)}
          </h4>
        ) : b.kind === "list" ? (
          <ul key={i} className="list-disc space-y-0.5 pl-5">
            {b.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </ul>
        ) : (
          <p key={i}>{inline(b.text)}</p>
        ),
      )}
    </div>
  );
}

/** The page header used by every Recruitment & Workforce page: icon + title, one muted sentence, the buttons. */
export function PageHeader({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      {/* the title shares its row with the buttons: without a basis its long description took the whole row */}
      <div className="min-w-0 flex-1 basis-72">
        <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
          {icon} {title}
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
