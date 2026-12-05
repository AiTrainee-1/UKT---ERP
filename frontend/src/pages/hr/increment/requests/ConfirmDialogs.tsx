import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Revision } from "./api";
import { REASON_MIN } from "./logic";

/** "Send for approval" / "Send the link again": what happens, in plain words, before it does. */
export function ActionConfirm({
  revision,
  action,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  revision: Revision | null;
  action: "submit" | "resend";
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const who = revision?.approver?.name ?? "the approver";
  return (
    <AlertDialog open={revision !== null} onOpenChange={(o) => !o && !busy && onCancel()}>
      <AlertDialogContent data-testid={`confirm-${action}`}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {action === "submit" ? "Send for approval?" : "Send the approval link again?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {action === "submit"
              ? `A secure link goes to ${who} by email and WhatsApp. ${revision?.employee.name ?? "The employee"}'s salary changes only if they approve it.`
              : `A new link goes to ${who}. The link sent before stops working at once.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p
            className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700"
            role="alert"
            data-testid={`confirm-${action}-error`}
          >
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep as it is</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
            disabled={busy}
            data-testid={`confirm-${action}-ok`}
          >
            {busy && <Loader2 size={14} className="mr-1.5 animate-spin" aria-hidden />}
            {action === "submit" ? "Send for approval" : "Send again"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Cancel a draft or a waiting request: the reason is required and kept on the request. */
export function CancelDialog({
  revision,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  revision: Revision | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (revision) {
      setReason("");
      setTried(false);
    }
  }, [revision]);
  const problem =
    reason.trim().length < REASON_MIN ? `Write why it is cancelled (at least ${REASON_MIN} characters).` : null;
  return (
    <Dialog open={revision !== null} onOpenChange={(o) => !o && !busy && onCancel()}>
      <DialogContent className="max-w-md" data-testid="cancel-dialog">
        <DialogHeader>
          <DialogTitle>Cancel this request?</DialogTitle>
          <DialogDescription>
            {revision?.status === "pending"
              ? `The approval link sent to ${revision.approver?.name ?? "the approver"} stops working and the salary stays as it is.`
              : "The draft is closed and the salary stays as it is."}{" "}
            This cannot be undone: a new request would be needed.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="cancel-reason" className="text-sm">
            Reason <span className="font-normal text-red-600">(required)</span>
          </Label>
          <Textarea
            id="cancel-reason"
            rows={3}
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={(tried && !!problem) || undefined}
            data-testid="cancel-reason"
          />
          {tried && problem && (
            <p className="text-xs text-red-600" role="alert">
              {problem}
            </p>
          )}
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700" role="alert" data-testid="cancel-error">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            Keep the request
          </Button>
          <Button
            className="bg-red-600 hover:bg-red-700"
            disabled={busy}
            onClick={() => {
              setTried(true);
              if (!problem) onConfirm(reason.trim());
            }}
            data-testid="cancel-confirm"
          >
            {busy && <Loader2 size={14} className="mr-1.5 animate-spin" aria-hidden />}
            Cancel request
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
