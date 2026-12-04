import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Loader2,
  Lock,
  LockOpen,
  RotateCcw,
  ShieldCheck,
  Wallet,
  Wand2,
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
  useProductionPageActions,
  useProductionPeriodActions,
  type CyclePeriod,
  type PayCycle,
  type ProductionPaymentBatch,
  type ProductionPeriodPagesStatus,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { elapsedLabel } from "../../staff-payroll/month-workflow/logic";
import { useNow } from "../../staff-payroll/month-workflow/use-now";
import { ReasonDialog } from "../../staff-payroll/this-month/ReasonDialog";
import { FINALIZE_QUESTION, MARK_PAID_QUESTION, paidOnProblem, todayIso } from "../period-workflow";
import {
  WORKFLOW_ACTION_LABEL,
  WORKFLOW_KEY,
  confirmPoints,
  finalizeSummary,
  finalizeWarnings,
  markPaidToast,
  workflowNext,
  workflowSteps,
  type WorkflowAction,
  type WorkflowStep,
  type WorkflowStepKey,
} from "./logic";

const ICON: Record<WorkflowStepKey, typeof Wand2> = {
  generated: Wand2,
  confirmed: ClipboardCheck,
  finalized: Lock,
  paid: Wallet,
};

const ACTION_ICON: Record<WorkflowAction, typeof Wand2> = { confirm: ClipboardCheck, finalize: Lock, markPaid: Wallet };
const ACTION_STYLE: Record<WorkflowAction, string> = {
  confirm: "bg-amber-600 hover:bg-amber-700",
  finalize: "bg-violet-600 hover:bg-violet-700",
  markPaid: "bg-emerald-600 hover:bg-emerald-700",
};
const ACTION_HINT: Record<WorkflowAction, string> = {
  confirm: "You checked the period: mark every record Cleared and freeze it",
  finalize: "Payroll Done: lock this period's payroll for good",
  markPaid: "Record the day this period's wages were paid (it makes the payment batch)",
};

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined);

function StepItem({ step }: { step: WorkflowStep }) {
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
      data-testid={`pcp-step-${step.key}`}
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
          <span className="block text-xs font-semibold tabular-nums text-slate-700" data-testid="pcp-step-when">
            {step.when}
          </span>
        )}
        <span
          className="block break-words text-[11px] leading-snug text-muted-foreground"
          data-testid="pcp-step-detail"
        >
          {step.detail}
        </span>
      </span>
    </li>
  );
}

type Open = WorkflowAction | "unconfirm" | "unlock" | null;

/**
 * The period's workflow on This Period (owner 2026-12-03, Staff Payroll's month workflow per pay period): Generated ->
 * Confirmed -> Finalized (the old Payroll Done) -> Paid, each with when and by whom, and ONE button for the next step this
 * login may take (Confirm, Finalize, Mark as Paid), with the way back beside it (Undo confirm, Unlock), each behind a
 * dialog that says what it does. Mark as Paid makes the period's numbered payment batch: its toast names it, with View
 * batch. A unit login sees the steps, read only.
 */
