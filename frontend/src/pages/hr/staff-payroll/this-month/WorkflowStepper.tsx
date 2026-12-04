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
import { Skeleton } from "@/components/ui/skeleton";
import { dateTime, inr, plural } from "@/components/payroll/kit/format";
import { useToast } from "@/hooks/use-toast";
import { usePayrollMonthActions, type PayrollMonthStatus } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { FINALIZE_QUESTION, MARK_PAID_QUESTION, elapsedLabel, finalizeWarnings } from "../month-workflow/logic";
import { useNow } from "../month-workflow/use-now";
import { ReasonDialog } from "./ReasonDialog";
import {
  WORKFLOW_ACTION_LABEL,
  confirmPoints,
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
  confirm: "bg-indigo-600 hover:bg-indigo-700",
  finalize: "bg-violet-600 hover:bg-violet-700",
  markPaid: "bg-emerald-600 hover:bg-emerald-700",
};
const ACTION_HINT: Record<WorkflowAction, string> = {
  confirm: "You checked the month: mark every record Cleared and freeze it",
  finalize: "Lock this month's payroll for good",
  markPaid: "Confirm that this month's salaries were paid",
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
        done ? "bg-emerald-50/70" : current ? "bg-indigo-50/70 ring-1 ring-inset ring-indigo-200" : "bg-slate-50",
      )}
      aria-current={current ? "step" : undefined}
      data-testid={`month-step-${step.key}`}
      data-state={step.state}
    >
      <span
        className={cn(
          "mt-0.5 shrink-0 rounded-lg p-1.5",
          done
            ? "bg-emerald-100 text-emerald-700"
            : current
              ? "bg-indigo-100 text-indigo-700"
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
            <span className="rounded-full bg-indigo-100 px-1.5 text-[10px] font-bold text-indigo-700">Next</span>
          ) : (
            <Circle size={11} className="text-slate-300" aria-label="not yet" />
          )}
        </span>
        {step.when && (
          <span className="block text-xs font-semibold tabular-nums text-slate-700" data-testid="month-step-when">
            {step.when}
          </span>
        )}
        <span className="block text-[11px] leading-snug text-muted-foreground" data-testid="month-step-detail">
          {step.detail}
        </span>
      </span>
    </li>
  );
}

type Open = WorkflowAction | "unconfirm" | "unlock" | null;

/**
 * The month's workflow on This Month (owner 2026-12-03): Generated -> Confirmed -> Finalized -> Paid, each with when and by
 * whom, and ONE button for the next step this login may take (Confirm, Finalize, Mark as Paid), with the way back beside
 * it (Undo confirm, Unlock), each behind a dialog that says what it does. A unit login sees the steps, read only.
 */
