import { useId, useState } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { describeMdError } from "@/lib/api-client/custom-hooks/md";
import { cleanRejectRemark, rejectRemarkProblem } from "@/lib/reject-remark";
import { cn } from "@/lib/utils";
import { trailText, useMdDecideResignation, type MdResignation, type MdResignationDecision } from "./resignations";

/** "1 Dec 2026" (a YYYY-MM-DD date read as that calendar day). */
export function dayText(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * One resignation waiting for management: who, why, the dates (resignation, notice, the last working date asked for and
 * the policy's), how the Department Head and HR decided, then Approve / Reject with a confirm step. Approving may set the
 * last working date; rejecting needs the reason (the HRMS-wide rule). The owner: management confirms the separation
 * arrangements, it does not hold a lawful resignation back.
 */
export default function ResignationCard({ item }: { item: MdResignation }) {
  const decide = useMdDecideResignation();
  const [asking, setAsking] = useState<MdResignationDecision | null>(null);
  const [comment, setComment] = useState("");
  const [lwd, setLwd] = useState(item.lastWorkingDate ?? "");
  const [tried, setTried] = useState(false);
  const commentId = useId();
  const lwdId = useId();
  const rejecting = asking === "reject";
  const problem = rejecting ? rejectRemarkProblem(comment) : null;
  const pending = item.mdStatus === "pending";

  const send = () => {
    if (!asking) return;
    setTried(true);
    if (problem) return;
    decide.mutate(
      {
        id: item.id,
        decision: asking,
        comment: rejecting ? cleanRejectRemark(comment) : comment.trim() || undefined,
        ...(asking === "approve" && lwd && lwd !== item.lastWorkingDate ? { lastWorkingDate: lwd } : {}),
      },
      {
        onSuccess: () => {
          toast({
            title: `${asking === "approve" ? "Approved" : "Rejected"}: ${item.employee.name}'s resignation`,
            description:
              asking === "approve"
                ? "HR is told; the notice period and the clearance start."
                : "HR and the employee are told.",
          });
          setAsking(null);
          setComment("");
        },
      },
    );
  };

  return (
    <article
      className="rounded-2xl border border-white/80 bg-white/55 p-4 shadow-sm backdrop-blur @container"
      data-testid={`md-resignation-${item.id}`}
      aria-label={`Resignation of ${item.employee.name}`}
    >
      <div className="flex flex-col gap-2 @xl:flex-row @xl:items-start @xl:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="md-chip md-chip-wine">Resignation</span>
            <p className="min-w-0 break-words text-sm font-extrabold text-md-ink">
              {item.employee.name}
              <span className="ml-1.5 text-xs font-semibold tabular-nums text-md-ink-soft">{item.employee.code}</span>
            </p>
            {item.employee.department && <span className="text-xs text-md-ink-soft">· {item.employee.department}</span>}
          </div>
          <p className="mt-1 text-xs text-md-ink-soft">
            {item.employee.designation ?? ""}
            {item.employee.designation ? " · " : ""}
            <span className="font-mono">{item.refNo}</span>
          </p>
          <dl
            className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs text-md-ink-soft @md:grid-cols-2"
            data-testid="md-resignation-facts"
          >
            <div className="flex gap-1.5">
              <dt>Resigned on</dt>
              <dd className="font-semibold tabular-nums text-md-ink">{dayText(item.submittedOn)}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Last working date</dt>
              <dd className="font-semibold tabular-nums text-md-ink" data-testid="md-resignation-lwd">
                {dayText(item.lastWorkingDate)}
              </dd>
            </div>
            {item.noticeDays != null && (
              <div className="flex gap-1.5">
                <dt>Notice</dt>
                <dd className="font-semibold text-md-ink">{item.noticeDays} days</dd>
              </div>
            )}
            {item.computedLwd && item.computedLwd !== item.lastWorkingDate && (
              <div className="flex gap-1.5">
                <dt>By the notice period</dt>
                <dd className="font-semibold tabular-nums text-md-ink">{dayText(item.computedLwd)}</dd>
              </div>
            )}
          </dl>
          {item.reason && (
            <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-md-ink-soft" title={item.reason}>
              <span className="font-semibold">Reason:</span> “{item.reason.trim()}”
            </p>
          )}
          {item.approvalTrail.length > 0 && (
            <ol
              className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-md-ink-soft"
              aria-label="Approval so far"
            >
              {item.approvalTrail.map((e, i) => (
                <li key={i} className="flex items-center gap-1.5">
                  {i > 0 && <ChevronRight size={12} aria-hidden="true" className="text-md-ink/30" />}
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold",
                      e.decision === "approved" && "bg-md-success-600/10 text-md-success-700",
                      e.decision === "rejected" && "bg-md-danger-600/10 text-md-danger-700",
                    )}
                  >
                    {trailText(e)}
                  </span>
                </li>
              ))}
              <li className="flex items-center gap-1.5">
                <ChevronRight size={12} aria-hidden="true" className="text-md-ink/30" />
                <span className="inline-flex items-center rounded-full bg-md-warning-500/15 px-2 py-0.5 font-semibold text-md-warning-800">
                  Management · now
                </span>
              </li>
            </ol>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 @xl:shrink-0 @xl:flex-col @xl:items-end">
          <span
            className={
              pending
                ? "md-chip md-chip-warning"
                : item.mdStatus === "approved"
                  ? "md-chip md-chip-success"
                  : "md-chip md-chip-danger"
            }
          >
            {pending ? "Waiting for you" : item.mdStatus === "approved" ? "Approved" : "Rejected"}
          </span>
        </div>
      </div>

      {pending && !asking && (
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="md-btn md-btn-danger md-btn-sm"
            onClick={() => {
              setTried(false);
              setAsking("reject");
            }}
            data-testid="md-resignation-reject"
          >
            <X size={14} aria-hidden="true" /> Reject
          </button>
          <button
            type="button"
            className="md-btn md-btn-primary md-btn-sm"
            onClick={() => {
              setTried(false);
              setAsking("approve");
            }}
            data-testid="md-resignation-approve"
          >
            <Check size={14} aria-hidden="true" /> Approve
          </button>
        </div>
      )}

      {asking && (
        <div
          className={cn(
            "mt-3 rounded-xl border p-3",
            asking === "approve"
              ? "border-md-wine/20 bg-md-wine/[0.04]"
              : "border-md-danger-600/25 bg-md-danger-600/[0.05]",
          )}
          data-testid="md-resignation-confirm"
        >
          <p className="text-[13px] font-bold text-md-ink">
            {asking === "approve" ? "Approve" : "Reject"} {item.employee.name}&apos;s resignation?
          </p>
          <p className="mt-0.5 text-xs text-md-ink-soft">
            {asking === "approve"
              ? "The resignation is accepted: the acceptance letter, the notice period and the department clearance start. The employee stays active until HR confirms the separation."
              : "The resignation is closed as rejected; HR and the employee are told the reason."}
          </p>
          {asking === "approve" && (
            <>
              <label htmlFor={lwdId} className="mt-3 block text-xs font-bold text-md-ink">
                Last working date <span className="font-medium text-md-ink-soft">(change it only if agreed)</span>
              </label>
              <input
                id={lwdId}
                type="date"
                value={lwd}
                onChange={(e) => setLwd(e.target.value)}
                className="md-field mt-1 h-9 w-full max-w-[14rem] rounded-lg px-3 text-sm"
                data-testid="md-resignation-lwd-input"
              />
            </>
          )}
          <label htmlFor={commentId} className="mt-3 block text-xs font-bold text-md-ink">
            {rejecting ? (
              <>
                Reason for rejecting <span className="font-medium text-md-danger-700">(required)</span>
              </>
            ) : (
              <>
                Comment <span className="font-medium text-md-ink-soft">(optional)</span>
              </>
            )}
          </label>
          <textarea
            id={commentId}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={1000}
            rows={2}
            aria-invalid={(tried && !!problem) || undefined}
            className={cn(
              "mt-1 w-full resize-y rounded-lg border border-md-ink/15 bg-white/80 px-3 py-2 text-sm text-md-ink outline-none focus-visible:border-md-wine focus-visible:ring-2 focus-visible:ring-md-wine/20",
              tried && problem && "border-md-danger-600",
            )}
            data-testid="md-resignation-comment"
          />
          {tried && problem && (
            <p
              role="alert"
              className="mt-1 text-xs font-semibold text-md-danger-700"
              data-testid="md-resignation-problem"
            >
              {problem}
            </p>
          )}
          {decide.isError && (
            <p
              role="alert"
              className="mt-2 text-xs font-semibold text-md-danger-700"
              data-testid="md-resignation-error"
            >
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
              className={asking === "approve" ? "md-btn md-btn-primary md-btn-sm" : "md-btn md-btn-danger md-btn-sm"}
              onClick={send}
              disabled={decide.isPending}
              data-testid="md-resignation-send"
            >
              {asking === "approve" ? "Approve" : "Reject"}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