export function WorkflowCard({
  cycle,
  period,
  label,
  status,
  onViewBatch,
}: {
  cycle: PayCycle;
  period: CyclePeriod;
  /** "Weekly 2 Feb - 8 Feb 2026" */
  label: string;
  status: ProductionPeriodPagesStatus | undefined;
  /** "View batch" in Mark as Paid's toast: open the batch on This Period. */
  onViewBatch: (batch: ProductionPaymentBatch) => void;
}) {
  const { toast } = useToast();
  const level = useLevel();
  const { confirm, unconfirm } = useProductionPageActions();
  const { finalize, markPaid, unlock } = useProductionPeriodActions();
  const [open, setOpen] = useState<Open>(null);
  const [paidOn, setPaidOn] = useState(todayIso());
  const now = useNow(status?.state === "finalized");

  if (!status) {
    return <Skeleton className="h-[74px] w-full rounded-2xl bg-slate-100" data-testid="pcp-workflow-loading" />;
  }

  const steps = workflowSteps(status, now);
  // a step whose key this role may only view is shown, closed (the server refuses it too)
  const next = workflowNext(status, (step) => level(WORKFLOW_KEY[step]) === "edit");
  const close = () => setOpen(null);
  const paidProblem = paidOnProblem(paidOn, status.periodEnd);

  // every action: a toast with the server's own words when it is refused
  const run = async (what: string, act: () => Promise<void>) => {
    try {
      await act();
      setOpen(null);
      return true;
    } catch (err) {
      toast({ title: `Could not ${what}`, description: errorText(err), variant: "destructive" });
      return false;
    }
  };

  const doConfirm = () =>
    run("confirm the period", async () => {
      const result = await confirm.mutateAsync({ cycle, period });
      toast({
        title: `${label} is confirmed`,
        description: `${plural(result.counts?.inPayroll ?? status.counts.inPayroll, "record")} marked Cleared. The period stays frozen until Undo confirm; Finalize locks it for good.`,
      });
    });
  const doFinalize = () =>
    run("finalize the pay period", async () => {
      await finalize.mutateAsync({ cycle, period });
      toast({
        title: `${label} is finalized`,
        description: "Payroll Done: it is locked for good. Press Mark as Paid once the wages are paid.",
      });
    });
  const doMarkPaid = () =>
    run("mark the period as paid", async () => {
      // Mark as Paid answers the period's status with the payment batch it made (production-payroll-pages.ts)
      const result = (await markPaid.mutateAsync({ cycle, period, paidOn })) as unknown as ProductionPeriodPagesStatus;
      const batch = result.batch ?? null;
      toast({
        ...markPaidToast(result, label, paidOn),
        action: batch ? (
          <ToastAction altText={`View batch ${batch.code}`} onClick={() => onViewBatch(batch)}>
            View batch
          </ToastAction>
        ) : undefined,
      });
    });
  const doUnconfirm = (reason: string) =>
    run("undo the confirm", async () => {
      await unconfirm.mutateAsync({ cycle, period, reason });
      toast({
        title: `${label} is open again`,
        description: "It can be generated, held and changed again. Press Confirm once it is checked.",
      });
    });
  const doUnlock = (reason: string) =>
    run("unlock the pay period", async () => {
      await unlock.mutateAsync({ cycle, period, reason });
      toast({
        title: `${label} is unlocked`,
        description: "It is back to Confirmed. Press Undo confirm to change it, or Finalize again.",
      });
    });

  const ActionIcon = next.action ? ACTION_ICON[next.action] : null;
  const warnings = finalizeWarnings(status);

  return (
    <section
      className="rounded-2xl border border-slate-100 bg-white/70 p-2.5"
      aria-label={`${label}: the period's workflow`}
      data-testid="pcp-workflow"
      data-state={status.state}
    >
      <div className="flex flex-col gap-2.5 xl:flex-row xl:items-center">
        <ol className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map((step) => (
            <StepItem key={step.key} step={step} />
          ))}
        </ol>

        {status.wholeCompany && (
          <div
            className="flex flex-wrap items-center gap-2 xl:w-44 xl:shrink-0 xl:flex-col xl:items-stretch"
            data-testid="pcp-workflow-actions"
          >
            {next.action && ActionIcon && (
              <span title={next.allowed ? ACTION_HINT[next.action] : next.blocked} className="xl:w-full">
                <Button
                  className={cn("h-9 w-full gap-2 font-semibold text-white", ACTION_STYLE[next.action])}
                  disabled={!next.allowed}
                  onClick={() => {
                    if (next.action === "markPaid") setPaidOn(todayIso());
                    setOpen(next.action);
                  }}
                  data-testid="pcp-next-action"
                  data-action={next.action}
                >
                  <ActionIcon size={14} /> {WORKFLOW_ACTION_LABEL[next.action]}
                </Button>
              </span>
            )}
            {next.undo === "unconfirm" && (
              <Button
                variant="outline"
                className="h-9 gap-2 text-slate-700"
                onClick={() => setOpen("unconfirm")}
                title="Open the period again to change it (a reason is asked)"
                data-testid="pcp-unconfirm-open"
              >
                <RotateCcw size={14} /> Undo confirm
              </Button>
            )}
            {next.undo === "unlock" && (
              <Button
                variant="outline"
                className="h-9 gap-2 border-violet-200 text-violet-700 hover:bg-violet-50"
                onClick={() => setOpen("unlock")}
                title="Nothing is paid yet: take the period back to Confirmed (a reason is asked)"
                data-testid="pcp-unlock-open"
              >
                <LockOpen size={14} /> Unlock
              </Button>
            )}
            {status.state === "paid" && (
              <p
                className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700"
                title={status.unlockBlocked ?? undefined}
                data-testid="pcp-workflow-paid"
              >
                <ShieldCheck size={14} /> Paid: locked for good
              </p>
            )}
          </div>
        )}
      </div>
      {next.action && !next.allowed && next.blocked && status.wholeCompany && (
        <p className="px-1 pt-2 text-[11px] text-muted-foreground" data-testid="pcp-workflow-blocked">
          {next.blocked}
        </p>
      )}
      {!status.wholeCompany && (
        <p className="px-1 pt-2 text-[11px] text-muted-foreground" data-testid="pcp-workflow-readonly">
          A unit login sees where the period stands; only a whole-company login can confirm, finalize or mark it paid.
        </p>
      )}

      {/* Confirm: what it does, Cancel / Yes */}
      <Dialog open={open === "confirm"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="pcp-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardCheck size={16} className="text-amber-600" /> Confirm {label}
            </DialogTitle>
            <DialogDescription className="text-sm font-medium text-gray-800" data-testid="pcp-confirm-question">
              Have you checked the payroll of {label}? Confirming marks every record Cleared and freezes the period.
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-xs text-gray-600" data-testid="pcp-confirm-points">
            {confirmPoints(status).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="pcp-confirm-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-amber-600 font-bold text-white hover:bg-amber-700"
              disabled={confirm.isPending}
              onClick={() => void doConfirm()}
              data-testid="pcp-confirm-yes"
            >
              {confirm.isPending && <Loader2 size={14} className="animate-spin" />} Yes, confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Finalize (the old Payroll Done): the owner's question, what is still open, Yes / Cancel */}
      <Dialog open={open === "finalize"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="pcp-finalize-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock size={16} className="text-violet-600" /> Finalize (Payroll Done): {label}
            </DialogTitle>
            <DialogDescription className="text-sm font-medium text-gray-800" data-testid="pcp-finalize-question">
              {FINALIZE_QUESTION}
            </DialogDescription>
          </DialogHeader>
          <p className="text-xs text-gray-600" data-testid="pcp-finalize-summary">
            {finalizeSummary(status)}
          </p>
          {warnings.length > 0 && (
            <div
              className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
              data-testid="pcp-finalize-warnings"
            >
              <p className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={13} className="text-amber-600" /> Before you finalize
              </p>
              <ul className="list-disc space-y-0.5 pl-5">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="pcp-finalize-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-violet-600 font-bold text-white hover:bg-violet-700"
              disabled={finalize.isPending}
              onClick={() => void doFinalize()}
              data-testid="pcp-finalize-yes"
            >
              {finalize.isPending && <Loader2 size={14} className="animate-spin" />} Yes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark as Paid: how long payment has been waiting, the day it was paid, how many are marked */}
      <Dialog open={open === "markPaid"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="pcp-paid-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wallet size={16} className="text-emerald-600" /> Mark {label} as paid
            </DialogTitle>
            <DialogDescription data-testid="pcp-payment-summary">
              Finalized {dateTime(status.finalizedAt)} by {status.finalizedBy || "HR"}. Waiting for payment for{" "}
              {elapsedLabel(status.finalizedAt, now)}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
            <p className="font-semibold" data-testid="pcp-paid-question">
              {MARK_PAID_QUESTION}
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
                data-testid="pcp-paid-on"
              />
            </label>
            {paidProblem && (
              <p className="text-xs font-semibold text-red-700" data-testid="pcp-paid-on-problem">
                {paidProblem}
              </p>
            )}
            <p className="text-xs" data-testid="pcp-paid-count">
              {plural(status.counts.notPaid, "worker")} will be marked Paid, in one new payment batch
              {status.counts.onHold + status.counts.parked > 0
                ? `; ${status.counts.onHold + status.counts.parked} held or new worker(s) are not (pay them through Missed Payroll)`
                : ""}
              .
            </p>
          </div>
          {status.snapshot && !status.snapshot.backfill && (
            <p className="text-[11px] text-muted-foreground" data-testid="pcp-snapshot">
              When finalized: {plural(status.snapshot.inPayroll, "worker")} in the payroll, total NET{" "}
              {inr(status.snapshot.mainNet)}
              {status.snapshot.onHold ? `, ${status.snapshot.onHold} on hold` : ""}
              {status.snapshot.newJoiners ? `, ${status.snapshot.newJoiners} new joiner(s) not added` : ""}.
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="pcp-paid-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
              disabled={markPaid.isPending || !!paidProblem}
              onClick={() => void doMarkPaid()}
              data-testid="pcp-paid-yes"
            >
              {markPaid.isPending && <Loader2 size={14} className="animate-spin" />} Yes, mark as Paid
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReasonDialog
        open={open === "unconfirm"}
        onClose={close}
        title={`Undo confirm: ${label}`}
        icon={RotateCcw}
        consequence="The period opens again: it can be generated, held, added to and changed with Excess / Detection. The records stay Cleared. Press Confirm again before you finalize it."
        question="Why are you undoing the confirm?"
        placeholder="For example: attendance corrected for two workers"
        confirmLabel="Undo confirm"
        tone="slate"
        busy={unconfirm.isPending}
        onSubmit={doUnconfirm}
        testId="pcp-unconfirm"
      />
      <ReasonDialog
        open={open === "unlock"}
        onClose={close}
        title={`Unlock ${label}`}
        icon={LockOpen}
        consequence="Finalize (Payroll Done) is undone and the period goes back to Confirmed (nothing in it is paid yet). To change it, press Undo confirm next; then Confirm and Finalize it again."
        question="Why are you unlocking it?"
        placeholder="For example: a salary has to be corrected"
        confirmLabel="Yes, unlock"
        tone="violet"
        busy={unlock.isPending}
        onSubmit={doUnlock}
        testId="pcp-unlock"
      />
    </section>
  );
}