export function WorkflowStepper({ status }: { status: PayrollMonthStatus | undefined }) {
  const { toast } = useToast();
  const { confirm, unconfirm, finalize, markPaid, unlock } = usePayrollMonthActions();
  const [open, setOpen] = useState<Open>(null);
  const now = useNow(status?.state === "finalized");

  if (!status) {
    return <Skeleton className="h-[74px] w-full rounded-2xl bg-slate-100" data-testid="month-workflow-loading" />;
  }

  const steps = workflowSteps(status, now);
  const next = workflowNext(status);
  const label = status.label;
  const close = () => setOpen(null);

  // every action: a toast with the server's own words when it is refused
  const run = async (what: string, act: () => Promise<{ title: string; description?: string }>) => {
    try {
      toast(await act());
      setOpen(null);
      return true;
    } catch (err) {
      toast({ title: `Could not ${what}`, description: errorText(err), variant: "destructive" });
      return false;
    }
  };
  const period = { month: status.month, year: status.year };

  const doConfirm = () =>
    run("confirm the month", async () => {
      const result = await confirm.mutateAsync(period);
      return {
        title: `${label} payroll is confirmed`,
        description: `${plural(result.counts?.inPayroll ?? status.counts.inPayroll, "record")} marked Cleared. The month stays frozen until Undo confirm; Finalize locks it for good.`,
      };
    });
  const doFinalize = () =>
    run("finalize the payroll", async () => {
      await finalize.mutateAsync(period);
      return {
        title: `${label} payroll is finalized`,
        description: "It is locked for good. Press Mark as Paid once the salaries are paid.",
      };
    });
  const doMarkPaid = () =>
    run("mark the month as paid", async () => {
      const result = await markPaid.mutateAsync(period);
      return {
        title: `${label} salaries marked as Paid`,
        description: `${plural(result.employeesPaid ?? 0, "employee")} marked Paid and told on their phone.`,
      };
    });
  const doUnconfirm = (reason: string) =>
    run("undo the confirm", async () => {
      await unconfirm.mutateAsync({ ...period, reason });
      return {
        title: `${label} payroll is open again`,
        description: "It can be generated, held and changed again. Press Confirm once it is checked.",
      };
    });
  const doUnlock = (reason: string) =>
    run("unlock the month", async () => {
      await unlock.mutateAsync({ ...period, reason });
      return {
        title: `${label} payroll is unlocked`,
        description: "It is back to Confirmed. Press Undo confirm to change it, or Finalize again.",
      };
    });

  const ActionIcon = next.action ? ACTION_ICON[next.action] : null;
  const warnings = finalizeWarnings(status);

  return (
    <section
      className="rounded-2xl border border-slate-100 bg-white/70 p-2.5"
      aria-label={`${label}: the month's workflow`}
      data-testid="month-workflow"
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
            data-testid="month-workflow-actions"
          >
            {next.action && ActionIcon && (
              <span title={next.allowed ? ACTION_HINT[next.action] : next.blocked} className="xl:w-full">
                <Button
                  className={cn("h-9 w-full gap-2 font-semibold text-white", ACTION_STYLE[next.action])}
                  disabled={!next.allowed}
                  onClick={() => setOpen(next.action)}
                  data-testid="month-next-action"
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
                title="Open the month again to change it (a reason is asked)"
                data-testid="month-unconfirm-open"
              >
                <RotateCcw size={14} /> Undo confirm
              </Button>
            )}
            {next.undo === "unlock" && (
              <Button
                variant="outline"
                className="h-9 gap-2 border-violet-200 text-violet-700 hover:bg-violet-50"
                onClick={() => setOpen("unlock")}
                title="Nothing is paid yet: take the month back to Confirmed (a reason is asked)"
                data-testid="month-unlock-open"
              >
                <LockOpen size={14} /> Unlock
              </Button>
            )}
            {status.state === "paid" && (
              <p
                className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700"
                title={status.unlockBlocked ?? undefined}
                data-testid="month-workflow-paid"
              >
                <ShieldCheck size={14} /> Paid: locked for good
              </p>
            )}
          </div>
        )}
      </div>
      {!status.wholeCompany && (
        <p className="px-1 pt-2 text-[11px] text-muted-foreground" data-testid="month-workflow-readonly">
          A unit login sees where the month stands; only a whole-company login can confirm, finalize or mark it paid.
        </p>
      )}

      {/* Confirm: what it does, Cancel / Yes */}
      <Dialog open={open === "confirm"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="month-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardCheck size={16} className="text-indigo-600" /> Confirm {label}
            </DialogTitle>
            <DialogDescription className="text-sm font-medium text-gray-800" data-testid="month-confirm-question">
              Have you checked {label}&apos;s payroll? Confirming marks every record Cleared and freezes the month.
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-xs text-gray-600" data-testid="month-confirm-points">
            {confirmPoints(status).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          {!status.monthEnded && (
            <p
              className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
              data-testid="month-confirm-warning"
            >
              <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600" />
              {label} has not ended yet: days still to come are counted as absent.
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="month-confirm-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-indigo-600 font-bold text-white hover:bg-indigo-700"
              disabled={confirm.isPending}
              onClick={() => void doConfirm()}
              data-testid="month-confirm-yes"
            >
              {confirm.isPending && <Loader2 size={14} className="animate-spin" />} Yes, confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Finalize (the old Payroll Done): the owner's question, what is still open, Yes / Cancel */}
      <Dialog open={open === "finalize"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="month-finalize-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Lock size={16} className="text-violet-600" /> Finalize: {label}
            </DialogTitle>
            <DialogDescription className="text-sm font-medium text-gray-800" data-testid="month-finalize-question">
              {FINALIZE_QUESTION}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-xs text-gray-600" data-testid="month-finalize-summary">
              {plural(status.counts.inPayroll, "employee")} in the payroll
              {status.counts.onHold ? `, ${status.counts.onHold} on hold` : ""}
              {status.counts.newJoiners ? `, ${plural(status.counts.newJoiners, "new joiner")} not added` : ""}. After
              this nothing in {label} can be generated, recomputed, adjusted, cleared or held again; anyone left out can
              then be moved to Missed Payroll and paid there.
            </p>
            {warnings.length > 0 && (
              <div
                className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                data-testid="month-finalize-warnings"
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
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="month-finalize-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-violet-600 font-bold text-white hover:bg-violet-700"
              disabled={finalize.isPending}
              onClick={() => void doFinalize()}
              data-testid="month-finalize-yes"
            >
              {finalize.isPending && <Loader2 size={14} className="animate-spin" />} Yes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mark as Paid: how long payment has been waiting, the question, how many are marked */}
      <Dialog open={open === "markPaid"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg" data-testid="month-paid-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wallet size={16} className="text-emerald-600" /> Mark {label} as paid
            </DialogTitle>
            <DialogDescription data-testid="month-payment-summary">
              Finalized {dateTime(status.finalizedAt)} by {status.finalizedBy || "HR"}. Waiting for payment for{" "}
              {elapsedLabel(status.finalizedAt, now)}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
            <p className="font-semibold" data-testid="month-paid-question">
              {MARK_PAID_QUESTION}
            </p>
            <p className="text-xs" data-testid="month-paid-count">
              {plural(status.counts.notPaid, "employee")} will be marked Paid
              {status.counts.onHold + status.counts.newJoiners > 0
                ? `; ${status.counts.onHold + status.counts.newJoiners} held or new employee(s) are not (pay them through Missed Payroll)`
                : ""}
              .
            </p>
          </div>
          {status.snapshot && (
            <p className="text-[11px] text-muted-foreground" data-testid="month-snapshot">
              When finalized: {plural(status.snapshot.inPayroll, "employee")} in the payroll, total NET{" "}
              {inr(status.snapshot.mainNet)}
              {status.snapshot.onHold ? `, ${status.snapshot.onHold} on hold` : ""}
              {status.snapshot.newJoiners ? `, ${status.snapshot.newJoiners} new joiner(s) not added` : ""}.
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={close} data-testid="month-paid-cancel">
              Cancel
            </Button>
            <Button
              className="gap-1.5 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
              disabled={markPaid.isPending}
              onClick={() => void doMarkPaid()}
              data-testid="month-paid-yes"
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
        consequence="The month opens again: it can be generated, held, added to and changed with Excess / Detection. The records stay Cleared. Press Confirm again before you finalize it."
        question="Why are you undoing the confirm?"
        placeholder="For example: attendance corrected for two employees"
        confirmLabel="Undo confirm"
        tone="slate"
        busy={unconfirm.isPending}
        onSubmit={doUnconfirm}
        testId="month-unconfirm"
      />
      <ReasonDialog
        open={open === "unlock"}
        onClose={close}
        title={`Unlock ${label}`}
        icon={LockOpen}
        consequence="Finalize is undone and the month goes back to Confirmed (nothing in it is paid yet). To change it, press Undo confirm next; then Confirm and Finalize it again."
        question="Why are you unlocking it?"
        placeholder="For example: a salary has to be corrected"
        confirmLabel="Yes, unlock"
        tone="violet"
        busy={unlock.isPending}
        onSubmit={doUnlock}
        testId="month-unlock"
      />
    </section>
  );
}
