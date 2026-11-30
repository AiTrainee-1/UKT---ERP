import { useState } from "react";
import { Ban, Eye, FileSignature, Globe, Loader2, Send } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import {
  fetchOffboardingLetterPdf,
  invalidateOffboarding,
  offboardingErrorText,
  useRevokeLetter,
  type IssuedLetter,
  type ResignationDetail,
} from "@/lib/api-client/custom-hooks";
import { FIRST, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { FilePreviewDialog } from "../../onboarding/candidate/review";
import { allowed } from "../logic";
import { FormRow, ServerProblem } from "../parts";

function RevokeDialog({ letter, onClose }: { letter: IssuedLetter; onClose: () => void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const revoke = useRevokeLetter();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = reason.trim().length < 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !revoke.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="revoke-dialog">
        <DialogHeader>
          <DialogTitle>Revoke {letter.title}?</DialogTitle>
          <DialogDescription>
            {letter.refNo} stops counting and leaves the exit portal. It stays in the record as revoked.
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="Reason"
          htmlFor="revoke-reason"
          required
          error={tried && missing ? "Write why it is revoked." : null}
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
              setTried(true);
              if (missing) return;
              revoke.mutate(
                { id: letter.id, reason: reason.trim() },
                {
                  onSuccess: () => {
                    void invalidateOffboarding(client);
                    toast({ title: "Document revoked", description: letter.refNo });
                    onClose();
                  },
                  onError: (err: unknown) =>
                    setProblem(offboardingErrorText(err, "The document could not be revoked.")),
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
 * The exit documents issued to the employee (acceptance letter, relieving letter, experience and service certificates,
 * F&F statement ...): each with its number, when and by whom, View PDF and Revoke; "Issue documents" makes more from the
 * templates. Next to it, the exit portal the employee downloads them from (also after leaving): whether the link works,
 * when it was last opened, and "Send a new exit portal link".
 */
export default function DocumentsTab({
  detail,
  canEdit,
  onIssue,
  onRenewPortal,
}: {
  detail: ResignationDetail;
  canEdit: boolean;
  onIssue: () => void;
  onRenewPortal: () => void;
}) {
  const [viewing, setViewing] = useState<IssuedLetter | null>(null);
  const [revoking, setRevoking] = useState<IssuedLetter | null>(null);
  const letters = detail.letters ?? [];
  const live = letters.filter((l) => !l.revokedAt);
  const portal = detail.portal;
  const mayIssue = canEdit && allowed(detail, "issueLetters");

  return (
    <div className="space-y-4" data-testid="documents-tab">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3">
          <div className="min-w-0">
            <p className="text-sm text-slate-700" data-testid="documents-summary">
              <b className="tabular-nums text-slate-900">
                {live.length}
                {detail.documents?.expected ? `/${detail.documents.expected}` : ""}
              </b>{" "}
              {live.length === 1 && !detail.documents?.expected ? "document" : "documents"} issued
            </p>
            {!allowed(detail, "issueLetters") && (
              <p className="text-xs text-slate-500">Exit documents are issued once the resignation is accepted.</p>
            )}
          </div>
          {canEdit && (
            <Button
              size="sm"
              className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
              disabled={!mayIssue}
              onClick={onIssue}
              data-testid="documents-issue-open"
            >
              <FileSignature size={13} /> Issue documents
            </Button>
          )}
        </div>
        <div className="clay-card rounded-2xl border border-slate-100 bg-white px-4 py-3" data-testid="portal-card">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Globe size={14} className="text-[#006496]" aria-hidden /> Exit portal
          </p>
          <p className="mt-0.5 text-xs text-slate-600" data-testid="portal-line">
            {!portal
              ? "No link sent yet (it goes when the resignation is accepted)."
              : `${portal.linkActive ? "Link works" : "Link expired"}${portal.linkExpiresAt ? ` until ${formatWhen(portal.linkExpiresAt)}` : ""} · ${
                  portal.lastOpenedAt ? `last opened ${formatWhen(portal.lastOpenedAt)}` : "not opened yet"
                }`}
          </p>
          {canEdit && allowed(detail, "sendPortalLink") && (
            <Button
              size="sm"
              variant="outline"
              className="mt-2 gap-1.5"
              onClick={onRenewPortal}
              data-testid="portal-renew"
            >
              <Send size={13} /> Send a new exit portal link
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Document</TableHead>
                <TableHead className="hidden md:table-cell">Issued</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {letters.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={4} className="p-4">
                    <EmptyNote icon={FileSignature} title="No exit document issued yet" />
                  </TableCell>
                </TableRow>
              ) : (
                letters.map((l) => (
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
                    <TableCell>
                      {l.revokedAt ? (
                        <Pill tone="neutral">Revoked</Pill>
                      ) : l.sentLogId ? (
                        <Pill tone="success">Issued and emailed</Pill>
                      ) : (
                        <Pill tone="info">Issued</Pill>
                      )}
                      {l.revokedReason && (
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-600">{l.revokedReason}</p>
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
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {viewing && (
        <FilePreviewDialog
          title={viewing.title}
          filename={`${viewing.refNo.replace(/\//g, "-")}.pdf`}
          load={() => fetchOffboardingLetterPdf(detail.request.id, viewing.id)}
          onClose={() => setViewing(null)}
        />
      )}
      {revoking && <RevokeDialog letter={revoking} onClose={() => setRevoking(null)} />}
    </div>
  );
}
