// The salary approval link (owner 2026-12-04): a public page, no HRMS login. The token in the address (sent only to the
// approver - the employee's Department Head, or the Factory Manager for production - by email and WhatsApp) is the key.
// Backend: api/salary_revision (the public link views). Refusals: 404 link_invalid, 410 link_expired | link_revoked,
// 409 link_used | not_pending | period_finalized, 400 note_required.
//
// The request is read once (every read counts as an opening of the link for HR), not again on focus; the decision replies
// with the whole page, which replaces it in the cache.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, getApiOrigin } from "@/lib/api-client/custom-fetch";
import type { ShiftSplit, Split } from "@/pages/hr/increment/requests/api";

export type LinkState = "open" | "approved" | "rejected" | "cancelled" | "applied" | "used";

export type LinkRequest = {
  id: number;
  kind: "staff" | "production";
  type: "increment" | "promotion" | "correction";
  typeLabel: string;
  employee: {
    code: string;
    name: string;
    department: string | null;
    designation: string | null;
    branchName: string | null;
  };
  previousAmount: number;
  newAmount: number;
  changeAmount: number;
  changePercent: number | null;
  amountUnit: "month" | "shift";
  /** Staff: the eight components; production: the Per-Day Shift Salary and Others ({shiftSalary, others}). */
  previousSplit: Split | ShiftSplit | null;
  newSplit: Split | ShiftSplit | null;
  effectiveDate: string;
  effectiveFromLabel: string | null;
  reason: string;
  requestedBy: string | null;
  createdAt: string | null;
  promotion: null | {
    previousDepartment: string | null;
    previousDesignation: string | null;
    newDepartment: string | null;
    newDesignation: string | null;
  };
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
};

export type LinkHistoryRow = {
  effectiveDate: string;
  typeLabel: string;
  previousAmount: number;
  newAmount: number;
  changePercent: number | null;
  approvedBy: string | null;
  status: string;
};

export type SalaryApprovalData = {
  company: string;
  state: LinkState;
  canDecide: boolean;
  canApprove: boolean;
  blockedReason: string | null;
  expiresAt: string | null;
  approver: { name: string; roleLabel: string };
  request: LinkRequest;
  history: LinkHistoryRow[];
};

const base = (token: string) => `/api/salary-approval/${encodeURIComponent(token)}`;

/** The link's own fetch: no Authorization header and no cookies (an HR session in the same browser never rides along). */
export async function linkFetch<T>(path: string, init: { method?: string; body?: string } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (init.body) headers["content-type"] = "application/json";
  const url = `${getApiOrigin()}${path}`;
  const response = await fetch(url, { method, body: init.body, headers, credentials: "omit", cache: "no-store" });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) throw new ApiError(response, data, { method, url });
  return data as T;
}

export const linkQueryKey = (token: string) => ["salary-approval", token] as const;

export const useSalaryApproval = (token: string) =>
  useQuery<SalaryApprovalData>({
    queryKey: linkQueryKey(token),
    queryFn: () => linkFetch<SalaryApprovalData>(base(token)),
    enabled: token.length > 0,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/** Approve or reject; the reply (the whole page) replaces it. */
export function useDecide(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { decision: "approve" | "reject"; note: string }) =>
      linkFetch<SalaryApprovalData>(`${base(token)}/decide`, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: (data) => queryClient.setQueryData(linkQueryKey(token), data),
  });
}

export function useReload(token: string) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: linkQueryKey(token) });
}
