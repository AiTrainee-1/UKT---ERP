import type { ReactNode } from "react";
import { ArrowRight, Factory } from "lucide-react";
import {
  useProductionCycles,
  type CycleSummary,
  type PayrollSettingsItem,
  type WindowState,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { SettingsSection } from "../kit/SettingBlock";
import { TextLink } from "../payroll/ui";
import { cycleLateRules } from "../late_detection/production";
import { formatRupees } from "../payroll/preview";
import {
  CYCLE_INFO,
  CYCLES,
  cycleAnchor,
  formatDayLong,
  formatPeriodLong,
  isConsolidated,
  LENGTH_WORDS,
  parseIsoDay,
  resolveCyclePeriod,
  weekRunsArrow,
  WINDOW_WORDS,
  type ConsolidatedCycle,
  type Day,
} from "./cycles";
import { savedProduction } from "./sections";

/** One step of how a production payslip is worked out: a number, a title, a line, and where it is set. */
function Step({ n, title, children, last }: { n: number; title: string; children: ReactNode; last?: boolean }) {
  return (
    <li className="relative flex min-w-0 gap-2.5 rounded-xl border border-slate-200 bg-white p-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#eff6fb] text-xs font-bold text-[#006496]">
        {n}
      </span>
      <div className="min-w-0 space-y-1 text-[12px] leading-snug text-slate-600">
        <p className="text-[13px] font-semibold text-slate-900">{title}</p>
        {children}
      </div>
      {!last && (
        <ArrowRight
          size={14}
          className="absolute -right-3 top-1/2 hidden -translate-y-1/2 text-slate-300 xl:block"
          aria-hidden
        />
      )}
    </li>
  );
}

/** One "label: value" line of a cycle's card. */
function Line({ label, children, tone }: { label: string; children: ReactNode; tone?: "bad" }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-t border-slate-100 py-1.5 first:border-t-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className={cn("text-[13px] font-medium tabular-nums", tone === "bad" ? "text-red-800" : "text-slate-800")}>
        {children}
      </dd>
    </div>
  );
}

const isoPeriod = (start: string, end: string) => {
  const s = parseIsoDay(start);
  const e = parseIsoDay(end);
  return s && e ? formatPeriodLong({ start: s, end: e }) : `${start} – ${end}`;
};

const dayWords = (iso: string | null | undefined) => {
  const d = parseIsoDay(iso);
  return d ? formatDayLong(d) : null;
};

/** Where the next BiWeekly / Monthly window stands (GET payroll/production/cycles `next.state` of a window). */
const WINDOW_STATE_WORDS: Record<WindowState, string> = {
  open: "weeks still to finalize on Weekly",
  ready: "ready to finalize",
  finalized: "finalized, not paid yet",
  paid: "paid",
};

const LATE_LINK = "/hr/settings?tab=late_detection#weekly-late-allowance";

/**
 * How a production payslip is put together, in four steps, each linked to where it is set; then each pay cycle as a card
 * from the SAVED settings and the server's summary (GET payroll/production/cycles). Weekly is the payroll source of truth
 * (2026-12-04): its card has the week, the first period, the current week and the next week to generate. BiWeekly /
 * Monthly generate nothing: their cards say how many Weekly weeks a window holds, the first week it is counted from
 * (saved, derived, or why there is none), the next window and where it stands. PF / ESI judges a week's pay x 4 and the
 * Weekly late rules apply to every worker. Then where the production bonus is set.
 */
