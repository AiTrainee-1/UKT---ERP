import { useState } from "react";
import { AlertTriangle, Landmark, Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import type { EmergencyLoan } from "@/lib/api-client/custom-hooks/emergency-loans";
import { formatMoney } from "../shared";
import {
  bankFileName,
  bankLines,
  bankSheet,
  bankTotal,
  countText,
  missingBank,
  periodLabel,
  type Period,
} from "./logic";

/**
 * Before the Emergency Term Loan bank file downloads: how many approved loans issued in the month it pays, the total, and
 * who has no bank account or IFSC (still in the file, flagged). The Payroll's bank file format (lib/bankFile.ts), one row
 * per loan, paying the loan amount rounded up to the rupee.
 */
export default function BankDialog({
  rows,
  period,
  open,
  onClose,
}: {
  /** logic.bankRows: the approved (active or completed) loans issued in the month, with the page's search. */
  rows: EmergencyLoan[];
  period: Period;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const missing = missingBank(rows);
  const total = bankTotal(rows);
  const name = bankFileName(period);

  const download = async () => {
    setBusy(true);
    try {
      const { downloadBankFile } = await import("@/lib/bankFile");
      await downloadBankFile(bankLines(rows), bankSheet(period), name);
      toast({ title: "Bank file downloaded", description: `${name}: ${countText(rows.length)}` });
      onClose();
    } catch (err) {
      toast({
        title: "Could not build the bank file",
        description: err instanceof Error ? err.message : "Something went wrong while building the file.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent data-view-safe data-testid="etl-bank-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            <Landmark size={18} /> Bank file: Emergency Term Loan, {periodLabel(period)}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-muted-foreground">
              <p data-testid="etl-bank-summary">
                <b className="text-gray-900">{countText(rows.length)}</b> approved and issued{" "}
                {period ? `in ${periodLabel(period)}` : "in any month"},{" "}
                <b className="text-gray-900">{formatMoney(total)}</b> in all: each loan amount, rounded up to the rupee.
              </p>
              <p className="text-xs">
                Same format as the Payroll bank file. Waiting and rejected loans are never in it. File: {name}
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {missing.length > 0 && (
          <div
            className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
            role="status"
            data-testid="etl-bank-missing"
          >
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13} className="shrink-0" />
              {missing.length === 1
                ? "1 employee has no bank account or IFSC"
                : `${missing.length} employees have no bank account or IFSC`}
              . Their rows are in the file with the details blank.
            </p>
            <ul className="max-h-32 list-disc overflow-y-auto pl-5">
              {missing.map((l) => (
                <li key={l.id}>
                  {l.employeeName} ({l.employeeCode}):{" "}
                  {[!(l.bankAccount ?? "").trim() && "no account number", !(l.bankIfsc ?? "").trim() && "no IFSC"]
                    .filter(Boolean)
                    .join(", ")}
                </li>
              ))}
            </ul>
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} data-testid="etl-bank-cancel">
            Cancel
          </AlertDialogCancel>
          <Button type="button" onClick={download} disabled={busy} className="gap-2" data-testid="etl-bank-confirm">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Landmark size={14} />} Download bank file
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
