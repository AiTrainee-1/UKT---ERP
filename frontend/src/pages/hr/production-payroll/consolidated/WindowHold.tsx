import { useState } from "react";
import { Input } from "@/components/ui/input";
import { ConfirmDialog, useActionRunner } from "@/components/payroll/kit/people-kit";
import {
  useConsolidatedActions,
  type ConsolidatedCycle,
  type CyclePeriod,
  type WindowStatus,
  type WindowWorker,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { holdProblem, holdResultText } from "./logic";

export type HoldAsk = { hold: boolean; rows: WindowWorker[] };

/**
 * Hold / Unhold of a window's workers (owner 2026-12-04), for This Window and Hold: a hold lasts until Unhold (the later
 * weeks and windows too) and a held worker is never paid by the window. Only while the window is not finalized. Gives
 * the reasons the buttons are closed, the runner (its answer note), and the one confirmation dialog.
 */
export function useWindowHold({
  cycle,
  window,
  label,
  status,
  resetKey,
  onDone,
}: {
  cycle: ConsolidatedCycle;
  window: CyclePeriod;
  /** "BiWeekly 26 Nov - 9 Dec 2026" */
  label: string;
  status: WindowStatus | undefined;
  resetKey: string;
  /** After a hold / unhold went through (untick the people). */
  onDone?: (ids: number[]) => void;
}) {
  const level = useLevel();
  const mayEdit = level("production_payroll.hold") === "edit";
  const visible = level("production_payroll.hold") !== "hidden";
  const runner = useActionRunner(resetKey);
  const { hold } = useConsolidatedActions();
  const [pending, setPending] = useState<HoldAsk | null>(null);
  const [reason, setReason] = useState("");

  const holdReason = holdProblem(status, mayEdit);
  const unholdReason = holdProblem(status, mayEdit, true);

  const ask = (next: HoldAsk) => {
    setReason("");
    setPending(next);
  };

  const confirm = async () => {
    if (!pending) return;
    const ids = pending.rows.map((r) => r.employeeId);
    const ok = await runner.run(
      () =>
        hold.mutateAsync({
          cycle,
          window,
          employeeIds: ids,
          hold: pending.hold,
          ...(pending.hold && reason.trim() ? { reason: reason.trim() } : {}),
        }),
      (answer) => holdResultText(answer, label),
      pending.hold ? "Could not hold" : "Could not unhold",
    );
    if (ok) onDone?.(ids);
    setPending(null);
  };

  const rows = pending?.rows ?? [];
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      title={
        pending?.hold
          ? rows.length === 1
            ? `Hold ${rows[0].name}'s salary?`
            : `Hold ${rows.length} salaries?`
          : rows.length === 1
            ? `Unhold ${rows[0].name}'s salary?`
            : `Unhold ${rows.length} salaries?`
      }
      people={rows.map((r) => ({ name: r.name, code: r.code }))}
      confirmLabel={pending?.hold ? `Hold (${rows.length})` : `Unhold (${rows.length})`}
      tone={pending?.hold ? "accent" : "emerald"}
      busy={runner.busy}
      onConfirm={() => void confirm()}
      onCancel={() => setPending(null)}
      testId={pending?.hold ? "pcw-hold-confirm" : "pcw-unhold-confirm"}
    >
      {pending?.hold ? (
        <>
          <p>
            Their salary is held from {label} on, until Unhold: the window&apos;s Mark as Paid, its statement and its
            bank file leave them out, and so do the later windows until you unhold them.
          </p>
          <label className="block text-xs font-semibold text-slate-700">
            Reason (optional, kept with the hold)
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="For example: documents pending"
              maxLength={500}
              className="mt-1 h-9 text-sm"
              data-testid="pcw-hold-reason"
            />
          </label>
        </>
      ) : (
        <p>
          Their weeks of {label} go back into the window&apos;s payroll, so its Mark as Paid pays them. A row of a week
          already finalized on the Weekly page stays as it is.
        </p>
      )}
    </ConfirmDialog>
  );

  return { visible, mayEdit, holdReason, unholdReason, runner, ask, dialog };
}
