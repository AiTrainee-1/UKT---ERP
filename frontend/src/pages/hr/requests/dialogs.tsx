import { useEffect, useState } from "react";
import { CheckCircle, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { REJECT_REMARK_MIN, cleanRejectRemark, rejectRemarkProblem } from "@/lib/reject-remark";
import { REQUEST_STATUSES, type HubItem } from "./logic";

// One request's details (the approval timeline, the contacts, the kind's own details) live in RequestDetail.tsx since the
// owner brief of 2026-12-02; the page still imports them from here.
export { DetailDialog } from "./RequestDetail";

/** The On-Duty approval (it also accepts the punches the employee has captured, so it is never a single click), with an
 *  optional note. Every rejection opens RejectReasonDialog instead; "reject" here is kept for callers that still pass it
 *  and then also requires the reason (lib/reject-remark.ts). */
export function DecisionDialog({
  item,
  mode,
  busy,
  onClose,
  onConfirm,
}: {
  item: HubItem | null;
  mode: "approve" | "reject";
  busy: boolean;
  onClose: () => void;
  onConfirm: (comment: string) => void;
}) {
  const [comment, setComment] = useState("");
  useEffect(() => setComment(""), [item?.key, mode]);
  const reject = mode === "reject";
  const missingReason = reject && !!rejectRemarkProblem(comment);
  const punches = Number(item?.extra.pendingPunchCount ?? 0);
  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" data-testid="decision-dialog">
        <DialogHeader>
          <DialogTitle>{reject ? "Reject this request?" : "Approve this request?"}</DialogTitle>
          <DialogDescription>
            {item && (
              <>
                {item.employee.name}: {item.label}
                {item.summary ? ` (${item.summary})` : ""}.{" "}
                {reject
                  ? "The employee is told it was rejected, with the reason below (required)."
                  : item.kind === "on_duty"
                    ? `Approving accepts the punches already captured${punches ? ` (${punches} waiting)` : ""} and issues the outpass.`
                    : "The employee is told it was approved."}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={
            reject ? `Reason (required, at least ${REJECT_REMARK_MIN} characters)` : "Note for the employee (optional)"
          }
          aria-label="Note"
          rows={3}
          data-testid="decision-note"
        />
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={() => onConfirm(reject ? cleanRejectRemark(comment) : comment)}
            disabled={busy || missingReason}
            className={reject ? "gap-1 bg-red-600 hover:bg-red-700" : "gap-1 bg-green-600 hover:bg-green-700"}
            data-testid="decision-confirm"
          >
            {reject ? (
              <>
                <XCircle size={14} /> Confirm reject
              </>
            ) : (
              <>
                <CheckCircle size={14} /> Approve
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A general employee request: HR sets where it stands and writes the notes the employee reads. */
export function HandleDialog({
  item,
  busy,
  onClose,
  onSubmit,
}: {
  item: HubItem | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (status: string, notes: string) => void;
}) {
  const [status, setStatus] = useState("in_review");
  const [notes, setNotes] = useState("");
  const [tried, setTried] = useState(false);
  const rejecting = status === "rejected" && item?.extra.storedStatus !== "rejected";
  const notesProblem = rejecting ? rejectRemarkProblem(notes) : null;
  useEffect(() => {
    if (!item) return;
    const stored = String(item.extra.storedStatus ?? "pending");
    setStatus(stored === "pending" ? "in_review" : stored);
    setNotes(String(item.extra.hrNotes ?? ""));
    setTried(false);
  }, [item]);
  const save = () => {
    setTried(true);
    if (notesProblem) return;
    onSubmit(status, notes);
  };
  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" data-testid="handle-dialog">
        <DialogHeader>
          <DialogTitle>{item?.label ?? "Request"}</DialogTitle>
          <DialogDescription>
            {item?.employee.name}: {item?.summary}
          </DialogDescription>
        </DialogHeader>
        {item?.reason && <p className="rounded-lg border bg-gray-50 p-3 text-sm text-gray-700">{item.reason}</p>}
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-500" htmlFor="handle-status">
              Status
            </label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger id="handle-status" data-testid="handle-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* an account that may not approve general requests can still handle them, but not approve / reject */}
                {REQUEST_STATUSES.filter(
                  (s) => item?.approval?.hrPermitted !== false || (s.value !== "approved" && s.value !== "rejected"),
                ).map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-semibold text-gray-500" htmlFor="handle-notes">
              {rejecting ? (
                <>
                  Reason for rejecting <span className="font-normal text-red-600">(required)</span>
                </>
              ) : (
                "Notes for the employee"
              )}
            </label>
            <Textarea
              id="handle-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={4}
              placeholder={rejecting ? "Why is this request rejected?" : "What was done, or what you need from them"}
              aria-invalid={(tried && !!notesProblem) || undefined}
              data-testid="handle-notes"
            />
            {tried && notesProblem && (
              <p className="text-xs text-red-600" role="alert" data-testid="handle-notes-error">
                {notesProblem}
              </p>
            )}
          </div>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy} data-testid="handle-submit">
            Save status
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
