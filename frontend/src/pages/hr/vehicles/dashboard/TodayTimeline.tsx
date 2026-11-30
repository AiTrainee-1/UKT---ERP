import { useMemo } from "react";
import { CalendarClock } from "lucide-react";
import { EmptyNote, SectionCard } from "@/components/payroll/kit/parts";
import { Skeleton } from "@/components/ui/skeleton";
import type { TodayRow, TripStatus, VehicleCard } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  HOURS,
  TRIP_STATUS_LABEL,
  barOf,
  formatDate,
  formatTime,
  hourLabel,
  nowMark,
  personName,
  todayIso,
} from "../logic";
import { PlateChip } from "../parts";

/** A trip's bar: a solid blue while out, red when overdue, a dashed outline while only booked, soft green once back. */
const BAR: Record<TripStatus, string> = {
  active: "bg-blue-500 text-white",
  overdue: "bg-red-500 text-white",
  scheduled: "border border-dashed border-blue-400 bg-blue-50 text-blue-800",
  returned: "border border-green-300 bg-green-100 text-green-800",
  cancelled: "hidden",
};

const LEGEND: TripStatus[] = ["active", "scheduled", "overdue", "returned"];

/**
 * Who has which vehicle on the day: one row per vehicle in use or booked that day, the hours from 06:00 to 22:00 across,
 * each trip a bar (its colour and the legend say what it is), and a "now" line when the day is today.
 */
export function TodayTimeline({
  rows,
  cards,
  date,
  loading,
  onOpen,
}: {
  rows: TodayRow[];
  cards: VehicleCard[];
  date: string;
  loading: boolean;
  onOpen: (vehicleId: number) => void;
}) {
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);
  const shown = rows.filter((r) => r.trips.some((t) => t.status !== "cancelled"));
  const now = nowMark(date);
  const isToday = date === todayIso();

  return (
    <SectionCard
      id="today-timeline"
      title={isToday ? "Today" : formatDate(date)}
      description="Who has which vehicle, hour by hour (06:00 to 22:00)"
      icon={CalendarClock}
      testId="today-timeline"
      actions={
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600" aria-label="Legend">
          {LEGEND.map((s) => (
            <li key={s} className="inline-flex items-center gap-1.5">
              <span className={cn("inline-block h-2.5 w-4 rounded-sm", BAR[s])} aria-hidden />
              {TRIP_STATUS_LABEL[s]}
            </li>
          ))}
        </ul>
      }
    >
      {loading ? (
        <Skeleton className="h-32 w-full rounded-xl" />
      ) : shown.length === 0 ? (
        <EmptyNote
          icon={CalendarClock}
          title={isToday ? "No vehicle is in use or booked today" : "No vehicle was in use or booked that day"}
          className="py-8"
          testId="today-empty"
        />
      ) : (
        <div className="min-w-0" role="table" aria-label="Vehicles by hour">
          {/* the hours across: every other hour labelled, so the scale fits a phone */}
          <div className="flex items-end gap-2" role="row">
            <div className="w-24 shrink-0 sm:w-40" role="columnheader">
              <span className="sr-only">Vehicle</span>
            </div>
            <div className="relative h-5 min-w-0 flex-1" role="columnheader" aria-label="Hours">
              {HOURS.filter((h) => h % 2 === 0).map((h) => (
                <span
                  key={h}
                  className="absolute -translate-x-1/2 text-[10px] tabular-nums text-slate-400 first:translate-x-0 last:-translate-x-full"
                  style={{ left: `${((h - HOURS[0]) / (HOURS.length - 1)) * 100}%` }}
                >
                  {hourLabel(h)}
                </span>
              ))}
            </div>
          </div>
          <div className="mt-1 divide-y divide-slate-100">
            {shown.map((row) => {
              const card = byId.get(row.vehicleId);
              return (
                <div
                  key={row.vehicleId}
                  className="flex items-center gap-2 py-1.5"
                  role="row"
                  data-testid={`today-row-${row.vehicleId}`}
                >
                  <button
                    type="button"
                    onClick={() => onOpen(row.vehicleId)}
                    className="w-24 min-w-0 shrink-0 rounded-lg text-left hover:bg-slate-50 sm:w-40"
                    role="rowheader"
                  >
                    <PlateChip regNo={card?.registrationNo ?? row.registrationNo ?? `#${row.vehicleId}`} size="sm" />
                    {(card?.name ?? row.name) && (
                      <span className="mt-0.5 hidden truncate text-[11px] text-slate-500 sm:block">
                        {card?.name ?? row.name}
                      </span>
                    )}
                  </button>
                  <div className="relative h-8 min-w-0 flex-1 overflow-hidden rounded-lg bg-slate-50" role="cell">
                    {HOURS.slice(1, -1).map((h) => (
                      <span
                        key={h}
                        className={cn("absolute inset-y-0 w-px", h % 2 === 0 ? "bg-slate-200" : "bg-slate-100")}
                        style={{ left: `${((h - HOURS[0]) / (HOURS.length - 1)) * 100}%` }}
                        aria-hidden
                      />
                    ))}
                    {row.trips
                      .filter((t) => t.status !== "cancelled")
                      .map((t, i) => {
                        const bar = barOf(t.startAt, t.end, date);
                        if (!bar) return null;
                        const words = `${personName(t.employee)}: ${formatTime(t.startAt)} to ${formatTime(t.end)} (${TRIP_STATUS_LABEL[t.status] ?? t.status})`;
                        return (
                          <span
                            key={t.id ?? i}
                            className={cn(
                              "absolute inset-y-1 flex items-center overflow-hidden whitespace-nowrap px-1.5 text-[10.5px] font-semibold shadow-sm",
                              BAR[t.status] ?? BAR.scheduled,
                              bar.cutStart ? "rounded-l-none" : "rounded-l-md",
                              bar.cutEnd ? "rounded-r-none" : "rounded-r-md",
                            )}
                            style={{ left: `${bar.left}%`, width: `${bar.width}%` }}
                            title={words}
                            aria-label={words}
                            data-testid={`today-bar-${row.vehicleId}-${i}`}
                            data-status={t.status}
                          >
                            <span className="truncate">{personName(t.employee)}</span>
                          </span>
                        );
                      })}
                    {now != null && (
                      <span
                        className="absolute inset-y-0 w-0.5 bg-red-500"
                        style={{ left: `${now}%` }}
                        aria-hidden
                        data-testid="today-now"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </SectionCard>
  );
}
