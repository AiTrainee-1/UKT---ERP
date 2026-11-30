import { useEffect, useState } from "react";
import { CheckCircle2, Download, Eye, EyeOff, Loader2, MinusCircle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  onboardingErrorText,
  useReviewOnboarding,
  useRevealOnboardingValue,
  type OnboardingReviewItem,
  type RevealField,
  type ReviewDecision,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { FormRow, ServerProblem } from "../parts";

/** What a verdict is about: a section (by key) or a document (by id). */
export type ReviewTarget =
  { kind: "section"; key: string; label: string } | { kind: "document"; id: number; label: string };

const itemOf = (target: ReviewTarget, decision: ReviewDecision, reason?: string): OnboardingReviewItem =>
  target.kind === "section"
    ? { kind: "section", key: target.key, decision, ...(reason ? { reason } : {}) }
    : { kind: "document", id: target.id, decision, ...(reason ? { reason } : {}) };

/** "Needs correction": the reason the candidate will read is required. */
function CorrectionReasonDialog({
  target,
  candidateId,
  initial,
  onClose,
}: {
  target: ReviewTarget;
  candidateId: number;
  initial: string;
  onClose: () => void;
}) {
  const review = useReviewOnboarding();
  const [reason, setReason] = useState(initial);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = reason.trim().length < 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !review.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="correction-dialog">
        <DialogHeader>
          <DialogTitle>Needs correction: {target.label}</DialogTitle>
          <DialogDescription>
            The candidate reads this reason on the portal and in the email. It goes out with Request corrections.
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="What is wrong"
          htmlFor="correction-reason"
          required
          error={show && missing ? "Write what the candidate has to correct." : null}
        >
          <Textarea
            id="correction-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="The passbook photo is blurred: upload a clear photo of the first page."
            className="rounded-xl text-sm"
            data-testid="correction-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="correction-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={review.isPending}>
            Cancel
          </Button>
          <Button
            className="gap-1.5 bg-amber-600 text-white hover:bg-amber-700"
            disabled={review.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              review.mutate(
                { id: candidateId, items: [itemOf(target, "correction", reason.trim())] },
                {
                  onSuccess: onClose,
                  onError: (err) => setProblem(onboardingErrorText(err, "The verdict could not be saved.")),
                },
              );
            }}
            data-testid="correction-save"
          >
            {review.isPending ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            Mark as needs correction
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * HR's verdict on one section or document, as icon buttons with the shared tooltip: Verify, Needs correction (asks for the
 * reason) and, for a document, Waive. Each verdict is saved at once; the correction items go to the candidate together
 * with "Request corrections".
 */
export function ReviewControls({
  candidateId,
  target,
  status,
  remark = "",
  disabled,
  allowWaive = false,
  verifyDisabled = false,
  testId,
}: {
  candidateId: number;
  target: ReviewTarget;
  /** The item's current status (verified / correction / waived ...). */
  status: string;
  remark?: string;
  disabled?: boolean;
  allowWaive?: boolean;
  /** Nothing to verify yet (a document not uploaded): Verify stays off, the other verdicts stay open. */
  verifyDisabled?: boolean;
  testId: string;
}) {
  const { toast } = useToast();
  const review = useReviewOnboarding();
  const [asking, setAsking] = useState(false);
  const busy = review.isPending ? review.variables?.items[0]?.decision : undefined;
  const decide = (decision: ReviewDecision) =>
    review.mutate(
      { id: candidateId, items: [itemOf(target, decision)] },
      {
        onSuccess: () => toast({ title: `${target.label}: ${decision === "verified" ? "verified" : "waived"}` }),
        onError: (err) =>
          toast({
            title: "Couldn't save the verdict",
            description: onboardingErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  return (
    <>
      <RowActions>
        <RowAction
          label={status === "verified" ? "Verified" : "Verify"}
          icon={<CheckCircle2 size={15} />}
          color="emerald"
          pressed={status === "verified"}
          busy={busy === "verified"}
          disabled={disabled || verifyDisabled || review.isPending}
          onClick={() => decide("verified")}
          testId={`${testId}-verify`}
          aria={`Verify ${target.label}`}
        />
        <RowAction
          label={status === "correction" ? "Needs correction (change the reason)" : "Needs correction"}
          icon={<RotateCcw size={15} />}
          color="amber"
          pressed={status === "correction"}
          disabled={disabled || review.isPending}
          onClick={() => setAsking(true)}
          testId={`${testId}-correction`}
          aria={`${target.label} needs correction`}
        />
        {allowWaive && (
          <RowAction
            label={status === "waived" ? "Waived" : "Waive"}
            icon={<MinusCircle size={15} />}
            color="violet"
            pressed={status === "waived"}
            busy={busy === "waived"}
            disabled={disabled || review.isPending}
            onClick={() => decide("waived")}
            testId={`${testId}-waive`}
            aria={`Waive ${target.label}`}
          />
        )}
      </RowActions>
      {asking && (
        <CorrectionReasonDialog
          target={target}
          candidateId={candidateId}
          initial={status === "correction" ? remark : ""}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

/**
 * A number HR sees hidden ("XXXX XXXX 1234") with Reveal: the server shows it in full only to a login with Edit and records
 * who looked. Hidden again with one click or when the page is left.
 */
export function MaskedValue({
  candidateId,
  field,
  masked,
  canReveal,
  testId,
}: {
  candidateId: number;
  field: RevealField;
  masked: string | null | undefined;
  canReveal: boolean;
  testId: string;
}) {
  const { toast } = useToast();
  const reveal = useRevealOnboardingValue();
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => setValue(null), [masked]);
  if (!masked) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-sm tracking-wide" data-testid={testId}>
        {value ?? masked}
      </span>
      {canReveal &&
        (value ? (
          <button
            type="button"
            className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-slate-500 hover:text-slate-800"
            onClick={() => setValue(null)}
            data-testid={`${testId}-hide`}
          >
            <EyeOff size={11} aria-hidden /> Hide
          </button>
        ) : (
          <button
            type="button"
            className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#006496] hover:underline disabled:opacity-50"
            disabled={reveal.isPending}
            onClick={() =>
              reveal.mutate(
                { id: candidateId, field },
                {
                  onSuccess: (r) => setValue(r.value),
                  onError: (err) =>
                    toast({
                      title: "Couldn't show the number",
                      description: onboardingErrorText(err, "Please try again."),
                      variant: "destructive",
                    }),
                },
              )
            }
            title="Shows the full number. Who looked is recorded."
            data-testid={`${testId}-reveal`}
          >
            {reveal.isPending ? <Loader2 size={11} className="animate-spin" /> : <Eye size={11} aria-hidden />} Reveal
          </button>
        ))}
    </span>
  );
}

/** An uploaded file shown in the page (an image, a PDF in a frame), or offered as a download for anything else. */
export function FilePreviewDialog({
  title,
  load,
  filename,
  onClose,
}: {
  title: string;
  load: () => Promise<Blob>;
  filename: string;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [type, setType] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    load()
      .then((blob) => {
        if (!alive) return;
        made = URL.createObjectURL(blob);
        setType(blob.type);
        setUrl(made);
      })
      .catch((err) => alive && setProblem(onboardingErrorText(err, "The file could not be opened.")));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const isImage = type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/i.test(filename);
  const isPdf = type === "application/pdf" || /\.pdf$/i.test(filename);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[94vh] w-[calc(100vw-1.5rem)] max-w-4xl p-4 sm:p-5" data-testid="file-preview">
        <DialogHeader>
          <DialogTitle className="pr-8">{title}</DialogTitle>
          <DialogDescription className="truncate">{filename}</DialogDescription>
        </DialogHeader>
        {problem ? (
          <ServerProblem text={problem} />
        ) : !url ? (
          <div className="flex h-64 items-center justify-center text-slate-400">
            <Loader2 size={22} className="animate-spin" aria-label="Loading" />
          </div>
        ) : isImage ? (
          <img src={url} alt={title} className="mx-auto max-h-[72vh] w-auto rounded-xl object-contain" />
        ) : isPdf ? (
          <iframe src={url} title={title} className="h-[72vh] w-full rounded-xl border border-slate-200" />
        ) : (
          <p className="text-sm text-slate-600">This kind of file cannot be shown here.</p>
        )}
        {url && (
          <div className="flex justify-end">
            <Button asChild variant="outline" size="sm" className="gap-1.5">
              <a href={url} download={filename || "document"}>
                <Download size={13} /> Download
              </a>
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
