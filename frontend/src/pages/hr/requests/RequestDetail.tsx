import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Ban,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  ExternalLink,
  Flag,
  Hourglass,
  Minus,
  Phone,
  Send,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import { WaitingChip } from "@/components/ApprovalTrail";
import { CompensationDetailPanel, compDetailOf } from "@/components/compensation-detail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { explainsWaiting } from "@/lib/approval-workflow";
import type { Tone } from "@/lib/statusTones";
import { cn } from "@/lib/utils";
import { DrawerFields, DrawerSection } from "@/pages/hr/outpass-visitors/kit";
import {
  decisionsHere,
  reasonLabel,
  reasonMissingText,
  requestDayText,
  requestedLabel,
  requestedText,
  roleText,
  statusChip,
  submittedText,
  type HubItem,
  type HubKind,
} from "./logic";
import { KindIcon, ReminderLine, RequestActions, dateTimeLong, type ActionHandlers } from "./parts";
import {
  ROLE_WORD,
  actorName,
  contactOf,
  durationText,
  finishedAtOf,
  openSecondsOf,
  skipKind,
  statusLine,
  timelineOf,
  whenLong,
  type Person,
  type RequestContact,
  type RequestTimeline,
  type SkipKind,
  type StatusLineTone,
  type StepState,
  type TimelineCurrent,
  type TimelineStep,
} from "./timeline";

// One request in full (owner brief 2026-12-02), the same for every kind: who asked (with their phone and their Department
// Head's), where it stands now and for how long, the facts, the approval timeline from the submission to the end (each
// step's approver, time, delay and remark), the kind's own details, and the decision with its remarks. The buttons HR had
// before (Approve / Reject / Reply & set status / Open in ...) stay at the bottom, always in reach.

/** The sheet's close button: a 44 px target in the corner (as the house DetailDrawer). */
const CLOSE_TARGET =
  "[&>[data-slot=sheet-close]]:right-1.5 [&>[data-slot=sheet-close]]:top-1.5 [&>[data-slot=sheet-close]]:flex [&>[data-slot=sheet-close]]:size-11 [&>[data-slot=sheet-close]]:items-center [&>[data-slot=sheet-close]]:justify-center";

/** A request's details, in a panel from the right (the whole width on a phone). */
export function DetailDialog({
  item,
  kind,
  now,
  busy,
  handlers,
  onClose,
}: {
  item: HubItem | null;
  kind: HubKind | undefined;
  now: Date;
  busy: boolean;
  handlers: ActionHandlers;
  onClose: () => void;
}) {
  const open = !!item;
  // what had the focus when the panel opened (it is opened by state, not by a trigger), to give it back on close
  const returnTo = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);
  // the request stays drawn while the panel slides away
  const [shown, setShown] = useState<{ item: HubItem; kind: HubKind | undefined } | null>(null);
  if (item && (shown?.item !== item || shown.kind !== kind)) setShown({ item, kind });
  const view = item ? { item, kind } : shown;

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        className={cn("flex w-full flex-col gap-0 p-0 sm:max-w-xl", CLOSE_TARGET)}
        data-testid="request-detail"
        onCloseAutoFocus={(event) => {
          const target = returnTo.current;
          if (target?.isConnected) {
            event.preventDefault();
            target.focus();
          }
        }}
      >
        {view && (
          <TooltipProvider delayDuration={150} skipDelayDuration={60}>
            <DetailBody item={view.item} kind={view.kind} now={now} busy={busy} handlers={handlers} />
          </TooltipProvider>
        )}
      </SheetContent>
    </Sheet>
  );
}

