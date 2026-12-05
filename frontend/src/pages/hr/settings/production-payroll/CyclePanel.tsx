import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarRange } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useListProductionPayroll, useProductionNextPeriod, type PayCycle } from "@/lib/api-client/custom-hooks";
import {
  getProductionScheduleQueryKey,
  useProductionSchedule,
  useSchedulePreview,
  type SchedulePeriod,
  type SchedulePreview,
} from "@/lib/api-client/custom-hooks/production-schedule";
import { PreviewCard, PreviewLine, SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { CYCLE_SECTIONS, productionText } from "../ProductionPayrollTab.meta";
import { saveErrorText, type Draft } from "../payroll/form";
import type { Change } from "../payroll/sections";
import { ConfirmChanges, SelectInput, StickySave, TextLink } from "../payroll/ui";
import {
  addDays,
  CYCLE_INFO,
  formatDayLong,
  forwardToWeekStart,
  normalizeWeekStart,
  parseIsoDay,
  samePeriod,
  weekRunsArrow,
  WEEK_START_NAME,
  WEEK_START_OPTIONS,
  type Day,
} from "./cycles";
import { CycleAtAGlance, type ServerCycleView } from "./CycleCard";
import { dayText, DraftList, ScheduleTools } from "./ScheduleTools";
import { cycleErrors, hasCycleErrors, latestGeneratedPeriod, type CycleForm } from "./sections";

const block = (id: string) => ({ id, ...productionText(id) });

const periodLine = (p: SchedulePeriod | null | undefined) => (p ? `${p.label} (${p.days} days)` : "-");

/** When the server's next period can be generated: now, or from the day after its last day. */
const generateWhen = (p: SchedulePeriod) => {
  const end = parseIsoDay(p.periodEnd);
  if (p.periodEnded) return "now (it has ended)";
  if (!end) return "-";
  return `from ${formatDayLong(addDays(end, 1))}, the day after its last day`;
};

/** What a save of the values on screen would do, as the server answers it (production_schedule_actions.preview_change). */
function ServerPreviewLines({ cycle, preview }: { cycle: PayCycle; preview: SchedulePreview }) {
  const label = CYCLE_INFO[cycle].label;
  const proposed = preview.proposed;
  const change = preview.change;
  if (preview.problem) {
    return (
      <PreviewLine tone="bad" label="Cannot be saved" result={preview.problem} testId={`${cycle}-preview-problem`} />
    );
  }
  if (!proposed) return null;
  return (
    <>
      {change?.anchorMoved && proposed.anchorDate && (
        <PreviewLine
          label="First period start"
          result={`moved forward to ${dayText(proposed.anchorDate)}`}
          testId={`${cycle}-preview-anchor`}
        />
      )}
      {proposed.effectiveFrom ? (
        <PreviewLine
          tone="info"
          label="Applies from"
          result={`${dayText(proposed.effectiveFrom)} (the day after the last finalized day, ${dayText(preview.frontier)})`}
          testId={`${cycle}-preview-from`}
        />
      ) : (
        change && (
          <PreviewLine
            label="Applies to"
            result={
              preview.frontier
                ? "every period after the last finalized day"
                : `every ${label} period (nothing finalized or paid yet)`
            }
          />
        )
      )}
      {proposed.firstPeriod && (
        <PreviewLine
          tone="info"
          label="First period after the change"
          result={periodLine(proposed.firstPeriod)}
          testId={`${cycle}-preview-first`}
        />
      )}
      {proposed.next && (
        <PreviewLine
          tone="info"
          label="Next period to generate"
          result={periodLine(proposed.next)}
          testId={`${cycle}-preview-next`}
        />
      )}
      {proposed.next && <PreviewLine label="Can be generated" result={generateWhen(proposed.next)} />}
      {proposed.then.length > 0 && <PreviewLine label="Then" result={proposed.then.map((p) => p.label).join(", ")} />}
      {preview.draftsReplaced.length > 0 && (
        <div className="space-y-1" data-testid={`${cycle}-preview-drafts`}>
          <PreviewLine
            tone="warn"
            label="Draft payslips replaced when the new periods are generated"
            result={`${preview.draftsReplaced.reduce((n, g) => n + g.people, 0)} in ${preview.draftsReplaced.length} ${preview.draftsReplaced.length === 1 ? "period" : "periods"}`}
          />
          <DraftList groups={preview.draftsReplaced} />
        </div>
      )}
      {preview.gapDays.length > 0 && (
        <PreviewLine
          tone="bad"
          label="Days left unpaid"
          result={preview.gapDays.map((g) => `${g.from} to ${g.to}`).join(", ")}
          testId={`${cycle}-preview-gap`}
        />
      )}
      {proposed.historyText && (
        <PreviewLine label="Schedule after saving" result={proposed.historyText} testId={`${cycle}-preview-history`} />
      )}
    </>
  );
}

/**
 * Settings -> Production Payroll -> Weekly (since 2026-12-04 the only cycle that generates payroll: every production
 * worker's weeks are generated here whatever their pay category; BiWeekly / Monthly have ConsolidatedCyclePanel, a first
 * week their 2 / 4-week windows of these weeks are counted from). One pay cycle at a glance (the week it runs, the period
 * length, the first period start, the PF / ESI factor, the current and the next period and a strip of the periods after
 * it), then its period rule (which weekday its weeks start on, which date its periods are counted from), saved with one
 * button that sends only this cycle's period keys, and its schedule (history, Reset, Remove generated payroll). What a late
 * day costs on the cycle is not here: it is on Late Detection -> Production (the server merges `prodCycles` key by key).
 *
 * The periods shown are the SERVER's (2026-12-03, production_schedule.py): the saved schedule, or the server's preview of
 * the values typed, never this page's own maths. A rule changed after a period was finalized applies from the day after
 * the last finalized day, with one longer changeover period first; finalized and paid periods never move.
 */
export function CyclePanel({
  cycle,
  draft,
  saved,
  branchLogin,
  today,
  readOnly,
  saving,
  busy,
  onSave,
}: {
  cycle: PayCycle;
  draft: Draft<CycleForm>;
  saved: CycleForm;
  /** A branch login: the pay periods are one company-wide schedule, so it sees them but cannot change them. */
  branchLogin: boolean;
  today: Day;
  readOnly: boolean;
  saving: boolean;
  busy: boolean;
  onSave: () => Promise<void>;
}) {
  const info = CYCLE_INFO[cycle];
  const queryClient = useQueryClient();
  const { form, set } = draft;
  const errors = cycleErrors(form);
  const invalid = hasCycleErrors(errors);
  const [confirming, setConfirming] = useState(false);
  const rule = { weekStart: form.weekStart, anchorDate: form.anchorDate };
  // the pay periods are company-wide (2026-12-03): a branch login sees them but cannot change them
  const locked = readOnly || branchLogin;

  // the server's schedule of the SAVED rule (history, frontier, next periods, drafts, Reset), and its preview of the
  // values on screen while they differ from the saved ones
  const schedule = useProductionSchedule(cycle);
  const preview = useSchedulePreview(
    cycle,
    { weekStart: normalizeWeekStart(form.weekStart), anchorDate: form.anchorDate.trim() },
    draft.dirty && !invalid,
  );
  const serverNext = useProductionNextPeriod(cycle);
  const runs = useListProductionPayroll({ cycle, limit: 20 });
  const lastGenerated = runs.data ? latestGeneratedPeriod(runs.data, cycle) : undefined;
  const serverNextError = serverNext.isError
    ? (saveErrorText(serverNext.error) ?? "the saved rule is not complete")
    : null;
  const serverPeriod =
    serverNext.data && parseIsoDay(serverNext.data.periodStart) && parseIsoDay(serverNext.data.periodEnd)
      ? { start: parseIsoDay(serverNext.data.periodStart)!, end: parseIsoDay(serverNext.data.periodEnd)! }
      : null;
  const open = lastGenerated && serverPeriod && samePeriod(lastGenerated, serverPeriod) ? lastGenerated : null;

  const proposed = draft.dirty ? (preview.data?.proposed ?? null) : null;
  const view: ServerCycleView | null = draft.dirty
    ? proposed
      ? { current: proposed.current, next: proposed.next, then: proposed.then }
      : null
    : schedule.data && !schedule.data.configError
      ? { current: schedule.data.current, next: schedule.data.next, then: schedule.data.then }
      : null;
  const typedDate = parseIsoDay(form.anchorDate);
  const anchorChanged = form.anchorDate.trim() !== saved.anchorDate.trim() || form.weekStart !== saved.weekStart;
  const dateMissing = info.needsDate && !form.anchorDate.trim();
  const previewProblem = draft.dirty ? (preview.data?.problem ?? null) : null;

  const changes: Change[] = [];
  if (draft.changed.includes("weekStart")) {
    changes.push({
      label: "Week starts on",
      from: WEEK_START_NAME[normalizeWeekStart(saved.weekStart)],
      to: WEEK_START_NAME[normalizeWeekStart(form.weekStart)],
    });
  }
  if (draft.changed.includes("anchorDate")) {
    const words = (iso: string) => {
      const d = parseIsoDay(iso);
      return d ? formatDayLong(d) : "(not set)";
    };
    changes.push({ label: "First period starts on", from: words(saved.anchorDate), to: words(form.anchorDate) });
  }

  // a change after a finalized period, or one that replaces draft payslips, is confirmed first with the server's answer
  const needsConfirm =
    !!preview.data &&
    (!!preview.data.proposed?.effectiveFrom ||
      preview.data.draftsReplaced.length > 0 ||
      preview.data.gapDays.length > 0);
  const saveNow = async () => {
    await onSave();
    void queryClient.invalidateQueries({ queryKey: getProductionScheduleQueryKey(cycle) });
  };
  const save = () => (needsConfirm ? setConfirming(true) : void saveNow());
  const pageLink = { where: `Production Payroll - ${info.label}`, to: info.path };

  return (
    <div className="space-y-4">
      <SettingsSection
        icon={CalendarRange}
        title={CYCLE_SECTIONS[cycle].period}
        purpose={`Which dates one ${info.label} payslip covers: ${info.days} days. The ${info.label} page generates these weeks for every production worker, whatever their pay category; only workers in the ${info.label} category are paid on it, ${info.every}. BiWeekly and Monthly workers are paid the same weeks in 2- and 4-week windows on their own pages. The card shows the values on screen; change them below.`}
        usedBy={[
          { label: `Production Payroll - ${info.label}`, to: info.path },
          { label: "Production Payroll - BiWeekly", to: CYCLE_INFO.biweekly.path },
          { label: "Production Payroll - Monthly", to: CYCLE_INFO.monthly.path },
          { label: "Production Employees", to: "/hr/employees/productionEmployee" },
          { label: "Production Shift Register", to: "/hr/reports" },
        ]}
        testId={`${cycle}-period-section`}
      >
        <CycleAtAGlance
          cycle={cycle}
          rule={rule}
          lastGenerated={lastGenerated}
          open={open}
          checking={runs.isLoading}
          today={today}
          branchLogin={branchLogin}
          server={view}
          anchorForward={draft.dirty && anchorChanged}
        />
        {draft.dirty && (
          <p
            className="mt-2 inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200"
            data-testid={`${cycle}-card-unsaved`}
          >
            The card shows your changes, which are not saved yet
          </p>
        )}
        {branchLogin && (
          <p className="mt-2 text-[12px] text-amber-800" data-testid={`${cycle}-company-wide`}>
            The pay periods are one schedule for the whole company: only an administrator can change them.
          </p>
        )}

        <SettingBlock
          {...block(`${cycle}-week-start`)}
          labelFor={`${cycle}-week-start-input`}
          defaultText="Monday"
          className="mt-4 border-t pt-5 first:border-t"
          affects={[
            {
              ...pageLink,
              what: `every ${info.label} period is ${info.days} days starting on this weekday.`,
            },
            {
              where: "Production Payroll - BiWeekly and Monthly",
              what: "their windows are 2 and 4 of these weeks, so they move with them after the last finalized window.",
              to: CYCLE_INFO.biweekly.path,
            },
          ]}
          note="Finalized and paid periods never move: a new start weekday applies from the day after the last finalized day, with one longer period first. Draft payslips of the old weeks are replaced when the new periods are generated."
        >
          <SelectInput
            id={`${cycle}-week-start-input`}
            value={form.weekStart}
            onChange={(v) => set("weekStart", normalizeWeekStart(v))}
            disabled={locked}
            options={WEEK_START_OPTIONS}
          />
          <p className="text-[13px] font-semibold text-slate-800" data-testid={`${cycle}-week-runs-line`}>
            Week runs {weekRunsArrow(form.weekStart)}
          </p>
        </SettingBlock>

        <SettingBlock
          {...block(`${cycle}-first-period`)}
          labelFor={`${cycle}-first-period-input`}
          defaultText="not set"
          affects={[
            {
              ...pageLink,
              what: info.needsDate
                ? "the period boundaries after the last finalized day. Without it the page cannot generate."
                : "nothing: Weekly periods follow the start weekday alone, with or without a date.",
            },
          ]}
          note={
            info.needsDate
              ? `Finalized and paid periods keep their dates. Choose a ${WEEK_START_NAME[normalizeWeekStart(form.weekStart)]} a ${info.label} period should start on; a date inside a finalized period is refused.`
              : undefined
          }
          preview={
            <PreviewCard
              title="Next period"
              scenario={
                draft.dirty
                  ? "Worked out by the server from the values on screen (nothing is saved yet)."
                  : schedule.data?.frontier
                    ? `With the saved settings. Last finalized or paid ${info.label} day: ${dayText(schedule.data.frontier)}.`
                    : `With the saved settings. Nothing is finalized or paid on ${info.label} yet.`
              }
              testId={`${cycle}-next-period-preview`}
            >
              {draft.dirty ? (
                invalid ? (
                  <PreviewLine tone="warn" label="Not a complete rule yet" result="Fix the date first." />
                ) : preview.isLoading ? (
                  <PreviewLine label="Checking with the server" result="..." />
                ) : preview.isError ? (
                  <PreviewLine
                    tone="warn"
                    label="The server could not check these values"
                    result={saveErrorText(preview.error) ?? "try again"}
                  />
                ) : preview.data ? (
                  <ServerPreviewLines cycle={cycle} preview={preview.data} />
                ) : null
              ) : schedule.data?.configError ? (
                <PreviewLine tone="warn" label="Not a complete rule yet" result={schedule.data.configError} />
              ) : schedule.data?.next ? (
                <>
                  <PreviewLine
                    tone="info"
                    label="Next period to generate"
                    result={periodLine(schedule.data.next)}
                    testId={`${cycle}-preview-next`}
                  />
                  <PreviewLine label="Can be generated" result={generateWhen(schedule.data.next)} />
                  {schedule.data.then.length > 0 && (
                    <PreviewLine label="Then" result={schedule.data.then.map((p) => p.label).join(", ")} />
                  )}
                </>
              ) : (
                <PreviewLine label="Checking with the server" result={schedule.isError ? "could not be read" : "..."} />
              )}
              <PreviewLine
                label={`With the saved settings, the ${info.label} payroll page says`}
                result={
                  serverNext.data
                    ? `${serverNext.data.periodStart} to ${serverNext.data.periodEnd}${serverNext.data.periodEnded ? " (ended)" : " (not ended yet)"}`
                    : (serverNextError ?? "...")
                }
              />
            </PreviewCard>
          }
        >
          <div className="space-y-1">
            <Input
              id={`${cycle}-first-period-input`}
              type="date"
              value={form.anchorDate}
              disabled={locked}
              onChange={(e) => set("anchorDate", e.target.value)}
              aria-invalid={errors.anchorDate ? true : undefined}
              className="w-44"
            />
            {errors.anchorDate ? (
              <p role="alert" className="text-xs font-medium text-red-600">
                {errors.anchorDate}
              </p>
            ) : dateMissing ? (
              <p
                className="rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-800"
                data-testid={`${cycle}-date-missing`}
              >
                Not set: {info.label} payroll cannot be generated until you choose it.
              </p>
            ) : (
              <p className="text-xs text-gray-500">
                {info.needsDate
                  ? typedDate && anchorChanged
                    ? `Saved as ${formatDayLong(forwardToWeekStart(typedDate, form.weekStart))}: a date is moved forward to the start weekday.`
                    : "Any date works: it is moved forward to the start weekday."
                  : "Optional: Weekly periods are the same with or without it."}
              </p>
            )}
          </div>
        </SettingBlock>
      </SettingsSection>

      <ScheduleTools
        cycle={cycle}
        schedule={schedule.data}
        loading={schedule.isLoading}
        error={schedule.isError ? (saveErrorText(schedule.error) ?? null) : null}
        readOnly={readOnly}
      />

      <p className="px-1 text-[12px] leading-snug text-slate-500" data-testid={`${cycle}-late-pointer`}>
        What a late day costs a production worker (free late days and deduction slabs) is on{" "}
        <TextLink to={`/hr/settings?tab=late_detection#${cycle}-late-allowance`}>
          Late Detection - Production - {info.label}
        </TextLink>
        : the {info.label} late rules apply to every production worker, whatever their pay category.
      </p>

      <StickySave
        dirty={draft.dirty}
        saving={saving}
        onSave={save}
        onDiscard={draft.discard}
        saveLabel={`Save ${info.label} settings`}
        disabled={locked || invalid || busy || !!previewProblem || (draft.dirty && preview.isLoading)}
        hint={
          invalid
            ? "Fix the values marked in red first."
            : previewProblem
              ? previewProblem
              : branchLogin
                ? "The pay periods are company-wide: an administrator changes them."
                : undefined
        }
      />

      <ConfirmChanges
        open={confirming}
        onOpenChange={setConfirming}
        title={`Change the ${info.label} periods?`}
        changes={changes}
        confirmLabel="Save"
        onConfirm={() => void saveNow()}
      >
        {preview.data?.proposed && (
          <div className="space-y-2" data-testid={`${cycle}-confirm-server`}>
            {preview.data.proposed.effectiveFrom && (
              <p>
                The new rule applies from{" "}
                <b className="text-slate-900">{dayText(preview.data.proposed.effectiveFrom)}</b>, the day after the last
                finalized day ({dayText(preview.data.frontier)}). Finalized and paid periods never move.
              </p>
            )}
            {preview.data.proposed.firstPeriod && (
              <p>
                First period after the change:{" "}
                <b className="text-slate-900">{periodLine(preview.data.proposed.firstPeriod)}</b>, then {info.label}{" "}
                periods as set.
              </p>
            )}
            {preview.data.draftsReplaced.length > 0 && (
              <>
                <p>
                  These draft payslips (only Generated) are replaced when the new periods are generated, so their days
                  are paid once, by the new periods:
                </p>
                <DraftList groups={preview.data.draftsReplaced} />
              </>
            )}
          </div>
        )}
      </ConfirmChanges>
    </div>
  );
}
