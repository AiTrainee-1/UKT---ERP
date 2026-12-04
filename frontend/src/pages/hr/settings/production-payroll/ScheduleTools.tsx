import { useState } from "react";
import { CalendarClock, History, RotateCcw, Trash2, TriangleAlert } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import type { PayCycle } from "@/lib/api-client/custom-hooks";
import {
  useRemovalPlan,
  useRemoveGeneratedPayroll,
  useResetProductionSchedule,
  type DraftGroup,
  type ProductionSchedule,
  type RemovalTarget,
} from "@/lib/api-client/custom-hooks/production-schedule";
import { cn } from "@/lib/utils";
import { SettingsSection } from "../kit/SettingBlock";
import { saveErrorText } from "../payroll/form";
import { formatPaise, toPaise } from "../payroll/preview";
import { SelectInput } from "../payroll/ui";
import { CYCLE_INFO, formatDayLong, parseIsoDay } from "./cycles";

/** "Mon 30 Nov 2026" from "2026-11-30" (the text as it is when it is not a date). */
export const dayText = (iso: string | null | undefined): string => {
  const d = parseIsoDay(iso);
  return d ? formatDayLong(d) : (iso ?? "");
};

const money = (rupees: number) => formatPaise(toPaise(rupees));
const REASON_MIN = 3;

