import { memo } from "react";
import { AlertTriangle, ArrowRight, ArrowUpRight, CalendarClock, CheckCircle2, Play, RefreshCcw } from "lucide-react";
import { Link } from "wouter";
import { dateShort, inr, plural } from "@/components/payroll/kit/format";
import { SEVERITY_META } from "@/components/payroll/kit/issue-meta";
import { hasOthers, profileSplit, rateSplitOf, rateWithParts } from "@/components/payroll/kit/rate-split";
import { Avatar, Chip } from "@/components/payroll/kit/parts";
import type { PayrollIssueSummary } from "@/components/payroll/panels/filters";
import { classifySkipReason } from "@/components/payroll/panels/skipped";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import type { EmployeeRules, PeriodEmployee } from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { Gate } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { coverageLines } from "./coverage";
import { ROSTER_STATE_LABEL, rosterState, type RosterState } from "./logic";
import { PayCategoryChip } from "./PayCategoryChip";
import { moveRoute } from "./period-workflow";

const STATE_TONE: Record<RosterState, Tone> = {
  ready: "neutral",
  pending: "warning",
  paid: "success",
  blocked: "danger",
};

// The stripe at the left edge of a row: what state the employee is in, readable at a glance down the list.
const STATE_STRIPE: Record<RosterState, string> = {
  ready: "border-l-slate-200",
  pending: "border-l-amber-400",
  paid: "border-l-emerald-500",
  blocked: "border-l-red-400",
};

/** Whether an employee's issues are known: still loading, loaded (none listed means none), or the request failed. */
export type RosterDataState = "loading" | "ready" | "unavailable";

function IssueBadge({
  summary,
  state,
  onOpen,
  code,
}: {
  summary: PayrollIssueSummary | undefined;
  state: RosterDataState;
  onOpen: () => void;
  code: string;
}) {
  if (state === "loading")
    return <Skeleton className="h-5 w-24 rounded-full" data-testid={`pcp-roster-issues-loading-${code}`} />;
  if (state === "unavailable") return null;
  if (!summary || summary.total === 0)
    return (
      <span data-testid={`pcp-roster-issues-${code}`}>
        <Chip tone="success" icon={CheckCircle2}>
          No issues
        </Chip>
      </span>
    );
  const worst = summary.bySeverity.critical > 0 ? "critical" : summary.bySeverity.warning > 0 ? "warning" : "info";
  const meta = SEVERITY_META[worst];
  return (
    <button
      type="button"
      onClick={onOpen}
      title="Open the issues of this payroll"
      className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid={`pcp-roster-issues-${code}`}
      data-severity={worst}
    >
      <Chip tone={meta.tone} icon={AlertTriangle}>
        {plural(summary.total, "issue")} · {meta.label}
      </Chip>
    </button>
  );
}

export type RosterRowProps = {
  employee: PeriodEmployee;
  selected: boolean;
  /** The period has ended: only then can payroll be generated for it. */
  ended: boolean;
  /** The period is finalized (Payroll Done): nothing can be generated or generated again. */
  locked?: boolean;
  /** A generation is running: nothing else may be started. */
  busy: boolean;
  /** This payslip's issues (`buildIssueSummaries(issues).get(payrollId)`). */
  issues: PayrollIssueSummary | undefined;
  issuesState: RosterDataState;
  /** The employee's rules as chips (`EmployeeRules["chips"]`), when the rules data has them. */
  rules: Pick<EmployeeRules, "chips"> | undefined;
  rulesState: RosterDataState;
  onToggle: (employeeId: number) => void;
  onGenerate: (employee: PeriodEmployee) => void;
  onGenerateAgain: (employee: PeriodEmployee) => void;
  onOpenDetails: (payrollId: number, section?: string) => void;
};

