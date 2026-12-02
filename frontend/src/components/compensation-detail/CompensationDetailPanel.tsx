import { useId, useMemo, useState, type ReactNode } from "react";
import {
  Ban,
  CalendarCheck,
  Check,
  ChevronUp,
  Clock,
  Fingerprint,
  Gift,
  Hourglass,
  Info,
  Landmark,
  LogIn,
  LogOut,
  MapPin,
  Navigation,
  PenLine,
  Send,
  Sun,
  TriangleAlert,
  Undo2,
  UserCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DrawerFields, DrawerSection, StatusChip } from "@/pages/hr/outpass-visitors/kit";
import {
  actionText,
  approvalExtras,
  compDetailOf,
  compSections,
  dayText,
  dayTone,
  earnedText,
  earnsText,
  lateText,
  minutesText,
  momentText,
  punchOrigin,
  punchTitle,
  requestedLine,
  roleText,
  shiftText,
  statusTone,
  statusWord,
  submittedByText,
  type CompDetail,
  type CompEarnedDay,
  type CompPunch,
  type CompRequestedDay,
  type CompSection,
  type PunchOrigin,
} from "./comp-detail";

type IconType = LucideIcon;

const TYPE_ICON: Record<string, IconType> = {
  ot_allowance: Clock,
  ot_shift: Clock,
  sunday_work: Sun,
  holiday_work: Landmark,
  birthday_credit: Gift,
  birthday_compensation: Gift,
  use_balance: CalendarCheck,
};

/** The chip of each punch origin (as the attendance calendar colours them) and its small icon. */
const PUNCH_LOOK: Record<PunchOrigin, { chip: string; icon: IconType }> = {
  device: { chip: "border-slate-200 bg-white text-slate-800", icon: Fingerprint },
  geo: { chip: "border-sky-200 bg-sky-50 text-sky-900", icon: MapPin },
  on_duty: { chip: "border-cyan-200 bg-cyan-50 text-cyan-900", icon: Navigation },
  missing_punch: { chip: "border-amber-200 bg-amber-50 text-amber-900", icon: TriangleAlert },
  other: { chip: "border-violet-200 bg-violet-50 text-violet-900", icon: PenLine },
};

const ACTION_LOOK: Record<string, { icon: IconType; dot: string }> = {
  submitted: { icon: Send, dot: "bg-indigo-50 text-indigo-700" },
  approved: { icon: Check, dot: "bg-teal-50 text-teal-700" },
  assigned: { icon: UserCheck, dot: "bg-teal-50 text-teal-700" },
  rejected: { icon: X, dot: "bg-rose-50 text-rose-700" },
  withdrawn: { icon: Undo2, dot: "bg-slate-100 text-slate-600" },
  cancelled: { icon: Ban, dot: "bg-slate-100 text-slate-600" },
  expired: { icon: Hourglass, dot: "bg-amber-50 text-amber-700" },
};
const ACTION_OTHER = { icon: Clock, dot: "bg-slate-100 text-slate-600" };

/** Every punch of a day as a row of chips that wrap (never a sideways scroll): the arrow says In / Out, the colour and the
 *  small icon where it came from, and the source in words beside the time. */
