import { useState } from "react";
import { CalendarCheck2, CalendarClock, CalendarDays, CalendarRange, Info, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  useConsolidatedSchedule,
  type ConsolidatedSchedule,
  type ConsolidatedWindowItem,
} from "@/lib/api-client/custom-hooks";
import { useProductionSchedule } from "@/lib/api-client/custom-hooks/production-schedule";
import { cn } from "@/lib/utils";
import { PreviewCard, PreviewLine, SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { CYCLE_SECTIONS, productionText } from "../ProductionPayrollTab.meta";
import { saveErrorText, type Draft } from "../payroll/form";
import { ConfirmChanges, StickySave, TextLink } from "../payroll/ui";
import { Tile } from "./CycleCard";
import {
  CYCLE_INFO,
  consolidatedLine,
  normalizeWeekStart,
  weekRunsArrow,
  WEEK_START_NAME,
  WINDOW_WORDS,
  type ConsolidatedCycle,
} from "./cycles";
import { dayText, RemoveGeneratedPayroll } from "./ScheduleTools";
import { cycleErrors, hasCycleErrors, type CycleForm } from "./sections";

const block = (id: string) => ({ id, ...productionText(id) });

const WEEKLY_SETTINGS = "/hr/settings?tab=production_payroll#weekly-week-start";

/** "Open · 1 of 2 weeks finalized" / "Paid". */
function windowResult(w: ConsolidatedWindowItem): string {
  const weeks = w.weeks.length;
  const progress =
    w.state === "open" && weeks > 0 ? ` · ${w.weeksFinalized} of ${weeks} weeks finalized on Weekly` : "";
  return `${w.stateLabel}${progress}${w.isNext ? " · next due" : ""}`;
}

/** The windows side by side, oldest first: the one due next ringed, finalized and paid ones muted. */
function WindowStrip({ windows, testId }: { windows: ConsolidatedWindowItem[]; testId: string }) {
  const items = [...windows].sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  return (
    <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5" data-testid={testId}>
      {items.map((w) => {
        const done = w.state === "finalized" || w.state === "paid";
        return (
          <li
            key={`${w.periodStart}|${w.periodEnd}`}
            className={cn(
              "min-w-0 rounded-lg border px-2.5 py-2 text-[12px] leading-snug",
              w.isNext
                ? "border-[#006496] bg-[#eff6fb] text-slate-900 ring-1 ring-[#006496]"
                : done
                  ? "border-slate-200 bg-slate-50 text-slate-500"
                  : "border-slate-200 bg-white text-slate-700",
            )}
            data-state={w.state}
            data-next={w.isNext ? "true" : "false"}
          >
            <p className="font-semibold tabular-nums">{w.label}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1">
              <span
                className={cn(
                  "rounded-full px-1.5 py-px text-[10px] font-bold",
                  w.state === "paid" && "bg-emerald-100 text-emerald-800",
                  w.state === "finalized" && "bg-slate-200 text-slate-700",
                  w.state === "ready" && "bg-amber-100 text-amber-800",
                  w.state === "open" && "bg-slate-100 text-slate-600",
                )}
              >
                {w.stateLabel}
              </span>
              {w.isNext && (
                <span className="rounded-full bg-[#006496] px-1.5 py-px text-[10px] font-bold text-white">
                  Next due
                </span>
              )}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {w.weeksFinalized} of {w.weeks.length} weeks finalized on Weekly
            </p>
          </li>
        );
      })}
    </ol>
  );
}

/** The windows a schedule answer lists as preview lines, oldest first (at most five). */
function WindowLines({ windows, testId }: { windows: ConsolidatedWindowItem[]; testId: string }) {
  const items = [...windows].sort((a, b) => a.periodStart.localeCompare(b.periodStart)).slice(0, 5);
  if (items.length === 0) return <PreviewLine label="Windows" result="none to show" />;
  return (
    <div className="space-y-1.5" data-testid={testId}>
      {items.map((w) => (
        <PreviewLine
          key={`${w.periodStart}|${w.periodEnd}`}
          tone={w.isNext ? "info" : "neutral"}
          label={w.label}
          result={windowResult(w)}
        />
      ))}
    </div>
  );
}

/** What the server says about the first week now: the saved one, the derived one, or why there is none. */
function firstWeekWords(schedule: ConsolidatedSchedule | undefined, problem: string | null): string {
  if (!schedule) return problem ?? "...";
  if (!schedule.firstWeek) return schedule.problem ?? problem ?? "Not set";
  return schedule.firstWeekSaved
    ? `${dayText(schedule.firstWeek)} (saved)`
    : `${dayText(schedule.firstWeek)} (derived from the old first period start, not saved yet)`;
}

/**
 * Settings -> Production Payroll -> BiWeekly / Monthly (owner 2026-12-04, weekly source of truth): nothing is generated on
 * these cycles any more. A window is 2 (BiWeekly) or 4 (Monthly) consecutive weeks of the Weekly payroll, counted from the
 * category's FIRST WEEK, and is finalized and paid on its own page. This card shows the window at a glance (its length, the
 * Weekly weeks it is made of, the first week, the PF / ESI rule), the windows around today as the SERVER counts them
 * (GET payroll/production/consolidated/schedule), and the first week to change: typed, the server previews the windows it
 * would give or says why it cannot be saved; saving sends `{prodCycles: {[cycle]: {firstWeek}}}` only. The week start,
 * the first period start, Reset and the late rules of these cycles are retired: the Weekly ones apply to everyone.
 * Remove generated payroll stays, below, only while old per-cycle draft periods (before 4 Dec 2026) are left.
 */
export function ConsolidatedCyclePanel({
  cycle,
  draft,
  saved,
  weeklyWeekStart,
  savedProblem,
  branchLogin,
  readOnly,
  saving,
  busy,
  onSave,
  onUseDerived,
}: {
  cycle: ConsolidatedCycle;
  draft: Draft<CycleForm>;
  saved: CycleForm;
  /** The saved Weekly week start (the windows are made of its weeks). */
  weeklyWeekStart: string;
  /** Why the saved settings give no first week (GET /api/payroll-settings firstWeekProblem), else null. */
  savedProblem: string | null;
  /** A branch login: the first week is company-wide, so it sees it but cannot change it. */
  branchLogin: boolean;
  readOnly: boolean;
  saving: boolean;
  busy: boolean;
  onSave: () => Promise<void>;
  /** Clears the saved first week (null): the windows go back to the one derived from the old first period start. */
  onUseDerived: () => Promise<void>;
}) {
  const info = CYCLE_INFO[cycle];
  const { form, set } = draft;
  const errors = cycleErrors(form);
  const invalid = hasCycleErrors(errors);
  const locked = readOnly || branchLogin;
  const [confirming, setConfirming] = useState<"save" | "derived" | null>(null);

  const typed = form.firstWeek.trim();
  const proposed = draft.dirty && !invalid && typed ? typed : null;
  // the saved first week's windows; with a date typed, the same request with ?firstWeek= (the server's preview of it)
  const savedSchedule = useConsolidatedSchedule(cycle);
  const preview = useConsolidatedSchedule(cycle, proposed);
  // old per-cycle drafts (before 4 Dec 2026) Remove generated payroll can still delete
  const oldSchedule = useProductionSchedule(cycle);
  const oldDrafts = oldSchedule.data?.generatedPeriods ?? [];

  const schedule = savedSchedule.data;
  const answer = proposed ? (preview.data?.proposed ?? null) : null;
  const previewProblem = answer?.problem ?? null;
  const previewLoading = !!proposed && preview.isLoading;
  const weekStart = normalizeWeekStart(schedule?.weekStart ?? weeklyWeekStart);
  const firstWeekSaved = schedule?.firstWeekSaved ?? false;
  const stripWindows = answer && !answer.problem ? answer.windows : (schedule?.windows ?? []);

  const typedWords = (iso: string) => (iso ? dayText(iso) : "derived from the old first period start");
  const changes = [
    {
      label: "First week",
      from: saved.firstWeek ? `${dayText(saved.firstWeek)}${firstWeekSaved ? "" : " (derived)"}` : "(none)",
      to: confirming === "derived" ? "derived from the old first period start" : typedWords(typed),
    },
  ];

  return (
    <div className="space-y-4">
      <SettingsSection
        icon={CalendarRange}
        title={CYCLE_SECTIONS[cycle].period}
        purpose={`Which weeks one ${info.label} payment covers. Nothing is generated here: the weeks are generated and finalized on the Weekly page, then the ${info.label} page finalizes the window and marks it paid for ${info.label} workers only.`}
        usedBy={[
          { label: `Production Payroll - ${info.label}`, to: info.path },
          { label: "Production Payroll - Weekly", to: CYCLE_INFO.weekly.path },
          { label: "Production Employees", to: "/hr/employees/productionEmployee" },
        ]}
        testId={`${cycle}-period-section`}
      >
        <p
          className="mt-2 flex items-start gap-2 rounded-xl border border-blue-100 bg-blue-50/70 px-3 py-2 text-[12px] leading-snug text-blue-900"
          data-testid={`${cycle}-weekly-rules-line`}
        >
          <Info size={14} className="mt-0.5 shrink-0 text-blue-500" />
          <span>
            {consolidatedLine(cycle)} <TextLink to={WEEKLY_SETTINGS}>Weekly settings</TextLink>
          </span>
        </p>

        <div
          className="grid grid-cols-1 gap-2.5 pt-3 sm:grid-cols-2 xl:grid-cols-4"
          data-testid={`${cycle}-cycle-card`}
        >
          <Tile
            label="Window"
            icon={<CalendarClock size={12} />}
            value={WINDOW_WORDS[cycle].length}
            sub={WINDOW_WORDS[cycle].year}
            testId={`${cycle}-length`}
          />
          <Tile
            label="Weeks run"
            icon={<CalendarDays size={12} />}
            value={weekRunsArrow(weekStart)}
            sub={`The Weekly weeks: each starts on a ${WEEK_START_NAME[weekStart]}.`}
            testId={`${cycle}-week-runs`}
          />
          <Tile
            label="First week"
            icon={<CalendarCheck2 size={12} />}
            tone={schedule && !schedule.firstWeek ? "bad" : "plain"}
            value={schedule?.firstWeek ? dayText(schedule.firstWeek) : schedule ? "Not set" : "..."}
            sub={
              schedule?.firstWeek
                ? firstWeekSaved
                  ? "Saved: every window is counted from it."
                  : "Derived from the old first period start until one is saved."
                : (schedule?.problem ?? savedProblem ?? undefined)
            }
            testId={`${cycle}-first-start`}
          />
          <Tile
            label="PF / ESI monthly estimate"
            icon={<Scale size={12} />}
            value="× 4 a week's pay"
            sub="Each week is judged on its own, as on Weekly; the window adds the weeks up."
            testId={`${cycle}-factor`}
          />
        </div>

        <div className="space-y-1.5 pt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Windows {answer && !answer.problem ? "with the first week typed (not saved yet)" : "around today"}
          </p>
          {savedSchedule.isLoading ? (
            <p className="text-xs text-slate-500">Checking the windows with the server...</p>
          ) : savedSchedule.isError ? (
            <p className="text-xs text-red-700" data-testid={`${cycle}-windows-error`}>
              {saveErrorText(savedSchedule.error) ?? "The windows could not be read."}
            </p>
          ) : stripWindows.length > 0 ? (
            <WindowStrip windows={stripWindows} testId={`${cycle}-windows`} />
          ) : (
            <p className="text-xs text-red-700" data-testid={`${cycle}-windows-none`}>
              {schedule?.problem ?? "No window can be counted until a first week is set."}
            </p>
          )}
          <p className="text-xs text-slate-500" data-testid={`${cycle}-frontier`}>
            {schedule?.frontier
              ? `The last finalized ${info.label} window ends ${dayText(schedule.frontier)}: a new first week must start after it, and finalized windows never move.`
              : `No ${info.label} window is finalized yet: a new first week may be any weekly period start.`}
          </p>
        </div>

        {branchLogin && (
          <p className="mt-2 text-[12px] text-amber-800" data-testid={`${cycle}-company-wide`}>
            The first week is one setting for the whole company: only an administrator can change it.
          </p>
        )}

        <SettingBlock
          {...block(`${cycle}-week-start`)}
          className="mt-4 border-t pt-5 first:border-t"
          affects={[
            {
              where: `Production Payroll - ${info.label}`,
              what: `every window is ${info.weeks} Weekly weeks; a new Weekly week start moves the windows after the last finalized one.`,
              to: info.path,
            },
          ]}
        >
          <p className="text-[13px] font-semibold text-slate-800" data-testid={`${cycle}-week-runs-line`}>
            Week runs {weekRunsArrow(weekStart)} (the Weekly week)
          </p>
          <p className="text-xs text-slate-500">
            Change it on <TextLink to={WEEKLY_SETTINGS}>Production Payroll - Weekly</TextLink>.
          </p>
        </SettingBlock>

        <SettingBlock
          {...block(`${cycle}-first-period`)}
          labelFor={`${cycle}-first-week-input`}
          defaultText="derived from the old first period start"
          affects={[
            {
              where: `Production Payroll - ${info.label}`,
              what: `which ${info.weeks} weeks each window holds, after the last finalized window.`,
              to: info.path,
            },
          ]}
          note="Finalized and paid windows keep their dates. A first week inside or before a finalized window, or one that is not the first day of a weekly period, is refused."
          preview={
            <PreviewCard
              title="Windows"
              scenario={
                draft.dirty
                  ? "Worked out by the server for the first week typed (nothing is saved yet)."
                  : `With the saved first week: ${firstWeekWords(schedule, savedProblem)}.`
              }
              testId={`${cycle}-first-week-preview`}
            >
              {draft.dirty ? (
                invalid ? (
                  <PreviewLine tone="warn" label="Not a complete date yet" result="Fix the date first." />
                ) : !typed ? (
                  <PreviewLine
                    label="Box left empty"
                    result="saving goes back to the derived first week"
                    testId={`${cycle}-first-week-cleared`}
                  />
                ) : previewLoading ? (
                  <PreviewLine label="Checking with the server" result="..." />
                ) : preview.isError ? (
                  <PreviewLine
                    tone="warn"
                    label="The server could not check this date"
                    result={saveErrorText(preview.error) ?? "try again"}
                  />
                ) : previewProblem ? (
                  <PreviewLine
                    tone="bad"
                    label="Cannot be saved"
                    result={previewProblem}
                    testId={`${cycle}-first-week-problem`}
                  />
                ) : answer ? (
                  <WindowLines windows={answer.windows} testId={`${cycle}-proposed-windows`} />
                ) : null
              ) : schedule ? (
                schedule.firstWeek ? (
                  <WindowLines windows={schedule.windows} testId={`${cycle}-saved-windows`} />
                ) : (
                  <PreviewLine tone="warn" label="No first week" result={schedule.problem ?? "Set one below."} />
                )
              ) : (
                <PreviewLine
                  label="Checking with the server"
                  result={savedSchedule.isError ? "could not be read" : "..."}
                />
              )}
            </PreviewCard>
          }
        >
          <div className="space-y-1.5">
            <Input
              id={`${cycle}-first-week-input`}
              type="date"
              value={form.firstWeek}
              disabled={locked}
              onChange={(e) => set("firstWeek", e.target.value)}
              aria-invalid={errors.firstWeek ? true : undefined}
              className="w-44"
            />
            {errors.firstWeek ? (
              <p role="alert" className="text-xs font-medium text-red-600">
                {errors.firstWeek}
              </p>
            ) : (
              <p className="text-xs text-gray-500" data-testid={`${cycle}-first-week-hint`}>
                {firstWeekSaved
                  ? `Saved. Pick the first day of a Weekly week (a ${WEEK_START_NAME[weekStart]}).`
                  : `Derived from the old first period start until you save one. Pick the first day of a Weekly week (a ${WEEK_START_NAME[weekStart]}).`}
              </p>
            )}
            {firstWeekSaved && !draft.dirty && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                disabled={locked || busy}
                onClick={() => setConfirming("derived")}
                data-testid={`${cycle}-use-derived`}
              >
                Use the derived first week
              </Button>
            )}
          </div>
        </SettingBlock>
      </SettingsSection>

      {oldDrafts.length > 0 && (
        <SettingsSection
          icon={CalendarClock}
          title={`Old ${info.label} draft periods`}
          purpose={`Draft ${info.label} payroll generated per period before 4 Dec 2026. It is replaced by itself when the Weekly page generates those weeks; remove one here only if it must go now.`}
          testId={`${cycle}-old-drafts`}
        >
          <div className="pt-2">
            <RemoveGeneratedPayroll
              cycle={cycle}
              periods={oldDrafts}
              can={oldSchedule.data?.can.remove ?? false}
              why={oldSchedule.data?.why.remove ?? null}
              readOnly={readOnly}
            />
          </div>
        </SettingsSection>
      )}

      <StickySave
        dirty={draft.dirty}
        saving={saving}
        onSave={() => setConfirming("save")}
        onDiscard={draft.discard}
        saveLabel={`Save ${info.label} first week`}
        disabled={locked || invalid || busy || !!previewProblem || previewLoading}
        hint={
          invalid
            ? "Fix the values marked in red first."
            : previewProblem
              ? previewProblem
              : branchLogin
                ? "The first week is company-wide: an administrator changes it."
                : undefined
        }
      />

      <ConfirmChanges
        open={confirming !== null}
        onOpenChange={(open) => !open && setConfirming(null)}
        title={
          confirming === "derived"
            ? `Use the derived ${info.label} first week?`
            : `Count the ${info.label} windows from a new first week?`
        }
        changes={changes}
        confirmLabel={confirming === "derived" ? "Use the derived first week" : "Save"}
        onConfirm={() => void (confirming === "derived" ? onUseDerived() : onSave())}
      >
        <div className="space-y-2" data-testid={`${cycle}-confirm-first-week`}>
          <p>
            Finalized and paid {info.label} windows never move. The windows after them are counted again in {info.weeks}
            -week steps from the first week{confirming === "derived" ? " derived from the old first period start" : ""}.
          </p>
          {confirming === "save" && answer && !answer.problem && answer.windows.length > 0 && (
            <p>
              Windows then:{" "}
              <b className="text-slate-900">
                {[...answer.windows]
                  .sort((a, b) => a.periodStart.localeCompare(b.periodStart))
                  .slice(0, 3)
                  .map((w) => w.label)
                  .join(", ")}
              </b>
              .
            </p>
          )}
        </div>
      </ConfirmChanges>
    </div>
  );
}
