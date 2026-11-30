import { useId, useState } from "react";
import { Check, ChevronRight, X } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { describeMdError } from "@/lib/api-client/custom-hooks/md";
import {
  requisitionTrailText,
  useMdDecideRequisition,
  type MdRequisition,
  type MdRequisitionDecision,
} from "@/lib/api-client/custom-hooks/recruitment-careers";
import { cleanRejectRemark, rejectRemarkProblem } from "@/lib/reject-remark";
import { cn } from "@/lib/utils";
import { dayText } from "./ResignationCard";

const REASONS: Record<string, string> = {
  new_position: "New position",
  replacement: "Replacement",
  expansion: "Expansion",
  temporary: "Temporary",
};
const PRIORITIES: Record<string, { label: string; chip: string }> = {
  urgent: { label: "Urgent", chip: "md-chip md-chip-danger" },
  high: { label: "High priority", chip: "md-chip md-chip-warning" },
  normal: { label: "Normal priority", chip: "md-chip md-chip-ink" },
  low: { label: "Low priority", chip: "md-chip md-chip-sand" },
};
const TYPES: Record<string, string> = { staff: "Staff", production: "Production" };
const RAISED_BY: Record<string, string> = { hr: "HR", hod: "Department Head", md: "Management" };

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** "₹25,000 – ₹35,000" (only when the server sent the salary: a login that may see salaries). */
export function salaryRange(min: number | null | undefined, max: number | null | undefined): string | null {
  if (min == null && max == null) return null;
  if (min != null && max != null) return min === max ? rupees(min) : `${rupees(min)} – ${rupees(max)}`;
  return min != null ? `From ${rupees(min)}` : `Up to ${rupees(max as number)}`;
}

/** "1–3 years", "2+ years", "Fresher"; null when not given. */
export function experienceRange(min: number | null | undefined, max: number | null | undefined): string | null {
  if (min == null && max == null) return null;
  const lo = min ?? 0;
  if (max == null) return lo <= 0 ? "Fresher" : `${lo}+ years`;
  return lo === max ? `${max} years` : `${lo}–${max} years`;
}

/** "2 × Sewing Operator" (the count, then what is asked for). */
export const requisitionTitle = (r: Pick<MdRequisition, "count" | "title" | "designation">): string =>
  `${r.count} × ${r.designation?.trim() || r.title?.trim() || "Any designation"}`;

/**
 * One hiring requirement waiting for the MD: what is asked for (count, designation, department, unit, type), why and by
 * when, the experience and salary range (salary only for a login that may see it), who raised it and how HR decided,
 * then Approve / Reject with a confirm step. Rejecting needs the reason (the HRMS-wide rule); approving lets HR open it
 * as a job opening.
 */
