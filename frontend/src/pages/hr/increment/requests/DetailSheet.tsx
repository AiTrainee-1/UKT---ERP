import { CalendarClock, Clock3, Link2, Mail, Pencil, RotateCw, Send, ShieldCheck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDateTime } from "@/pages/hr/settlement/shared";
import { formatDate } from "../../career/dates";
import type { Revision } from "./api";
import { deliveryText, KIND_META, trailWord } from "./logic";
import { AmountChange, Fact, SplitCompare, StatusPill } from "./parts";

/**
 * One request in full: what changes, from when, why, who asked, who approves and what they decided, how the approval
 * link went out, and every step so far. The actions HR may take on it now sit at the bottom.
 */
export default function DetailSheet({
  revision: r,
  canEdit,
  onClose,
  onEdit,
  onSubmit,
  onResend,
  onCancel,
  busy,
}: {
  revision: Revision | null;
  /** The page may be changed by this login (Edit on the page's key). */
  canEdit: boolean;
  onClose: () => void;
  onEdit: (r: Revision) => void;
  onSubmit: (r: Revision) => void;
  onResend: (r: Revision) => void;
  onCancel: (r: Revision) => void;
  busy: boolean;
}) {
  const delivery = r ? deliveryText(r) : null;
  return (
    <Sheet open={r !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl" data-testid="revision-sheet">
        {r && (
          <div className="space-y-5">
            <SheetHeader className="space-y-1 text-left">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill status={r.status} label={r.statusLabel} testId="revision-sheet-status" />
                <span className="text-xs text-muted-foreground">
                  {r.typeLabel} · {KIND_META[r.kind].short}
                </span>
              </div>
              <SheetTitle className="text-lg">
                {r.employee.name}{" "}
                <span className="font-mono text-sm font-normal text-muted-foreground">{r.employee.code}</span>
              </SheetTitle>
              <SheetDescription>
                {[r.employee.designation, r.employee.department, r.employee.branchName].filter(Boolean).join(" · ") ||
                  "—"}
              </SheetDescription>
            </SheetHeader>

            <div className="flex items-center justify-between gap-3 rounded-xl border bg-slate-50/60 p-3">
              <div>
                <p className="text-[11px] text-muted-foreground">{KIND_META[r.kind].amountLabel}</p>
                <p className="text-xs text-muted-foreground">now → new</p>
              </div>
              <AmountChange
                from={r.previousAmount}
                to={r.newAmount}
                unit={r.amountUnit}
                changeAmount={r.changeAmount}
                changePercent={r.changePercent}
              />
            </div>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Fact label="Effective date" testId="revision-sheet-date">
                {formatDate(r.effectiveDate)}
                {r.effectiveFromLabel && (
                  <span className="block text-xs text-muted-foreground">{r.effectiveFromLabel}</span>
                )}
              </Fact>
              <Fact label="Raised by">
                {r.requestedBy ?? "—"}
                {r.createdAt && (
                  <span className="block text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</span>
                )}
              </Fact>
              <Fact label={`Approver${r.approver ? ` (${r.approver.roleLabel})` : ""}`}>
                {r.approver ? `${r.approver.name} (${r.approver.code})` : "Not chosen yet"}
              </Fact>
              <Fact label="Decision" testId="revision-sheet-decision">
                {r.decidedAt ? (
                  <>
                    {r.status === "rejected" ? "Rejected" : "Approved"} by {r.decidedBy ?? "the approver"}
                    <span className="block text-xs text-muted-foreground">{formatDateTime(r.decidedAt)}</span>
                  </>
                ) : r.cancelledAt ? (
                  <>
                    Cancelled by {r.cancelledBy ?? "HR"}
                    <span className="block text-xs text-muted-foreground">{formatDateTime(r.cancelledAt)}</span>
                  </>
                ) : (
                  "Not decided yet"
                )}
              </Fact>
              {r.promotion && (
                <Fact label="Promotion">
                  {[
                    r.promotion.newDesignation && r.promotion.newDesignation !== r.promotion.previousDesignation
                      ? `${r.promotion.previousDesignation ?? "none"} → ${r.promotion.newDesignation}`
                      : null,
                    r.promotion.newDepartment && r.promotion.newDepartment !== r.promotion.previousDepartment
                      ? `${r.promotion.previousDepartment ?? "none"} → ${r.promotion.newDepartment}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—"}
                </Fact>
              )}
              {r.appliedAt && <Fact label="Took effect on the profile">{formatDateTime(r.appliedAt)}</Fact>}
            </dl>

            <div className="space-y-1">
              <p className="text-[11px] text-muted-foreground">Reason</p>
              <p className="whitespace-pre-line text-sm text-slate-800" data-testid="revision-sheet-reason">
                {r.reason || "—"}
              </p>
            </div>
            {(r.decisionNote || r.cancelReason) && (
              <div className="space-y-1 rounded-xl border border-slate-200 p-3">
                <p className="text-[11px] text-muted-foreground">
                  {r.cancelReason
                    ? "Why it was cancelled"
                    : r.status === "rejected"
                      ? "Why it was rejected"
                      : "Approver's remark"}
                </p>
                <p className="text-sm text-slate-800">{r.cancelReason || r.decisionNote}</p>
              </div>
            )}

            {r.payrollNote && (
              <p
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
                data-testid="revision-sheet-payroll-note"
              >
                <CalendarClock size={14} className="mt-px shrink-0" aria-hidden /> {r.payrollNote}
              </p>
            )}

            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700">
                {r.kind === "production" ? "Per-Day Shift Salary and Others" : "Split"}
              </p>
              <SplitCompare
                before={r.previousSplit}
                after={r.newSplit}
                kind={r.kind}
                beforeAmount={r.previousAmount}
                afterAmount={r.newAmount}
                testId="revision-sheet-split"
              />
            </div>

            {r.link && (
              <div className="space-y-1.5 rounded-xl border p-3 text-sm" data-testid="revision-sheet-link">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                  <Link2 size={13} aria-hidden /> Approval link
                </p>
                {delivery && (
                  <p className="flex items-start gap-1.5 text-xs text-slate-700">
                    <Mail size={13} className="mt-px shrink-0" aria-hidden /> {delivery}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Sent {formatDateTime(r.link.sentAt)} ·{" "}
                  {r.link.usedAt
                    ? `used ${formatDateTime(r.link.usedAt)}`
                    : r.link.expired
                      ? `expired ${formatDateTime(r.link.expiresAt)}`
                      : r.link.active
                        ? `works until ${formatDateTime(r.link.expiresAt)}`
                        : "no longer works"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {r.link.openedAt
                    ? `Opened ${r.link.openCount} time${r.link.openCount === 1 ? "" : "s"}, first ${formatDateTime(r.link.openedAt)}`
                    : "Not opened yet"}
                </p>
              </div>
            )}

            {r.trail.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-700">What happened</p>
                <ol className="space-y-2 border-l pl-4" data-testid="revision-sheet-trail">
                  {r.trail.map((t, i) => (
                    <li key={`${t.at}-${i}`} className="relative text-sm">
                      <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-slate-300" aria-hidden />
                      <span className="font-medium text-slate-800">{trailWord(t.action)}</span>
                      {t.by && <span className="text-muted-foreground"> · {t.by}</span>}
                      <span className="block text-xs text-muted-foreground">
                        <Clock3 size={11} className="mr-1 inline" aria-hidden />
                        {formatDateTime(t.at)}
                      </span>
                      {t.note && <span className="block text-xs text-slate-600">{t.note}</span>}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {canEdit && (r.canEdit || r.canSubmit || r.canResend || r.canCancel) && (
              <div className="flex flex-wrap gap-2 border-t pt-4">
                {r.canEdit && (
                  <Button variant="outline" className="gap-1.5" onClick={() => onEdit(r)} disabled={busy}>
                    <Pencil size={14} aria-hidden /> Edit draft
                  </Button>
                )}
                {r.canSubmit && (
                  <Button
                    className="gap-1.5"
                    onClick={() => onSubmit(r)}
                    disabled={busy}
                    data-testid="revision-sheet-submit"
                  >
                    <Send size={14} aria-hidden /> Send for approval
                  </Button>
                )}
                {r.canResend && (
                  <Button variant="outline" className="gap-1.5" onClick={() => onResend(r)} disabled={busy}>
                    <RotateCw size={14} aria-hidden /> Send the link again
                  </Button>
                )}
                {r.canCancel && (
                  <Button
                    variant="outline"
                    className="gap-1.5 border-red-200 text-red-700 hover:bg-red-50"
                    onClick={() => onCancel(r)}
                    disabled={busy}
                    data-testid="revision-sheet-cancel"
                  >
                    <XCircle size={14} aria-hidden /> Cancel request
                  </Button>
                )}
              </div>
            )}
            {r.status === "pending" && (
              <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                <ShieldCheck size={13} className="mt-px shrink-0" aria-hidden />
                Only the approver can approve or reject, through the link sent to them. HR cannot decide it here.
              </p>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
