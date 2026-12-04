import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarCheck2, CheckCircle2, Clock, Factory, Info, Loader2, Lock, MinusCircle, Play } from "lucide-react";
import { ACCENT_UI } from "@/components/payroll/kit/accent-ui";
import { BusyIcon } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import {
  isPayrollQuery,
  useAutoGeneration,
  useRunAutoGenerationNow,
  useSaveAutoGeneration,
  type AutoGenerationConfig,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { Pill } from "@/pages/hr/settlement/table-kit";
import {
  changedFields,
  isRunAt,
  istDateTime,
  nextRunText,
  runByText,
  runStatusMeta,
  serverMessage,
  twelveHour,
  type AutoForm,
} from "./logic";
import { RunHistory } from "./RunHistory";
import { SectionShell } from "./RuleList";

const ui = ACCENT_UI.indigo;

/** One fact about the schedule: a label, the value, a muted line under it. */
function Fact({ label, value, sub, testId }: { label: string; value: string; sub?: string; testId: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5" data-testid={testId}>
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-0.5 break-words text-sm font-semibold text-slate-900" data-testid={`${testId}-value`}>
        {value}
      </p>
      {sub && <p className="mt-0.5 text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** Either switch on: the staff months, or the production cycles (2026-12-03). The daily time is shared. */
const anySwitchOn = (config: AutoGenerationConfig) => config.enabled || !!config.productionEnabled;

/** The form: the switches and the daily time, kept as typed until saved. */
function SettingsForm({ config, readOnly }: { config: AutoGenerationConfig; readOnly: boolean }) {
  const { toast } = useToast();
  const save = useSaveAutoGeneration();
  const switchId = useId();
  const productionId = useId();
  const timeId = useId();
  const [form, setForm] = useState<AutoForm>({ enabled: config.enabled, runAt: config.runAt });
  // the production cycles' switch (absent from an older server: then not offered)
  const productionKnown = config.productionEnabled !== undefined;
  const [production, setProduction] = useState(!!config.productionEnabled);
  // a newer saved value (another HR user, or this save coming back) replaces the form while it has no changes of its own
  const savedKey = `${config.enabled}|${config.runAt}|${!!config.productionEnabled}`;
  const lastSaved = useRef(savedKey);
  useEffect(() => {
    if (lastSaved.current === savedKey) return;
    lastSaved.current = savedKey;
    setForm({ enabled: config.enabled, runAt: config.runAt });
    setProduction(!!config.productionEnabled);
  }, [savedKey, config.enabled, config.runAt, config.productionEnabled]);

  const changes = {
    ...changedFields(form, config),
    ...(productionKnown && production !== !!config.productionEnabled ? { productionEnabled: production } : {}),
  };
  const dirty = Object.keys(changes).length > 0;
  const timeOk = isRunAt(form.runAt);

  const submit = () => {
    if (!dirty || !timeOk) return;
    save.mutate(changes, {
      onSuccess: (saved) =>
        toast({
          title: anySwitchOn(saved) ? "Automatic generation is on" : "Automatic generation is off",
          description: anySwitchOn(saved)
            ? `The draft payroll is worked out every day at ${saved.runAt} India time. Next: ${nextRunText({ ...saved, enabled: anySwitchOn(saved) })}.`
            : "Nothing is generated automatically. Generate on This Month works as always.",
        }),
      onError: (e) => toast({ title: "Not saved", description: serverMessage(e), variant: "destructive" }),
    });
  };

  return (
    <form
      className="flex flex-col gap-4 rounded-xl border border-slate-100 p-4 lg:flex-row lg:items-end lg:justify-between"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      data-testid="autogen-form"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-4 sm:flex-row sm:items-end sm:gap-8">
        <div className="flex items-start gap-3">
          <Switch
            id={switchId}
            checked={form.enabled}
            onCheckedChange={(on) => setForm((f) => ({ ...f, enabled: on }))}
            disabled={readOnly || save.isPending}
            className="mt-0.5 data-[state=checked]:bg-indigo-600"
            aria-label="Generate the draft payroll automatically every day"
            data-testid="autogen-enabled"
          />
          <label htmlFor={switchId} className="min-w-0 cursor-pointer">
            <span className="block text-sm font-semibold text-slate-900">Generate automatically every day</span>
            <span className="block text-xs text-muted-foreground">
              {form.enabled ? "On: the open months are worked out daily" : "Off: only Generate works the month out"}
            </span>
          </label>
        </div>
        {productionKnown && (
          <div className="flex items-start gap-3">
            <Switch
              id={productionId}
              checked={production}
              onCheckedChange={setProduction}
              disabled={readOnly || save.isPending}
              className="mt-0.5 data-[state=checked]:bg-indigo-600"
              aria-label="Generate the production cycles automatically every day"
              data-testid="autogen-production-enabled"
            />
            <label htmlFor={productionId} className="min-w-0 cursor-pointer">
              <span className="block text-sm font-semibold text-slate-900">Production cycles</span>
              <span className="block text-xs text-muted-foreground">
                {production
                  ? "On: Weekly, BiWeekly and Monthly periods that have ended are worked out daily"
                  : "Off: only Generate on each cycle's page"}
              </span>
            </label>
          </div>
        )}
        <div className="min-w-0">
          <label htmlFor={timeId} className="block text-xs font-medium text-muted-foreground">
            Daily at (India time)
          </label>
          <div className="mt-1 flex items-center gap-2">
            <Input
              id={timeId}
              type="time"
              step={60}
              value={form.runAt}
              onChange={(e) => setForm((f) => ({ ...f, runAt: e.target.value }))}
              disabled={readOnly || save.isPending}
              className="h-9 w-32 bg-white tabular-nums"
              aria-invalid={!timeOk}
              data-testid="autogen-time"
            />
            <span className="text-xs text-muted-foreground" data-testid="autogen-time-12h">
              {twelveHour(form.runAt)}
            </span>
          </div>
          {!timeOk && <p className="mt-1 text-xs text-red-600">Pick a time of day, for example 23:30.</p>}
        </div>
      </div>
      {!readOnly && (
        <div className="flex items-center gap-2">
          {dirty && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setForm({ enabled: config.enabled, runAt: config.runAt });
                setProduction(!!config.productionEnabled);
              }}
              disabled={save.isPending}
              data-testid="autogen-reset"
            >
              Undo changes
            </Button>
          )}
          <Button
            type="submit"
            className={cn("gap-1.5", ui.solid)}
            disabled={!dirty || !timeOk || save.isPending}
            data-testid="autogen-save"
          >
            <BusyIcon busy={save.isPending} icon={CheckCircle2} /> Save
          </Button>
        </div>
      )}
    </form>
  );
}

/** Run now, behind a confirm that says what it will do. */
function RunNow({ config, readOnly }: { config: AutoGenerationConfig; readOnly: boolean }) {
  const { toast } = useToast();
  const run = useRunAutoGenerationNow();
  const [asking, setAsking] = useState(false);
  // what Run now does: today's months (the next scheduled run may fall in another month)
  const months = config.runNowMonths ?? config.months;
  const open = months.filter((m) => m.willGenerate);
  const left = months.filter((m) => !m.willGenerate);
  // the production cycles' periods Run now also works out while their switch is on (2026-12-03)
  const production = config.productionEnabled
    ? (config.production ?? []).flatMap((c) =>
        c.periods.filter((p) => p.willGenerate).map((p) => `${c.label} ${p.label}`),
      )
    : [];

  const go = () =>
    run.mutate(undefined, {
      onSuccess: () => {
        setAsking(false);
        toast({
          title: "Automatic generation started",
          description: "It works on in the background: the history below shows when it is done.",
        });
      },
      onError: (e) => {
        setAsking(false);
        toast({ title: "Not started", description: serverMessage(e), variant: "destructive" });
      },
    });

  if (readOnly) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="gap-1.5"
        onClick={() => setAsking(true)}
        disabled={config.running || run.isPending || (open.length === 0 && production.length === 0)}
        title={open.length === 0 ? "Every month the rule names is confirmed, finalized or paid." : undefined}
        data-testid="autogen-run-now"
      >
        {config.running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
        {config.running ? "Running" : "Run now"}
      </Button>
      <Dialog open={asking} onOpenChange={(next) => !run.isPending && setAsking(next)}>
        <DialogContent className="max-w-lg" data-testid="autogen-confirm">
          <DialogHeader>
            <DialogTitle>Run automatic generation now?</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm text-slate-600">
                <p>
                  This works out the draft payroll of{" "}
                  <b className="text-slate-900">{open.map((m) => m.label).join(" and ")}</b> again for every eligible
                  active staff employee, exactly as pressing Generate for each month. The draft figures are replaced;
                  Hold, New Joiners and Excess / Detection entries are kept.
                </p>
                {left.length > 0 && (
                  <p>
                    {left.map((m) => m.label).join(" and ")} {left.length === 1 ? "is" : "are"} left alone (confirmed,
                    finalized or paid).
                  </p>
                )}
                {production.length > 0 && (
                  <p data-testid="autogen-confirm-production">
                    Production cycles: <b className="text-slate-900">{production.join(", ")}</b> are worked out too.
                  </p>
                )}
                <p>
                  Nothing is confirmed, finalized or marked paid. It runs in the background; Generate stays available.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setAsking(false)} disabled={run.isPending}>
              Cancel
            </Button>
            <Button
              type="button"
              className={cn("gap-1.5", ui.solid)}
              onClick={go}
              disabled={run.isPending}
              data-testid="autogen-confirm-run"
            >
              <BusyIcon busy={run.isPending} icon={Play} /> Run now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The production cycles (2026-12-03): what the next run does for Weekly, BiWeekly and Monthly, one line a cycle (every
 * period that has ended from the cycle's next due period, found by the same helper as Generate).
 */
function ProductionNextRun({ config }: { config: AutoGenerationConfig }) {
  const cycles = config.production ?? [];
  return (
    <section className="min-w-0" data-testid="autogen-production">
      <h4 className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
        <Factory size={14} className="text-slate-400" aria-hidden />
        {config.productionEnabled ? "Production cycles: what the next run will do" : "Production cycles: switched off"}
      </h4>
      <ul className="mt-2 grid gap-2 md:grid-cols-3">
        {cycles.map((c) => {
          const due = c.periods.filter((p) => p.willGenerate);
          return (
            <li
              key={c.cycle}
              className={cn(
                "min-w-0 rounded-xl border px-3 py-2.5",
                config.productionEnabled && due.length > 0
                  ? "border-indigo-100 bg-indigo-50/50"
                  : "border-slate-100 bg-slate-50/60",
              )}
              data-testid={`autogen-production-${c.cycle}`}
            >
              <p className="text-sm font-semibold text-slate-900">{c.label}</p>
              {c.periods.length > 0 ? (
                <ul className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                  {c.periods.map((p) => (
                    <li key={p.periodStart} className="break-words">
                      <span className="font-medium text-slate-700">{p.label}</span>{" "}
                      {p.willGenerate ? "· worked out" : `· left alone: ${p.reason}`}
                    </li>
                  ))}
                </ul>
              ) : null}
              {c.reason && <p className="mt-0.5 break-words text-xs text-muted-foreground">{c.reason}</p>}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
        <Info size={12} className="mt-0.5 shrink-0" aria-hidden />
        At the same daily time every active worker on the cycle is worked out with the same rules as Generate on the
        cycle&apos;s page. A confirmed or finalized period is left alone; nothing is confirmed, finalized or paid. Run
        now includes the production cycles while their switch is on.
      </p>
    </section>
  );
}

/**
 * Automatic generation (owner 2026-12-03): the switch and the daily time, the last successful run, the next run and what
 * it will do month by month, Run now, and the history. The rule: every day at the time set (India time) the draft staff
 * payroll of the current month, and of the previous month until it is confirmed, is worked out again exactly as Generate
 * does it. It never confirms, finalizes or pays, and never touches a confirmed, finalized or paid month.
 */
export function AutoGenerationSection({ viewOnly }: { viewOnly: boolean }) {
  const query = useAutoGeneration();
  const config = query.data;
  const queryClient = useQueryClient();

  // once a run is done, every payroll list is asked again (it worked the open months' drafts out again)
  const wasRunning = useRef(false);
  const running = !!config?.running;
  useEffect(() => {
    if (wasRunning.current && !running) void queryClient.invalidateQueries({ predicate: isPayrollQuery });
    wasRunning.current = running;
  }, [running, queryClient]);

  const readOnly = viewOnly || !config?.canEdit;
  const last = config?.lastRun ?? null;
  const lastStatus = last ? runStatusMeta(last.status) : null;

  return (
    <SectionShell
      title="Automatic generation"
      testId="rules-section-auto"
      purpose={
        <>
          Every day at the time set below (India time) the draft payroll is worked out again, exactly as Generate does
          it: Staff Payroll for the current month and last month until it is confirmed and, with Production cycles on,
          the due pay period of each production cycle. It never confirms, finalizes or marks a salary paid, and never
          touches a confirmed, finalized or paid month or period. Generate on each payroll page stays as it is.
        </>
      }
      actions={config ? <RunNow config={config} readOnly={readOnly} /> : null}
    >
      {query.isLoading ? (
        <div className="space-y-3" role="status" aria-label="Loading automatic generation">
          <Skeleton className="h-20 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
        </div>
      ) : !config ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
          <b>Could not load automatic generation.</b> {serverMessage(query.error)}{" "}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => void query.refetch()}
            data-testid="autogen-retry"
          >
            Try again
          </button>
        </div>
      ) : (
        <>
          {readOnly && (
            <p
              className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              data-testid="autogen-read-only"
            >
              <Lock size={13} className="mt-0.5 shrink-0" aria-hidden />
              {viewOnly
                ? "View only: you can see the settings and the history, not change them."
                : "Only a whole-company login with payroll edit rights can change this or start a run: it works out every unit's payroll at once."}
            </p>
          )}

          <SettingsForm config={config} readOnly={readOnly} />

          {config.running && (
            <p
              className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900"
              role="status"
              data-testid="autogen-running"
            >
              <Loader2 size={13} className="animate-spin" aria-hidden /> A run is working now. This page follows it
              until it is done.
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">
            <Fact
              label="Next run"
              value={nextRunText({ ...config, enabled: anySwitchOn(config) })}
              sub={anySwitchOn(config) ? `Every day at ${config.runAt} India time` : "Switch it on to schedule it"}
              testId="autogen-next"
            />
            <Fact
              label="Last successful run"
              value={config.lastSuccessAt ? istDateTime(config.lastSuccessAt) : "Never"}
              sub="A run that finished (some employees may have been skipped)"
              testId="autogen-last-success"
            />
            <div
              className="min-w-0 rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5"
              data-testid="autogen-last-run"
            >
              <p className="text-xs font-medium text-muted-foreground">Last run</p>
              {last && lastStatus ? (
                <>
                  <p className="mt-0.5 text-sm font-semibold text-slate-900">{istDateTime(last.startedAt)}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Pill tone={lastStatus.tone}>{lastStatus.label}</Pill> {runByText(last)}
                  </p>
                </>
              ) : (
                <p className="mt-0.5 text-sm font-semibold text-slate-900">Never</p>
              )}
            </div>
            <Fact
              label="Changed"
              value={config.updatedBy ? `By ${config.updatedBy}` : "Never changed"}
              sub={config.updatedBy && config.updatedAt ? istDateTime(config.updatedAt) : "Ships switched off"}
              testId="autogen-updated"
            />
          </div>

          <section className="min-w-0" data-testid="autogen-months">
            <h4 className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
              <CalendarCheck2 size={14} className="text-slate-400" aria-hidden />
              {config.enabled ? "What the next run will do" : "What a run would do now"}
            </h4>
            <ul className="mt-2 grid gap-2 md:grid-cols-2">
              {config.months.map((m) => (
                <li
                  key={`${m.year}-${m.month}`}
                  className={cn(
                    "flex items-start gap-2.5 rounded-xl border px-3 py-2.5",
                    m.willGenerate ? "border-indigo-100 bg-indigo-50/50" : "border-slate-100 bg-slate-50/60",
                  )}
                  data-testid={`autogen-month-${m.year}-${m.month}`}
                  data-will={m.willGenerate ? "generate" : "skip"}
                >
                  {m.willGenerate ? (
                    <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-indigo-600" aria-hidden />
                  ) : (
                    <MinusCircle size={16} className="mt-0.5 shrink-0 text-slate-400" aria-hidden />
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">
                      {m.label}{" "}
                      <span className="text-xs font-medium text-muted-foreground">
                        {m.willGenerate ? "· worked out again" : "· left alone"}
                      </span>
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{m.reason}</p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <Info size={12} className="mt-0.5 shrink-0" aria-hidden />
              Every active staff employee is worked out with the same rules as Generate: attendance, late and permission
              deductions, Salary Advance and Term Loan instalments, Hold, New Joiners (parked until added) and the
              reasons an employee is skipped. Inactive employees are not included. A run waits for no one: if another
              payroll run is working at that moment it is recorded as not done and the next day's run catches up. One
              scheduled run a day: saving a time that has already passed today starts the runs tomorrow.
            </p>
          </section>

          {config.production && <ProductionNextRun config={config} />}

          <RunHistory poll={config.running} />

          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Clock size={12} aria-hidden /> Times are India time ({config.timezone}).
          </p>
        </>
      )}
    </SectionShell>
  );
}
