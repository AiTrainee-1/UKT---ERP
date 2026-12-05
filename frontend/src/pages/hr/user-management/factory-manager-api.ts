// The Factory Manager (owner 2026-12-04): the employee who approves every production salary change (Promotion & Increment
// -> Production). Kept with the approval link's lifetime in /api/salary-approval-settings (key
// user_management.approval_workflow; whole-company logins only may change it).

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@/lib/api-client/custom-fetch";

export type FactoryManager = {
  id: number;
  code: string;
  name: string;
  designation: string | null;
  department: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  active: boolean;
};

export type SalaryApprovalSettings = {
  factoryManager: FactoryManager | null;
  linkDays: number;
  updatedBy: string | null;
  updatedAt: string | null;
};

export const SETTINGS_KEY = ["/api/salary-approval-settings"] as const;

export const LINK_DAYS_MIN = 1;
export const LINK_DAYS_MAX = 30;

export const useSalaryApprovalSettings = () =>
  useQuery<SalaryApprovalSettings>({
    queryKey: SETTINGS_KEY,
    queryFn: () => customFetch<SalaryApprovalSettings>("/api/salary-approval-settings"),
    retry: false,
  });

export function useSaveSalaryApprovalSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { factoryManagerId: number | null; linkDays: number }) =>
      customFetch<SalaryApprovalSettings>("/api/salary-approval-settings", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(SETTINGS_KEY, data);
      queryClient.invalidateQueries({ queryKey: ["/api/increments/production/overview"] });
    },
  });
}

/** Contact warnings for the chosen manager: the link travels by email and WhatsApp. */
export function contactWarning(fm: Pick<FactoryManager, "hasEmail" | "hasPhone"> | null): string | null {
  if (!fm) return null;
  if (!fm.hasEmail && !fm.hasPhone)
    return "No email address or phone on their profile: the approval link cannot reach them. Add one on their profile.";
  if (!fm.hasEmail) return "No email address on their profile: the approval link goes by WhatsApp only.";
  if (!fm.hasPhone) return "No phone on their profile: the approval link goes by email only.";
  return null;
}
