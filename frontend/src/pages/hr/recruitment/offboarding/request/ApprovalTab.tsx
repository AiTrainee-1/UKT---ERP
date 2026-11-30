import { useState, type ReactNode } from "react";
import { Check, Clock, Crown, Eye, FileText, Minus, RotateCcw, ThumbsDown, ThumbsUp, User, X } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchResignationEvidence, type ResignationDetail } from "@/lib/api-client/custom-hooks";
import type { ApprovalProgressStep, ApprovalRole } from "@/lib/approval-workflow";
import { FilePreviewDialog } from "../../onboarding/candidate/review";
import { formatDate, sourceText } from "../logic";
import { Detail } from "../parts";

/** The house words for the workflow's roles ("Department Head", never "HOD"). */
const ROLE: Record<ApprovalRole, string> = { hod: "Department Head", hr: "HR" };
const stepName = (step: ApprovalProgressStep) => step.roles.map((r) => ROLE[r] ?? r).join(" or ");

type Row = {
  key: string;
  who: string;
  state: "done" | "rejected" | "current" | "waiting" | "skipped";
  line: string;
  comment?: string | null;
  icon: ReactNode;
};

const STATE_STYLE: Record<Row["state"], string> = {
  done: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  rejected: "bg-red-50 text-red-700 ring-red-200",
  current: "bg-amber-50 text-amber-700 ring-amber-200",
  waiting: "bg-slate-50 text-slate-400 ring-slate-200",
  skipped: "bg-slate-50 text-slate-400 ring-slate-200",
};

/** The resignation's road to acceptance: submitted, each step of its approval workflow, the MD (when Settings ask for
 *  it), accepted. */
export function approvalRows(detail: ResignationDetail): Row[] {
  const r = detail.request;
  const rows: Row[] = [
    {
      key: "submitted",
      who: r.source === "hr_offline" ? "Registered by HR" : "Employee submitted",
      state: "done",
      line: `${formatDate(r.submittedOn)}${r.registeredBy ? ` · by ${r.registeredBy}` : ""}`,
      icon: <User size={13} aria-hidden />,
    },
  ];
  for (const step of detail.approval?.steps ?? []) {
    const state: Row["state"] =
      step.state === "approved"
        ? "done"
        : step.state === "rejected"
          ? "rejected"
          : step.state === "pending"
            ? "current"
            : step.state === "skipped"
              ? "skipped"
              : "waiting";
    rows.push({
      key: `step-${step.index}`,
      who: stepName(step),
      state,
      line:
        state === "done" || state === "rejected"
          ? `${state === "done" ? "Approved" : "Rejected"}${step.by ? ` by ${step.by}` : ""}${step.at ? ` · ${formatWhen(step.at)}` : ""}`
          : state === "current"
            ? "Waiting for the decision"
            : state === "skipped"
              ? "Skipped"
              : "Not yet",
      comment: step.comment,
      icon:
        state === "done" ? (
          <Check size={13} aria-hidden />
        ) : state === "rejected" ? (
          <X size={13} aria-hidden />
        ) : state === "skipped" ? (
          <Minus size={13} aria-hidden />
        ) : (
          <Clock size={13} aria-hidden />
        ),
    });
  }
  const md = r.md ?? { status: r.mdStatus, by: null, at: null, comment: null, required: false };
  if (md.status || r.stage === "md_review") {
    const state: Row["state"] =
      md.status === "approved"
        ? "done"
        : md.status === "rejected"
          ? "rejected"
          : r.stage === "md_review"
            ? "current"
            : "waiting";
    rows.push({
      key: "md",
      who: "Management",
      state,
      line:
        state === "current"
          ? "Waiting for management's decision"
          : state === "waiting"
            ? "Not yet"
            : `${state === "done" ? "Approved" : "Rejected"}${md.by ? ` by ${md.by}` : ""}${md.at ? ` · ${formatWhen(md.at)}` : ""}`,
      comment: md.comment,
      icon: <Crown size={13} aria-hidden />,
    });
  }
  if (r.acceptedAt)
    rows.push({
      key: "accepted",
      who: "Accepted",
      state: "done",
      line: `${formatWhen(r.acceptedAt)}${r.acceptedBy ? ` · by ${r.acceptedBy}` : ""}`,
      icon: <Check size={13} aria-hidden />,
    });
  return rows;
}

/**
 * The resignation itself (reason, remarks, how it came in, dates, the written proof of an offline one) and its approval
 * (each step with who decided and what they wrote), with Approve / Reject at HR's turn, the MD's decision when it waits
 * for the MD, and the employee's withdrawal request.
 */