function DetailBody({
  item,
  kind,
  now,
  busy,
  handlers,
}: {
  item: HubItem;
  kind: HubKind | undefined;
  now: Date;
  busy: boolean;
  handlers: ActionHandlers;
}) {
  const timeline = timelineOf(item, now);
  const contact = contactOf(item);
  const here = decisionsHere(item, kind);
  const comp = compDetailOf(item);
  const kindLabel = kind?.label ?? item.label;
  const pending = item.status === "pending";
  const buttons =
    here.approve ||
    here.needsType ||
    here.reject ||
    here.notes ||
    (pending && kind?.mode === "link" && !!kind.openPath);
  const openLink = !!kind?.openPath && (kind.mode !== "link" || !pending);
  const why = pending ? here.why : null;
  const reason = item.reason ?? comp?.reason ?? null;

  return (
    <>
      <div className="border-b border-slate-100 py-3.5 pl-4 pr-14 sm:pl-5">
        <div className="flex items-start gap-3">
          <KindIcon kind={item.kind} size={18} />
          <div className="min-w-0">
            <SheetTitle className="break-words text-base font-bold leading-snug text-slate-900">
              {item.label}
            </SheetTitle>
            <SheetDescription className="mt-0.5 text-xs text-slate-500">
              {kindLabel} request · #{item.id}
            </SheetDescription>
          </div>
        </div>
      </div>

      <div
        className="flex-1 space-y-5 overflow-y-auto overflow-x-hidden px-4 py-4 sm:px-5"
        data-testid="request-detail-body"
      >
        <PersonCard item={item} contact={contact} />
        <StatusBanner item={item} timeline={timeline} contact={contact} now={now} />
        <Facts item={item} kindLabel={kindLabel} timeline={timeline} now={now} />

        <DrawerSection
          title="Approval timeline"
          testId="request-timeline-section"
          actions={
            kind?.pipeline ? (
              <span className="truncate text-[11px] text-slate-500" title="The approval pipeline of this kind">
                {kind.pipeline}
              </span>
            ) : undefined
          }
        >
          <Timeline timeline={timeline} end={pending ? null : endOf(item, timeline)} />
        </DrawerSection>

        <DrawerSection title={`${kindLabel} details`} testId="request-kind-details">
          <div className="space-y-3 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm">
            <div>
              <p className="text-xs text-slate-500">{reasonLabel(item)}</p>
              {reason ? (
                <p
                  className="mt-1 whitespace-pre-line break-words rounded-lg border border-slate-100 bg-slate-50 p-3 text-sm text-slate-700"
                  data-testid="request-reason"
                >
                  {reason}
                </p>
              ) : (
                <p className="mt-0.5 text-sm text-slate-500" data-testid="request-reason">
                  {reasonMissingText(item)}
                </p>
              )}
            </div>
            {item.details.length > 0 && (
              <DrawerFields
                className="grid-cols-2 gap-y-2.5"
                items={item.details.map((d) => ({ label: d.label, value: d.value || null }))}
              />
            )}
          </div>
          {/* a compensation request: what it is worth, the day earned and why, and every punch of both days (its
              requested day, submission, reason and approval are the sections above) */}
          {comp && (
            <CompensationDetailPanel
              detail={comp}
              hideStatus
              omit={["requested", "submitted", "reason", "approval"]}
              testId="request-comp-detail"
            />
          )}
        </DrawerSection>

        <Remarks item={item} timeline={timeline} />
      </div>

      {(buttons || openLink || why) && (
        <div
          className="space-y-2 border-t border-slate-100 bg-white px-4 py-3 sm:px-5"
          data-testid="request-detail-actions"
        >
          {why && <p className="text-xs text-slate-500">{why}</p>}
          <RequestActions item={item} kind={kind} busy={busy} handlers={handlers} full />
          {openLink && kind && (
            <Button
              variant="ghost"
              className="w-full gap-1 text-blue-700"
              onClick={() => handlers.onOpenPage(item, kind)}
            >
              <ExternalLink size={14} /> Open in {kind.openLabel}
            </Button>
          )}
        </div>
      )}
    </>
  );
}

// ─── who asked, and whom to call ──────────────────────────────────────────────────────────────────────────────────

/** An icon action's look (All Employees' row actions): quiet at rest, tinted on hover, a 44 px target on a phone. */
const ICON_ACTION =
  "size-11 rounded-lg text-slate-600 transition-colors hover:bg-indigo-50 hover:text-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300 sm:size-8";

