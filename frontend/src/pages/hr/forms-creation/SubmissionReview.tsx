import { Fragment, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  Eye,
  EyeOff,
  FileText,
  History,
  Lock,
  MessageSquareWarning,
  UserRoundPen,
  X,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { RejectReasonDialog } from "@/components/RejectReasonDialog";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CircleLoader } from "@/components/ui/CircleLoader";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  formsErrorText,
  submissionFileUrl,
  useApplySubmission,
  useDecideSubmission,
  useRequestCorrection,
  useSubmission,
  type ApplyResult,
  type SubmissionDetail,
  type SubmissionValue,
} from "@/lib/api-client/custom-hooks/forms";
import { REJECT_REMARK_MIN, cleanRejectRemark } from "@/lib/reject-remark";
import { FROM, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { cn } from "@/lib/utils";
import { dateTimeText, groupBySection, isApplicable, isDecidable, reviewCounts, shown } from "./logic";
import { ChangePill, DecisionPill, SubmissionStatusPill } from "./parts";
import { EmployeeCell } from "./SubmissionsTab";
import { FORMS_BASE, reviewPath, tabPath } from "./routes";

const EDGE: Record<SubmissionValue["changeKind"], string> = {
  added: "border-l-green-500",
  modified: "border-l-amber-500",
  same: "border-l-slate-200",
  custom: "border-l-blue-400",
};

type Rejecting = { kind: "field"; value: SubmissionValue } | { kind: "all" } | null;

/**
 * One submission's review (owner brief 2026-12-01): who sent it, every field as on record vs as sent (added green,
 * changed amber, unchanged grey, sensitive values masked), Approve / Reject per field (a reason for every reject),
 * Approve all / Reject all, Request correction, then "Apply to profile" which shows the exact old -> new list first and
 * writes only the approved fields. The decisions' history opens at the side.
 */
export function SubmissionReview({ id, canDecide }: { id: number; canDecide: boolean }) {
  const { toast } = useToast();
  const query = useSubmission(id);
  const decide = useDecideSubmission(id);
  const [rejecting, setRejecting] = useState<Rejecting>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busyField, setBusyField] = useState<number | null>(null);

  const s = query.data;
  const back = tabPath("submissions", { form: s?.formId ?? undefined });

  const fail = (title: string) => (err: unknown) =>
    toast({ title, description: formsErrorText(err, "Please try again."), variant: "destructive" });

  const approve = (v: SubmissionValue) => {
    setBusyField(v.fieldId);
    decide.mutate(
      { fields: [{ fieldId: v.fieldId, decision: "approved" }] },
      { onError: fail("Not approved"), onSettled: () => setBusyField(null) },
    );
  };
  const approveAll = () =>
    decide.mutate(
      { all: "approve" },
      { onSuccess: () => toast({ title: "Every value approved" }), onError: fail("Not approved") },
    );
  const confirmReject = (reason: string) => {
    if (!rejecting) return;
    setRejectError(null);
    const input =
      rejecting.kind === "all"
        ? { all: "reject" as const, remark: reason }
        : { fields: [{ fieldId: rejecting.value.fieldId, decision: "rejected" as const, remark: reason }] };
    decide.mutate(input, {
      onSuccess: () => {
        setRejecting(null);
        toast({ title: rejecting.kind === "all" ? "Every value rejected" : "Value rejected" });
      },
      onError: (err) => setRejectError(formsErrorText(err, "Not rejected. Please try again.")),
    });
  };

  const openFile = async (v: SubmissionValue) => {
    try {
      const url = await submissionFileUrl(id, v);
      if (url) window.open(url, "_blank", "noopener");
      else toast({ title: "No file", description: "The server sent no link for it.", variant: "destructive" });
    } catch (err) {
      fail("The file could not be opened")(err);
    }
  };

  if (query.isLoading) {
    return (
      <HrLayout>
        <div className="py-24">
          <CircleLoader />
        </div>
      </HrLayout>
    );
  }
  if (query.isError || !s) {
    return (
      <HrLayout>
        <div className="space-y-4">
          <BackLink href={FORMS_BASE} />
          <EmptyNote
            icon={AlertTriangle}
            title="This submission could not be opened"
            hint={formsErrorText(query.error, "It may have been removed, or your role may not see it.")}
            testId="review-missing"
          />
        </div>
      </HrLayout>
    );
  }

  const counts = reviewCounts(s.values);
  const groups = groupBySection(s.values);
  // the server says whether this version takes decisions now (not an older version, not waiting for a correction)
  const open = s.canDecide ?? (!s.superseded && s.status !== "correction_requested");
  const mayDecide = canDecide && open;
  const mayApply = canDecide && (s.canApply ?? (open && counts.applicable > 0));
  const latest = s.versions.filter((x) => !x.superseded).sort((a, b) => b.version - a.version)[0];

  return (
    <HrLayout>
      <div className="min-w-0 space-y-5" data-testid="submission-review">
        <BackLink href={back} />

        <section className="clay-card rounded-2xl border border-slate-100 p-4 sm:p-5" data-testid="review-header">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <EmployeeCell employee={s.employee} />
              <p className="mt-2 text-xs text-muted-foreground">
                {[s.employee.designation, s.employee.branch].filter(Boolean).join(" · ") || null}
              </p>
            </div>
            <div className="flex flex-col items-start gap-1.5 sm:items-end">
              <div className="flex items-center gap-2">
                {s.version > 1 && (
                  <Badge variant="outline" className="font-mono text-[10px]" title="A corrected submission">
                    v{s.version}
                  </Badge>
                )}
                <SubmissionStatusPill status={s.status} testId="review-status" />
              </div>
              <p className="text-xs text-muted-foreground">
                {s.formTitle ? `${s.formTitle} · ` : ""}Sent {dateTimeText(s.submittedAt) || "—"}
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-600" data-testid="review-summary">
            {counts.decidable} new {counts.decidable === 1 ? "value" : "values"} · {counts.undecided} to decide ·{" "}
            {counts.approved} approved · {counts.rejected} rejected · {counts.applied} applied
          </p>
        </section>

        {s.superseded && (
          <p
            className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
            data-testid="review-superseded"
          >
            <AlertTriangle size={16} className="shrink-0" />
            The employee sent a newer version of this form; this one is kept as history.
            {latest && latest.id !== s.id && (
              <Link href={reviewPath(latest.id)} className="font-semibold underline" data-testid="review-latest">
                Open version {latest.version}
              </Link>
            )}
          </p>
        )}

        {s.status === "correction_requested" && s.correctionRemark && (
          <p
            className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900"
            data-testid="review-correction-note"
          >
            <MessageSquareWarning size={16} className="mt-0.5 shrink-0" />
            <span>
              <b>Correction asked:</b> {s.correctionRemark}
            </span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2" data-testid="review-actions">
          {canDecide ? (
            <>
              <Button
                variant="outline"
                className="h-9 gap-1.5 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                onClick={approveAll}
                disabled={!mayDecide || counts.undecided === 0 || decide.isPending}
                data-testid="review-approve-all"
              >
                <CheckCheck size={15} /> Approve all
              </Button>
              <Button
                variant="outline"
                className="h-9 gap-1.5 border-red-200 text-red-700 hover:bg-red-50"
                onClick={() => {
                  setRejectError(null);
                  setRejecting({ kind: "all" });
                }}
                disabled={!mayDecide || counts.undecided === 0 || decide.isPending}
                data-testid="review-reject-all"
              >
                <XCircle size={15} /> Reject all
              </Button>
              <Button
                variant="outline"
                className="h-9 gap-1.5"
                onClick={() => setCorrecting(true)}
                disabled={s.superseded || s.status === "applied" || s.status === "correction_requested"}
                data-testid="review-request-correction"
              >
                <UserRoundPen size={15} /> Request correction
              </Button>
              <Button
                className="h-9 gap-1.5"
                onClick={() => setApplying(true)}
                disabled={!mayApply}
                title={!mayApply ? "Approve a value first" : undefined}
                data-testid="review-apply"
              >
                <ArrowRight size={15} /> Apply to profile{counts.applicable ? ` (${counts.applicable})` : ""}
              </Button>
            </>
          ) : (
            <p
              className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"
              data-testid="review-view-only"
            >
              <Lock size={13} /> You can read this submission. Decisions and Apply need the Forms verification right.
            </p>
          )}
          <Button
            variant="ghost"
            className="ml-auto h-9 gap-1.5 text-slate-600"
            onClick={() => setHistoryOpen(true)}
            data-testid="review-history-open"
          >
            <History size={15} /> History{s.history.length ? ` (${s.history.length})` : ""}
          </Button>
        </div>

        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Field</TableHead>
                  <TableHead className="hidden md:table-cell">On record</TableHead>
                  <TableHead>Submitted</TableHead>
                  <TableHead className={FROM.lg}>Change</TableHead>
                  <TableHead className="hidden sm:table-cell">Decision</TableHead>
                  {canDecide && <TableHead className="pr-4 text-right">Actions</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.values.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={6} className="py-12 text-center text-sm text-muted-foreground">
                      The employee confirmed every detail as correct: nothing new was sent.
                    </TableCell>
                  </TableRow>
                ) : (
                  groups.map((g) => (
                    <Fragment key={g.section || "-"}>
                      {g.section && (
                        <TableRow className="border-b-0 hover:bg-transparent">
                          <TableCell colSpan={6} className="bg-slate-50/80 py-1.5 pl-4 pr-4">
                            <span className="text-[11.5px] font-semibold text-slate-600">{g.section}</span>
                          </TableCell>
                        </TableRow>
                      )}
                      {g.rows.map((v) => (
                        <ValueRow
                          key={v.fieldId}
                          value={v}
                          canDecide={canDecide}
                          open={mayDecide}
                          busy={busyField === v.fieldId && decide.isPending}
                          onApprove={() => approve(v)}
                          onReject={() => {
                            setRejectError(null);
                            setRejecting({ kind: "field", value: v });
                          }}
                          onFile={() => openFile(v)}
                        />
                      ))}
                    </Fragment>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>

      <RejectReasonDialog
        open={!!rejecting}
        title={rejecting?.kind === "all" ? "Reject every value?" : `Reject "${rejecting?.value.label ?? ""}"?`}
        description={
          rejecting?.kind === "all"
            ? "Every value still to decide is rejected; nothing of it reaches the profile."
            : "This value never reaches the profile."
        }
        busy={decide.isPending}
        error={rejectError}
        onCancel={() => setRejecting(null)}
        onConfirm={confirmReject}
        testIdPrefix="review-reject"
      />
      <CorrectionDialog open={correcting} onClose={() => setCorrecting(false)} submission={s} />
      <ApplyDialog open={applying} onClose={() => setApplying(false)} submission={s} />
      <HistorySheet open={historyOpen} onClose={() => setHistoryOpen(false)} submission={s} />
    </HrLayout>
  );
}

function BackLink({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-semibold text-slate-600 hover:text-slate-900"
      data-testid="review-back"
    >
      <ArrowLeft size={15} /> Submissions
    </Link>
  );
}

function ValueRow({
  value: v,
  canDecide,
  open,
  busy,
  onApprove,
  onReject,
  onFile,
}: {
  value: SubmissionValue;
  canDecide: boolean;
  /** Decisions are taken now (this version, not waiting for a correction). */
  open: boolean;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
  onFile: () => void;
}) {
  const decidable = isDecidable(v);
  const applied = !!v.appliedAt;
  // a sensitive value is masked; the verifier may show the full one to compare it with the proof
  const [full, setFull] = useState(false);
  const newText =
    v.type === "file" && (v.fileUrl || v.newValue || v.fileName) ? (
      <button
        type="button"
        onClick={onFile}
        className="inline-flex max-w-full items-center gap-1.5 rounded-md text-sm font-semibold text-blue-700 hover:underline"
        data-testid={`value-file-${v.fieldId}`}
      >
        <FileText size={14} className="shrink-0" />
        <span className="truncate">{v.fileName || v.newValue || "Open the file"}</span>
      </button>
    ) : (
      <span
        className={cn(
          "break-words text-sm",
          v.changeKind === "same" ? "text-muted-foreground" : "font-semibold text-slate-900",
        )}
      >
        {full && v.newFull ? v.newFull : shown(v.newValue)}
      </span>
    );
  return (
    <TableRow
      className={cn(v.changeKind === "same" && "bg-slate-50/40")}
      data-change={v.changeKind}
      data-testid={`value-row-${v.fieldId}`}
    >
      <TableCell className="max-w-[220px] pl-4 align-top">
        <p className="text-sm font-semibold text-slate-800">{v.label}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
          {v.sensitive && (
            <span className="inline-flex items-center gap-0.5" title="Shown masked">
              <Lock size={10} /> masked
            </span>
          )}
          {!v.mapping && <span>Custom: kept in the submission only</span>}
        </p>
      </TableCell>
      <TableCell className="hidden max-w-[240px] align-top md:table-cell">
        <span
          className="line-clamp-3 break-words text-sm text-muted-foreground"
          data-testid={`value-existing-${v.fieldId}`}
        >
          {shown(v.existing)}
        </span>
      </TableCell>
      <TableCell className={cn("max-w-[260px] border-l-2 align-top", EDGE[v.changeKind])}>
        <div data-testid={`value-new-${v.fieldId}`}>{newText}</div>
        {v.newFull && v.type !== "file" && (
          <button
            type="button"
            onClick={() => setFull(!full)}
            className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:underline"
            aria-pressed={full}
            data-testid={`value-reveal-${v.fieldId}`}
          >
            {full ? <EyeOff size={11} /> : <Eye size={11} />} {full ? "Hide the full value" : "Show the full value"}
          </button>
        )}
        {/* phones: what was on record and the change, whose columns are hidden there */}
        <p className="mt-0.5 text-[11px] text-muted-foreground md:hidden">Was: {shown(v.existing)}</p>
        <div className="mt-1 lg:hidden">
          <ChangePill kind={v.changeKind} />
        </div>
        <div className="mt-1 sm:hidden">{decidable && <DecisionPill decision={v.decision} />}</div>
      </TableCell>
      <TableCell className={cn(FROM.lg, "align-top")}>
        <ChangePill kind={v.changeKind} testId={`value-change-${v.fieldId}`} />
      </TableCell>
      <TableCell className="hidden max-w-[200px] align-top sm:table-cell">
        {decidable ? (
          <>
            <DecisionPill decision={v.decision} testId={`value-decision-${v.fieldId}`} />
            {v.remark && <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">{v.remark}</p>}
            {applied && (
              <p className="mt-1 text-[11px] font-semibold text-purple-700" data-testid={`value-applied-${v.fieldId}`}>
                Applied {dateTimeText(v.appliedAt)}
              </p>
            )}
          </>
        ) : (
          <span className="text-slate-400">—</span>
        )}
      </TableCell>
      {canDecide && (
        <TableCell className="pr-4 text-right align-top">
          {decidable && (
            <RowActions>
              <RowAction
                label={v.decision === "approved" ? "Approved" : "Approve"}
                icon={<Check size={15} />}
                color="emerald"
                aria={`Approve ${v.label}`}
                onClick={onApprove}
                pressed={v.decision === "approved"}
                disabled={!open || applied || v.decision === "approved"}
                busy={busy}
                testId={`value-approve-${v.fieldId}`}
              />
              <RowAction
                label={v.decision === "rejected" ? "Rejected" : "Reject"}
                icon={<X size={15} />}
                color="red"
                aria={`Reject ${v.label}`}
                onClick={onReject}
                pressed={v.decision === "rejected"}
                disabled={!open || applied || v.decision === "rejected"}
                testId={`value-reject-${v.fieldId}`}
              />
            </RowActions>
          )}
        </TableCell>
      )}
    </TableRow>
  );
}

/** Sends the form back to the employee: a reason (required) and, optionally, only some fields. */
function CorrectionDialog({
  open,
  onClose,
  submission,
}: {
  open: boolean;
  onClose: () => void;
  submission: SubmissionDetail;
}) {
  const { toast } = useToast();
  const mutation = useRequestCorrection(submission.id);
  const [remark, setRemark] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = submission.values.filter(isDecidable);
  useEffect(() => {
    if (!open) return;
    setRemark("");
    setTried(false);
    setError(null);
    setPicked(candidates.filter((v) => v.decision === "rejected").map((v) => v.fieldId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const short = cleanRejectRemark(remark).length < REJECT_REMARK_MIN;
  const send = () => {
    setTried(true);
    if (short) return;
    setError(null);
    mutation.mutate(
      { remark: cleanRejectRemark(remark), ...(picked.length ? { fieldIds: picked } : {}) },
      {
        onSuccess: () => {
          toast({ title: "Correction asked", description: "The employee can send the form again." });
          onClose();
        },
        onError: (err) => setError(formsErrorText(err, "Not sent. Please try again.")),
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !mutation.isPending && onClose()}>
      <DialogContent className="max-w-lg" data-testid="correction-dialog">
        <DialogHeader>
          <DialogTitle>Request a correction</DialogTitle>
          <DialogDescription>
            The employee opens the same link, reads your remark and sends the fields again. Nothing is applied.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="correction-remark" className="text-sm font-semibold text-gray-800">
              What should be corrected? <span className="font-normal text-red-600">(required)</span>
            </label>
            <Textarea
              id="correction-remark"
              value={remark}
              onChange={(e) => setRemark(e.target.value)}
              rows={3}
              placeholder="e.g. The IFSC does not match the bank branch; please check your passbook."
              aria-invalid={(tried && short) || undefined}
              data-testid="correction-remark"
            />
            {tried && short && (
              <p className="text-xs text-red-600" role="alert">
                Write the remark (at least {REJECT_REMARK_MIN} characters).
              </p>
            )}
          </div>
          {candidates.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-gray-800">Only these fields (optional)</p>
              <p className="text-xs text-muted-foreground">
                Leave all unticked to let the employee send every field again.
              </p>
              <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border p-2">
                {candidates.map((v) => (
                  <label
                    key={v.fieldId}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-indigo-600"
                      checked={picked.includes(v.fieldId)}
                      onChange={(e) =>
                        setPicked((prev) =>
                          e.target.checked ? [...prev, v.fieldId] : prev.filter((x) => x !== v.fieldId),
                        )
                      }
                      data-testid={`correction-field-${v.fieldId}`}
                    />
                    <span className="min-w-0 flex-1 truncate">{v.label}</span>
                    <DecisionPill decision={v.decision} />
                  </label>
                ))}
              </div>
            </div>
          )}
          {error && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button onClick={send} disabled={mutation.isPending} data-testid="correction-send">
            {mutation.isPending ? "Sending..." : "Send back to the employee"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Apply to profile": the server's dry run (old -> new of every approved field) first, then the real write. */
function ApplyDialog({
  open,
  onClose,
  submission,
}: {
  open: boolean;
  onClose: () => void;
  submission: SubmissionDetail;
}) {
  const { toast } = useToast();
  const dry = useApplySubmission(submission.id);
  const real = useApplySubmission(submission.id);
  const [preview, setPreview] = useState<ApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setError(null);
    dry.mutate(
      { dryRun: true },
      {
        onSuccess: (r) => setPreview(r),
        onError: (err) => setError(formsErrorText(err, "The changes could not be listed.")),
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // what the page itself expects, shown while the server answers (and if it sent no list)
  const expected = submission.values.filter(isApplicable);
  const items = preview?.items.length ? preview.items : [];
  const listed: { fieldId: number; label: string; old: string | null; new: string | null; custom: boolean }[] =
    items.length
      ? items
      : expected.map((v) => ({
          fieldId: v.fieldId,
          label: v.label,
          old: v.existing,
          new: v.newValue,
          custom: !v.mapping,
        }));
  const skipped = preview?.skipped ?? [];
  const apply = () => {
    setError(null);
    real.mutate(
      { dryRun: false },
      {
        onSuccess: (r) => {
          toast({
            title: `${r.applied} ${r.applied === 1 ? "change" : "changes"} applied to the profile`,
            description: r.message || "Each change is in the audit log with the old value.",
          });
          onClose();
        },
        onError: (err) => setError(formsErrorText(err, "Nothing was applied. Please try again.")),
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !real.isPending && onClose()}>
      <DialogContent className="max-w-xl" data-testid="apply-dialog">
        <DialogHeader>
          <DialogTitle>Apply to {submission.employee.name || "the"} profile?</DialogTitle>
          <DialogDescription>
            Only the approved values are written, each one audited with its old value. Rejected values never touch the
            profile; approved custom answers are kept in the submission only.
          </DialogDescription>
        </DialogHeader>
        {dry.isPending ? (
          <div className="py-8">
            <CircleLoader />
          </div>
        ) : (
          <div className="max-h-[50vh] overflow-y-auto rounded-xl border" data-testid="apply-list">
            {listed.map((it) => (
              <div
                key={it.fieldId}
                className="grid grid-cols-1 gap-1 border-b px-3 py-2.5 last:border-b-0 sm:grid-cols-[minmax(0,160px)_minmax(0,1fr)]"
                data-testid={`apply-item-${it.fieldId}`}
              >
                <p className="text-sm font-semibold text-slate-800">{it.label}</p>
                {it.custom ? (
                  <p className="min-w-0 text-sm">
                    <span className="break-words font-semibold text-slate-800">{shown(it.new)}</span>
                    <span className="ml-1.5 text-[11px] text-muted-foreground">kept in the submission</span>
                  </p>
                ) : (
                  <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
                    <span className="break-words text-muted-foreground line-through decoration-slate-300">
                      {shown(it.old)}
                    </span>
                    <ArrowRight size={13} className="shrink-0 text-slate-400" />
                    <span className="break-words font-semibold text-emerald-700">{shown(it.new)}</span>
                  </p>
                )}
              </div>
            ))}
            {listed.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                Nothing approved is waiting to be applied.
              </p>
            )}
          </div>
        )}
        {skipped.length > 0 && (
          <div
            className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            data-testid="apply-skipped"
          >
            <p className="font-semibold">Not written ({skipped.length})</p>
            <ul className="mt-1 space-y-0.5">
              {skipped.map((k) => (
                <li key={k.fieldId}>
                  <b>{k.label}</b>: {k.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && (
          <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700" role="alert" data-testid="apply-error">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose} disabled={real.isPending}>
            Cancel
          </Button>
          <Button
            onClick={apply}
            disabled={real.isPending || dry.isPending || (!!preview && preview.items.length === 0)}
            data-testid="apply-confirm"
          >
            {real.isPending
              ? "Applying..."
              : `Apply ${preview ? preview.items.length : expected.length} ${
                  (preview ? preview.items.length : expected.length) === 1 ? "change" : "changes"
                }`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const HISTORY_WORDS: Record<string, string> = {
  submitted: "Sent by the employee",
  resubmitted: "Sent again by the employee",
  decided: "Decisions saved",
  correction_requested: "Correction asked",
  applied: "Applied to the profile",
};

/** A history entry's action in words ("correction_requested" -> "Correction asked"). */
export const historyWords = (action: string) =>
  HISTORY_WORDS[action] ?? (action ? action.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : "Change");

function HistorySheet({
  open,
  onClose,
  submission,
}: {
  open: boolean;
  onClose: () => void;
  submission: SubmissionDetail;
}) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md" data-testid="history-sheet">
        <SheetHeader>
          <SheetTitle>History</SheetTitle>
          <SheetDescription>Every submission, decision, correction and apply, newest first.</SheetDescription>
        </SheetHeader>
        {submission.history.length === 0 ? (
          <p className="mt-6 text-sm text-muted-foreground">Nothing has happened yet.</p>
        ) : (
          <ol className="mt-5 space-y-4 border-l border-slate-200 pl-4">
            {[...submission.history].reverse().map((h, i) => (
              <li key={i} className="relative" data-testid={`history-${i}`}>
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-indigo-500" aria-hidden />
                <p className="text-sm font-semibold text-slate-800">{historyWords(h.action)}</p>
                {h.detail && <p className="mt-0.5 text-sm text-slate-600">{h.detail}</p>}
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {[h.by, dateTimeText(h.at)].filter(Boolean).join(" · ")}
                </p>
              </li>
            ))}
          </ol>
        )}
      </SheetContent>
    </Sheet>
  );
}
