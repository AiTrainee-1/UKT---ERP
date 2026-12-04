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
import { inr, plural } from "@/components/payroll/kit/format";
import { useToast } from "@/hooks/use-toast";
import { useStaffPageActions, type PayrollRunItem } from "@/lib/api-client/custom-hooks";

const REASON_MAX = 500;

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined);

/**
 * Hold one salary from a This Month row (owner 2026-12-03): the hold lasts until Unhold on the Hold page, so the salary
 * leaves This Month at once and stays out of the statement, the bank file and the reports, this month and every later
 * one. A reason is optional. `run` null = closed.
 */
export function HoldDialog({
  run,
  month,
  year,
  onClose,
}: {
  run: PayrollRunItem | null;
  month: number;
  year: number;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const { hold } = useStaffPageActions();
  const [reason, setReason] = useState("");
  const name = run?.employeeName || "This employee";

  const close = () => {
    setReason("");
    onClose();
  };

  const doHold = async () => {
    if (!run) return;
    try {
      const result = await hold.mutateAsync({
        month,
        year,
        employeeIds: [run.employeeId],
        hold: true,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      toast({
        title: `${name}'s salary is on hold`,
        description: `Moved to the Hold page until you press Unhold there.${
          result.keptFrozen > 0
            ? ` ${plural(result.keptFrozen, "payroll")} of a confirmed or finalized month ${result.keptFrozen === 1 ? "stays" : "stay"} as ${result.keptFrozen === 1 ? "it was" : "they were"}.`
            : ""
        }`,
      });
      close();
    } catch (err) {
      toast({ title: "Could not hold the salary", description: errorText(err), variant: "destructive" });
    }
  };

  return (
    <Dialog open={!!run} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md" data-testid="this-month-hold-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PauseCircle size={17} className="text-amber-600" /> Hold {name}&apos;s salary
          </DialogTitle>
          <DialogDescription data-testid="this-month-hold-who">
            {run?.employeeCode ?? `#${run?.employeeId ?? ""}`}
            {run?.departmentName ? ` · ${run.departmentName}` : ""}
            {run ? ` · Net ${inr(run.finalSalary)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <p
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900"
          data-testid="this-month-hold-consequence"
        >
          Held until you press Unhold on the Hold page. The salary leaves This Month now and is left out of the
          statement, the bank file and the reports, this month and every later month.
        </p>
        <label className="block space-y-1 text-xs">
          <span className="font-semibold text-gray-700">Reason (optional)</span>
          <Input
            value={reason}
            maxLength={REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: documents pending"
            className="bg-white text-sm"
            data-testid="this-month-hold-reason"
          />
        </label>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={close} data-testid="this-month-hold-cancel">
            Cancel
          </Button>
          <Button
            className="gap-1.5 bg-amber-600 font-bold text-white hover:bg-amber-700"
            disabled={hold.isPending}
            onClick={() => void doHold()}
            data-testid="this-month-hold-yes"
          >
            {hold.isPending ? <Loader2 size={14} className="animate-spin" /> : <PauseCircle size={14} />} Hold salary
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
