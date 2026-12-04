import { useState } from "react";
import { Loader2, PauseCircle } from "lucide-react";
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
import { inr } from "@/components/payroll/kit/format";
import { useToast } from "@/hooks/use-toast";
import {
  useProductionPageActions,
  type CyclePeriod,
  type PayCycle,
  type PayrollRunItem,
} from "@/lib/api-client/custom-hooks";
import { holdSummary } from "../pages/page-logic";

const REASON_MAX = 500;

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined);

/**
 * Hold one worker's salary from a This Period row (owner 2026-12-03): the hold lasts until Unhold on the Hold page, so the
 * salary leaves This Period at once and stays out of the statement, the report and the payment batch, this period and
 * every later one. Only while the period is open. A reason is optional. `run` null = closed.
 */
export function HoldDialog({
  run,
  cycle,
  period,
  label,
  onClose,
}: {
  run: PayrollRunItem | null;
  cycle: PayCycle;
  period: CyclePeriod;
  /** "Weekly 2 Feb - 8 Feb 2026" */
  label: string;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const { hold } = useProductionPageActions();
  const [reason, setReason] = useState("");
  const name = run?.employeeName || "This worker";

  const close = () => {
    setReason("");
    onClose();
  };

  const doHold = async () => {
    if (!run) return;
    try {
      const result = await hold.mutateAsync({
        cycle,
        period,
        employeeIds: [run.employeeId],
        hold: true,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      const summary = holdSummary(result, [{ employeeId: run.employeeId, name }], label);
      toast({
        title: summary.tone === "danger" ? `${name}'s salary was not put on hold` : `${name}'s salary is on hold`,
        description: summary.lines.join(" "),
        variant: summary.tone === "danger" ? "destructive" : undefined,
      });
      close();
    } catch (err) {
      toast({ title: "Could not hold the salary", description: errorText(err), variant: "destructive" });
    }
  };

  return (
    <Dialog open={!!run} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md" data-testid="pcp-row-hold-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PauseCircle size={17} className="text-amber-600" /> Hold {name}&apos;s salary
          </DialogTitle>
          <DialogDescription data-testid="pcp-row-hold-who">
            {run?.employeeCode ?? `#${run?.employeeId ?? ""}`}
            {run?.departmentName ? ` · ${run.departmentName}` : ""}
            {run ? ` · Net ${inr(run.finalSalary)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <p
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900"
          data-testid="pcp-row-hold-consequence"
        >
          Held until you press Unhold on the Hold page. The salary leaves This Period now and is left out of the
          period&apos;s statement, report and payment batch, this period and every later one.
        </p>
        <label className="block space-y-1 text-xs">
          <span className="font-semibold text-gray-700">Reason (optional)</span>
          <Input
            value={reason}
            maxLength={REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: documents pending"
            className="bg-white text-sm"
            data-testid="pcp-row-hold-reason"
          />
        </label>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={close} data-testid="pcp-row-hold-cancel">
            Cancel
          </Button>
          <Button
            className="gap-1.5 bg-amber-600 font-bold text-white hover:bg-amber-700"
            disabled={hold.isPending}
            onClick={() => void doHold()}
            data-testid="pcp-row-hold-yes"
          >
            {hold.isPending ? <Loader2 size={14} className="animate-spin" /> : <PauseCircle size={14} />} Hold salary
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
