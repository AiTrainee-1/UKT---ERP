// Resignations waiting for management (Staff Offboarding, 2026-11-28; Settings -> Offboarding "Management approves every
// resignation after HR"): the MD's list and decision. Backend: api/md_portal/routes/offboarding.py (@require_md).
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@/lib/api-client/custom-fetch";
import { useMdQuery } from "@/lib/api-client/custom-hooks/md";

/** One step already decided (approval_workflow.trail_of): the role, the decision, who and when. */
export type MdResignationTrailEntry = {
  role?: string;
  decision?: string;
  by?: string | null;
  at?: string | null;
  comment?: string | null;
};

export type MdResignation = {
  id: number;
  refNo: string;
  employee: { id: number; code: string; name: string; department: string | null; designation: string | null };
  reason: string;
  submittedOn: string | null;
  noticeDays: number | null;
  requestedLwd: string | null;
  computedLwd: string | null;
  lastWorkingDate: string | null;
  stage: string;
  stageLabel: string;
  mdStatus: "pending" | "approved" | "rejected" | null;
  mdBy: string | null;
  mdAt: string | null;
  mdComment: string | null;
  approvalTrail: MdResignationTrailEntry[];
};

export type MdResignationsResponse = { requireMdApproval: boolean; items: MdResignation[] };

export type MdResignationDecision = "approve" | "reject";

/** The resignations in management review (refreshed every minute, like the heads' lists). */
export const useMdResignations = (options: { enabled?: boolean } = {}) =>
  useMdQuery<MdResignationsResponse>("offboarding/waiting", undefined, {
    staleTime: 30_000,
    refetchInterval: 60_000,
    enabled: options.enabled,
  });

/** Every MD query of the resignations (what a decision changes). */
const isResignationsKey = (key: readonly unknown[]) =>
  key[0] === "/api/md" && typeof key[1] === "string" && key[1].startsWith("offboarding/");

/** Management's decision: approve (accepted: the acceptance letter, the notice period and the clearance start) or reject
 *  (the reason is required, the employee is told). */
export function useMdDecideResignation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      decision,
      comment,
      lastWorkingDate,
    }: {
      id: number;
      decision: MdResignationDecision;
      comment?: string;
      lastWorkingDate?: string;
    }) =>
      customFetch<{ item: MdResignation; decision: string }>(`/api/md/offboarding/${id}/decide`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          ...(comment ? { comment } : {}),
          ...(lastWorkingDate ? { lastWorkingDate } : {}),
        }),
      }),
    onSettled: () => queryClient.invalidateQueries({ predicate: (q) => isResignationsKey(q.queryKey) }),
  });
}

/** The page's address. */
export const MD_RESIGNATIONS_PATH = "/md/approvals/resignations";

/** "HOD approved by Suresh" for a trail entry, in the house words ("Department Head", never "HOD"). */
export function trailText(e: MdResignationTrailEntry): string {
  const who =
    e.role === "hod" ? "Department Head" : e.role === "hr" ? "HR" : e.role === "md" ? "Management" : (e.role ?? "");
  const what = e.decision === "approved" ? "approved" : e.decision === "rejected" ? "rejected" : (e.decision ?? "");
  return [who, what].filter(Boolean).join(" ") + (e.by ? ` by ${e.by}` : "");
}
