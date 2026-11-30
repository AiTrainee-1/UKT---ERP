import { useState } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  useCancelRequisition,
  useDecideRequisition,
  useHoldRequisition,
  useMarkRequisitionFilled,
  useReopenRequisition,
  workforceErrorText,
  type RequisitionRow,
} from "@/lib/api-client/custom-hooks";
import { joinParts } from "../logic";
import { FormRow, ServerProblem } from "../parts";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

const summary = (r: RequisitionRow) =>
  joinParts(r.ref, `${r.count} × ${r.title || r.designation?.title || "any designation"}`, r.department?.name);

/**
 * HR's decision on a requirement (approval right `requisition_approve`): approve (it can then be published as an
 * opening, or goes to the MD when Settings ask for it) or reject (the reason is required, HRMS-wide rule).
 */
export function DecisionDialog({
  row,
  initial,
  requireMd,
  onClose,
}: {
  row: RequisitionRow;
  initial: "approve" | "reject";
  requireMd?: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const decide = useDecideRequisition();
  const [decision, setDecision] = useState<"approve" | "reject">(initial);
  const [comment, setComment] = useState("");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = decision === "reject" && comment.trim().length < 3;

  return (
    <Dialog open onOpenChange={(o) => !o && !decide.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="decision-dialog">
        <DialogHeader>
          <DialogTitle>Decide the requirement</DialogTitle>
          <DialogDescription>{summary(row)}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Decision">
          {(
            [
              ["approve", "Approve", CheckCircle2, "border-emerald-300 bg-emerald-50 text-emerald-800"],
              ["reject", "Reject", XCircle, "border-red-300 bg-red-50 text-red-800"],
            ] as const
          ).map(([value, label, Icon, on]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={decision === value}
              onClick={() => setDecision(value)}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold",
                decision === value ? on : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
              )}
              data-testid={`decision-${value}`}
            >
              <Icon size={15} aria-hidden /> {label}
            </button>
          ))}
        </div>
        {decision === "approve" && (
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
            {requireMd
              ? "Settings ask for the MD's approval too: the requirement goes to the MD next."
              : "Once approved it can be published as a job opening."}
          </p>
        )}
        <FormRow
          label={decision === "reject" ? "Reason" : "Comment"}
          htmlFor="decision-comment"
          required={decision === "reject"}
          error={show && missing ? "Write why the requirement is rejected." : null}
        >
          <Textarea
            id="decision-comment"
            rows={3}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="decision-comment"
          />
        </FormRow>
        <ServerProblem text={problem} testId="decision-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={decide.isPending}>
            Cancel
          </Button>
          <Button
            className={decision === "reject" ? "gap-1.5" : PRIMARY}
            variant={decision === "reject" ? "destructive" : "default"}
            disabled={decide.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              decide.mutate(
                { id: row.id, decision, comment: comment.trim() },
                {
                  onSuccess: () => {
                    toast({ title: decision === "approve" ? "Requirement approved" : "Requirement rejected" });
                    onClose();
                  },
                  onError: (err) => setProblem(workforceErrorText(err, "The decision could not be saved.")),
                },
              );
            }}
            data-testid="decision-confirm"
          >
            {decide.isPending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : decision === "approve" ? (
              <CheckCircle2 size={14} />
            ) : (
              <XCircle size={14} />
            )}
            {decision === "approve" ? "Approve" : "Reject"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export type StatusChange = "hold" | "cancel" | "reopen" | "markFilled";

const CHANGE: Record<
  StatusChange,
  {
    title: string;
    text: string;
    confirm: string;
    done: string;
    reasonLabel: string;
    required: boolean;
    danger?: boolean;
  }
> = {
  hold: {
    title: "Put the requirement on hold?",
    text: "Its openings stay as they are; nobody is hired against it until it is reopened.",
    confirm: "Put on hold",
    done: "Requirement on hold",
    reasonLabel: "Reason",
    required: true,
  },
  cancel: {
    title: "Cancel the requirement?",
    text: "It is closed for good and kept in All. Its published openings are not closed by this.",
    confirm: "Cancel requirement",
    done: "Requirement cancelled",
    reasonLabel: "Reason",
    required: true,
    danger: true,
  },
  reopen: {
    title: "Reopen the requirement?",
    text: "It is open again for hiring.",
    confirm: "Reopen",
    done: "Requirement reopened",
    reasonLabel: "Comment",
    required: false,
  },
  markFilled: {
    title: "Mark the requirement filled?",
    text: "Use this when the people were found another way; joiners from onboarding fill it on their own.",
    confirm: "Mark filled",
    done: "Requirement marked filled",
    reasonLabel: "Comment",
    required: false,
  },
};

/** Hold / Cancel (a reason is required) / Reopen / Mark filled. */
export function StatusChangeDialog({
  row,
  change,
  onClose,
}: {
  row: RequisitionRow;
  change: StatusChange;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const hold = useHoldRequisition();
  const cancel = useCancelRequisition();
  const reopen = useReopenRequisition();
  const filled = useMarkRequisitionFilled();
  const busy = hold.isPending || cancel.isPending || reopen.isPending || filled.isPending;
  const c = CHANGE[change];
  const [reason, setReason] = useState("");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = c.required && reason.trim().length < 3;

  const run = () => {
    setShow(true);
    if (missing) return;
    const callbacks = {
      onSuccess: () => {
        toast({ title: c.done });
        onClose();
      },
      onError: (err: unknown) => setProblem(workforceErrorText(err, "The change could not be saved.")),
    };
    const text = reason.trim();
    if (change === "hold") hold.mutate({ id: row.id, reason: text }, callbacks);
    else if (change === "cancel") cancel.mutate({ id: row.id, reason: text }, callbacks);
    else if (change === "reopen") reopen.mutate({ id: row.id, reason: text }, callbacks);
    else filled.mutate({ id: row.id, comment: text }, callbacks);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid={`change-${change}-dialog`}>
        <DialogHeader>
          <DialogTitle>{c.title}</DialogTitle>
          <DialogDescription>
            {summary(row)}. {c.text}
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label={c.reasonLabel}
          htmlFor="change-reason"
          required={c.required}
          error={show && missing ? "Write the reason." : null}
        >
          <Textarea
            id="change-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="change-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="change-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Keep as it is
          </Button>
          <Button
            variant={c.danger ? "destructive" : "default"}
            className={c.danger ? "gap-1.5" : PRIMARY}
            onClick={run}
            disabled={busy}
            data-testid="change-confirm"
          >
            {busy && <Loader2 size={14} className="animate-spin" />} {c.confirm}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