export function ProductionOverview({ settings, today }: { settings: PayrollSettingsItem; today: Day }) {
  const saved = savedProduction(settings);
  const summary = useProductionCycles();
  const perShift = Number(saved.payBonus.defaultSalaryPerShift) || 0;

  return (
    <SettingsSection
      icon={Factory}
      title="How a production payslip is worked out"
      purpose="Four steps, each set in one place. This tab holds the Weekly weeks, the first week the BiWeekly and Monthly windows are counted from, and the rate for new production employees."
      testId="production-pay-overview"
    >
      <ol className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="production-pay-steps">
        <Step n={1} title="Shifts earned each day">
          <p>A day's punches become shifts (0.25, 0.5, 1, 1.5 ...) by the shift groups, ladders and breaks.</p>
          <TextLink to="/hr/settings?tab=production_shifts">Production Shifts</TextLink>
        </Step>
        <Step n={2} title="× the worker's Salary Per Shift">
          <p>
            Each worker's own rate.{" "}
            {perShift > 0
              ? `New production employees start from ${formatRupees(perShift)} a shift.`
              : "No rate is suggested for new employees."}
          </p>
          <TextLink to="/hr/settings?tab=production_payroll#default-salary-per-shift">Pay &amp; Bonus</TextLink>
        </Step>
        <Step n={3} title="Generated weekly, paid by pay category">
          <p>
            Every worker's weeks are generated and finalized on the Weekly page. Weekly workers are paid each week;
            BiWeekly and Monthly workers are paid 2 and 4 of those weeks together on their own pages.
          </p>
          <TextLink to="/hr/employees/productionEmployee">Production Employees</TextLink>
        </Step>
        <Step n={4} title="Less PF, ESI and late days" last>
          <p>
            PF and ESI for Co Emp workers only, each week judged on its own. Late deductions are{" "}
            <strong className={settings.prodLateDetectionEnabled ? "text-emerald-700" : "text-slate-700"}>
              {settings.prodLateDetectionEnabled ? "ON" : "OFF"}
            </strong>
            , by the Weekly late rules for every worker.
          </p>
          <p className="flex flex-wrap gap-x-3">
            <TextLink to="/hr/settings?tab=pf_esi#prod-pf-rules">PF &amp; ESI</TextLink>
            <TextLink to="/hr/settings?tab=late_detection#prod-late-switch">Late Detection</TextLink>
          </p>
        </Step>
      </ol>

      <h4 className="mb-2 mt-5 text-sm font-semibold text-slate-900">The three pay cycles</h4>
      <ul className="grid gap-3 md:grid-cols-3" data-testid="production-cycle-summary">
        {CYCLES.map((cycle) =>
          isConsolidated(cycle) ? (
            <WindowSummaryCard
              key={cycle}
              cycle={cycle}
              settings={settings}
              server={summary.data?.cycles.find((c) => c.cycle === cycle)}
              serverFailed={summary.isError}
            />
          ) : (
            <WeeklySummaryCard
              key={cycle}
              settings={settings}
              today={today}
              server={summary.data?.cycles.find((c) => c.cycle === cycle)}
              serverFailed={summary.isError}
            />
          ),
        )}
      </ul>

      <div
        className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13px] text-slate-700"
        data-testid="production-bonus-summary"
      >
        <span className="font-semibold text-slate-900">Statutory bonus</span>
        <span>has its own settings, apart from staff</span>
        <span className="flex flex-wrap gap-x-3">
          <TextLink to="/hr/settings?tab=bonus#production-bonus-percent">Production bonus settings</TextLink>
          <TextLink to="/hr/bonus/production">Production bonus</TextLink>
        </span>
      </div>
    </SettingsSection>
  );
}

/** The free late days and slabs of the Weekly late rules (every production worker's, 2026-12-04), with a link to them. */
function LateLine({ settings }: { settings: PayrollSettingsItem }) {
  const late = cycleLateRules(settings, "weekly");
  return (
    <Line label="Late days">
      {late.allowance} free, {late.slabs.length} slab{late.slabs.length === 1 ? "" : "s"} (Weekly rules){" "}
      <TextLink to={LATE_LINK}>Change</TextLink>
    </Line>
  );
}

/** The Weekly card: the cycle that generates every worker's payroll, week by week. */
function WeeklySummaryCard({
  settings,
  today,
  server,
  serverFailed,
}: {
  settings: PayrollSettingsItem;
  today: Day;
  server: CycleSummary | undefined;
  serverFailed: boolean;
}) {
  const cycle = "weekly";
  const info = CYCLE_INFO[cycle];
  const rule = savedProduction(settings).cycles[cycle];
  const anchored = cycleAnchor(cycle, rule);
  const blocked = "error" in anchored;
  const current = resolveCyclePeriod(today, cycle, rule);
  const typed = parseIsoDay(rule.anchorDate);
  const roster = server?.roster;

  return (
    <li
      className={cn(
        "flex min-w-0 flex-col rounded-xl border p-3.5",
        blocked ? "border-red-200 bg-red-50/60" : "border-slate-200 bg-white",
      )}
      data-testid={`production-cycle-summary-${cycle}`}
    >
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2">
        <p className="text-[15px] font-semibold text-slate-900">{info.label}</p>
        <p className="text-xs text-slate-500">
          {LENGTH_WORDS[cycle].days}, paid {info.every}
          {server ? ` · ${server.assigned} ${server.assigned === 1 ? "worker" : "workers"} paid weekly` : ""}
        </p>
      </div>
      <p className="mb-1 text-[12px] leading-snug text-slate-600" data-testid={`production-cycle-role-${cycle}`}>
        Generates the payroll of every production worker{typeof roster === "number" ? ` (${roster} now)` : ""}, week by
        week. Only Weekly workers are paid here.
      </p>
      <dl>
        <Line label="Week runs">{weekRunsArrow(rule.weekStart)}</Line>
        <Line label="First period" tone={blocked ? "bad" : undefined}>
          {"anchor" in anchored && typed ? formatDayLong(anchored.anchor) : blocked ? "Not set" : "Not needed"}
        </Line>
        <Line label="Current week">{"period" in current ? formatPeriodLong(current.period) : "Not known"}</Line>
        <Line label="Next to generate" tone={server?.configError ? "bad" : undefined}>
          {server?.next
            ? `${isoPeriod(server.next.periodStart, server.next.periodEnd)}${
                server.next.state === "generated"
                  ? " (generated, still open)"
                  : server.next.periodEnded
                    ? " (ended)"
                    : ""
              }`
            : server?.configError
              ? "Not known"
              : serverFailed
                ? "Could not be read"
                : "..."}
        </Line>
        <Line label="PF / ESI estimate">× {info.monthlyFactor} a week's pay</Line>
        <LateLine settings={settings} />
      </dl>
      <p className="mt-auto flex flex-wrap gap-x-4 pt-2 text-[12px]">
        <TextLink to={`/hr/settings?tab=production_payroll#${cycle}-week-start`}>{info.label} settings</TextLink>
        <TextLink to={info.path}>{info.label} payroll</TextLink>
      </p>
    </li>
  );
}

