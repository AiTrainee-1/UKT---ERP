import { ArrowUpRight, CalendarRange, ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { plural } from "@/components/payroll/kit/format";
import type { ConsolidatedWindowItem, CyclePeriod, WindowWeek } from "@/lib/api-client/custom-hooks";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { WEEK_STATE_TONE, sameWindow, weekStateText, weeklyPageHref, windowOptionLabel, windowParam } from "./logic";

/**
 * The window picker (owner 2026-12-04): a select of the category's windows (newest first, each with where it stands),
 * with Earlier / Later beside it. Earlier at the end of the list asks the server for older windows. It only chooses what
 * is shown, so a View-only login keeps it.
 */
export function WindowPicker({
  windows,
  window,
  onChange,
  onOlder,
  loading,
  weeksPerWindow,
}: {
  /** Newest first. */
  windows: readonly ConsolidatedWindowItem[];
  window: CyclePeriod;
  onChange: (next: CyclePeriod) => void;
  /** Ask for older windows (Earlier on the oldest one listed); undefined when no older can be asked for. */
  onOlder?: () => void;
  loading: boolean;
  weeksPerWindow: number;
}) {
  const index = windows.findIndex((w) => sameWindow(w, window));
  const later = index > 0 ? windows[index - 1] : null;
  const earlier = index >= 0 && index < windows.length - 1 ? windows[index + 1] : null;
  const pick = (w: CyclePeriod) => onChange({ periodStart: w.periodStart, periodEnd: w.periodEnd });
  return (
    <div
      className="clay-card flex flex-wrap items-center gap-2 rounded-2xl border border-slate-100 bg-white px-3 py-2.5 sm:px-4"
      data-testid="pcw-picker"
      {...{ [VIEW_SAFE_ATTR]: "" }}
    >
      <span className="flex items-center gap-2 text-xs font-semibold text-slate-600">
        <CalendarRange size={15} className="text-amber-600" aria-hidden />
        Window of {plural(weeksPerWindow, "week")}
      </span>
      <div className="flex min-w-0 flex-1 basis-72 items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-9 w-9 shrink-0 rounded-xl"
          aria-label="The window before"
          title="The window before"
          disabled={loading || (!earlier && !onOlder)}
          onClick={() => (earlier ? pick(earlier) : onOlder?.())}
          data-testid="pcw-earlier"
        >
          <ChevronLeft size={15} />
        </Button>
        <select
          value={index >= 0 ? windowParam(windows[index]) : ""}
          onChange={(e) => {
            const next = windows.find((w) => windowParam(w) === e.target.value);
            if (next) pick(next);
          }}
          aria-label="Window"
          disabled={loading || windows.length === 0}
          className="h-9 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
          data-testid="pcw-select"
        >
          {index < 0 && <option value="">{loading ? "Loading the windows…" : "Pick a window"}</option>}
          {windows.map((w) => (
            <option key={windowParam(w)} value={windowParam(w)}>
              {windowOptionLabel(w)}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-9 w-9 shrink-0 rounded-xl"
          aria-label="The window after"
          title="The window after"
          disabled={loading || !later}
          onClick={() => later && pick(later)}
          data-testid="pcw-later"
        >
          <ChevronRight size={15} />
        </Button>
      </div>
    </div>
  );
}

/**
 * The window's weeks (owner 2026-12-04): each week as the Weekly page has it - generated, finalized or not - with its rows
 * and a link that opens it on the Weekly page, where it is generated and finalized. A window is finalized only once every
 * week is.
 */
export function WindowWeeks({ weeks, loading }: { weeks: readonly WindowWeek[] | undefined; loading: boolean }) {
  if (loading || !weeks) {
    return (
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4" data-testid="pcw-weeks-loading">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-[76px] rounded-2xl bg-slate-100" />
        ))}
      </div>
    );
  }
  return (
    <section className="min-w-0 space-y-1.5" aria-label="The weeks of the window" data-testid="pcw-weeks">
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {weeks.map((week, i) => (
          <li
            key={windowParam(week)}
            className="flex min-w-0 flex-col gap-1.5 rounded-2xl border border-slate-100 bg-white px-3 py-2.5"
            data-testid={`pcw-week-${i}`}
            data-state={week.state}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <p className="text-xs font-bold text-slate-900">
                Week {i + 1}: <span className="font-semibold text-slate-700">{week.label}</span>
              </p>
              <Pill tone={WEEK_STATE_TONE[week.state]} testId={`pcw-week-${i}-state`}>
                {week.stateLabel}
              </Pill>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {weekStateText(week)}
              {week.rows > 0 ? ` · ${plural(week.rows, "weekly row")} of every category` : ""}
            </p>
            <Link
              href={weeklyPageHref(week)}
              className="inline-flex w-fit items-center gap-1 text-xs font-semibold text-amber-800 underline-offset-2 hover:underline"
              data-testid={`pcw-week-${i}-open`}
            >
              {week.finalized ? "Open on Weekly payroll" : "Generate / finalize it on Weekly payroll"}
              <ArrowUpRight size={12} aria-hidden />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
