import { useState } from "react";
import { CalendarDays, Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePlacementCalendar, type PlacementDay } from "@/lib/api-client/custom-hooks";
import { dateLong, dateShort, errorMessage, shiftsText } from "../logic";
import { ErrorNotice, Notice } from "../ui";
import { DayInfo, MonthGrid } from "../leave/PlaceCompDialog";

// "Choose date" in Type 2 -> Assign -> Relaxation (owner 2026-11-28): a calendar of the employee's attendance in the
// month of the overtime (Absent, On Leave, Half Day ... as the attendance shows them), so HR picks the day the shifts
// top up instead of typing a date. Only a day that can take ALL the shifts chosen in the row can be picked (a smaller
// day would be refused by Assign); the pick only fills the row's granted date - Assign still does the write.

export type RelaxationPickTarget = {
  recordId: number;
  employeeId: number;
  employeeName: string;
  /** The OT day. */
  otDate: string;
  /** The shifts chosen in the Assign row. */
  shifts: number;
  /** The granted date already in the row ("" = none). */
  current: string;
};

const EPS = 1e-9;

/** Can this day take every one of `shifts`? */
const takesAll = (day: Pick<PlacementDay, "amounts">, shifts: number) =>
  day.amounts.some((a) => Math.abs(a - shifts) < EPS);

export function RelaxationDatePicker({
  target,
  onPick,
  onClose,
}: {
  target: RelaxationPickTarget | null;
  onPick: (date: string) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[94vh] max-w-xl overflow-y-auto" data-testid="rdp-dialog">
        {target && (
          <PickerBody
            key={`${target.recordId}-${target.shifts}`}
            target={target}
            onPick={(date) => {
              onPick(date);
              onClose();
            }}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PickerBody({
  target,
  onPick,
  onClose,
}: {
  target: RelaxationPickTarget;
  onPick: (date: string) => void;
  onClose: () => void;
}) {
  const query = usePlacementCalendar({
    employeeId: target.employeeId,
    month: null,
    source: `relaxation:${target.recordId}`,
    shifts: target.shifts,
  });
  const cal = query.data;
  const [picked, setPicked] = useState<string | null>(target.current || null);
  const [inspect, setInspect] = useState<string | null>(null);
  const byDate = new Map((cal?.days ?? []).map((d) => [d.date, d]));
  const pickedDay = picked ? byDate.get(picked) : undefined;
  const valid = !!pickedDay && takesAll(pickedDay, target.shifts);
  const shown = inspect ? byDate.get(inspect) : valid ? pickedDay : undefined;
  const refusal = cal?.source.refusal ?? null;

  const choose = (day: PlacementDay) => {
    if (!takesAll(day, target.shifts)) {
      setInspect(day.date);
      return;
    }
    setInspect(null);
    setPicked(picked === day.date ? null : day.date);
  };

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <CalendarDays size={16} aria-hidden />
          </span>
          Choose the day for {target.employeeName}
        </DialogTitle>
        <DialogDescription>
          Overtime of {dateShort(target.otDate)}: {shiftsText(target.shifts)} of relaxation. Pick a day of the same
          month the employee was absent or on leave (or a half day); that day is topped up when you assign.
        </DialogDescription>
      </DialogHeader>

      {query.isLoading && (
        <p className="flex items-center gap-2 py-6 text-sm text-slate-600" role="status" data-testid="rdp-loading">
          <Loader2 size={16} className="animate-spin" aria-hidden /> Reading the attendance…
        </p>
      )}
      {query.isError && !cal && (
        <div className="space-y-2">
          <ErrorNotice testId="rdp-error">
            Could not read the attendance. {errorMessage(query.error, "Check the connection and try again.")}
          </ErrorNotice>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {cal && (
        <>
          {refusal && <ErrorNotice testId="rdp-refusal">{refusal}</ErrorNotice>}
          <MonthGrid
            cal={cal}
            cap={target.shifts}
            pick={valid && picked ? { date: picked, amount: target.shifts } : null}
            fetching={query.isFetching}
            onDay={choose}
            onMonth={() => undefined}
          />
          {shown && <DayInfo day={shown} cap={target.shifts} refused={!takesAll(shown, target.shifts)} />}
          {inspect &&
            byDate.get(inspect) &&
            !takesAll(byDate.get(inspect)!, target.shifts) &&
            byDate.get(inspect)!.amounts.length > 0 && (
              <p className="text-xs text-amber-800" data-testid="rdp-too-small">
                This day can take at most {shiftsText(Math.max(...byDate.get(inspect)!.amounts))}: lower the shifts in
                the row, or pick another day.
              </p>
            )}
          {valid && picked && (
            <Notice accent="slate" testId="rdp-summary">
              <p>
                {dateLong(picked)} will be topped up by {shiftsText(target.shifts)} when you press Assign.
              </p>
            </Notice>
          )}
        </>
      )}

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={!valid || !picked || !!refusal}
          onClick={() => picked && onPick(picked)}
          data-testid="rdp-use"
        >
          <Check size={14} className="mr-1.5" aria-hidden />
          Use this date
        </Button>
      </DialogFooter>
    </div>
  );
}