function Tip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        collisionPadding={8}
        className="rounded-md border-0 bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-white shadow-lg"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function CopyAction({ value, label, testId }: { value: string; label: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      /* no clipboard here (an insecure page): the number is still on screen to read */
    }
  };
  return (
    <Tip label={copied ? "Copied" : label}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={ICON_ACTION}
        onClick={() => void copy()}
        aria-label={label}
        data-testid={testId}
      >
        {copied ? <Check size={15} className="text-emerald-600" aria-hidden /> : <Copy size={15} aria-hidden />}
      </Button>
    </Tip>
  );
}

const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;

function CallAction({ phone, label, testId }: { phone: string; label: string; testId: string }) {
  return (
    <Tip label={label}>
      <Button asChild variant="ghost" size="icon" className={ICON_ACTION}>
        <a href={telHref(phone)} aria-label={label} data-testid={testId}>
          <Phone size={15} aria-hidden />
        </a>
      </Button>
    </Tip>
  );
}

function ContactRow({
  label,
  name,
  sub,
  phone,
  who,
  empty,
  testId,
}: {
  label: string;
  name?: string | null;
  sub?: string | null;
  phone: string | null;
  who: string;
  empty?: string;
  testId: string;
}) {
  return (
    <li className="flex items-center justify-between gap-2 px-3 py-2" data-testid={testId}>
      <div className="min-w-0">
        <p className="text-[11px] font-medium text-slate-500">{label}</p>
        {empty ? (
          <p className="text-sm text-slate-500">{empty}</p>
        ) : (
          <>
            {name && (
              <p className="break-words text-sm text-slate-900">
                <span className="font-semibold">{name}</span>
                {sub && <span className="text-xs text-slate-500"> · {sub}</span>}
              </p>
            )}
            <p
              className={cn("tabular-nums", phone ? "text-sm text-slate-700" : "text-xs text-slate-500")}
              data-testid={`${testId}-number`}
            >
              {phone ?? "No phone number on record"}
            </p>
          </>
        )}
      </div>
      {phone && (
        <div className="flex shrink-0 items-center gap-0.5">
          <CopyAction value={phone} label={`Copy ${who}'s number`} testId={`${testId}-copy`} />
          <CallAction phone={phone} label={`Call ${who}`} testId={`${testId}-call`} />
        </div>
      )}
    </li>
  );
}

function PersonCard({ item, contact }: { item: HubItem; contact: RequestContact | null }) {
  const e = item.employee;
  const role = [e.department, e.designation].filter(Boolean).join(" · ");
  const place = [e.branch, e.type === "production" ? "Production" : "Staff"].filter(Boolean).join(" · ");
  const hod = contact?.hod ?? null;
  return (
    <section
      className="rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm"
      aria-label="Employee"
      data-testid="request-person"
    >
      <div className="flex items-start gap-3">
        <EmployeeAvatar photoUrl={e.photoUrl} name={e.name} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="break-words font-bold leading-snug text-slate-900">{e.name}</p>
            <Badge variant="outline" className="font-mono text-[11px]">
              {e.code}
            </Badge>
          </div>
          {role && <p className="mt-0.5 break-words text-xs text-slate-600">{role}</p>}
          <p className="text-xs text-slate-400">{place}</p>
        </div>
      </div>
      {contact && (
        <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-100 bg-slate-50/60">
          <ContactRow
            label="Employee phone"
            phone={contact.employeePhone}
            who={e.name}
            testId="request-employee-phone"
          />
          <ContactRow
            label="Department Head"
            name={hod?.name}
            sub={hod?.designation}
            phone={hod?.phone ?? null}
            who={hod?.name ?? "the Department Head"}
            empty={
              hod
                ? undefined
                : (contact.hodNote ?? `No Department Head set${e.department ? ` for ${e.department}` : ""}`)
            }
            testId="request-hod"
          />
        </ul>
      )}
    </section>
  );
}

// ─── where it stands ──────────────────────────────────────────────────────────────────────────────────────────────

