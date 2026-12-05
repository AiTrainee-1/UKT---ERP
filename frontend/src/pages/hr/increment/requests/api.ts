// Promotion & Increment requests (owner 2026-12-04): every salary change of an employee is a request its approver decides
// through a secure link (staff: the employee's own Department Head; production: the Factory Manager). Backend:
// api/salary_revision/ (views + service). HR raises, submits, resends and cancels here; nobody approves in the HRMS.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@/lib/api-client/custom-fetch";
import type { ProductionSplitBody, ProductionSplitJson } from "@/lib/production-split";
import type { SalaryBreakup, SplitKey } from "@/lib/salary-split";

export type RevisionKind = "staff" | "production";
export type RevisionType = "increment" | "promotion" | "correction";
export type RevisionStatus = "draft" | "pending" | "approved" | "rejected" | "applied" | "cancelled";

/** Staff: the eight components of the 50% + 50% split of the monthly salary. */
export type Split = SalaryBreakup;
/** Production (owner 2026-12-05): the Overall Shift Salary's two parts, Per-Day Shift Salary + Others. */
export type ShiftSplit = ProductionSplitJson;

export type ChannelStatus = {
  status: "sent" | "blocked" | "failed" | "skipped" | "queued";
  to: string | null;
  detail?: string | null;
};

export type RevisionLink = {
  sentAt: string | null;
  expiresAt: string | null;
  active: boolean;
  expired: boolean;
  usedAt: string | null;
  openedAt: string | null;
  openCount: number;
  channels: { email?: ChannelStatus | null; whatsapp?: ChannelStatus | null };
};

export type TrailEntry = { at: string; action: string; by: string | null; note: string | null };

export type Approver = {
  id: number;
  code: string;
  name: string;
  role: "hod" | "factory_manager";
  roleLabel: string;
};

export type Revision = {
  id: number;
  kind: RevisionKind;
  type: RevisionType;
  typeLabel: string;
  status: RevisionStatus;
  statusLabel: string;
  employee: {
    id: number;
    code: string;
    name: string;
    department: string | null;
    designation: string | null;
    branchName: string | null;
    employmentType?: string | null;
    photoUrl?: string | null;
  };
  previousAmount: number;
  newAmount: number;
  changeAmount: number;
  changePercent: number | null;
  amountUnit: "month" | "shift";
  /** Staff: the eight components; production: {shiftSalary, others}. */
  previousSplit: Split | ShiftSplit | null;
  newSplit: Split | ShiftSplit | null;
  effectiveDate: string;
  effectiveFromLabel: string | null;
  reason: string;
  promotion: null | {
    previousDepartment: string | null;
    previousDesignation: string | null;
    newDepartment: string | null;
    newDesignation: string | null;
    newDepartmentId?: number | null;
    newDesignationId?: number | null;
  };
  approver: Approver | null;
  requestedBy: string | null;
  createdAt: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
  appliedAt: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  link: RevisionLink | null;
  trail: TrailEntry[];
  canEdit: boolean;
  canSubmit: boolean;
  canCancel: boolean;
  canResend: boolean;
  payrollNote: string | null;
};

export type RevisionCounts = Record<RevisionStatus, number>;

export type KindOverview = {
  kind: RevisionKind;
  counts: RevisionCounts;
  factoryManager: null | {
    id: number;
    code: string;
    name: string;
    designation: string | null;
    department: string | null;
  };
  linkDays: number;
  approverRule: string;
};

export type RevisionList = { results: Revision[]; total: number };

export type CheckEmployee = {
  id: number;
  code: string;
  name: string;
  department: string | null;
  designation: string | null;
  departmentId: number | null;
  designationId: number | null;
  branchName: string | null;
  employmentType: string | null;
  currentAmount: number | null;
  /** Staff: the eight components; production: {shiftSalary, others}. */
  currentSplit: Split | ShiftSplit | null;
  status: string | null;
};

