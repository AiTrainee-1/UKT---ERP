import { useId, useState } from "react";
import { AlertTriangle, Check, ChevronRight, FileText, Lock, X } from "lucide-react";
import { CompDetailSummary } from "@/components/compensation-detail";
import { toast } from "@/hooks/use-toast";
import { describeMdError } from "@/lib/api-client/custom-hooks/md";
import { cleanRejectRemark, rejectRemarkProblem } from "@/lib/reject-remark";
import { cn } from "@/lib/utils";
import { useDecide } from "./api";
import {
  agoText,
  approvalWarning,
  decisionOf,
  kindName,
  requestDayText,
  requestedLabel,
  requestedText,
  stateTone,
  stepName,
  submittedText,
} from "./logic";
import type { ApprovalItem, Decision, Hod } from "./types";

const GROUP_CHIP: Record<ApprovalItem["group"], string> = {
  leave: "md-chip md-chip-wine",
  permission: "md-chip md-chip-sand",
  other: "md-chip",
};

const STATE_CHIP: Record<ReturnType<typeof stateTone>, string> = {
  warning: "md-chip md-chip-warning",
  success: "md-chip md-chip-success",
  danger: "md-chip md-chip-danger",
  neutral: "md-chip",
};

/** The pipeline in one line: each step, who decided it, and the step it is waiting at. */
function Steps({ steps }: { steps: ApprovalItem["steps"] }) {
  if (steps.length === 0) return null;
  return (
    <ol
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-md-ink-soft"
      aria-label="Approval steps"
    >
      {steps.map((s, i) => {
        const done = s.state === "approved";
        const rejected = s.state === "rejected";
        const now = s.state === "pending";
        return (
          <li key={i} className="flex items-center gap-1.5">
            {i > 0 && <ChevronRight size={12} aria-hidden="true" className="text-md-ink/30" />}
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
                done && "bg-md-success-600/10 text-md-success-700",
                rejected && "bg-md-danger-600/10 text-md-danger-700",
                now && "bg-md-warning-500/15 text-md-warning-800",
                !done && !rejected && !now && "bg-md-ink/5",
              )}
            >
              {done && <Check size={11} aria-hidden="true" />}
              {rejected && <X size={11} aria-hidden="true" />}
              {stepName(s)}
              {s.state === "skipped" && " (skipped)"}
              {now && " · now"}
            </span>
            {s.by && <span className="text-md-ink-soft">by {s.by}</span>}
          </li>
        );
      })}
    </ol>
  );
}

/** The decision line of a decided request: who approved or rejected it and what they wrote (a rejection's reason). */
export function DecisionLine({ item }: { item: ApprovalItem }) {
  const decision = decisionOf(item);
  if (!decision) return null;
  const rejected = decision.state === "rejected";
  return (
    <p
      className={cn(
        "mt-1.5 rounded-lg px-2.5 py-1.5 text-xs leading-relaxed",
        rejected ? "bg-md-danger-600/[0.06] text-md-danger-800" : "bg-md-success-600/[0.06] text-md-success-800",
      )}
      data-testid="md-approval-decision"
    >
      <b className="font-bold">
        {rejected ? "Rejected" : "Approved"}
        {decision.by ? ` by ${decision.by}` : ""}
      </b>
      {decision.comment ? (
        <>
          {rejected ? " · reason: " : " · "}“{decision.comment}”
        </>
      ) : rejected ? (
        " · no reason was recorded (decided before reasons were required)"
      ) : null}
    </p>
  );
}

/** One request submitted to the Department Head: who, what, when, why, where it stands, and (when it is the head's turn)
 *  Approve / Reject with a confirm step. The comment is optional on an approval; a rejection needs the reason (owner brief
 *  2026-11-21, lib/reject-remark): nothing is sent until it is written. `onDetails` opens the request's full details. */
