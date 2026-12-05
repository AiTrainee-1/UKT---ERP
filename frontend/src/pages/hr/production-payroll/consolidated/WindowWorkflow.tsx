import { useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarCheck2,
  CheckCircle2,
  Circle,
  Loader2,
  Lock,
  LockOpen,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ToastAction } from "@/components/ui/toast";
import { dateTime, inr, plural } from "@/components/payroll/kit/format";
import { useToast } from "@/hooks/use-toast";
import {
  useConsolidatedActions,
  type ConsolidatedCycle,
  type CyclePeriod,
  type ProductionPaymentBatch,
  type WindowStatus,
  type WindowWeek,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { elapsedLabel } from "../../staff-payroll/month-workflow/logic";
import { useNow } from "../../staff-payroll/month-workflow/use-now";
import { ReasonDialog } from "../../staff-payroll/this-month/ReasonDialog";
import { paidOnProblem, todayIso } from "../period-workflow";
import {
  FINALIZE_WINDOW_TEXT,
  MARK_PAID_WINDOW_TEXT,
  WINDOW_ACTION_LABEL,
  WINDOW_KEY,
  refusedWeeks,
  weeklyPageHref,
  windowNext,
  windowSteps,
  windowSummary,
  type WindowAction,
  type WindowStep,
  type WindowStepKey,
} from "./logic";

const ICON: Record<WindowStepKey, typeof Lock> = { weeks: CalendarCheck2, finalized: Lock, paid: Wallet };
const ACTION_ICON: Record<WindowAction, typeof Lock> = { finalize: Lock, markPaid: Wallet };
const ACTION_STYLE: Record<WindowAction, string> = {
  finalize: "bg-violet-600 hover:bg-violet-700",
  markPaid: "bg-emerald-600 hover:bg-emerald-700",
};
const ACTION_HINT: Record<WindowAction, string> = {
  finalize: "Payroll Done: lock the window for payment",
  markPaid: "Record the day the window's wages were paid (it makes the payment batch)",
};

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined);

function StepItem({ step }: { step: WindowStep }) {
  const Icon = ICON[step.key];
  const done = step.state === "done";
  const current = step.state === "current";
  return (
    <li
      className={cn(
        "flex min-w-0 items-start gap-2.5 rounded-xl px-2.5 py-2",
        done ? "bg-emerald-50/70" : current ? "bg-amber-50/70 ring-1 ring-inset ring-amber-200" : "bg-slate-50",
      )}
      aria-current={current ? "step" : undefined}
      data-testid={`pcw-step-${step.key}`}
      data-state={step.state}
    >
      <span
        className={cn(
          "mt-0.5 shrink-0 rounded-lg p-1.5",
          done
            ? "bg-emerald-100 text-emerald-700"
            : current
              ? "bg-amber-100 text-amber-700"
              : "bg-white text-slate-400",
        )}
      >
        <Icon size={14} />
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-xs font-bold text-gray-900">
          {step.title}
          {done ? (
            <CheckCircle2 size={12} className="text-emerald-600" aria-label="done" />
          ) : current ? (
            <span className="rounded-full bg-amber-100 px-1.5 text-[10px] font-bold text-amber-800">Next</span>
          ) : (
            <Circle size={11} className="text-slate-300" aria-label="not yet" />
          )}
        </span>
        {step.when && (
          <span className="block text-xs font-semibold tabular-nums text-slate-700" data-testid="pcw-step-when">
            {step.when}
          </span>
        )}
        <span className="block break-words text-[11px] leading-snug text-muted-foreground">{step.detail}</span>
      </span>
    </li>
  );
}