export type RevisionCheck = {
  employee: CheckEmployee;
  approver: null | (Approver & { hasEmail: boolean; hasPhone: boolean });
  problem: string | null;
  problemCode: string | null;
  openRequest: Revision | null;
  lastEffectiveDate: string | null;
  earliestEffectiveDate: string | null;
  history: Revision[];
};

/** The body of a new request (and of a draft's edit, without employeeId). Amounts as exact decimal text. */
export type RevisionInput = {
  employeeId?: number;
  type: RevisionType;
  newAmount: string;
  /** Staff: the eight components; production: the new Per-Day Shift Salary and Others (their total = newAmount). */
  newSplit?: Record<SplitKey, string> | ProductionSplitBody;
  effectiveDate: string;
  reason: string;
  newDepartmentId?: number | null;
  newDesignationId?: number | null;
  submit?: boolean;
};

export type ListFilter = "open" | "all" | RevisionStatus;

const base = (kind: RevisionKind) => `/api/increments/${kind}`;

export const overviewKey = (kind: RevisionKind) => [`${base(kind)}/overview`] as const;
export const requestsKey = (kind: RevisionKind) => [`${base(kind)}/requests`] as const;

export const useKindOverview = (kind: RevisionKind, enabled = true) =>
  useQuery<KindOverview>({
    queryKey: overviewKey(kind),
    queryFn: () => customFetch<KindOverview>(`${base(kind)}/overview`),
    enabled,
    retry: false,
  });

export const useRevisions = (kind: RevisionKind, status: ListFilter) =>
  useQuery<RevisionList>({
    queryKey: [...requestsKey(kind), status],
    queryFn: () => customFetch<RevisionList>(`${base(kind)}/requests?status=${encodeURIComponent(status)}&limit=2000`),
  });

export const useRevision = (kind: RevisionKind, id: number | null) =>
  useQuery<Revision>({
    queryKey: [...requestsKey(kind), "one", id],
    queryFn: () => customFetch<Revision>(`${base(kind)}/requests/${id}`),
    enabled: id != null,
  });

export const useRevisionCheck = (kind: RevisionKind, employeeId: number | null) =>
  useQuery<RevisionCheck>({
    queryKey: [`${base(kind)}/check`, employeeId],
    queryFn: () => customFetch<RevisionCheck>(`${base(kind)}/check?employeeId=${employeeId}`),
    enabled: employeeId != null,
    retry: false,
  });

/** Every write answers with the request as it is now; the lists, counts and the history ledger are read again. */
function useRevisionWrite<V>(kind: RevisionKind, call: (vars: V) => Promise<Revision>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: call,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: requestsKey(kind) });
      queryClient.invalidateQueries({ queryKey: overviewKey(kind) });
      queryClient.invalidateQueries({ queryKey: [`${base(kind)}/check`] });
      queryClient.invalidateQueries({ queryKey: ["/api/increments/history"] });
    },
  });
}

export const useCreateRevision = (kind: RevisionKind) =>
  useRevisionWrite(kind, (body: RevisionInput) =>
    customFetch<Revision>(`${base(kind)}/requests`, { method: "POST", body: JSON.stringify(body) }),
  );

export const useUpdateRevision = (kind: RevisionKind) =>
  useRevisionWrite(kind, ({ id, body }: { id: number; body: RevisionInput }) =>
    customFetch<Revision>(`${base(kind)}/requests/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  );

export const useSubmitRevision = (kind: RevisionKind) =>
  useRevisionWrite(kind, (id: number) =>
    customFetch<Revision>(`${base(kind)}/requests/${id}/submit`, { method: "POST", body: "{}" }),
  );

export const useResendRevision = (kind: RevisionKind) =>
  useRevisionWrite(kind, (id: number) =>
    customFetch<Revision>(`${base(kind)}/requests/${id}/resend`, { method: "POST", body: "{}" }),
  );

export const useCancelRevision = (kind: RevisionKind) =>
  useRevisionWrite(kind, ({ id, reason }: { id: number; reason: string }) =>
    customFetch<Revision>(`${base(kind)}/requests/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }),
  );
