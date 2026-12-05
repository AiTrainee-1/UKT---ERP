import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CalendarClock, Loader2, Send, Trash2 } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { EmergencyForwardTarget, EmergencyLoan } from "@/lib/api-client/custom-hooks/emergency-loans";
import { cn } from "@/lib/utils";
import { REMARK_MAX, cleanRemark } from "../logic";
import { formatMoney, monthLabel } from "../shared";
import {
  describeSchedule,
  forwardLabel,
  monthsText,
  refusalOf,
  rejectionProblem,
  schedulePreview,
  startChoices,
  startProblem,
  ymOf,
  ymValue,
  type Ym,
} from "./logic";

export type DecisionKind = "approve" | "reject" | "reopen";
export type DecisionAsk = { loan: EmergencyLoan; kind: DecisionKind };
/** What the page sends: the first EMI month only when HR moved it. */
export type DecisionSend = DecisionAsk & { remark: string; start: Ym | null };

const TITLE: Record<DecisionKind, string> = { approve: "Approve", reject: "Reject", reopen: "Reopen" };

function Refusal({ text, testId }: { text: string | null; testId: string }) {
  if (!text) return null;
  return (
    <p
      className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700"
      role="alert"
      data-testid={testId}
    >
      {text}
    </p>
  );
}

/**
 * Approve (the EMIs are scheduled from the first EMI month, which HR may move; an optional remark), Reject (the reason is
 * required) or Reopen (back to waiting, until anything is repaid; an optional remark) one loan. The dialog stays open while
 * it saves and shows the server's own words when it is refused.
 */