const BANNER: Record<StatusLineTone, { box: string; tile: string; icon: LucideIcon }> = {
  waiting: { box: "border-amber-200 bg-amber-50/70", tile: "bg-amber-100 text-amber-700", icon: Hourglass },
  overdue: { box: "border-rose-200 bg-rose-50/70", tile: "bg-rose-100 text-rose-700", icon: Hourglass },
  approved: { box: "border-emerald-200 bg-emerald-50/70", tile: "bg-emerald-100 text-emerald-700", icon: CheckCircle2 },
  rejected: { box: "border-rose-200 bg-rose-50/70", tile: "bg-rose-100 text-rose-700", icon: XCircle },
  closed: { box: "border-slate-200 bg-slate-50", tile: "bg-slate-100 text-slate-600", icon: Ban },
};

/** "the Department Head", "HR", "management": who a waiting step needs, in words, when no person is named (null when the
 *  stage is not worded "Waiting for ..."). */
const neededFrom = (label: string): string | null => (/^Waiting for /.test(label) ? label.slice(12) : null);

/** When it ended: the timeline's own end, else the request's decision time. */
const endOf = (item: HubItem, t: RequestTimeline): string | null => finishedAtOf(t) ?? item.decided?.at ?? null;

/** "Suresh R (Department Head)", "Suresh R or HR", "HR", "Managing Director". */
function whoText(expected: Person | null, current: TimelineCurrent | null): string | null {
  if (!expected) return current ? neededFrom(current.label) : null;
  const hodOnly = expected.role ? expected.role === "hod" : current?.stepKey === "hod";
  return hodOnly ? `${expected.name} (Department Head)` : expected.name;
}

/** "by Meena (HR)", "by HR · via an attendance correction". */
function SubmittedBy({ by, className }: { by: NonNullable<RequestTimeline["submitted"]["by"]>; className?: string }) {
  const name = actorName(by);
  const role = ROLE_WORD[by.role];
  return (
    <span className={className}>
      by <strong className="font-semibold text-slate-800">{name}</strong>
      {role && role !== name ? <span className="font-normal text-slate-500"> ({role})</span> : null}
      {by.via === "attendance_correction" ? (
        <span className="font-normal text-slate-500"> · via an attendance correction</span>
      ) : null}
    </span>
  );
}

function Pulse({ className }: { className: string }) {
  return (
    <span className="absolute -right-0.5 -top-0.5 flex size-2.5" aria-hidden>
      <span
        className={cn(
          "absolute inline-flex size-full animate-ping rounded-full opacity-75 motion-reduce:animate-none",
          className,
        )}
      />
      <span className={cn("relative inline-flex size-2.5 rounded-full", className)} />
    </span>
  );
}