/**
 * A BiWeekly / Monthly card: never generated. A window is 2 / 4 weeks of the Weekly payroll counted from the first week,
 * finalized and paid on the cycle's own page once every week of it is finalized on Weekly.
 */
function WindowSummaryCard({
  cycle,
  settings,
  server,
  serverFailed,
}: {
  cycle: ConsolidatedCycle;
  settings: PayrollSettingsItem;
  server: CycleSummary | undefined;
  serverFailed: boolean;
}) {
  const info = CYCLE_INFO[cycle];
  const stored = settings.prodCycles?.[cycle];
  const weekStart = savedProduction(settings).cycles.weekly.weekStart;
  // the server's summary when it has come back, else the saved settings (both carry the first week since 2026-12-04)
  const source = server ?? stored;
  const firstWeek = source?.firstWeek ?? null;
  const firstWeekSaved = !!source?.firstWeekSaved;
  const problem = source?.firstWeekProblem ?? server?.configError ?? null;
  const blocked = !!source && !firstWeek;
  const nextState = server?.next?.state as WindowState | undefined;

  return (
    <li
      className={cn(
        "flex min-w-0 flex-col rounded-xl border p-3.5",
        blocked ? "border-red-200 bg-red-50/60" : "border-slate-200 bg-white",
      )}
      data-testid={`production-cycle-summary-${cycle}`}
    >
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2">
        <p className="text-[15px] font-semibold text-slate-900">{info.label}</p>
        <p className="text-xs text-slate-500">
          {WINDOW_WORDS[cycle].length}, paid {info.every}
          {server ? ` · ${server.assigned} ${server.assigned === 1 ? "worker" : "workers"}` : ""}
        </p>
      </div>
      <p className="mb-1 text-[12px] leading-snug text-slate-600" data-testid={`production-cycle-role-${cycle}`}>
        Never generated: each window is {info.weeks} weeks of the Weekly payroll, finalized and paid on the {info.label}{" "}
        page once its weeks are finalized on Weekly.
      </p>
      <dl>
        <Line label="Weeks run">{weekRunsArrow(weekStart)} (Weekly)</Line>
        <Line label="First week" tone={blocked ? "bad" : undefined}>
          {firstWeek
            ? `${dayWords(firstWeek) ?? firstWeek}${firstWeekSaved ? "" : " (derived)"}`
            : source
              ? "Not set"
              : "..."}
        </Line>
        <Line label="Next window" tone={server?.configError ? "bad" : undefined}>
          {server?.next
            ? `${isoPeriod(server.next.periodStart, server.next.periodEnd)}${
                nextState && WINDOW_STATE_WORDS[nextState] ? ` (${WINDOW_STATE_WORDS[nextState]})` : ""
              }`
            : server?.configError
              ? "Not known"
              : serverFailed
                ? "Could not be read"
                : "..."}
        </Line>
        <Line label="PF / ESI estimate">× 4 a week's pay, each week</Line>
        <LateLine settings={settings} />
      </dl>
      {blocked && problem && (
        <p className="mt-1.5 text-[12px] font-semibold text-red-800" data-testid={`production-cycle-problem-${cycle}`}>
          {problem}
        </p>
      )}
      <p className="mt-auto flex flex-wrap gap-x-4 pt-2 text-[12px]">
        <TextLink to={`/hr/settings?tab=production_payroll#${cycle}-first-period`}>{info.label} first week</TextLink>
        <TextLink to={info.path}>{info.label} payroll</TextLink>
      </p>
    </li>
  );
}