export function DecisionDialog({
  ask,
  onConfirm,
  onCancel,
}: {
  ask: DecisionAsk | null;
  /** Saves the decision; throws when the server refuses it (the dialog then shows why and stays open). */
  onConfirm: (d: DecisionSend) => Promise<void>;
  onCancel: () => void;
}) {
  const loan = ask?.loan ?? null;
  const kind = ask?.kind ?? "approve";
  const [remark, setRemark] = useState("");
  const [start, setStart] = useState<Ym | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    setRemark("");
    setStart(loan ? { month: loan.repaymentStartMonth, year: loan.repaymentStartYear } : null);
    setTried(false);
    setBusy(false);
    setRefused(null);
  }, [ask, loan]);

  const saved = loan ? { month: loan.repaymentStartMonth, year: loan.repaymentStartYear } : null;
  const moved = !!(start && saved && (start.month !== saved.month || start.year !== saved.year));
  const startIssue = kind === "approve" && loan && start ? startProblem(start, loan.issuedOn ?? "") : null;
  const remarkIssue = kind === "reject" ? rejectionProblem(remark) : null;
  const preview = useMemo(
    () =>
      kind === "approve" && loan && start && !startIssue
        ? schedulePreview({ amount: loan.amount, months: loan.tenureMonths, start, emi: loan.emiAmount })
        : null,
    [kind, loan, start, startIssue],
  );
  const choices = useMemo(() => (loan && start ? startChoices(loan.issuedOn ?? "", start) : []), [loan, start]);

  const confirm = async () => {
    if (!ask) return;
    setTried(true);
    if (startIssue || remarkIssue) return;
    setBusy(true);
    setRefused(null);
    try {
      await onConfirm({ ...ask, remark: cleanRemark(remark), start: moved ? start : null });
    } catch (err) {
      setRefused(
        refusalOf(
          err,
          `The loan could not be ${kind === "approve" ? "approved" : kind === "reject" ? "rejected" : "reopened"}.`,
        ).text,
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={ask !== null} onOpenChange={(o) => !o && !busy && onCancel()}>
      <AlertDialogContent data-testid="etl-decision-dialog" data-kind={kind}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {TITLE[kind]} {loan?.loanNumber}?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-1 text-sm text-muted-foreground">
              {loan && (
                <p>
                  <b className="text-slate-900">{loan.employeeName}</b> ({loan.employeeCode}):{" "}
                  {formatMoney(loan.amount)} over {monthsText(loan.tenureMonths)}, EMI {formatMoney(loan.emiAmount)}.
                </p>
              )}
              <p>
                {kind === "approve"
                  ? "The EMIs are scheduled and the staff payroll deducts them as their own line, month by month."
                  : kind === "reject"
                    ? "The loan is kept as rejected with your reason. Nothing is deducted."
                    : "The decision is taken back and the loan waits for approval again; its EMI schedule is removed."}
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {kind === "approve" && loan && start && (
          <div className="space-y-1.5">
            <Label htmlFor="etl-approve-start" className="text-xs">
              First EMI month
            </Label>
            <Select
              value={ymValue(start)}
              onValueChange={(v) => {
                const p = ymOf(v);
                if (p) {
                  setStart(p);
                  setRefused(null);
                }
              }}
              disabled={busy}
            >
              <SelectTrigger id="etl-approve-start" className="h-9" data-testid="etl-approve-start">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {choices.map((p) => (
                  <SelectItem key={ymValue(p)} value={ymValue(p)}>
                    {monthLabel(p.month, p.year)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {startIssue && (
              <p className="text-xs font-medium text-red-600" role="alert" data-testid="etl-approve-start-problem">
                {startIssue}
              </p>
            )}
            {preview && (
              <p
                className="flex items-start gap-2 rounded-xl border border-indigo-100 bg-indigo-50 p-2.5 text-xs text-indigo-900"
                data-testid="etl-approve-preview"
              >
                <CalendarClock size={13} className="mt-0.5 shrink-0" aria-hidden />
                {describeSchedule(preview)}.
              </p>
            )}
          </div>
        )}

        <div className="space-y-1">
          <Label htmlFor="etl-decision-remark" className="text-xs">
            {kind === "reject" ? "Reason for rejecting" : "Remark (optional)"}{" "}
            {kind === "reject" && <span className="text-red-600">(required)</span>}
          </Label>
          <Textarea
            id="etl-decision-remark"
            value={remark}
            onChange={(e) => {
              setRemark(e.target.value);
              setRefused(null);
            }}
            maxLength={REMARK_MAX}
            rows={3}
            placeholder={kind === "reject" ? "e.g. Not an emergency" : "Anything to note"}
            aria-invalid={!!(tried && remarkIssue)}
            disabled={busy}
            data-testid="etl-decision-remark"
          />
          {tried && remarkIssue && (
            <p className="text-xs font-medium text-red-600" role="alert" data-testid="etl-decision-remark-problem">
              {remarkIssue}
            </p>
          )}
        </div>
        <Refusal text={refused} testId="etl-decision-error" />

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} data-testid="etl-decision-cancel">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={busy || !!startIssue}
            className={cn(
              "gap-2",
              kind === "reject"
                ? "bg-red-600 hover:bg-red-700"
                : kind === "approve"
                  ? "bg-green-600 hover:bg-green-700"
                  : "bg-violet-600 hover:bg-violet-700",
            )}
            data-testid="etl-decision-confirm"
          >
            {busy && <Loader2 size={14} className="animate-spin" />}
            {TITLE[kind]}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Delete a loan still waiting for approval (approved, rejected and completed ones are kept). */
export function DeleteDialog({
  loan,
  busy,
  onConfirm,
  onCancel,
}: {
  loan: EmergencyLoan | null;
  busy: boolean;
  onConfirm: (loan: EmergencyLoan) => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open={loan !== null} onOpenChange={(o) => !o && !busy && onCancel()}>
      <AlertDialogContent data-testid="etl-delete-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {loan?.loanNumber}?</AlertDialogTitle>
          <AlertDialogDescription>
            {loan
              ? `The waiting Emergency Term Loan of ${formatMoney(loan.amount)} for ${loan.employeeName} is deleted. This cannot be undone.`
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="gap-2"
            disabled={busy || !loan}
            onClick={() => loan && onConfirm(loan)}
            data-testid="etl-delete-confirm"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export type ForwardAsk = { to: EmergencyForwardTarget; loans: EmergencyLoan[] };

/**
 * Mark one loan, or the ticked ones, as forwarded to the MD / the Auditor / Accounts (the Normal Method's hand-over: HR
 * sends the report and the bank file the usual way and records it here), with an optional note.
 */
export function ForwardDialog({
  ask,
  onConfirm,
  onCancel,
  extra,
}: {
  ask: ForwardAsk | null;
  onConfirm: (ask: ForwardAsk, note: string) => Promise<void>;
  onCancel: () => void;
  extra?: ReactNode;
}) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    setNote("");
    setBusy(false);
    setRefused(null);
  }, [ask]);

  const n = ask?.loans.length ?? 0;
  const already = ask ? ask.loans.filter((l) => !!l.forwarding?.[ask.to]).length : 0;
  const who = ask ? forwardLabel(ask.to) : "";

  const confirm = async () => {
    if (!ask) return;
    setBusy(true);
    setRefused(null);
    try {
      await onConfirm(ask, cleanRemark(note));
    } catch (err) {
      setRefused(refusalOf(err, "The forward could not be saved.").text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={ask !== null} onOpenChange={(o) => !o && !busy && onCancel()}>
      <AlertDialogContent data-testid="etl-forward-dialog" data-to={ask?.to}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Forward {n === 1 ? ask?.loans[0].loanNumber : `${n} loans`} to{" "}
            {who === "MD" ? "the MD" : who === "Auditor" ? "the Auditor" : "Accounts"}?
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>
                Records that the loan{n === 1 ? " was" : "s were"} handed to {who} (with the report or the bank file, as
                usual). It can be undone from the loan&apos;s details.
                {already > 0 &&
                  ` ${already === n ? "Already marked: the date and note are" : `${already} already marked: their date and note are`} replaced.`}
              </p>
              {n > 1 && (
                <ul className="max-h-32 list-disc overflow-y-auto pl-5 text-xs" data-testid="etl-forward-list">
                  {ask!.loans.map((l) => (
                    <li key={l.id}>
                      {l.loanNumber} · {l.employeeName} ({l.employeeCode}) · {formatMoney(l.amount)}
                    </li>
                  ))}
                </ul>
              )}
              {extra}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-1">
          <Label htmlFor="etl-forward-note" className="text-xs">
            Note (optional)
          </Label>
          <Textarea
            id="etl-forward-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            rows={2}
            placeholder="e.g. Report e-mailed on 5 Dec"
            disabled={busy}
            data-testid="etl-forward-note"
          />
        </div>
        <Refusal text={refused} testId="etl-forward-error" />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            className="gap-2"
            disabled={busy || n === 0}
            onClick={() => void confirm()}
            data-testid="etl-forward-confirm"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Mark as forwarded
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
