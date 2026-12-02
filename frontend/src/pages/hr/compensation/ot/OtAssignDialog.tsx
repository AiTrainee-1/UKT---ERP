import { useState } from "react";
import { ArrowLeft, CalendarCheck, CalendarPlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  otSourceOf,
  useAssignOtCompensation,
  usePlacementCalendar,
  type AssignOtResult,
  type PlacementCalendar,
  type PlacementDay,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { errorMessage, minutesText } from "../logic";
import { ErrorNotice, Notice, useSingleFlight } from "../ui";
import { DayInfo, MonthGrid, type MonthGridRules } from "../leave/PlaceCompDialog";
import { REASON_MAX_DEFAULT, dayText, shiftWord } from "../leave/place-comp-logic";
import { claimByLabel } from "../expiry-text";
import {
  ALLOWANCE_LATE_TONE,
  ALLOWANCE_LEGEND,
  allowanceDayDescribe,
  allowanceDayMark,
  allowanceDayNote,
  allowanceDayOk,
  allowanceDayProblem,
  appliedText,
  assignSummaryText,
  assignedTitle,
  itemTitle,
  lateOf,
  minutesOf,
  offDayLabel,
  valueOf,
  wholeDayOk,
  wholeDayProblem,
  type OtAssignTarget,
} from "./ot-assign-logic";
import type { Pause } from "./ot-logic";

/**
 * HR assigns one OT item on a date it picks (owner brief 2026-11-30): a Type 1 allowance (its minutes move that day's
 * on-time limit: a late day it covers, or a day still to come) or a Type 2 record's shift value (placed WHOLE on a day that
 * takes it; also a worked Sunday / holiday served as a Type 2 item). The month is the server's calendar for the item (GET
 * /compensation/placements/calendar, source `allowance:<id>` / `overtime:<id>`); a day that cannot be chosen is greyed out
 * and says why when it is pressed. An allowance applies at once (HR is the approver); a Type 2 value is SENT for approval
 * (owner 2026-12-02): the Department Head, then HR, and nothing is given until HR approves it (Requests, or Compensation
 * Leave > Applied). Either shows in the employee's claim history.
 */
export function OtAssignDialog({
  target,
  pause = null,
  onClose,
  onAssigned,
}: {
  /** The employee and the item; the dialog is open while this is set. */
  target: OtAssignTarget | null;
  /** Why assigning is paused now (a switch, the login's right), or null. */
  pause?: Pause;
  onClose: () => void;
  onAssigned?: (result: AssignOtResult) => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[94vh] max-w-xl overflow-y-auto" data-testid="ota-dialog">
        {target && (
          <OtAssignBody
            key={`${target.employeeId}-${target.item.type}-${target.item.recordId}`}
            target={target}
            pause={pause}
            onCancel={onClose}
            onDone={(result) => {
              onAssigned?.(result);
              onClose();
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The dialog's content, also the second step of "Assign compensation" (with Back to the employee's items). */
export function OtAssignBody({
  target,
  pause,
  onCancel,
  onDone,
  onBack,
}: {
  target: OtAssignTarget;
  pause: Pause;
  onCancel: () => void;
  onDone: (result: AssignOtResult) => void;
  /** Back to the list the item was picked from (Assign compensation). */
  onBack?: () => void;
}) {
  const [month, setMonth] = useState<string | null>(null);
  const source = otSourceOf(target.item.type, target.item.recordId);
  const query = usePlacementCalendar({ employeeId: target.employeeId, month, source });
  const cal = query.data;
  const code = cal?.employee.employeeCode || target.employeeCode;
  const allowance = target.item.type === "allowance";
  const offDay = offDayLabel(target.item);

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-6 text-left">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm">
            <CalendarPlus size={16} aria-hidden />
          </span>
          <span data-testid="ota-title">
            {allowance
              ? `Assign OT allowance to ${target.employeeName}`
              : `Send ${offDay ? offDay.toLowerCase() : "shift compensation"} of ${target.employeeName} for approval`}
          </span>
        </DialogTitle>
        <DialogDescription data-testid="ota-description">
          {code && <span className="font-mono">{code} · </span>}
          {allowance
            ? "Pick a late day the allowance covers (its late minutes are shown) or a day still to come. HR's assignment applies at once, with no Department Head step, and shows in the employee's claim history."
            : "Pick a working day that can take the whole value. It is sent to the employee's Department Head, then HR: nothing is given until HR approves it (in Requests, or under Compensation Leave → Applied). It shows in the employee's claim history."}
        </DialogDescription>
      </DialogHeader>

      {query.isLoading && (
        <p className="flex items-center gap-2 py-6 text-sm text-slate-600" role="status" data-testid="ota-loading">
          <Loader2 size={16} className="animate-spin" aria-hidden /> Reading the calendar…
        </p>
      )}
      {query.isError && !cal && (
        <div className="space-y-2">
          <ErrorNotice testId="ota-load-error">
            Could not read the calendar. {errorMessage(query.error, "Check the connection and try again.")}
          </ErrorNotice>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
            {onBack && (
              <Button type="button" variant="ghost" size="sm" onClick={onBack} data-testid="ota-back">
                <ArrowLeft size={14} className="mr-1" aria-hidden /> Back
              </Button>
            )}
          </div>
        </div>
      )}
      {cal && (
        <Loaded
          target={target}
          cal={cal}
          pause={pause}
          fetching={query.isFetching}
          onMonth={setMonth}
          onRefresh={() => void query.refetch()}
          onCancel={onCancel}
          onDone={onDone}
          onBack={onBack}
        />
      )}
    </div>
  );
}

function Loaded({
  target,
  cal,
  pause,
  fetching,
  onMonth,
  onRefresh,
  onCancel,
  onDone,
  onBack,
}: {
  target: OtAssignTarget;
  cal: PlacementCalendar;
  pause: Pause;
  fetching: boolean;
  onMonth: (month: string) => void;
  onRefresh: () => void;
  onCancel: () => void;
  onDone: (result: AssignOtResult) => void;
  onBack?: () => void;
}) {
  const { toast } = useToast();
  const assign = useAssignOtCompensation();
  const once = useSingleFlight();
  const { item } = target;
  const allowance = item.type === "allowance";
  const offDay = offDayLabel(item);
  const minutes = minutesOf(cal.source, item);
  const value = valueOf(cal.source, item);
  const reasonMax = cal.reasonMax || REASON_MAX_DEFAULT;
  const [pick, setPick] = useState<string | null>(null);
  const [inspect, setInspect] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const ok = (day: PlacementDay) => (allowance ? allowanceDayOk(day, minutes) : wholeDayOk(day, value));
  const problem = (day: PlacementDay) => (allowance ? allowanceDayProblem(day, minutes) : wholeDayProblem(day, value));
  const rules: MonthGridRules = allowance
    ? {
        selectable: ok,
        problem,
        mark: allowanceDayMark,
        tone: (day) => (lateOf(day) !== null ? ALLOWANCE_LATE_TONE : undefined),
        describe: allowanceDayDescribe,
        pickedMark: `${minutes}m`,
        legend: ALLOWANCE_LEGEND,
      }
    : { selectable: ok, problem };

  const byDate = new Map(cal.days.map((d) => [d.date, d]));
  const picked = pick ? byDate.get(pick) : undefined;
  // a pick the month no longer allows (it was read again) is dropped
  const valid = !!picked && ok(picked);
  const shown = inspect ? byDate.get(inspect) : valid ? picked : undefined;
  const text = reason.trim();
  const reasonProblem = text.length > reasonMax ? `The reason can be at most ${reasonMax} characters.` : null;
  // the claim window (2026-12-01): an expired source can no longer be assigned (canClaim false, refusalCode "expired")
  const useBy = claimByLabel(cal.source);
  const blocked =
    pause?.reason ??
    cal.source.refusal ??
    (cal.source.canClaim === false || cal.source.refusalCode === "expired"
      ? "Its claim window has ended, so it has expired and can no longer be assigned."
      : null) ??
    (cal.source.canPlace === false
      ? "Nothing can be assigned from this now."
      : !allowance && value <= 0
        ? "This record has no shift value to place."
        : null);
  const canSend = valid && !blocked && !reasonProblem && !assign.isPending;

  const choose = (day: PlacementDay) => {
    setError(null);
    if (!ok(day)) {
      setInspect(day.date);
      return;
    }
    setInspect(null);
    setPick(pick === day.date && valid ? null : day.date);
  };

  const goMonth = (key: string | null) => {
    if (!key) return;
    setPick(null);
    setInspect(null);
    setError(null);
    onMonth(key);
  };

  const send = () =>
    once(async () => {
      if (!canSend || !pick) return;
      setError(null);
      try {
        const res = await assign.mutateAsync({
          employeeId: target.employeeId,
          source: otSourceOf(item.type, item.recordId),
          useDate: pick,
          reason: text,
        });
        // the server's sentence starts "Applied: ..." / "Sent ..." like the title, so the title is not said twice
        // the server says whether it applied it (Type 1) or sent it for approval (Type 2); an older one: the type decides
        const title = res.sent ? "Sent for approval" : res.applied ? "Applied" : assignedTitle(item);
        const said = (res.message ?? "").replace(/^Applied:\s*/i, "");
        toast({
          title,
          description: said
            ? said.charAt(0).toUpperCase() + said.slice(1)
            : appliedText(target.employeeName, item, pick),
        });
        onDone(res);
      } catch (err) {
        setError(errorMessage(err, "It could not be assigned. Check the connection and try again."));
        // the day may have changed meanwhile (a punch, a leave, another claim): read the month again
        onRefresh();
      }
    });

  const shownRefused = shown ? !ok(shown) : false;
  const note = shown && allowance ? allowanceDayNote(shown, minutes) : null;
  // a day that can be chosen: our line says what placing it does (the server's own note says the same, shorter)
  const why = shown ? (shownRefused ? problem(shown) : note ? null : shown.reason) : null;

  return (
    <>
      <div className="space-y-1 rounded-2xl border border-slate-100 bg-white p-3 shadow-sm" data-testid="ota-source">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="min-w-0 text-sm font-semibold text-slate-900" data-testid="ota-source-title">
            {itemTitle({ ...item, minutes, shifts: value })}
          </p>
          <p className="text-xs tabular-nums text-slate-500" data-testid="ota-source-figures">
            {allowance
              ? `${minutesText(minutes)} allowance`
              : `${offDay ? "System value " : ""}${shiftWord(value)}, placed whole`}
          </p>
        </div>
        {!allowance && (
          <p className="text-[11px] font-semibold text-indigo-700" data-testid="ota-approval-path">
            Approval: the Department Head, then HR.
          </p>
        )}
        {item.extraMinutes != null && item.extraMinutes > 0 && (
          <p className="text-[11px] text-slate-500">
            Earned by {minutesText(item.extraMinutes)} past the shift end on {dayText(item.workDate)}.
          </p>
        )}
        {useBy && (
          <p className="text-[11px] font-semibold text-amber-700" data-testid="ota-use-by">
            {useBy}
            {cal.source.usableFrom && cal.source.usableUntil
              ? `: it can be used on a day from ${dayText(cal.source.usableFrom)} to ${dayText(cal.source.usableUntil)}.`
              : "."}
          </p>
        )}
      </div>

      {pause?.reason && (
        <Notice accent="amber" testId="ota-pause">
          <p>{pause.reason}.</p>
        </Notice>
      )}
      {cal.source.refusal && (
        <Notice accent="amber" testId="ota-refusal">
          <p>{cal.source.refusal}</p>
        </Notice>
      )}

      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <section className="space-y-2">
          <Step n={1}>Pick a day</Step>
          <MonthGrid
            cal={cal}
            cap={allowance ? minutes : value}
            pick={valid && pick ? { date: pick, amount: allowance ? minutes : value } : null}
            fetching={fetching}
            onDay={choose}
            onMonth={goMonth}
            rules={rules}
          />
          {shown && (
            <DayInfo
              day={shown}
              cap={allowance ? minutes : value}
              refused={shownRefused}
              reason={why && why !== note ? why : null}
              note={note}
            />
          )}
        </section>

        <section className="space-y-1.5">
          <Step n={2}>Reason (optional)</Step>
          <Textarea
            id="ota-reason"
            rows={2}
            value={reason}
            maxLength={reasonMax + 50}
            placeholder="e.g. Assigned at the employee's request"
            onChange={(e) => {
              setReason(e.target.value);
              setError(null);
            }}
            aria-label="Reason (optional)"
            aria-invalid={!!reasonProblem}
            data-testid="ota-reason"
          />
          <p className={cn("text-[11px]", reasonProblem ? "font-semibold text-rose-700" : "text-slate-500")}>
            {reasonProblem ?? `${text.length} / ${reasonMax}. It is kept with the claim in the employee's history.`}
          </p>
        </section>

        {valid && pick && (
          <Notice accent="slate" testId="ota-summary">
            <p>{assignSummaryText(target.employeeName, item, { minutes, value }, pick, picked)}</p>
          </Notice>
        )}

        {error && <ErrorNotice testId="ota-error">{error}</ErrorNotice>}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <p className="max-w-xs text-xs text-slate-500" data-testid="ota-footer-note">
            {blocked
              ? "Nothing can be assigned from here now: see the note above."
              : valid
                ? allowance
                  ? "Assign applies it at once."
                  : "Send passes it to the Department Head, then HR."
                : "Pick a day to assign it to."}
          </p>
          <div className="flex flex-wrap gap-2">
            {onBack && (
              <Button type="button" variant="ghost" onClick={onBack} disabled={assign.isPending} data-testid="ota-back">
                <ArrowLeft size={14} className="mr-1" aria-hidden /> Back
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onCancel} disabled={assign.isPending}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!canSend}
              title={blocked ?? undefined}
              className="bg-sky-600 hover:bg-sky-700"
              data-testid="ota-assign"
            >
              {assign.isPending ? (
                <Loader2 size={14} className="mr-1 animate-spin" aria-hidden />
              ) : (
                <CalendarCheck size={14} className="mr-1" aria-hidden />
              )}
              {allowance ? "Assign" : "Send for approval"}
            </Button>
          </div>
        </div>
      </form>
    </>
  );
}

function Step({ n, children }: { n: number; children: string }) {
  return (
    <p className="flex items-center gap-2 text-sm font-bold text-slate-900">
      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#006496] text-[11px] font-black text-white">
        {n}
      </span>
      {children}
    </p>
  );
}
