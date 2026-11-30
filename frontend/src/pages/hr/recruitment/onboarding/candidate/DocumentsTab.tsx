import { useState } from "react";
import { Eye, FilePlus2, FileText, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatBytes, formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { FIRST, FROM, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  fetchOnboardingDocumentFile,
  type OnboardingCandidateDetail,
  type OnboardingDocument,
} from "@/lib/api-client/custom-hooks";
import { REQUIREMENT_LABEL, allowed, countedDocuments, pendingCorrections } from "../logic";
import { DocumentStatusPill } from "../parts";
import { FilePreviewDialog, ReviewControls } from "./review";

type Viewing = { title: string; filename: string; docId: number };

/**
 * Every document asked of the candidate (the owner's "Candidate document verification"): what it is and whether it is
 * mandatory, the file (name, size, version, when; earlier versions kept), its status with HR's reason, and per document View,
 * Verify, Needs correction (with the reason) and Waive. "Ask for another document" adds one without reopening the rest.
 */
export default function DocumentsTab({
  detail,
  canEdit,
  onRequestCorrections,
  onRequestDocument,
}: {
  detail: OnboardingCandidateDetail;
  canEdit: boolean;
  onRequestCorrections: () => void;
  onRequestDocument: () => void;
}) {
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const id = detail.candidate.id;
  const canReview = canEdit && allowed(detail, "review");
  const docs = detail.documents;
  // a document the candidate does not need (not applicable) is left out, unless something was uploaded for it
  const shown = docs.filter((d) => d.applicable !== false || d.file);
  const counted = countedDocuments(docs);
  const verified = counted.filter((d) => d.status === "verified" || d.status === "waived").length;
  const pending = pendingCorrections(detail);
  const hasFile = (d: OnboardingDocument) => !!d.file;

  return (
    <div className="space-y-4" data-testid="documents-tab">
      <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <p className="text-sm text-slate-700" data-testid="documents-summary">
          <b className="tabular-nums text-slate-900">
            {verified} of {counted.length}
          </b>{" "}
          documents verified
        </p>
        <div className="flex flex-wrap gap-2">
          {canEdit && allowed(detail, "requestDocument") && (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={onRequestDocument}
              data-testid="documents-request"
            >
              <FilePlus2 size={13} /> Ask for another document
            </Button>
          )}
          {canEdit && allowed(detail, "requestCorrections") && (
            <Button
              size="sm"
              className="gap-1.5 bg-amber-600 text-white hover:bg-amber-700"
              disabled={pending.length === 0}
              onClick={onRequestCorrections}
              data-testid="documents-request-corrections"
            >
              <RotateCcw size={13} /> Request corrections{pending.length ? ` (${pending.length})` : ""}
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
                <TableHead className="hidden md:table-cell">File</TableHead>
                <TableHead className={FROM.xl}>Uploaded</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <EmptyNote icon={FileText} title="No document is asked of this candidate" />
                  </TableCell>
                </TableRow>
              ) : (
                shown.map((d) => (
                  <TableRow
                    key={d.id}
                    data-testid={`doc-${d.key}`}
                    className={d.requirement === "not_applicable" ? "opacity-60" : ""}
                  >
                    <TableCell className={`${FIRST} max-w-[16rem]`}>
                      <p className="truncate text-sm font-semibold text-slate-900" title={d.helpText}>
                        {d.label}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {REQUIREMENT_LABEL[d.requirement]}
                        {d.requestedExtra ? " · asked during verification" : ""}
                      </p>
                    </TableCell>
                    <TableCell className="hidden max-w-[16rem] md:table-cell">
                      {hasFile(d) ? (
                        <>
                          <p className="truncate text-sm text-slate-700" title={d.file?.name}>
                            {d.file?.name || "File"}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatBytes(d.file?.size)} · version {d.version}
                            {(d.versions ?? []).length > 0 && (
                              <>
                                {" · earlier: "}
                                {(d.versions ?? []).map((v, i) => (
                                  <button
                                    key={v.id}
                                    type="button"
                                    className="font-semibold text-[#006496] hover:underline"
                                    onClick={() =>
                                      setViewing({
                                        title: `${d.label}, version ${v.version}`,
                                        filename: v.name,
                                        docId: v.id,
                                      })
                                    }
                                    data-testid={`doc-${d.key}-v${v.version}`}
                                  >
                                    {i > 0 ? ", " : ""}v{v.version}
                                  </button>
                                ))}
                              </>
                            )}
                          </p>
                        </>
                      ) : (
                        <span className="text-sm text-muted-foreground">Not uploaded</span>
                      )}
                    </TableCell>
                    <TableCell className={`${FROM.xl} whitespace-nowrap text-sm text-slate-700`}>
                      {d.file?.uploadedAt ? formatWhen(d.file.uploadedAt) : "—"}
                    </TableCell>
                    <TableCell className="max-w-[16rem]">
                      <DocumentStatusPill status={d.status} testId={`doc-status-${d.key}`} />
                      {d.status === "correction" && d.remark && (
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-amber-800" title={d.remark}>
                          {d.remark}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>
                      <div className="flex items-center justify-end">
                        <RowActions>
                          <RowAction
                            label="View file"
                            icon={<Eye size={15} />}
                            color="blue"
                            disabled={!hasFile(d)}
                            onClick={() =>
                              setViewing({ title: d.label, filename: d.file?.name ?? d.label, docId: d.id })
                            }
                            testId={`doc-${d.key}-view`}
                            aria={`View ${d.label}`}
                          />
                        </RowActions>
                        <ReviewControls
                          candidateId={id}
                          target={{ kind: "document", id: d.id, label: d.label }}
                          status={d.status}
                          remark={d.remark}
                          allowWaive
                          verifyDisabled={!hasFile(d)}
                          disabled={!canReview}
                          testId={`doc-${d.key}`}
                        />
                      </div>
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
          filename={viewing.filename}
          load={() => fetchOnboardingDocumentFile(id, viewing.docId)}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}
