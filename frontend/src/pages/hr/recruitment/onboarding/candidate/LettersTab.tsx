import { useState } from "react";
import { Ban, Eye, FileSignature, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useToast } from "@/hooks/use-toast";
import { FIRST, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  fetchIssuedLetterPdf,
  onboardingErrorText,
  useRevokeOnboardingLetter,
  type IssuedLetter,
  type OnboardingCandidateDetail,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { allowed, lettersNeedingAck } from "../logic";
import { FormRow, ServerProblem } from "../parts";
import { FilePreviewDialog } from "./review";

const ACK: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Waiting acceptance", tone: "caution" },
  accepted: { label: "Accepted", tone: "success" },
  declined: { label: "Declined", tone: "danger" },
  not_required: { label: "For information", tone: "neutral" },
};

function RevokeDialog({
  candidateId,
  letter,
  onClose,
}: {
  candidateId: number;
  letter: IssuedLetter;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const revoke = useRevokeOnboardingLetter();
  const [reason, setReason] = useState("");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = reason.trim().length < 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !revoke.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="revoke-dialog">
        <DialogHeader>
          <DialogTitle>Revoke {letter.title}?</DialogTitle>
          <DialogDescription>
            {letter.refNo} stops counting. It stays in the record as revoked; issue a new version if one is needed.
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="Reason"
          htmlFor="revoke-reason"
          required
          error={show && missing ? "Write why it is revoked." : null}
        >
          <Textarea
            id="revoke-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="revoke-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="revoke-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={revoke.isPending}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            className="gap-1.5"
            disabled={revoke.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              revoke.mutate(
                { id: candidateId, letterId: letter.id, reason: reason.trim() },
                {
                  onSuccess: () => {
                    toast({ title: "Letter revoked", description: letter.refNo });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The letter could not be revoked.")),
                },
              );
            }}
            data-testid="revoke-confirm"
          >
            {revoke.isPending ? <Loader2 size={14} className="animate-spin" /> : <Ban size={14} />}
            Revoke
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The company letters issued to the candidate: each with its number, version, when and by whom it was issued, and whether
 * the candidate accepted it (with the date and the typed name), View PDF and Revoke. "Issue letters" makes more from the
 * templates (salary letters only after the salary is confirmed).
 */
export default function LettersTab({
  detail,
  canEdit,
  onIssue,
}: {
  detail: OnboardingCandidateDetail;
  canEdit: boolean;
  onIssue: () => void;
}) {
  const [viewing, setViewing] = useState<IssuedLetter | null>(null);
  const [revoking, setRevoking] = useState<IssuedLetter | null>(null);
  const letters = detail.letters;
  const needing = lettersNeedingAck(letters);
  const accepted = needing.filter((l) => l.ackStatus === "accepted").length;
  const mayIssue = canEdit && allowed(detail, "issueLetters");
  const salaryConfirmed = !!detail.employment?.salaryConfirmedAt;

  return (
    <div className="space-y-4" data-testid="letters-tab">
      <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm text-slate-700" data-testid="letters-summary">
            <b className="tabular-nums text-slate-900">
              {accepted} of {needing.length}
            </b>{" "}
            letters accepted
          </p>
          {!salaryConfirmed && (
            <p className="text-xs text-amber-700">
              Salary letters wait until the salary is confirmed (Employment tab).
            </p>
          )}
          {!allowed(detail, "issueLetters") && (
            <p className="text-xs text-slate-500">Letters are issued once every section and document is verified.</p>
          )}
        </div>
        {canEdit && (
          <Button
            size="sm"
            className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
            disabled={!mayIssue}
            onClick={onIssue}
            data-testid="letters-issue-open"
          >
            <FileSignature size={13} /> Issue letters
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Letter</TableHead>
                <TableHead className="hidden md:table-cell">Issued</TableHead>
                <TableHead>Acceptance</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {letters.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={4} className="p-4">
                    <EmptyNote icon={FileSignature} title="No letter issued yet" />
                  </TableCell>
                </TableRow>
              ) : (
                letters.map((l) => {
                  const ack = ACK[l.ackStatus] ?? ACK.pending;
                  return (
                    <TableRow key={l.id} data-testid={`letter-${l.id}`} className={l.revokedAt ? "opacity-60" : ""}>
                      <TableCell className={`${FIRST} max-w-[18rem]`}>
                        <p className="truncate text-sm font-semibold text-slate-900">{l.title}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          <span className="font-mono">{l.refNo}</span> · version {l.version}
                        </p>
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap text-sm text-slate-700 md:table-cell">
                        {formatWhen(l.issuedAt)}
                        {l.issuedBy && <p className="text-[11px] text-muted-foreground">by {l.issuedBy}</p>}
                      </TableCell>
                      <TableCell className="max-w-[16rem]">
                        {l.revokedAt ? (
                          <Pill tone="neutral">Revoked</Pill>
                        ) : (
                          <Pill tone={ack.tone} testId={`letter-ack-${l.id}`}>
                            {ack.label}
                          </Pill>
                        )}
                        {l.acknowledgedAt && !l.revokedAt && (
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {formatWhen(l.acknowledgedAt)}
                            {l.ackName ? ` · signed "${l.ackName}"` : ""}
                          </p>
                        )}
                        {(l.ackRemark || l.revokedReason) && (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-600">
                            {l.revokedReason || l.ackRemark}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          <RowAction
                            label="View PDF"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => setViewing(l)}
                            testId={`letter-view-${l.id}`}
                            aria={`View ${l.title}`}
                          />
                          {canEdit && !l.revokedAt && (
                            <RowAction
                              label="Revoke"
                              icon={<Ban size={15} />}
                              color="red"
                              onClick={() => setRevoking(l)}
                              testId={`letter-revoke-${l.id}`}
                              aria={`Revoke ${l.title}`}
                            />
                          )}
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <p className="hidden text-xs text-muted-foreground lg:block">
        Sent is recorded when the mail server accepts an email; a letter counts as accepted only when the candidate
        accepts it on the portal.
      </p>

      {viewing && (
        <FilePreviewDialog
          title={viewing.title}
          filename={`${viewing.refNo.replace(/\//g, "-")}.pdf`}
          load={() => fetchIssuedLetterPdf(viewing.id)}
          onClose={() => setViewing(null)}
        />
      )}
      {revoking && (
        <RevokeDialog candidateId={detail.candidate.id} letter={revoking} onClose={() => setRevoking(null)} />
      )}
    </div>
  );
}