export default function RequisitionCard({ item }: { item: MdRequisition }) {
  const decide = useMdDecideRequisition();
  const [asking, setAsking] = useState<MdRequisitionDecision | null>(null);
  const [comment, setComment] = useState("");
  const [tried, setTried] = useState(false);
  const commentId = useId();
  const rejecting = asking === "reject";
  const problem = rejecting ? rejectRemarkProblem(comment) : null;
  const pending = item.mdStatus === "pending";
  const title = requisitionTitle(item);
  const priority = PRIORITIES[item.priority] ?? PRIORITIES.normal;
  const salary = salaryRange(item.salaryMin, item.salaryMax);
  const experience = experienceRange(item.experienceMin, item.experienceMax);
  const reason = item.reasonLabel?.trim() || REASONS[item.reason] || item.reason;

  const send = () => {
    if (!asking) return;
    setTried(true);
    if (problem) return;
    decide.mutate(
      {
        id: item.id,
        decision: asking,
        comment: rejecting ? cleanRejectRemark(comment) : comment.trim() || undefined,
      },
      {
        onSuccess: () => {
          toast({
            title: `${asking === "approve" ? "Approved" : "Rejected"}: ${item.ref}`,
            description:
              asking === "approve"
                ? "HR is told and can open it as a job opening."
                : "HR and whoever raised it are told the reason.",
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
      data-testid={`md-requisition-${item.id}`}
      aria-label={`Hiring requirement ${item.ref}`}
    >
      <div className="flex flex-col gap-2 @xl:flex-row @xl:items-start @xl:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="md-chip md-chip-wine">Hiring requirement</span>
            <span className={priority.chip} data-testid="md-requisition-priority">
              {priority.label}
            </span>
          </div>
          <p className="mt-1.5 min-w-0 break-words text-sm font-extrabold text-md-ink">
            {title}
            {item.department && <span className="font-semibold text-md-ink-soft"> · {item.department}</span>}
          </p>
          <p className="mt-0.5 text-xs text-md-ink-soft">
            {[item.branch, TYPES[item.employmentType] ?? item.employmentType].filter(Boolean).join(" · ")}
            {" · "}
            <span className="font-mono">{item.ref}</span>
          </p>
          <dl
            className="mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs text-md-ink-soft @md:grid-cols-2"
            data-testid="md-requisition-facts"
          >
            <div className="flex gap-1.5">
              <dt>Reason</dt>
              <dd className="font-semibold text-md-ink">
                {reason}
                {item.replacementFor?.name && ` for ${item.replacementFor.name}`}
              </dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Needed by</dt>
              <dd className="font-semibold tabular-nums text-md-ink">{dayText(item.requiredBy)}</dd>
            </div>
            {experience && (
              <div className="flex gap-1.5">
                <dt>Experience</dt>
                <dd className="font-semibold text-md-ink">{experience}</dd>
              </div>
            )}
            {salary && (
              <div className="flex gap-1.5">
                <dt>Salary</dt>
                <dd className="font-semibold tabular-nums text-md-ink" data-testid="md-requisition-salary">
                  {salary}
                </dd>
              </div>
            )}
            {item.headcount && (
              <div className="flex gap-1.5 @md:col-span-2" data-testid="md-requisition-headcount">
                <dt>Department today</dt>
                <dd className="font-semibold tabular-nums text-md-ink">
                  {item.headcount.active} of {item.headcount.sanctioned} sanctioned
                  {item.headcount.gap > 0 ? `, ${item.headcount.gap} short` : ""}
                </dd>
              </div>
            )}
            {item.raisedBy && (
              <div className="flex gap-1.5 @md:col-span-2">
                <dt>Raised by</dt>
                <dd className="font-semibold text-md-ink">
                  {item.raisedBy}
                  {item.raisedRole && RAISED_BY[item.raisedRole] ? ` (${RAISED_BY[item.raisedRole]})` : ""}
                  {item.createdAt ? ` on ${dayText(item.createdAt)}` : ""}
                </dd>
              </div>
            )}
          </dl>
          {(item.jobDescription || item.notes) && (
            <p
              className="mt-1 line-clamp-2 text-xs leading-relaxed text-md-ink-soft"
              title={(item.jobDescription || item.notes) ?? undefined}
            >
              {(item.jobDescription || item.notes)?.trim()}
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
                    {requisitionTrailText(e)}
                  </span>
                </li>
              ))}
              {pending && (
                <li className="flex items-center gap-1.5">
                  <ChevronRight size={12} aria-hidden="true" className="text-md-ink/30" />
                  <span className="inline-flex items-center rounded-full bg-md-warning-500/15 px-2 py-0.5 font-semibold text-md-warning-800">
                    Management · now
                  </span>
                </li>
              )}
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
            data-testid="md-requisition-reject"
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
            data-testid="md-requisition-approve"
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
          data-testid="md-requisition-confirm"
        >
          <p className="text-[13px] font-bold text-md-ink">
            {asking === "approve" ? "Approve" : "Reject"} {item.ref} ({title})?
          </p>
          <p className="mt-0.5 text-xs text-md-ink-soft">
            {asking === "approve"
              ? "The requirement is approved: HR can publish it as a job opening and start hiring."
              : "The requirement is closed as rejected; HR and whoever raised it are told the reason."}
          </p>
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
            data-testid="md-requisition-comment"
          />
          {tried && problem && (
            <p
              role="alert"
              className="mt-1 text-xs font-semibold text-md-danger-700"
              data-testid="md-requisition-problem"
            >
              {problem}
            </p>
          )}
          {decide.isError && (
            <p
              role="alert"
              className="mt-2 text-xs font-semibold text-md-danger-700"
              data-testid="md-requisition-error"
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
              data-testid="md-requisition-send"
            >
              {asking === "approve" ? "Approve" : "Reject"}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