function PunchChips({ punches, testId }: { punches: CompPunch[]; testId: string }) {
  if (punches.length === 0) return null;
  return (
    <ol className="flex flex-wrap items-center gap-1" aria-label="Punches" data-testid={testId}>
      {punches.map((p, i) => {
        const look = PUNCH_LOOK[punchOrigin(p.source)];
        const Arrow = p.type === "out" ? LogOut : p.type === "ot" ? Clock : LogIn;
        const Icon = look.icon;
        const title = punchTitle(p);
        return (
          <li key={`${p.time}-${i}`} className="max-w-full list-none">
            <span
              title={title}
              aria-label={title}
              data-type={p.type}
              data-counted={p.counted === false ? "false" : undefined}
              className={cn(
                "inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
                look.chip,
                // not counted on the day (On-Duty still with HR / turned down, an On-Duty OT punch): dimmed, dashed
                p.counted === false && "border-dashed opacity-60",
              )}
            >
              <Arrow size={10} aria-hidden="true" className="shrink-0 opacity-70" />
              <span>{p.time}</span>
              {p.type === "ot" && <span className="text-[10px] font-bold">OT</span>}
              <Icon size={10} aria-hidden="true" className="shrink-0 opacity-60" />
              {p.sourceLabel && <span className="truncate font-medium opacity-80">{p.sourceLabel}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const present = <T extends { value: ReactNode }>(items: T[]) =>
  items.filter((i) => i.value !== null && i.value !== undefined && i.value !== "");

/** One day of the evidence: its date and verdict, the shift, the first and last punch, what it adds up to, every punch. */
function DayCard({
  title,
  day,
  testId,
  facts,
}: {
  title: string;
  day: CompEarnedDay | CompRequestedDay;
  testId: string;
  facts: { label: string; value: ReactNode; wide?: boolean }[];
}) {
  const shown = present(facts);
  return (
    <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50/60 p-3" data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-sm font-semibold text-slate-900">
          {title}
          {day.date && <span className="font-normal text-slate-600"> · {dayText(day.date)}</span>}
        </p>
        {(day.statusLabel || day.status) && (
          <StatusChip tone={dayTone(day.status)} testId={`${testId}-status`}>
            {day.statusLabel ?? statusWord(day.status ?? "")}
          </StatusChip>
        )}
      </div>
      {shown.length > 0 && <DrawerFields className="grid-cols-2 gap-y-2" items={shown} />}
      <PunchChips punches={day.punches} testId={`${testId}-punches`} />
      {day.punches.length === 0 && !day.firstPunch && !day.lastPunch && !day.note && (
        <p className="text-xs text-slate-500">No punches recorded</p>
      )}
      {day.note && (
        <p className="text-xs text-slate-600" data-testid={`${testId}-note`}>
          {day.note}
        </p>
      )}
    </div>
  );
}

function earnedFacts(day: CompEarnedDay) {
  return [
    { label: "Shift", value: shiftText(day.shift), wide: true },
    { label: "First punch", value: day.firstPunch },
    { label: "Last punch", value: day.lastPunch },
    {
      label: "Past the shift end",
      value: day.extraMinutes ? minutesText(day.extraMinutes) : null,
    },
  ];
}

function requestedFacts(day: CompRequestedDay) {
  return [
    { label: "Shift", value: shiftText(day.shift), wide: true },
    { label: "First punch", value: day.firstPunch },
    { label: "Last punch", value: day.lastPunch },
    { label: "Late", value: lateText(day) },
    { label: "Earns", value: earnsText(day.earns) },
  ];
}

/** The trail of the request: who did what and when, with every remark. */
function Trail({ detail, testId }: { detail: CompDetail; testId: string }) {
  const extras = approvalExtras(detail);
  return (
    <>
      {detail.trail.length > 0 && (
        <ol className="space-y-2" data-testid={`${testId}-trail`}>
          {detail.trail.map((t, i) => {
            const look = (t.action && ACTION_LOOK[t.action]) || ACTION_OTHER;
            const Icon = look.icon;
            const who = [roleText(t.role, t.roleLabel), t.name].filter(Boolean).join(": ");
            return (
              <li
                key={i}
                className="flex gap-2.5 rounded-xl border border-slate-100 bg-white px-3 py-2"
                data-testid={`${testId}-trail-${i}`}
              >
                <span
                  className={cn("mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full", look.dot)}
                  aria-hidden="true"
                >
                  <Icon size={13} />
                </span>
                <div className="min-w-0 text-xs">
                  <p className="font-semibold text-slate-900">
                    {actionText(t.action) || "Step"}
                    {who && <span className="font-normal text-slate-600"> · {who}</span>}
                  </p>
                  {t.at && <p className="tabular-nums text-slate-500">{momentText(t.at, { seconds: false })}</p>}
                  {t.comment && <p className="mt-0.5 break-words italic text-slate-700">“{t.comment}”</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {detail.stage && detail.status === "pending" && (
        <p className="flex items-center gap-1.5 text-xs font-semibold text-indigo-700" data-testid={`${testId}-stage`}>
          <Clock size={13} aria-hidden="true" /> Now: {detail.stage}
        </p>
      )}
      {extras.decidedAt && (
        <p className="text-xs text-slate-600">
          Decided <span className="tabular-nums">{momentText(extras.decidedAt, { seconds: false })}</span>
        </p>
      )}
      {extras.remarks && (
        <p className="break-words text-xs text-slate-700" data-testid={`${testId}-remarks`}>
          <span className="font-semibold">Remarks:</span> “{extras.remarks}”
        </p>
      )}
    </>
  );
}

/**
 * The details of one compensation request (owner brief 2026-12-02), the same on every HRMS screen: what it is and how much
 * with where it stands; the day it was earned and why; the date asked for (and the part of the day); when it was sent and by
 * whom; the reason; the attendance and every punch of the earned day and of the requested day; and the approval trail with
 * its times and remarks. A part with nothing to say is left out; it is read-only.
 *
 * `approvalSlot` goes at the top of the Approval part (a screen's own pipeline graphic). `compact` keeps only what the
 * request is (for a reject dialog). `hideStatus` leaves the status chip to a screen that already shows it. `omit` leaves
 * out parts a screen already shows in its own words (the Requests hub's facts and approval timeline).
 */
export function CompensationDetailPanel({
  detail,
  approvalSlot,
  compact = false,
  hideStatus = false,
  omit,
  className,
  testId = "comp-detail",
}: {
  detail: CompDetail;
  approvalSlot?: ReactNode;
  compact?: boolean;
  hideStatus?: boolean;
  omit?: readonly CompSection[];
  className?: string;
  testId?: string;
}) {
  const sections = compSections(detail, { compact }).filter((s) => !omit?.includes(s));
  const has = (s: (typeof sections)[number]) => sections.includes(s);
  const TypeIcon = TYPE_ICON[detail.type] ?? CalendarCheck;
  const earnedDay = detail.evidence.earnedDay;
  const requestedDay = detail.evidence.requestedDay;
  const showStage = !!detail.stage && detail.status === "pending" && detail.stage !== detail.statusLabel;

  return (
    <div className={cn(compact ? "space-y-3" : "space-y-5", className)} data-testid={testId} data-type={detail.type}>
      <div
        className="space-y-1.5 rounded-2xl border border-slate-100 bg-white p-3 shadow-sm"
        data-testid={`${testId}-header`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-800"
            data-testid={`${testId}-type`}
          >
            <TypeIcon size={12} aria-hidden="true" className="shrink-0" />
            <span className="truncate">{detail.typeLabel}</span>
          </span>
          {!hideStatus && detail.statusLabel && (
            <StatusChip tone={statusTone(detail.status)} testId={`${testId}-status`}>
              {detail.statusLabel}
            </StatusChip>
          )}
          {!hideStatus && showStage && (
            <StatusChip tone="amber" testId={`${testId}-stage-chip`}>
              {detail.stage}
            </StatusChip>
          )}
        </div>
        {detail.value?.text && (
          <p
            className={cn("font-bold tabular-nums text-slate-900", compact ? "text-base" : "text-lg")}
            data-testid={`${testId}-value`}
          >
            {detail.value.text}
          </p>
        )}
        {detail.expiresOn && (
          <p className="text-[11px] font-semibold text-amber-700" data-testid={`${testId}-expires`}>
            Claim window ends {dayText(detail.expiresOn)}
          </p>
        )}
      </div>

      {has("earned") && (
        <DrawerSection title="Earned" testId={`${testId}-earned`}>
          {earnedText(detail) && <p className="text-sm font-semibold text-slate-900">{earnedText(detail)}</p>}
          {detail.why && (
            <p className="break-words text-sm text-slate-700" data-testid={`${testId}-why`}>
              {detail.why}
            </p>
          )}
          {detail.earned && detail.earned.sources.length > 0 && (
            <ul className="space-y-1" data-testid={`${testId}-sources`}>
              {detail.earned.sources.map((s, i) => (
                <li
                  key={i}
                  className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg border border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-xs"
                >
                  <span className="min-w-0 text-slate-800">{s.label ?? dayText(s.date)}</span>
                  {s.shifts !== null && (
                    <span className="font-semibold tabular-nums text-slate-900">{s.shifts.toFixed(2)} shift</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DrawerSection>
      )}

      {has("requested") && (
        <DrawerSection title="Requested date" testId={`${testId}-requested`}>
          <p className="text-sm font-semibold text-slate-900">{requestedLine(detail)}</p>
        </DrawerSection>
      )}

      {has("submitted") && (
        <DrawerSection title="Submitted" testId={`${testId}-submitted`}>
          <p className="text-sm text-slate-900">
            {detail.submittedAt && <span className="tabular-nums">{momentText(detail.submittedAt)}</span>}
            {detail.submittedAt && submittedByText(detail) && <span className="text-slate-500"> · </span>}
            {submittedByText(detail) && <span>by {submittedByText(detail)}</span>}
          </p>
        </DrawerSection>
      )}

      {has("reason") && (
        <DrawerSection title="Reason" testId={`${testId}-reason`}>
          <p className="whitespace-pre-line break-words rounded-lg border border-slate-100 bg-slate-50 p-3 text-sm text-slate-700">
            {detail.reason}
          </p>
        </DrawerSection>
      )}

      {has("attendance") && (
        <DrawerSection title="Attendance & punches" testId={`${testId}-attendance`}>
          <div className="space-y-2">
            {earnedDay && (
              <DayCard
                title="Earned day"
                day={earnedDay}
                facts={earnedFacts(earnedDay)}
                testId={`${testId}-earned-day`}
              />
            )}
            {requestedDay && (
              <DayCard
                title="Requested day"
                day={requestedDay}
                facts={requestedFacts(requestedDay)}
                testId={`${testId}-requested-day`}
              />
            )}
          </div>
        </DrawerSection>
      )}

      {has("approval") && (
        <DrawerSection title="Approval" testId={`${testId}-approval`}>
          {approvalSlot}
          <Trail detail={detail} testId={testId} />
        </DrawerSection>
      )}
      {!has("approval") && !compact && approvalSlot && (
        <DrawerSection title="Approval" testId={`${testId}-approval`}>
          {approvalSlot}
        </DrawerSection>
      )}
    </div>
  );
}

/** One line for a card: "Earned: OT on Mon 16 Nov 2026 · 0.50 shift", or nothing when the row has no details. */
export function CompDetailSummary({ row, className, testId }: { row: unknown; className?: string; testId?: string }) {
  const detail = useMemo(() => compDetailOf(row), [row]);
  if (!detail) return null;
  const earned = [earnedText(detail), detail.value?.text].filter(Boolean).join(" · ");
  if (!earned) return null;
  return (
    <p className={cn("text-xs text-slate-600", className)} data-testid={testId}>
      <span className="font-semibold">Earned:</span> {earned}
    </p>
  );
}

/**
 * "Details" under a row of a list (a placement, a Birthday Compensation use): opens the row's full details in place, and
 * "Hide details" closes them. Nothing at all when the row has no details (an older server).
 */
export function CompDetailToggle({ row, testId }: { row: unknown; testId: string }) {
  const detail = useMemo(() => compDetailOf(row), [row]);
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!detail) return null;
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-11 gap-1 px-2 text-xs font-semibold text-indigo-700 sm:h-7"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        data-view-safe=""
        data-testid={`${testId}-toggle`}
      >
        {open ? <ChevronUp size={13} aria-hidden="true" /> : <Info size={13} aria-hidden="true" />}
        {open ? "Hide details" : "Details"}
      </Button>
      {open && (
        <div id={id} className="rounded-2xl border border-slate-100 bg-slate-50/40 p-3">
          <CompensationDetailPanel detail={detail} testId={testId} />
        </div>
      )}
    </div>
  );
}