/** The draft payroll of each period, as a short list: the period, how many people (and how many inactive), the net. */
export function DraftList({ groups, testId }: { groups: DraftGroup[]; testId?: string }) {
  if (groups.length === 0) return null;
  return (
    <ul
      className="max-h-56 space-y-1 overflow-y-auto rounded-xl bg-slate-50 p-2.5 text-[13px] text-slate-700"
      data-testid={testId}
    >
      {groups.map((g) => (
        <li key={`${g.periodStart}-${g.periodEnd}`} className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-semibold text-slate-900">
            {g.label} <span className="font-normal text-slate-500">({g.days} days)</span>
          </span>
          <span className="tabular-nums text-slate-600">
            {g.people} {g.people === 1 ? "payslip" : "payslips"}
            {g.inactive > 0 && ` (${g.inactive} inactive)`} · net {money(g.net)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Reset: realign the cycle after its last finalized period (the server's plan, listed before anything is removed). */
function ResetAction({
  cycle,
  schedule,
  readOnly,
}: {
  cycle: PayCycle;
  schedule: ProductionSchedule;
  readOnly: boolean;
}) {
  const { toast } = useToast();
  const reset = useResetProductionSchedule();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const plan = schedule.reset;
  const label = CYCLE_INFO[cycle].label;
  const first = plan.after?.next ?? null;
  const allowed = schedule.can.reset && !plan.problem;

  const go = () =>
    reset.mutate(
      { cycle, reason: reason.trim() || undefined },
      {
        onSuccess: (done) => {
          setOpen(false);
          setReason("");
          toast({
            title: `${label} periods reset`,
            description:
              done.people > 0
                ? `${done.people} draft ${done.people === 1 ? "payslip was" : "payslips were"} removed. Next period: ${done.after.next?.label ?? "-"}.`
                : `Next period: ${done.after.next?.label ?? "-"}. No draft payroll had to be removed.`,
          });
        },
        onError: (e) =>
          toast({ title: "Not reset", description: saveErrorText(e) ?? "Try again.", variant: "destructive" }),
      },
    );

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={() => setOpen(true)}
        disabled={readOnly || !allowed || reset.isPending}
        title={!schedule.can.reset ? (schedule.why.reset ?? undefined) : (plan.problem ?? undefined)}
        data-testid={`${cycle}-schedule-reset`}
      >
        <RotateCcw size={14} /> Reset
      </Button>
      <AlertDialog open={open} onOpenChange={(next) => !reset.isPending && setOpen(next)}>
        <AlertDialogContent data-testid={`${cycle}-reset-dialog`}>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset the {label} periods?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                <p>
                  {plan.effectiveFrom ? (
                    <>
                      The {label} rule saved now applies from{" "}
                      <b className="text-slate-900">{dayText(plan.effectiveFrom)}</b>, the day after the last finalized
                      or paid day ({dayText(plan.frontier)}). Finalized and paid periods never move.
                    </>
                  ) : (
                    <>Nothing is finalized or paid on {label} yet: the rule saved now applies to every period.</>
                  )}
                </p>
                {first && (
                  <p>
                    The next period becomes <b className="text-slate-900">{first.label}</b> ({first.days} days).
                  </p>
                )}
                {plan.drafts.length > 0 ? (
                  <>
                    <p>
                      These draft payslips (only Generated) are removed, inactive workers&apos; too; generate the new
                      periods afterwards. Their Excess and Detection entries move to the new period holding their days.
                    </p>
                    <DraftList groups={plan.drafts} testId={`${cycle}-reset-drafts`} />
                  </>
                ) : (
                  <p>No draft payroll is removed.</p>
                )}
                <div className="space-y-1">
                  <label htmlFor={`${cycle}-reset-reason`} className="text-xs font-medium text-slate-600">
                    Reason (optional, kept in the activity log)
                  </label>
                  <Input
                    id={`${cycle}-reset-reason`}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={500}
                    placeholder="For example: realign after the week start change"
                  />
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={reset.isPending}>Go back</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              onClick={go}
              disabled={reset.isPending}
              data-testid={`${cycle}-reset-confirm`}
            >
              {plan.people > 0
                ? `Reset and remove ${plan.people} draft ${plan.people === 1 ? "payslip" : "payslips"}`
                : "Reset"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Remove generated payroll: the DRAFT payroll of one period of the cycle, with a reason, after seeing what goes. */
export function RemoveGeneratedPayroll({
  cycle,
  periods,
  can,
  why,
  readOnly,
}: {
  cycle: PayCycle;
  periods: DraftGroup[];
  can: boolean;
  why: string | null;
  readOnly: boolean;
}) {
  const { toast } = useToast();
  const remove = useRemoveGeneratedPayroll();
  const [picked, setPicked] = useState("");
  const [target, setTarget] = useState<RemovalTarget | null>(null);
  const [reason, setReason] = useState("");
  const plan = useRemovalPlan(target);
  const chosen = periods.find((p) => `${p.periodStart}|${p.periodEnd}` === picked) ?? periods[0] ?? null;
  const label = CYCLE_INFO[cycle].label;
  const reasonOk = reason.trim().length >= REASON_MIN;
  const data = plan.data;

  const close = () => {
    setTarget(null);
    setReason("");
  };
  const go = () => {
    if (!target || !reasonOk) return;
    remove.mutate(
      { ...target, reason: reason.trim() },
      {
        onSuccess: (done) => {
          close();
          toast({
            title: "Generated payroll removed",
            description: `${done.people} draft ${done.people === 1 ? "payslip" : "payslips"} of ${label} ${done.label} removed. Generate the period again when it is ready.`,
          });
        },
        onError: (e) =>
          toast({ title: "Not removed", description: saveErrorText(e) ?? "Try again.", variant: "destructive" }),
      },
    );
  };

  return (
    <div className="space-y-2" data-testid={`${cycle}-remove-generated`}>
      <p className="text-[13px] font-semibold text-slate-800">Remove generated payroll</p>
      {periods.length === 0 ? (
        <p className="text-xs text-slate-500">No {label} period has draft payroll right now.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <SelectInput
            id={`${cycle}-remove-period`}
            value={chosen ? `${chosen.periodStart}|${chosen.periodEnd}` : ""}
            onChange={setPicked}
            disabled={readOnly || !can}
            className="min-w-0 sm:w-80"
            options={periods.map((p) => ({
              value: `${p.periodStart}|${p.periodEnd}`,
              label: `${p.label} · ${p.people} ${p.people === 1 ? "payslip" : "payslips"}${p.onSchedule === false ? " · earlier rule" : ""}`,
            }))}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 text-red-700"
            disabled={readOnly || !can || !chosen}
            title={!can ? (why ?? undefined) : undefined}
            onClick={() => chosen && setTarget({ cycle, periodStart: chosen.periodStart, periodEnd: chosen.periodEnd })}
            data-testid={`${cycle}-remove-open`}
          >
            <Trash2 size={14} /> See what goes
          </Button>
        </div>
      )}
      <p className="text-[11px] leading-snug text-slate-500">
        Drafts only: a confirmed, finalized or paid period is refused, a salary marked Paid and a Missed Payroll row are
        never touched. Inactive workers&apos; drafts go too.
      </p>
      <AlertDialog open={target !== null} onOpenChange={(next) => !next && !remove.isPending && close()}>
        <AlertDialogContent data-testid={`${cycle}-remove-dialog`}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove the generated payroll of {label} {data?.label ?? ""}?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                {plan.isLoading || !data ? (
                  <p>
                    {plan.isError
                      ? (saveErrorText(plan.error) ?? "Could not load the period.")
                      : "Checking the period..."}
                  </p>
                ) : data.refusal ? (
                  <p className="font-medium text-red-700" data-testid={`${cycle}-remove-refusal`}>
                    {data.refusal}
                  </p>
                ) : (
                  <>
                    <p>
                      {data.people} draft {data.people === 1 ? "payslip is" : "payslips are"} deleted, net{" "}
                      <b className="text-slate-900">{money(data.net)}</b>
                      {data.inactive > 0 && ` (${data.inactive} of an inactive worker)`}. Advance instalments they took
                      are released, so the next payroll recovers them.
                    </p>
                    <ul
                      className="max-h-48 space-y-1 overflow-y-auto rounded-xl bg-slate-50 p-2.5 text-[13px] text-slate-700"
                      data-testid={`${cycle}-remove-rows`}
                    >
                      {data.rows.map((r) => (
                        <li key={r.payrollId} className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="min-w-0 font-medium text-slate-900">
                            {r.name} <span className="font-normal text-slate-500">{r.employeeCode}</span>
                            {r.employeeStatus !== "active" && (
                              <span className="ml-1 rounded-full bg-slate-200 px-1.5 text-[10px] font-semibold text-slate-600">
                                inactive
                              </span>
                            )}
                          </span>
                          <span className="tabular-nums">{money(r.net)}</span>
                        </li>
                      ))}
                    </ul>
                    {data.kept.length > 0 && (
                      <p data-testid={`${cycle}-remove-kept`}>
                        Kept: {data.kept.map((k) => `${k.name} (${k.why})`).join("; ")}
                      </p>
                    )}
                    {data.excess.length > 0 && (
                      <p>
                        {data.excess.length} Excess / Detection{" "}
                        {data.excess.length === 1 ? "entry stays" : "entries stay"} with the period and{" "}
                        {data.excess.length === 1 ? "applies" : "apply"} again when it is generated.
                      </p>
                    )}
                    <div className="space-y-1">
                      <label htmlFor={`${cycle}-remove-reason`} className="text-xs font-medium text-slate-600">
                        Reason (required, kept in the activity log)
                      </label>
                      <Textarea
                        id={`${cycle}-remove-reason`}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        maxLength={500}
                        rows={2}
                        aria-invalid={reason.length > 0 && !reasonOk}
                      />
                    </div>
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>Go back</AlertDialogCancel>
            {data && !data.refusal && (
              <Button
                type="button"
                variant="destructive"
                onClick={go}
                disabled={!reasonOk || remove.isPending}
                data-testid={`${cycle}-remove-confirm`}
              >
                Remove {data.people} draft {data.people === 1 ? "payslip" : "payslips"}
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * The cycle's schedule as the server keeps it (2026-12-03): the rule history in a line, the last finalized day (a change
 * applies from the day after it), a warning when the periods do not start right after it, Reset, and Remove generated
 * payroll.
 */
export function ScheduleTools({
  cycle,
  schedule,
  loading,
  error,
  readOnly,
}: {
  cycle: PayCycle;
  schedule: ProductionSchedule | undefined;
  loading: boolean;
  error: string | null;
  readOnly: boolean;
}) {
  const label = CYCLE_INFO[cycle].label;
  return (
    <SettingsSection
      icon={CalendarClock}
      title={`${label} schedule`}
      purpose={`Which rule cut each ${label} period, and the tools to realign the periods or remove a period's draft payroll. Finalized and paid periods never change.`}
      testId={`${cycle}-schedule-section`}
    >
      {loading ? (
        <p className="pt-2 text-xs text-slate-500">Checking the schedule...</p>
      ) : !schedule ? (
        <p className="pt-2 text-xs text-red-700">{error ?? "The schedule could not be read."}</p>
      ) : (
        <div className="space-y-4 pt-2">
          <div className="space-y-1.5 text-[13px] text-slate-700">
            <p className="flex items-start gap-1.5" data-testid={`${cycle}-schedule-history`}>
              <History size={14} className="mt-0.5 shrink-0 text-slate-400" />
              <span>
                {schedule.historyText ??
                  `One rule for every ${label} period so far: no change after a finalized period.`}
              </span>
            </p>
            <p className="text-xs text-slate-500" data-testid={`${cycle}-schedule-frontier`}>
              {schedule.frontier
                ? `Last finalized or paid day: ${dayText(schedule.frontier)}. A change saved now applies from the day after it.`
                : `Nothing is finalized or paid on ${label} yet: a change saved now applies to every period.`}
            </p>
          </div>
          {!schedule.aligned && (
            <p
              className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              data-testid={`${cycle}-schedule-not-aligned`}
            >
              <TriangleAlert size={14} className="mt-0.5 shrink-0" />
              The next period {schedule.next?.label ?? ""} starts before the day after the last finalized day: the rule
              was changed before the schedule kept a history. Reset makes the next period start on{" "}
              {dayText(schedule.reset.effectiveFrom)}.
            </p>
          )}
          <div
            className={cn(
              "flex flex-col gap-4 border-t pt-4 lg:flex-row lg:items-start lg:justify-between",
              "border-slate-100",
            )}
          >
            <div className="min-w-0 space-y-1.5">
              <p className="text-[13px] font-semibold text-slate-800">Reset</p>
              <p className="max-w-xl text-[11px] leading-snug text-slate-500">
                Realign after the last finalized period: the rule saved above applies from the day after it, and the
                {` ${label}`} draft payroll after it is removed (listed first). Other cycles are untouched.
              </p>
              <ResetAction cycle={cycle} schedule={schedule} readOnly={readOnly} />
              {!schedule.can.reset && schedule.why.reset && (
                <p className="text-[11px] text-slate-500">{schedule.why.reset}</p>
              )}
            </div>
            <div className="min-w-0 lg:max-w-md">
              <RemoveGeneratedPayroll
                cycle={cycle}
                periods={schedule.generatedPeriods}
                can={schedule.can.remove}
                why={schedule.why.remove}
                readOnly={readOnly}
              />
            </div>
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