function StatusBanner({
  item,
  timeline: t,
  contact,
  now,
}: {
  item: HubItem;
  timeline: RequestTimeline;
  contact: RequestContact | null;
  now: Date;
}) {
  const line = statusLine(t, now);
  const look = BANNER[line.tone];
  const Icon = look.icon;
  const chip = statusChip(item);
  const pending = t.status === "pending";
  const current = t.current;
  const expected = current?.expected ?? null;
  const who = pending ? whoText(expected, current) : null;
  const sinceSent = pending ? (current?.openText ?? durationText(openSecondsOf(t, now))) : null;
  const stageDiffers = !!current?.since && current.since !== t.submitted.at && !!current.pendingText;
  const end = pending ? null : endOf(item, t);
  // a note on who acts now: the step's own (an optional step, a head whose switch is off), or why there is no head
  const step = current ? t.steps.find((s) => s.key === current.stepKey) : undefined;
  const hodStep = !!step && (step.key === "hod" || step.roles.includes("hod"));
  const note = pending ? (step?.comment ?? (hodStep && !contact?.hod ? contact?.hodNote : null) ?? null) : null;
  const headline = pending ? (current?.label ?? t.statusLabel) : t.statusLabel;

  return (
    <section
      className={cn("rounded-2xl border p-3.5", look.box)}
      aria-label="Status"
      data-testid="request-status"
      data-tone={line.tone}
    >
      <div className="flex items-start gap-3">
        <span className={cn("relative flex size-10 shrink-0 items-center justify-center rounded-xl", look.tile)}>
          <Icon size={19} aria-hidden />
          {pending && <Pulse className={line.tone === "overdue" ? "bg-rose-500" : "bg-amber-500"} />}
        </span>
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-bold leading-snug text-slate-900" data-testid="request-status-headline">
            {headline}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone={chip.tone} className="capitalize">
              {chip.label}
            </StatusBadge>
            {pending && explainsWaiting(item.approval) && <WaitingChip approval={item.approval} />}
            {line.tone === "overdue" && line.pendingDays !== null && (
              <StatusBadge tone="danger">Waiting {line.pendingDays} days</StatusBadge>
            )}
          </div>

          {pending ? (
            <div className="space-y-1 text-sm text-slate-700">
              {who && (
                <p className="flex flex-wrap items-center gap-x-1.5" data-testid="request-status-who">
                  <span>
                    Approval needed from <strong className="font-semibold text-slate-900">{who}</strong>
                  </span>
                  {expected?.phone && (
                    <CallAction phone={expected.phone} label={`Call ${expected.name}`} testId="request-status-call" />
                  )}
                </p>
              )}
              <p data-testid="request-status-pending">
                Pending for{" "}
                <strong className={cn("font-semibold", line.tone === "overdue" ? "text-rose-700" : "text-slate-900")}>
                  {sinceSent ?? "an unknown time"}
                </strong>
                {t.submitted.at && <span className="text-slate-500"> · sent {whenLong(t.submitted.at)}</span>}
              </p>
              {stageDiffers && (
                <p className="text-slate-600" data-testid="request-status-stage">
                  At this step for <strong className="font-semibold text-slate-900">{current?.pendingText}</strong>
                  <span className="text-slate-500"> · since {whenLong(current?.since)}</span>
                </p>
              )}
              {note && (
                <p className="text-xs text-amber-800" data-testid="request-status-note">
                  {note}
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-slate-700" data-testid="request-status-done">
              {end ? `${t.status === "approved" ? "Completed" : "Closed"} ${whenLong(end)}` : "Time not recorded"}
              {t.totalText && <span className="text-slate-500"> · took {t.totalText} in all</span>}
            </p>
          )}
          <ReminderLine item={item} />
        </div>
      </div>
    </section>
  );
}

// ─── the facts ────────────────────────────────────────────────────────────────────────────────────────────────────

function Fact({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2")}>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-semibold text-slate-900">{children}</dd>
    </div>
  );
}

function Facts({
  item,
  kindLabel,
  timeline: t,
  now,
}: {
  item: HubItem;
  kindLabel: string;
  timeline: RequestTimeline;
  now: Date;
}) {
  const by = t.submitted.by;
  const pending = t.status === "pending";
  const total = pending ? (t.current?.openText ?? durationText(openSecondsOf(t, now))) : t.totalText;
  return (
    <section
      className="rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm"
      aria-label="Request"
      data-testid="request-facts"
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Request type">
          {kindLabel}
          {item.label !== kindLabel && <span className="block text-xs font-normal text-slate-500">{item.label}</span>}
        </Fact>
        <Fact label="Request date">{requestDayText(item.submittedAt) || "Not recorded"}</Fact>
        <Fact label={requestedLabel(item)} wide>
          <span data-testid="request-requested">{requestedText(item) ?? "Not tied to a date"}</span>
        </Fact>
        <Fact label="Submitted at">
          <span className="tabular-nums" data-testid="request-submitted-at">
            {submittedText(item.submittedAt) || "Not recorded"}
          </span>
          {by && <SubmittedBy by={by} className="block text-xs font-normal text-slate-500" />}
        </Fact>
        <Fact label={pending ? "Pending for" : "Total time"}>
          <span className="tabular-nums" data-testid="request-total">
            {total ?? "Not recorded"}
          </span>
        </Fact>
      </dl>
    </section>
  );
}

// ─── the approval timeline ────────────────────────────────────────────────────────────────────────────────────────

type NodeLook = { dot: string; icon: LucideIcon; card: string; quiet?: boolean };

const STEP_LOOK: Record<StepState, NodeLook> = {
  approved: { dot: "border-emerald-500 bg-emerald-500 text-white", icon: Check, card: "border-slate-100 bg-white" },
  rejected: { dot: "border-rose-500 bg-rose-500 text-white", icon: X, card: "border-rose-100 bg-rose-50/50" },
  pending: {
    dot: "border-amber-500 bg-amber-500 text-white",
    icon: Clock,
    card: "border-amber-200 bg-amber-50/70 ring-1 ring-amber-100",
  },
  waiting: { dot: "border-slate-300 bg-white text-slate-400", icon: Circle, card: "", quiet: true },
  skipped: { dot: "border-dashed border-slate-300 bg-slate-50 text-slate-400", icon: Minus, card: "", quiet: true },
  not_required: { dot: "border-dashed border-slate-200 bg-white text-slate-300", icon: Minus, card: "", quiet: true },
};

const STATE_CHIP: Record<StepState, { label: string; tone: Tone }> = {
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  pending: { label: "Waiting now", tone: "warning" },
  waiting: { label: "Not reached yet", tone: "neutral" },
  skipped: { label: "Skipped", tone: "neutral" },
  not_required: { label: "Not required", tone: "neutral" },
};

/** A "skipped" step in the words of what really happened (timeline.ts skipKind). */
const SKIP_CHIP: Record<SkipKind, string> = {
  skipped: "Skipped",
  not_reached: "Not reached",
  not_recorded: "Not recorded",
};

const chipOf = (step: TimelineStep) => {
  const kind = skipKind(step);
  return kind ? { label: SKIP_CHIP[kind], tone: "neutral" as Tone } : STATE_CHIP[step.state];
};

const SUBMITTED_LOOK: NodeLook = {
  dot: "border-indigo-500 bg-indigo-500 text-white",
  icon: Send,
  card: "border-slate-100 bg-white",
};

function Node({
  look,
  title,
  chip,
  last,
  through,
  pulse,
  state,
  testId,
  children,
}: {
  look: NodeLook;
  title: string;
  chip?: ReactNode;
  last?: boolean;
  /** The line to the next node is drawn as passed. */
  through?: boolean;
  pulse?: boolean;
  state: string;
  testId: string;
  children?: ReactNode;
}) {
  const Icon = look.icon;
  return (
    <li className={cn("relative flex gap-3", !last && "pb-3")} data-testid={testId} data-state={state}>
      {!last && (
        <span
          aria-hidden
          className={cn(
            "absolute bottom-0 left-[15px] top-9 w-0.5 rounded-full",
            through ? "bg-emerald-300" : "bg-slate-200",
          )}
        />
      )}
      <span
        aria-hidden
        className={cn(
          "relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full border-2",
          look.dot,
        )}
      >
        <Icon size={14} />
        {pulse && (
          <span className="absolute -inset-1 animate-ping rounded-full border-2 border-amber-400 opacity-60 motion-reduce:animate-none" />
        )}
      </span>
      <div className={cn("min-w-0 flex-1", look.quiet ? "pt-1.5" : "rounded-xl border px-3 py-2", look.card)}>
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <p className={cn("text-sm font-semibold", look.quiet ? "text-slate-500" : "text-slate-900")}>{title}</p>
          {chip}
        </div>
        {children && <div className="mt-0.5 space-y-0.5 break-words text-xs text-slate-600">{children}</div>}
      </div>
    </li>
  );
}

/** "Needs Suresh R · 90000 11111" on the step waiting now (the call button is in the status banner above). */
function PersonLine({ prefix, person }: { prefix: string; person: Person }) {
  return (
    <p>
      {prefix} <strong className="font-semibold text-slate-800">{person.name}</strong>
      {person.phone && <span className="tabular-nums text-slate-500"> · {person.phone}</span>}
    </p>
  );
}

/** The hourglass before a delay, inline with its words so a long line wraps as text. */
const DELAY_ICON = "mr-1 inline-block align-[-1px]";

const decisionOf = (label: string) => (label === "HR" ? "HR's decision" : `the ${label}'s decision`);

function StepBody({ step, after }: { step: TimelineStep; after: string }) {
  const decided = step.state === "approved" || step.state === "rejected";
  const role = step.actor ? ROLE_WORD[step.actor.role] : "";
  const name = step.actor ? actorName(step.actor) : "";
  return (
    <>
      {decided && step.actor && (
        <p>
          by <strong className="font-semibold text-slate-800">{name}</strong>
          {role && role !== step.label && role !== name ? <span className="text-slate-500"> ({role})</span> : null}
        </p>
      )}
      {decided && <p className="tabular-nums text-slate-500">{step.at ? whenLong(step.at) : "Time not recorded"}</p>}
      {decided && step.waitedText && (
        <p className="text-slate-500" data-testid={`request-timeline-${step.key}-delay`}>
          <Hourglass size={11} aria-hidden className={DELAY_ICON} />
          {step.waitedText} after {after}
        </p>
      )}
      {step.state === "pending" && step.expected && step.expected.name !== "HR" && (
        <PersonLine prefix="Needs" person={step.expected} />
      )}
      {step.state === "pending" && (
        <p className="font-semibold text-amber-700" data-testid={`request-timeline-${step.key}-delay`}>
          <Hourglass size={11} aria-hidden className={DELAY_ICON} />
          {step.waitedText ? `Waiting ${step.waitedText}` : "Waiting"}
          {step.waitedText ? <span className="font-normal text-amber-700/80"> since {after}</span> : null}
        </p>
      )}
      {step.state === "waiting" && step.expected && step.expected.name !== "HR" && (
        <p className="text-slate-500">Next: {step.expected.name}</p>
      )}
      {step.state === "not_required" && <p className="text-slate-400">Not part of this request&apos;s approval</p>}
      {/* a decided step's comment is its remark; any other step's is a note (why skipped, an optional step ...) */}
      {step.comment && decided && (
        <p
          className={cn(
            "mt-1 rounded-lg px-2 py-1 italic",
            step.state === "rejected" ? "bg-rose-100/60 text-rose-900" : "bg-slate-50 text-slate-700",
          )}
          data-testid={`request-timeline-${step.key}-remark`}
        >
          “{step.comment}”
        </p>
      )}
      {step.comment && !decided && (
        <p className="text-slate-500" data-testid={`request-timeline-${step.key}-note`}>
          {step.comment}
        </p>
      )}
    </>
  );
}

const FINAL_LOOK: Record<RequestTimeline["status"], NodeLook> = {
  pending: { dot: "border-dashed border-slate-300 bg-white text-slate-300", icon: Flag, card: "", quiet: true },
  approved: {
    dot: "border-emerald-500 bg-emerald-50 text-emerald-600",
    icon: Flag,
    card: "border-emerald-100 bg-emerald-50/50",
  },
  rejected: { dot: "border-rose-500 bg-rose-50 text-rose-600", icon: Flag, card: "border-rose-100 bg-rose-50/40" },
  withdrawn: { dot: "border-slate-400 bg-slate-50 text-slate-500", icon: Flag, card: "border-slate-200 bg-slate-50" },
  cancelled: { dot: "border-slate-400 bg-slate-50 text-slate-500", icon: Flag, card: "border-slate-200 bg-slate-50" },
  expired: { dot: "border-slate-400 bg-slate-50 text-slate-500", icon: Flag, card: "border-slate-200 bg-slate-50" },
};

const FINAL_WORD: Record<RequestTimeline["status"], string> = {
  pending: "Not yet",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  cancelled: "Cancelled",
  expired: "Expired",
};

const FINAL_TONE: Record<RequestTimeline["status"], Tone> = {
  pending: "neutral",
  approved: "success",
  rejected: "danger",
  withdrawn: "neutral",
  cancelled: "neutral",
  expired: "neutral",
};

/** Submitted -> every step of the pipeline -> Done: who acted, when, how long after the event before, and the remark. */
function Timeline({ timeline: t, end }: { timeline: RequestTimeline; end: string | null }) {
  const by = t.submitted.by;
  const finished = t.status !== "pending";
  // what each step's delay is counted from: the submission, or the decision of the step decided before it
  const afters = t.steps.map((_, i) => {
    const before = t.steps
      .slice(0, i)
      .reverse()
      .find((s) => s.state === "approved" || s.state === "rejected");
    return before ? decisionOf(before.label) : "it was submitted";
  });
  return (
    <ol className="list-none" aria-label="Approval timeline" data-testid="request-timeline" data-source={t.source}>
      <Node look={SUBMITTED_LOOK} title="Submitted" through state="done" testId="request-timeline-submitted">
        {by && (
          <p>
            <SubmittedBy by={by} />
          </p>
        )}
        <p className="tabular-nums text-slate-500">{t.submitted.at ? whenLong(t.submitted.at) : "Time not recorded"}</p>
      </Node>
      {t.steps.map((step, i) => {
        const chip = chipOf(step);
        // an optional step HR need not wait for, while it is still open
        const optional = step.mandatory === false && (step.state === "pending" || step.state === "waiting");
        return (
          <Node
            key={`${step.key}-${i}`}
            look={STEP_LOOK[step.state]}
            title={optional ? `${step.label} (optional)` : step.label}
            chip={
              <StatusBadge tone={chip.tone} className="text-[10px]">
                {chip.label}
              </StatusBadge>
            }
            through={step.state === "approved" || skipKind(step) === "skipped"}
            pulse={step.state === "pending"}
            state={step.state}
            testId={`request-timeline-${step.key}`}
          >
            <StepBody step={step} after={afters[i]} />
          </Node>
        );
      })}
      <Node
        look={FINAL_LOOK[t.status]}
        title="Done"
        chip={
          <StatusBadge tone={FINAL_TONE[t.status]} className="text-[10px]">
            {finished ? FINAL_WORD[t.status] : "Not yet"}
          </StatusBadge>
        }
        last
        state={t.status}
        testId="request-timeline-done"
      >
        {finished ? (
          <>
            {t.statusLabel !== FINAL_WORD[t.status] && <p className="text-slate-700">{t.statusLabel}</p>}
            {end && <p className="tabular-nums text-slate-500">{whenLong(end)}</p>}
            {t.totalText && (
              <p className="font-semibold text-slate-700" data-testid="request-timeline-total">
                Total time {t.totalText}
              </p>
            )}
          </>
        ) : (
          <p className="text-slate-400">
            {t.current && neededFrom(t.current.label)
              ? `Once ${neededFrom(t.current.label)} decides`
              : "Once it is decided"}
          </p>
        )}
      </Node>
    </ol>
  );
}

// ─── the decision and its remarks ─────────────────────────────────────────────────────────────────────────────────

function Remarks({ item, timeline: t }: { item: HubItem; timeline: RequestTimeline }) {
  const d = item.decided;
  const decided = !!d && (!!d.by || !!d.at);
  if (!decided && !t.remarks) return null;
  const rejected = item.status === "rejected";
  return (
    <DrawerSection title={item.status === "pending" ? "Remarks" : "Decision & remarks"} testId="request-remarks">
      {decided && d && (
        <dl
          className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm"
          data-testid="decided-by"
        >
          <Fact label={rejected ? "Rejected by" : "Decided by"}>
            {d.by ?? "Not recorded"}
            {d.role ? ` (${roleText(d.role)})` : ""}
          </Fact>
          <Fact label="When">
            <span className="tabular-nums">{dateTimeLong(d.at)}</span>
          </Fact>
        </dl>
      )}
      {t.remarks && (
        <blockquote
          className={cn(
            "whitespace-pre-line break-words rounded-2xl border p-3 text-sm italic",
            rejected ? "border-rose-100 bg-rose-50/60 text-rose-900" : "border-slate-100 bg-slate-50 text-slate-700",
          )}
          data-testid="request-remark"
        >
          “{t.remarks}”
        </blockquote>
      )}
    </DrawerSection>
  );
}
