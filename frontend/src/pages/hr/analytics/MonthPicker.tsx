import { useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useAnalyticsMonths } from "./api";
import {
  FIRST_MONTH,
  FIRST_YEAR,
  canPickMonth,
  monthKey,
  monthKeyLabel,
  monthOfIso,
  parseMonthKey,
  shiftMonthKey,
  type MonthKey,
} from "./month";
import type { AnalyticsTab } from "./types";

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The height of the page's filter controls (the filter bar's h-10). */
const CONTROL_H = "h-10";

/**
 * The page's month: ‹ November 2026 › (the HR portal's month stepper, components/date-range), the name opening the year's
 * twelve months with how many employees have records in each (GET /hr-analytics/months, asked while it is open). A month
 * after this one cannot be picked; a month with no records can, and says so. Always on screen (owner 2026-12-02: a month
 * filter is one you can pick, not arrows only).
 */
export function MonthPicker({
  tab,
  month,
  active,
  today,
  onPick,
  testId = "month",
  className,
}: {
  tab: AnalyticsTab;
  month: MonthKey;
  /** The whole month is shown (not a week or a custom range of it): the name reads as chosen. */
  active: boolean;
  today: string;
  onPick: (month: MonthKey) => void;
  testId?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => parseMonthKey(month)!.year);
  const current = monthOfIso(today);
  const thisYear = parseMonthKey(current)!.year;
  const counts = useAnalyticsMonths(tab, year, open);
  const prev = shiftMonthKey(month, -1);
  const next = shiftMonthKey(month, 1);

  return (
    <div
      className={cn(
        "flex w-full min-w-0 items-center overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm sm:w-auto",
        className,
      )}
      role="group"
      aria-label="Month"
      data-testid={testId}
    >
      <button
        type="button"
        onClick={() => onPick(prev)}
        disabled={month <= FIRST_MONTH}
        aria-label="Previous month"
        className={cn(
          CONTROL_H,
          "grid w-10 shrink-0 place-items-center text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300",
        )}
        data-testid={`${testId}-prev`}
      >
        <ChevronLeft size={16} aria-hidden />
      </button>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setYear(parseMonthKey(month)!.year);
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              CONTROL_H,
              "flex min-w-0 flex-1 items-center justify-center gap-2 border-x border-slate-200 px-3 text-sm tabular-nums transition-colors hover:bg-slate-50 sm:min-w-[11rem] sm:flex-none",
              active ? "font-semibold text-slate-900" : "text-slate-600",
            )}
            aria-label={`${monthKeyLabel(month)}: pick a month`}
            data-testid={`${testId}-name`}
          >
            <CalendarDays size={15} className="shrink-0 text-indigo-600" aria-hidden />
            <span className="truncate">{monthKeyLabel(month)}</span>
            <ChevronDown size={14} className="shrink-0 opacity-60" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent align="center" className="w-72 p-3" data-testid={`${testId}-panel`}>
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setYear((y) => Math.max(FIRST_YEAR, y - 1))}
              disabled={year <= FIRST_YEAR}
              aria-label="Previous year"
              className="grid h-8 w-8 place-items-center rounded-md text-slate-600 hover:bg-slate-100 disabled:text-slate-300"
              data-testid={`${testId}-year-prev`}
            >
              <ChevronLeft size={15} aria-hidden />
            </button>
            <span className="text-sm font-semibold tabular-nums text-slate-900" data-testid={`${testId}-year`}>
              {year}
            </span>
            <button
              type="button"
              onClick={() => setYear((y) => Math.min(thisYear, y + 1))}
              disabled={year >= thisYear}
              aria-label="Next year"
              className="grid h-8 w-8 place-items-center rounded-md text-slate-600 hover:bg-slate-100 disabled:text-slate-300"
              data-testid={`${testId}-year-next`}
            >
              <ChevronRight size={15} aria-hidden />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {MONTH_SHORT.map((name, i) => {
              const key = monthKey(year, i + 1);
              const later = !canPickMonth(key, today);
              const chosen = key === month;
              const n = counts.data?.[key];
              const words =
                n === undefined ? "" : n === 0 ? "no records" : `${n} ${n === 1 ? "employee" : "employees"}`;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={later}
                  aria-pressed={chosen}
                  aria-label={`${monthKeyLabel(key)}${words ? `, ${words}` : ""}`}
                  onClick={() => {
                    onPick(key);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex h-12 flex-col items-center justify-center rounded-md text-sm leading-tight transition-colors",
                    chosen
                      ? active
                        ? "bg-primary font-semibold text-primary-foreground"
                        : "bg-primary/10 font-semibold text-primary ring-1 ring-primary/30"
                      : "text-slate-700 hover:bg-slate-100",
                    later && "cursor-not-allowed text-slate-300 hover:bg-transparent",
                  )}
                  data-testid={`${testId}-pick-${key}`}
                >
                  <span>{name}</span>
                  {!later && (
                    <span
                      className={cn(
                        "text-[10px] tabular-nums",
                        chosen && active
                          ? "text-primary-foreground opacity-80"
                          : n
                            ? "text-slate-500"
                            : "text-slate-300",
                      )}
                      data-testid={`${testId}-count-${key}`}
                    >
                      {n === undefined ? (counts.isFetching ? "…" : "") : n === 0 ? "none" : n}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[11px] leading-snug text-slate-500">
            The number under a month is how many employees have records in it; only they are listed.
          </p>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        onClick={() => onPick(next)}
        disabled={!canPickMonth(next, today)}
        aria-label="Next month"
        className={cn(
          CONTROL_H,
          "grid w-10 shrink-0 place-items-center text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300",
        )}
        data-testid={`${testId}-next`}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  );
}