export default function ApprovalTab({
  detail,
  onDecide,
  mayApprove = true,
  mayReject = true,
  onMdDecide,
  onWithdrawal,
}: {
  detail: ResignationDetail;
  onDecide?: (decision: "approve" | "reject") => void;
  mayApprove?: boolean;
  mayReject?: boolean;
  onMdDecide?: (decision: "approve" | "reject") => void;
  onWithdrawal?: () => void;
}) {
  const r = detail.request;
  const rows = approvalRows(detail);
  const [viewing, setViewing] = useState(false);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="approval-tab">
      <section
        className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
        data-testid="resignation-card"
      >
        <h3 className="mb-3 flex items-center gap-1.5 text-sm font-bold text-slate-900">
          <FileText size={15} className="text-[#006496]" aria-hidden /> The resignation
        </h3>
        <dl className="grid gap-3 sm:grid-cols-2">
          <Detail label="Reason" testId="detail-reason">
            {r.reason}
          </Detail>
          <Detail label="How it came in">{sourceText(r.source)}</Detail>
          <Detail label="Resignation date">{formatDate(r.submittedOn)}</Detail>
          <Detail label="Requested last working date">{formatDate(r.requestedLwd)}</Detail>
          <div className="sm:col-span-2">
            <Detail label="Remarks">{r.hrRemarks}</Detail>
          </div>
          {(r.surveyAnswers ?? []).length > 0 && (
            <div className="sm:col-span-2">
              <Detail label="The employee's answers (apps)">{r.surveyAnswers.join(" · ")}</Detail>
            </div>
          )}
          {r.evidence && (
            <div className="sm:col-span-2">
              <dt className="text-[11px] text-muted-foreground">Written resignation</dt>
              <dd className="mt-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setViewing(true)}
                  data-testid="evidence-view"
                >
                  <Eye size={13} /> {r.evidence.name}
                </Button>
              </dd>
            </div>
          )}
        </dl>
      </section>

      <section
        className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
        data-testid="approval-card"
      >
        <h3 className="mb-3 text-sm font-bold text-slate-900">Approval</h3>
        <ol className="space-y-3" data-testid="approval-steps">
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex items-start gap-2.5"
              data-testid={`approval-${row.key}`}
              data-state={row.state}
            >
              <span
                className={cn(
                  "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ring-1",
                  STATE_STYLE[row.state],
                )}
              >
                {row.icon}
              </span>
              <div className="min-w-0">
                <p
                  className={cn(
                    "text-sm",
                    row.state === "current" ? "font-bold text-slate-900" : "font-medium text-slate-800",
                  )}
                >
                  {row.who}
                </p>
                <p className="text-[11px] text-muted-foreground">{row.line}</p>
                {row.comment && <p className="mt-0.5 text-xs text-slate-600">“{row.comment}”</p>}
              </div>
            </li>
          ))}
        </ol>
        {(onDecide || onMdDecide) && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3" data-testid="approval-actions">
            <p className="w-full text-xs text-slate-500">
              {onMdDecide ? "It waits for management (recorded here by HR)." : "It is HR's turn."} The employee stays
              active through the notice period; nothing is deactivated by an approval.
            </p>
            {(onMdDecide || mayApprove) && (
              <Button
                size="sm"
                className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
                onClick={() => (onMdDecide ?? onDecide)!("approve")}
                data-testid="approve"
              >
                <ThumbsUp size={13} /> Approve{onMdDecide ? " (management)" : ""}
              </Button>
            )}
            {(onMdDecide || mayReject) && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 border-red-200 text-red-700 hover:bg-red-50"
                onClick={() => (onMdDecide ?? onDecide)!("reject")}
                data-testid="reject"
              >
                <ThumbsDown size={13} /> Reject
              </Button>
            )}
          </div>
        )}
        {r.withdrawal?.requestedAt && (
          <div className="mt-4 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900" data-testid="withdrawal-box">
            <p className="font-semibold">
              Withdrawal requested {formatWhen(r.withdrawal.requestedAt)}
              {r.withdrawal.requestedBy ? ` by ${r.withdrawal.requestedBy}` : ""}
            </p>
            {r.withdrawal.reason && <p className="text-xs">“{r.withdrawal.reason}”</p>}
            {onWithdrawal && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2 gap-1.5"
                onClick={onWithdrawal}
                data-testid="withdrawal-open"
              >
                <RotateCcw size={13} /> Decide the withdrawal
              </Button>
            )}
          </div>
        )}
      </section>

      {viewing && r.evidence && (
        <FilePreviewDialog
          title="Written resignation"
          filename={r.evidence.name}
          load={() => fetchResignationEvidence(r.id)}
          onClose={() => setViewing(false)}
        />
      )}
    </div>
  );
}
