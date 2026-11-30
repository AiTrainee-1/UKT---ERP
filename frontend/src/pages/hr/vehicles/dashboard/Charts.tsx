import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, Tooltip, XAxis, YAxis } from "recharts";
import { BarChart3, PieChart as PieIcon } from "lucide-react";
import { EmptyNote, SectionCard } from "@/components/payroll/kit/parts";
import { ChartContainer } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import type { DayCount, StatusSlice, VehicleCardStatus } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { CARD_STATUS_META } from "../logic";

// The dashboard's two small charts, in the attendance / analytics recharts style: thin marks, a dashed grid, small
// ticks, the figures beside the chart in words (the colour is never the only cue) and the same numbers as a table for a
// screen reader.

const tick = { fontSize: 10 };

const dayLabel = (iso: string) => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric" });
};

/** How many vehicles are in each status: a donut with the legend in words (each line filters the cards). */
export function StatusDonut({
  slices,
  loading,
  active,
  onPick,
}: {
  slices: StatusSlice[];
  loading: boolean;
  active: string;
  onPick: (status: VehicleCardStatus) => void;
}) {
  const data = slices.filter((s) => s.count > 0);
  const total = data.reduce((n, s) => n + s.count, 0);
  return (
    <SectionCard
      title="By status"
      description="The fleet right now"
      icon={PieIcon}
      testId="chart-status"
      className="min-w-0"
    >
      {loading ? (
        <Skeleton className="h-40 w-full rounded-xl" />
      ) : total === 0 ? (
        <EmptyNote icon={PieIcon} title="No vehicles yet" className="py-8" />
      ) : (
        <div className="flex items-center gap-4">
          <div className="relative h-32 w-32 shrink-0">
            <ChartContainer
              config={Object.fromEntries(
                data.map((s) => [
                  s.status,
                  { label: CARD_STATUS_META[s.status].label, color: CARD_STATUS_META[s.status].hex },
                ]),
              )}
              className="aspect-square h-32 w-32"
              role="img"
              aria-label={`Vehicles by status: ${data.map((s) => `${CARD_STATUS_META[s.status].label} ${s.count}`).join(", ")}`}
            >
              <PieChart>
                <Pie
                  data={data}
                  dataKey="count"
                  nameKey="status"
                  innerRadius={38}
                  outerRadius={60}
                  paddingAngle={data.length > 1 ? 2 : 0}
                  strokeWidth={0}
                  isAnimationActive={false}
                >
                  {data.map((s) => (
                    <Cell key={s.status} fill={CARD_STATUS_META[s.status].hex} />
                  ))}
                </Pie>
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xl font-black tabular-nums text-slate-900">{total}</span>
              <span className="text-[10px] text-slate-500">vehicles</span>
            </div>
          </div>
          <ul className="min-w-0 flex-1 space-y-1" data-testid="chart-status-legend">
            {data.map((s) => {
              const meta = CARD_STATUS_META[s.status];
              const on = active === s.status;
              return (
                <li key={s.status}>
                  <button
                    type="button"
                    onClick={() => onPick(s.status)}
                    aria-pressed={on}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs transition-colors hover:bg-slate-50",
                      on && "bg-slate-100",
                    )}
                    data-testid={`legend-${s.status}`}
                  >
                    <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", meta.dot)} aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-slate-700">{s.label ?? meta.label}</span>
                    <b className="tabular-nums text-slate-900">{s.count}</b>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}

function DayTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { value?: number; payload?: { label?: string } }[];
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
      <p className="font-semibold text-slate-800">{payload[0].payload?.label}</p>
      <p className="mt-0.5 text-slate-600">
        Trips: <b className="tabular-nums text-slate-900">{payload[0].value ?? 0}</b>
      </p>
    </div>
  );
}

/** Trips started on each of the last seven days. */
export function WeekUsage({ days, loading }: { days: DayCount[]; loading: boolean }) {
  const rows = days.map((d) => ({ ...d, label: dayLabel(d.date) }));
  const total = rows.reduce((n, d) => n + d.count, 0);
  return (
    <SectionCard
      title="Usage this week"
      description={loading ? "Trips per day" : `${total} trip${total === 1 ? "" : "s"} in the last 7 days`}
      icon={BarChart3}
      testId="chart-week"
      className="min-w-0"
    >
      {loading ? (
        <Skeleton className="h-36 w-full rounded-xl" />
      ) : rows.length === 0 ? (
        <EmptyNote icon={BarChart3} title="No trips in the last 7 days" className="py-8" />
      ) : (
        <>
          <ChartContainer
            config={{ count: { label: "Trips", color: CARD_STATUS_META.in_use.hex } }}
            className="aspect-auto h-36 w-full"
            role="img"
            aria-label={`Trips per day: ${rows.map((r) => `${r.label} ${r.count}`).join(", ")}`}
          >
            <BarChart data={rows} margin={{ top: 6, right: 4, left: -18, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={tick} interval={0} tickLine={false} />
              <YAxis allowDecimals={false} tick={tick} width={36} tickLine={false} />
              <Tooltip content={<DayTooltip />} cursor={{ fill: "#f1f5f9" }} />
              <Bar dataKey="count" fill={CARD_STATUS_META.in_use.hex} radius={[4, 4, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ChartContainer>
          <table className="sr-only">
            <caption>Trips per day</caption>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date}>
                  <td>{r.label}</td>
                  <td>{r.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </SectionCard>
  );
}