/** The weeks a Finalize was refused for, each with the link that opens it on the Weekly page. */
function OpenWeeksList({ weeks, testId }: { weeks: readonly WindowWeek[]; testId: string }) {
  return (
    <ul className="space-y-1" data-testid={testId}>
      {weeks.map((w) => (
        <li key={`${w.periodStart}_${w.periodEnd}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-semibold">{w.label}</span>
          <span className="text-red-800/80">{w.stateLabel}</span>
          <Link
            href={weeklyPageHref(w)}
            className="inline-flex items-center gap-0.5 font-semibold text-amber-800 underline"
            data-testid={`${testId}-open`}
          >
            Open on Weekly payroll <ArrowUpRight size={11} aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

type Open = WindowAction | "unlock" | null;

/**
 * The window's workflow (owner 2026-12-04; nothing is generated here): Weeks finalized (on the Weekly page) -> Finalized
 * -> Paid, each with when and by whom, and ONE button for the next step this login may take (Finalize, Mark as Paid),
 * with Unlock beside Mark as Paid while nothing is paid. Finalize refused for open weeks names them, each with a link to
 * the Weekly page. Mark as Paid makes the window's ONE numbered payment batch: its toast names it, with View batch. A unit
 * login sees the steps, read only.
 */
export function WindowWorkflow({
  cycle,
  window,
  label,
  status,
  onViewBatch,
}: {
  cycle: ConsolidatedCycle;
  window: CyclePeriod;
  /** "BiWeekly 26 Nov - 9 Dec 2026" */
  label: string;
  status: WindowStatus | undefined;
  onViewBatch: (batch: ProductionPaymentBatch) => void;
}) {
  const { toast } = useToast();
  const level = useLevel();
  const { finalize, markPaid, unlock } = useConsolidatedActions();
  const [open, setOpen] = useState<Open>(null);
  const [paidOn, setPaidOn] = useState(todayIso());
  const [refused, setRefused] = useState<WindowWeek[]>([]);
  const now = useNow(status?.state === "finalized");

  if (!status) {
    return <Skeleton className="h-[74px] w-full rounded-2xl bg-slate-100" data-testid="pcw-workflow-loading" />;
  }

  const steps = windowSteps(status, now);
  const next = windowNext(status, (step) => level(WINDOW_KEY[step]) === "edit");
  const close = () => {
    setOpen(null);
    setRefused([]);
  };
  const paidProblem = paidOnProblem(paidOn, status.periodEnd);

  const doFinalize = async () => {
    try {
      await finalize.mutateAsync({ cycle, window });
      close();
      toast({
        title: `${label} is finalized`,
        description: "Payroll Done: the window is locked. Press Mark as Paid once its wages are paid.",
      });
    } catch (err) {
      const weeks = refusedWeeks(err);
      setRefused(weeks);
      toast({ title: "Could not finalize the window", description: errorText(err), variant: "destructive" });
    }
  };
  const doMarkPaid = async () => {
    try {
      const result = await markPaid.mutateAsync({ cycle, window, paidOn });
      close();
      const batch = result.batch ?? null;
      toast({
        title: `${label} is marked as paid`,
        description: `${plural(result.rowsPaid ?? 0, "weekly row")} marked Paid${batch ? ` in payment batch ${batch.code}` : ""}. Download its bank file from Payment batches.`,
        action: batch ? (
          <ToastAction altText={`View batch ${batch.code}`} onClick={() => onViewBatch(batch)}>
            View batch
          </ToastAction>
        ) : undefined,
      });
    } catch (err) {
      toast({ title: "Could not mark the window as paid", description: errorText(err), variant: "destructive" });
    }
  };
  const doUnlock = async (reason: string): Promise<boolean> => {
    try {
      await unlock.mutateAsync({ cycle, window, reason });
      close();
      toast({
        title: `${label} is unlocked`,
        description: "It is open again: its weeks can be unlocked on the Weekly page and workers held or unheld.",
      });
      return true;
    } catch (err) {
      toast({ title: "Could not unlock the window", description: errorText(err), variant: "destructive" });
      return false;
    }
  };

  const ActionIcon = next.action ? ACTION_ICON[next.action] : null;
  const c = status.counts;

  return (
    <section
      className="rounded-2xl border border-slate-100 bg-white/70 p-2.5"
      aria-label={`${label}: the workflow`}
      data-testid="pcw-workflow"
      data-state={status.state}
    >
      <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center">
        <ol className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-3">
          {steps.map((step) => (
            <StepItem key={step.key} step={step} />
          ))}
        </ol>
        {status.wholeCompany && (
          <div
            className="flex flex-wrap items-center gap-2 xl:w-44 xl:shrink-0 xl:flex-col xl:items-stretch"
            data-testid="pcw-workflow-actions"
          >
            {next.action && ActionIcon && (
              <span title={next.allowed ? ACTION_HINT[next.action] : next.blocked} className="xl:w-full">
                <Button
                  className={cn("h-9 w-full gap-2 font-semibold text-white", ACTION_STYLE[next.action])}
                  disabled={!next.allowed}
                  onClick={() => {
                    if (next.action === "markPaid") setPaidOn(todayIso());
                    setRefused([]);
                    setOpen(next.action);
                  }}
                  data-testid="pcw-next-action"
                  data-action={next.action}
                >
                  <ActionIcon size={14} /> {WINDOW_ACTION_LABEL[next.action]}
                </Button>
              </span>
            )}
            {next.undo === "unlock" && (
              <Button
                variant="outline"
                className="h-9 gap-2 border-violet-200 text-violet-700 hover:bg-violet-50"
                onClick={() => setOpen("unlock")}
                title="Nothing is paid yet: open the window again (a reason is asked)"
                data-testid="pcw-unlock-open"
              >
                <LockOpen size={14} /> Unlock
              </Button>
            )}
            {status.state === "paid" && (
              <p
                className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700"
                title={status.unlockBlocked ?? undefined}
                data-testid="pcw-workflow-paid"
              >
                <ShieldCheck size={14} /> Paid: locked for good
              </p>
            )}
          </div>
        )}
      </div>
      {next.action && !next.allowed && next.blocked && status.wholeCompany && (
        <p className="px-1 pt-2 text-[11px] text-muted-foreground" data-testid="pcw-workflow-blocked">
          {next.blocked}
        </p>
      )}
      {!status.wholeCompany && (
        <p className="px-1 pt-2 text-[11px] text-muted-foreground" data-testid="pcw-workflow-readonly">
          A unit login sees where the window stands; only a whole-company login can finalize it or mark it paid.
        </p>
      )}

      {/* Finalize: what is in the window, what it locks; a refusal names the weeks still open on the Weekly page */}
      <Dialog open={open === "finalize"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="pcw-finalize-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock size={16} className="text-violet-600" /> Finalize (Payroll Done): {label}
            </DialogTitle>
            <DialogDescription className="text-sm font-medium text-gray-800" data-testid="pcw-finalize-question">
              Are you sure you want to finalize this window? Its weeks are already finalized on the Weekly page; this
              locks the window for payment.
            </DialogDescription>
          </DialogHeader>
          <p className="text-xs text-gray-700" data-testid="pcw-finalize-summary">
            {windowSummary(status)}
          </p>
          <p className="text-xs text-gray-600">{FINALIZE_WINDOW_TEXT}</p>
          {refused.length > 0 && (
            <div
              role="alert"
              className="space-y-1.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900"
              data-testid="pcw-finalize-refused"
            >
              <p className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={13} className="text-red-600" /> Finalize every week of the window on the Weekly
                page first:
              </p>
              <OpenWeeksList weeks={refused} testId="pcw-finalize-refused-weeks" />
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="pcw-finalize-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-violet-600 font-bold text-white hover:bg-violet-700"
              disabled={finalize.isPending}
              onClick={() => void doFinalize()}
              data-testid="pcw-finalize-yes"
            >
              {finalize.isPending && <Loader2 size={14} className="animate-spin" />} Yes, finalize
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark as Paid: the day paid, who is paid (and who is not), one payment batch */}
      <Dialog open={open === "markPaid"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="pcw-paid-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wallet size={16} className="text-emerald-600" /> Mark {label} as paid
            </DialogTitle>
            <DialogDescription data-testid="pcw-payment-summary">
              Finalized {dateTime(status.finalizedAt)} by {status.finalizedBy || "HR"}. Waiting for payment for{" "}
              {elapsedLabel(status.finalizedAt, now)}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
            <p className="font-semibold" data-testid="pcw-paid-question">
              {MARK_PAID_WINDOW_TEXT}
            </p>
            <label className="flex flex-wrap items-center gap-2 text-xs font-semibold text-gray-700">
              Paid on
              <Input
                type="date"
                value={paidOn}
                max={todayIso()}
                min={status.periodEnd}
                onChange={(e) => setPaidOn(e.target.value)}
                className="h-9 w-44 bg-white text-sm"
                aria-label="The date the wages were paid"
                data-testid="pcw-paid-on"
              />
            </label>
            {paidProblem && (
              <p className="text-xs font-semibold text-red-700" data-testid="pcw-paid-on-problem">
                {paidProblem}
              </p>
            )}
            <p className="text-xs" data-testid="pcw-paid-count">
              {plural(c.notPaid, "worker")} will be marked Paid, total NET {inr(status.totals.payableNet)}, in one new
              payment batch.
              {c.held > 0
                ? ` ${plural(c.held, "worker")} on hold ${c.held === 1 ? "is" : "are"} not paid (${inr(status.totals.heldNet)}).`
                : ""}
              {c.newJoiners > 0
                ? ` ${plural(c.newJoiners, "new joiner")} waiting on the Weekly page ${c.newJoiners === 1 ? "is" : "are"} not paid.`
                : ""}
            </p>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="pcw-paid-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
              disabled={markPaid.isPending || !!paidProblem}
              onClick={() => void doMarkPaid()}
              data-testid="pcw-paid-yes"
            >
              {markPaid.isPending && <Loader2 size={14} className="animate-spin" />} Yes, mark as Paid
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReasonDialog
        open={open === "unlock"}
        onClose={close}
        title={`Unlock ${label}`}
        icon={LockOpen}
        consequence="Finalize (Payroll Done) of the window is undone and it is open again (nothing in it is paid yet): its weeks can be unlocked and changed on the Weekly page, and workers held or unheld. Finalize it again once it is checked."
        question="Why are you unlocking it?"
        placeholder="For example: a week has to be corrected"
        confirmLabel="Yes, unlock"
        tone="violet"
        busy={unlock.isPending}
        onSubmit={doUnlock}
        testId="pcw-unlock"
      />
    </section>
  );
}