function RosterRowImpl({
  employee: e,
  selected,
  ended,
  locked = false,
  busy,
  issues,
  issuesState,
  rules,
  rulesState,
  onToggle,
  onGenerate,
  onGenerateAgain,
  onOpenDetails,
}: RosterRowProps) {
  const state = rosterState(e);
  const p = e.payroll;
  const code = e.employeeCode;
  const hasRate = e.salaryPerShift != null && e.salaryPerShift > 0;
  // the salary structure (2026-12-05): Overall Shift Salary = Per-Day Shift Salary + Others (the profile's now), and what
  // each part of this period's payslip paid
  const rate = profileSplit(e.productionSplit, e.salaryPerShift);
  const paidSplit = rateSplitOf(p?.rateSplit);
  const fix = state === "blocked" ? classifySkipReason(e.blockedReason ?? "", e.employeeId) : null;
  // after a pay-cycle change: which days this payslip pays (a blocked row already says why in its reason)
  const coverage = state === "blocked" ? null : coverageLines(e.coverage);
  // a salary marked Paid (the period's Mark as Paid) is never worked out again
  const paidOut = p?.paymentStatus === "paid";

  return (
    <li
      className={cn(
        "flex flex-col gap-3 border-l-4 px-4 py-3.5 transition-colors hover:bg-slate-50/70 lg:flex-row lg:items-center",
        STATE_STRIPE[state],
      )}
      data-testid={`pcp-roster-row-${code}`}
      data-state={state}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div className="mt-2.5 flex h-4 w-4 shrink-0 items-center justify-center">
          {state === "ready" && (
            <Checkbox
              aria-label={`Select ${e.name}`}
              checked={selected}
              disabled={!ended}
              onCheckedChange={() => onToggle(e.employeeId)}
              data-testid={`pcp-roster-select-${code}`}
            />
          )}
        </div>
        <Avatar name={e.name} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="truncate text-sm font-bold text-gray-900">{e.name}</p>
            <span data-testid={`pcp-roster-state-${code}`}>
              <Chip tone={STATE_TONE[state]}>{ROSTER_STATE_LABEL[state]}</Chip>
            </span>
            <PayCategoryChip category={e.category} testId={`pcp-roster-category-${code}`} />
            {p?.newJoinerParked && (
              <span data-testid={`pcp-roster-parked-${code}`}>
                <Chip tone="warning" title="Calculated, but kept out of the payroll until HR adds them (New Joiners)">
                  In New Joiners
                </Chip>
              </span>
            )}
            {e.movedIn && (
              <span data-testid={`pcp-roster-moved-${code}`}>
                <Chip
                  tone="accent"
                  title={`Moved by ${e.movedIn.changedBy || "HR"}${e.movedIn.reason ? `: ${e.movedIn.reason}` : ""}`}
                >
                  Moved {moveRoute(e.movedIn)} · {dateShort(e.movedIn.changedOn)}
                </Chip>
              </span>
            )}
            {e.joinedOn && !e.movedIn && (
              <span data-testid={`pcp-roster-joined-${code}`}>
                <Chip tone="info">Joined {dateShort(e.joinedOn)}</Chip>
              </span>
            )}
            {paidOut && <Chip tone="success">Paid</Chip>}
            {p && (
              <IssueBadge
                summary={issues}
                state={issuesState}
                onOpen={() => onOpenDetails(p.id, "attendance")}
                code={code}
              />
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            <span className="font-mono">{code}</span>
            {e.departmentName && <> · {e.departmentName}</>}
            {" · "}Rate{" "}
            {hasRate ? (
              <span
                className="font-semibold text-gray-700"
                title="Overall Shift Salary (Per-Day Shift Salary + Others)"
                data-testid={`pcp-roster-rate-${code}`}
              >
                {rateWithParts(rate.overall, rate.shiftSalary, rate.others, " / shift")}
              </span>
            ) : (
              <span className="font-semibold text-amber-700">Not set</span>
            )}
          </p>
          {coverage && (
            <div className="mt-1.5 space-y-0.5 text-[11px]" data-testid={`pcp-roster-coverage-${code}`}>
              {coverage.paid && (
                <p className="flex items-start gap-1 font-medium text-sky-800">
                  <CalendarClock size={12} className="mt-px shrink-0" />
                  <span>{coverage.paid}</span>
                </p>
              )}
              {coverage.catchUp.map((line) => (
                <p key={line} className="pl-4 font-medium text-violet-700">
                  {line}
                </p>
              ))}
              {coverage.legacy && <p className="pl-4 text-gray-500">{coverage.legacy}</p>}
            </div>
          )}
          {(e.drafts?.length ?? 0) > 0 && state !== "blocked" && (
            <p className="mt-1 text-[11px] font-medium text-violet-700" data-testid={`pcp-roster-drafts-${code}`}>
              Generating this period replaces the draft payslip{e.drafts!.length === 1 ? "" : "s"} for{" "}
              {e.drafts!.map((d) => `${d.periodLabel} (${d.label})`).join(", ")}
            </p>
          )}
          {state === "blocked" && (
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-red-700">
              <span>{e.blockedReason}</span>
              {fix?.href && fix.hrefLabel && (
                <Link
                  href={fix.href}
                  className="inline-flex items-center gap-0.5 font-semibold text-red-800 underline-offset-2 hover:underline"
                  data-testid={`pcp-roster-fix-${code}`}
                >
                  {fix.hrefLabel} <ArrowUpRight size={11} />
                </Link>
              )}
            </p>
          )}
          {rules && rules.chips.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Rules assigned to this employee">
              {rules.chips.map((chip) => (
                <li key={chip.key}>
                  <Chip tone={chip.tone}>{chip.label}</Chip>
                </li>
              ))}
            </ul>
          ) : (
            !rules &&
            rulesState === "loading" && (
              <div className="mt-2 flex flex-wrap gap-1.5" data-testid={`pcp-roster-rules-loading-${code}`}>
                <Skeleton className="h-5 w-28 rounded-full" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
            )
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 lg:justify-end">
        {p && (
          <dl className="grid grid-cols-3 gap-x-5 text-right" data-testid={`pcp-roster-figures-${code}`}>
            <div>
              <dt className="text-[11px] text-muted-foreground">Shifts</dt>
              <dd className="text-xs font-bold tabular-nums text-gray-800">{plural(p.presentDays, "shift")}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted-foreground">Gross</dt>
              <dd className="text-xs font-bold tabular-nums text-gray-800">
                {inr(p.grossSalary)}
                {paidSplit && hasOthers(paidSplit) && (
                  <span
                    className="block text-[10px] font-medium text-muted-foreground"
                    title="Per-Day Shift Salary + Others"
                    data-testid={`pcp-roster-gross-split-${code}`}
                  >
                    {inr(paidSplit.shiftSalaryAmount)} + {inr(paidSplit.othersAmount)}
                  </span>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted-foreground">Net</dt>
              <dd className="text-xs font-black tabular-nums text-green-700">{inr(p.finalSalary)}</dd>
            </div>
          </dl>
        )}
        <div className="flex items-center gap-1.5">
          {state === "ready" && (
            <Gate k="production_payroll.generate">
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1 text-xs"
                disabled={busy || !ended || locked}
                onClick={() => onGenerate(e)}
                data-testid={`pcp-generate-${code}`}
              >
                <Play size={11} /> Generate
              </Button>
            </Gate>
          )}
          {(state === "pending" || state === "paid") && (
            <Gate k="production_payroll.generate">
              <Button
                size="icon"
                variant="ghost"
                className={cn("h-8 w-8", state === "paid" ? "text-emerald-700" : "text-amber-700")}
                title={
                  locked
                    ? "This period is finalized (Payroll Done): its payroll is locked for good"
                    : paidOut
                      ? "This salary is already marked Paid: it is never worked out again"
                      : state === "paid"
                        ? `Generate again for ${e.name}: recompute this payslip (it stays Cleared)`
                        : `Generate again for ${e.name}: recompute this payslip`
                }
                aria-label={`Generate again for ${e.name}`}
                disabled={busy || locked || paidOut}
                onClick={() => onGenerateAgain(e)}
                data-testid={`pcp-regenerate-${code}`}
              >
                <RefreshCcw size={14} />
              </Button>
            </Gate>
          )}
          {p && (
            // Opening a payroll's details only reads: a View Only role keeps it, whatever the employee is called.
            <span {...{ [VIEW_SAFE_ATTR]: "" }}>
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs hover:border-amber-300 hover:text-amber-700"
                title="Open the full details of this payroll"
                onClick={() => onOpenDetails(p.id)}
                data-testid={`pcp-roster-details-${code}`}
              >
                Details <ArrowRight size={13} />
              </Button>
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

/** One employee of the cycle's roster: who, their state for the period, what payroll found, the rules, and what can be done. */
export const RosterRow = memo(RosterRowImpl);