export default function RequestCard({
  item,
  hod,
  onDetails,
}: {
  item: ApprovalItem;
  hod: Hod;
  onDetails?: (item: ApprovalItem) => void;
}) {
  const [asking, setAsking] = useState<Decision | null>(null);
  const [comment, setComment] = useState("");
  const [tried, setTried] = useState(false);
  const decide = useDecide();
  const commentId = useId();
  const who = item.employee.name || item.employee.code || "the employee";
  const warning = asking === "approved" ? approvalWarning(item) : null;
  const requested = requestedText(item);
  const requestDay = requestDayText(item.submittedAt);
  const ago = agoText(item.submittedAt);
  const submitted = submittedText(item.submittedAt);
  const rejecting = asking === "rejected";
  const problem = rejecting ? rejectRemarkProblem(comment) : null;
  const showProblem = tried && !!problem;

  const ask = (decision: Decision) => {
    setTried(false);
    setAsking(decision);
  };

  const send = () => {
    if (!asking) return;
    const decision = asking;
    setTried(true);
    if (problem) return; // a rejection without its reason: nothing is sent
    const note = decision === "rejected" ? cleanRejectRemark(comment) : comment.trim();
    decide.mutate(
      { managerId: hod.id, kind: item.kind, id: item.id, decision, comment: note || undefined },
      {
        onSuccess: (res) => {
          setAsking(null);
          setComment("");
          const next =
            res.item?.state === "pending"
              ? ` It now waits for ${res.item.statusLabel.replace(/^Waiting for /, "")}.`
              : "";
          toast({
            title: `${decision === "approved" ? "Approved" : "Rejected"}: ${who}'s ${kindName(item).toLowerCase()}`,
            description: `Recorded as ${res.actor}.${next}`,
          });
        },
      },
    );
  };

  return (
    <article
      className="rounded-2xl border border-white/80 bg-white/55 p-4 shadow-sm backdrop-blur @container"
      data-testid={`md-approval-${item.key}`}
      aria-label={`${kindName(item)} request from ${who}`}
    >
      <div className="flex flex-col gap-2 @xl:flex-row @xl:items-start @xl:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={GROUP_CHIP[item.group]}>{kindName(item)}</span>
            <p className="min-w-0 break-words text-sm font-extrabold text-md-ink">
              {who}
              {item.employee.code && (
                <span className="ml-1.5 text-xs font-semibold tabular-nums text-md-ink-soft">{item.employee.code}</span>
              )}
            </p>
            {item.employee.department && <span className="text-xs text-md-ink-soft">· {item.employee.department}</span>}
          </div>
          <p className="mt-1.5 text-[13px] font-semibold text-md-ink">
            {item.title}
            {item.detail && <span className="font-medium text-md-ink-soft"> · {item.detail}</span>}
          </p>
          {/* a compensation request: the day it was earned and what it is worth (Details shows all of it) */}
          <CompDetailSummary row={item} className="mt-1 text-md-ink-soft" testId="md-approval-comp-summary" />
          <dl
            className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs text-md-ink-soft @md:grid-cols-2"
            data-testid="md-approval-facts"
          >
            {requestDay && (
              <div className="flex gap-1.5">
                <dt>Request date</dt>
                <dd className="font-semibold tabular-nums text-md-ink">{requestDay}</dd>
              </div>
            )}
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0">{requestedLabel(item)}</dt>
              <dd className="min-w-0 font-semibold tabular-nums text-md-ink" data-testid="md-approval-requested">
                {requested ?? "Not tied to a date"}
              </dd>
            </div>
          </dl>
          {item.reason && (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-md-ink-soft" title={item.reason}>
              <span className="font-semibold">{item.reasonLabel || "Reason"}:</span> “{item.reason.trim()}”
            </p>
          )}
          <DecisionLine item={item} />
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 @xl:shrink-0 @xl:flex-col @xl:items-end @xl:text-right">
          <span className={STATE_CHIP[stateTone(item.state)]} data-testid="md-approval-state">
            {item.statusLabel}
          </span>
          {submitted && (
            <span className="text-[11px] text-md-ink-soft" data-testid="md-approval-submitted">
              Submitted {submitted}
              {ago && ` · ${ago}`}
            </span>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Steps steps={item.steps} />
        <div className="ml-auto flex items-center gap-2">
          {onDetails && (
            <button
              type="button"
              className="md-btn md-btn-ghost md-btn-sm"
              onClick={() => onDetails(item)}
              data-testid="md-approval-details"
            >
              <FileText size={14} aria-hidden="true" /> Details
            </button>
          )}
          {!asking && (item.canApprove || item.canReject) && (
            <>
              {item.canReject && (
                <button
                  type="button"
                  className="md-btn md-btn-danger md-btn-sm"
                  onClick={() => ask("rejected")}
                  data-testid="md-approval-reject"
                >
                  <X size={14} aria-hidden="true" /> Reject
                </button>
              )}
              {item.canApprove && (
                <button
                  type="button"
                  className="md-btn md-btn-primary md-btn-sm"
                  onClick={() => ask("approved")}
                  data-testid="md-approval-approve"
                >
                  <Check size={14} aria-hidden="true" /> Approve
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {item.blockedReason && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-md-ink-soft" data-testid="md-approval-blocked">
          <Lock size={13} aria-hidden="true" className="mt-px shrink-0" />
          {item.blockedReason}
        </p>
      )}

      {asking && (
        <div
          className={cn(
            "mt-3 rounded-xl border p-3",
            asking === "approved"
              ? "border-md-wine/20 bg-md-wine/[0.04]"
              : "border-md-danger-600/25 bg-md-danger-600/[0.05]",
          )}
          data-testid="md-approval-confirm"
        >
          <p className="text-[13px] font-bold text-md-ink">
            {asking === "approved" ? "Approve" : "Reject"} {who}'s {kindName(item).toLowerCase()} for {hod.name}?
          </p>
          <p className="mt-0.5 text-xs text-md-ink-soft">
            It is decided at {hod.name}'s step and recorded in your name. The employee is told as usual.
          </p>
          {warning && (
            <p className="mt-2 flex items-start gap-1.5 text-xs font-semibold text-md-danger-700">
              <AlertTriangle size={13} aria-hidden="true" className="mt-px shrink-0" />
              {warning}
            </p>
          )}
          <label htmlFor={commentId} className="mt-3 block text-xs font-bold text-md-ink">
            {rejecting ? (
              <>
                Reason for rejecting{" "}
                <span className="font-medium text-md-danger-700">(required, the employee sees it)</span>
              </>
            ) : (
              <>
                Comment <span className="font-medium text-md-ink-soft">(optional, the employee sees it)</span>
              </>
            )}
          </label>
          <textarea
            id={commentId}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={500}
            rows={2}
            aria-invalid={showProblem || undefined}
            className={cn(
              "mt-1 w-full resize-y rounded-lg border border-md-ink/15 bg-white/80 px-3 py-2 text-sm text-md-ink outline-none focus-visible:border-md-wine focus-visible:ring-2 focus-visible:ring-md-wine/20",
              showProblem && "border-md-danger-600",
            )}
            data-testid="md-approval-comment"
          />
          {showProblem && (
            <p role="alert" className="mt-1 text-xs font-semibold text-md-danger-700" data-testid="md-approval-problem">
              {problem}
            </p>
          )}
          {decide.isError && (
            <p role="alert" className="mt-2 text-xs font-semibold text-md-danger-700" data-testid="md-approval-error">
              {describeMdError(decide.error)}
            </p>
          )}
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="md-btn md-btn-ghost md-btn-sm"
              onClick={() => {
                setAsking(null);
                setTried(false);
                decide.reset();
              }}
              disabled={decide.isPending}
            >
              Cancel
            </button>
            <button
              type="button"
              className={cn("md-btn md-btn-sm", asking === "approved" ? "md-btn-primary" : "md-btn-danger")}
              onClick={send}
              disabled={decide.isPending}
              data-testid="md-approval-send"
            >
              {decide.isPending
                ? "Saving…"
                : asking === "approved"
                  ? `Approve for ${hod.name}`
                  : `Reject for ${hod.name}`}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
