import { AlertTriangle, CalendarDays, Fingerprint, UserCheck, UserX, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ContractHeadcount, ContractSummary } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { dayTitle, presentRate, stampText, timeText, workers } from "./logic";
import { EmptyRow, FIRST, FROM, LAST, LoadError, SkeletonRows, StatButton } from "./parts";

/** Where a tile or a headcount row leads. */
export type OverviewJump =
  | { to: "workers"; enrolled?: "no" | "never_punched" }
  | { to: "presence"; status?: "present" | "absent"; contractorId?: number; unitId?: number };

type Props = {
  date: string;
  today: string;
  onDate: (date: string) => void;
  summary: ContractSummary | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  stale: boolean;
  /** The tabs a tile or a row can lead to (a hidden tab is never offered). */
  canOpen: { workers: boolean; presence: boolean };
  onJump: (jump: OverviewJump) => void;
};

/** Overview: the day's headcount (registered, present, absent, not enrolled) and the same by contractor and by unit. */
export function OverviewTab({ date, today, onDate, summary, loading, failed, onRetry, stale, canOpen, onJump }: Props) {
  const s = summary;
  const go = (j: OverviewJump) => {
    if (canOpen[j.to]) onJump(j);
  };
  const value = (n: number | undefined) => (s ? (n ?? 0) : "—");
  const isToday = date === today;
  const dayWord = isToday ? "today" : "that day";

  return (
    <div className="space-y-4" data-testid="cw-overview">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="cw-overview-date" className="flex items-center gap-1.5 text-sm font-semibold text-slate-700">
            <CalendarDays size={15} className="text-slate-500" /> Day
          </label>
          <Input
            id="cw-overview-date"
            type="date"
            value={date}
            max={today}
            onChange={(e) => e.target.value && onDate(e.target.value)}
            className="h-9 w-44 rounded-xl text-sm"
            data-testid="cw-overview-date"
          />
          {!isToday && (
            <Button variant="outline" size="sm" className="h-9 rounded-xl" onClick={() => onDate(today)}>
              Today
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground" data-testid="cw-overview-asof">
          {dayTitle(date)}
          {s?.asOf && isToday ? ` · live, as of ${timeText(s.asOf) || stampText(s.asOf)}` : ""}
        </p>
      </div>

      {failed ? (
        <LoadError what="the headcount" onRetry={onRetry} />
      ) : (
        <>
          <div className={cn("grid grid-cols-2 gap-3 lg:grid-cols-4", stale && "opacity-60 transition-opacity")}>
            <StatButton
              testId="cw-stat-registered"
              label="Registered"
              value={value(s?.registered)}
              sub={s ? `${s.contractors} contractor${s.contractors === 1 ? "" : "s"}` : undefined}
              icon={Users}
              tone="bg-teal-50 text-teal-900"
              ring="#0d9488"
              selected={false}
              onClick={() => go({ to: "workers" })}
            />
            <StatButton
              testId="cw-stat-present"
              label={isToday ? "Present today" : "Present"}
              value={value(s?.present)}
              sub={s ? `${presentRate(s.present, s.registered)} of the registered` : undefined}
              icon={UserCheck}
              tone="bg-green-50 text-green-900"
              ring="#16a34a"
              selected={false}
              onClick={() => go({ to: "presence", status: "present" })}
            />
            <StatButton
              testId="cw-stat-absent"
              label={isToday ? "Absent today" : "Absent"}
              value={value(s?.absent)}
              sub={s ? `No punch ${dayWord}` : undefined}
              icon={UserX}
              tone={s && s.absent > 0 ? "bg-red-50 text-red-900" : "bg-gray-100 text-gray-700"}
              ring="#dc2626"
              selected={false}
              onClick={() => go({ to: "presence", status: "absent" })}
            />
            <StatButton
              testId="cw-stat-not-enrolled"
              label="Not enrolled on device"
              value={value(s?.notEnrolled)}
              sub={s ? (s.notEnrolled > 0 ? "Their punches cannot arrive" : "Everyone is enrolled") : undefined}
              icon={Fingerprint}
              tone={s && s.notEnrolled > 0 ? "bg-orange-50 text-orange-900" : "bg-gray-100 text-gray-700"}
              ring="#ea580c"
              selected={false}
              onClick={() => go({ to: "workers", enrolled: "no" })}
            />
          </div>

          {s && s.enrolledNeverPunched > 0 && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
              data-testid="cw-never-punched"
            >
              <span className="flex items-start gap-2">
                <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                <span>
                  <b>{workers(s.enrolledNeverPunched)}</b> ticked as enrolled but no punch has come from{" "}
                  {s.enrolledNeverPunched === 1 ? "that number" : "those numbers"} yet. Check the device user id on the
                  device.
                </span>
              </span>
              {canOpen.workers && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 bg-white"
                  onClick={() => go({ to: "workers", enrolled: "never_punched" })}
                  data-testid="cw-never-punched-show"
                >
                  Show them
                </Button>
              )}
            </div>
          )}

          <div className="grid gap-4 xl:grid-cols-2">
            <HeadcountTable
              title="By contractor"
              testId="cw-by-contractor"
              rows={s?.byContractor ?? []}
              loading={loading}
              emptyHint="Add a contractor and their workers to see the headcount here."
              clickable={canOpen.presence}
              onOpen={(row) => row.id && go({ to: "presence", contractorId: row.id })}
            />
            <HeadcountTable
              title="By unit"
              testId="cw-by-unit"
              rows={s?.byUnit ?? []}
              loading={loading}
              emptyHint="Workers are counted under the unit they work at."
              clickable={canOpen.presence}
              onOpen={(row) => row.id && go({ to: "presence", unitId: row.id })}
            />
          </div>
        </>
      )}
    </div>
  );
}

function HeadcountTable({
  title,
  rows,
  loading,
  emptyHint,
  clickable,
  onOpen,
  testId,
}: {
  title: string;
  rows: ContractHeadcount[];
  loading: boolean;
  emptyHint: string;
  clickable: boolean;
  onOpen: (row: ContractHeadcount) => void;
  testId: string;
}) {
  const total = rows.reduce(
    (t, r) => ({
      registered: t.registered + r.registered,
      present: t.present + r.present,
      absent: t.absent + r.absent,
    }),
    { registered: 0, present: 0, absent: 0 },
  );
  return (
    <Card className="min-w-0" data-testid={testId}>
      <div className="border-b px-4 py-3">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        <p className="text-xs text-muted-foreground">
          {clickable ? "Click a row to see who was present and absent." : "Registered, present and absent on the day."}
        </p>
      </div>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>{title === "By unit" ? "Unit" : "Contractor"}</TableHead>
              <TableHead className="text-right">Registered</TableHead>
              <TableHead className="text-right">Present</TableHead>
              <TableHead className="text-right">Absent</TableHead>
              <TableHead className={cn(FROM.lg, LAST, "text-right")}>Present %</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rows.length === 0 ? (
              <SkeletonRows cols={5} rows={3} />
            ) : rows.length === 0 ? (
              <EmptyRow
                cols={5}
                filtered={false}
                title="Nobody registered yet"
                hint={emptyHint}
                testId={`${testId}-empty`}
              />
            ) : (
              <>
                {rows.map((r, i) => (
                  <TableRow
                    key={`${r.id ?? "none"}-${i}`}
                    className={cn(clickable && r.id ? "cursor-pointer" : undefined)}
                    onClick={() => onOpen(r)}
                    data-testid={`${testId}-row`}
                  >
                    <TableCell className={cn(FIRST, "max-w-[16rem]")}>
                      <span className="block truncate text-sm font-semibold text-slate-900">{r.name}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{r.registered}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-green-700">{r.present}</TableCell>
                    <TableCell
                      className={cn("text-right tabular-nums", r.absent > 0 ? "text-red-600" : "text-slate-500")}
                    >
                      {r.absent}
                    </TableCell>
                    <TableCell className={cn(FROM.lg, LAST, "text-right tabular-nums text-muted-foreground")}>
                      {presentRate(r.present, r.registered)}
                    </TableCell>
                  </TableRow>
                ))}
                {rows.length > 1 && (
                  <TableRow className="bg-slate-50/80 hover:bg-slate-50/80" data-testid={`${testId}-total`}>
                    <TableCell className={cn(FIRST, "text-sm font-bold text-slate-900")}>Total</TableCell>
                    <TableCell className="text-right font-bold tabular-nums">{total.registered}</TableCell>
                    <TableCell className="text-right font-bold tabular-nums text-green-700">{total.present}</TableCell>
                    <TableCell className="text-right font-bold tabular-nums text-red-600">{total.absent}</TableCell>
                    <TableCell className={cn(FROM.lg, LAST, "text-right font-bold tabular-nums")}>
                      {presentRate(total.present, total.registered)}
                    </TableCell>
                  </TableRow>
                )}
              </>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
