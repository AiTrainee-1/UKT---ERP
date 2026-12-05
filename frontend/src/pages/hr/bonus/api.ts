import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@/lib/api-client/custom-fetch";
import type { BonusCategory } from "./routes";

// Bonus Management's server calls (backend api/bonus/views.py). Every query key starts with "/api/bonus" (the pages) or
// "/api/bonus-settings" (Settings -> Bonus), so a change invalidates exactly the screens that show it.

export type BonusStatus = "calculated" | "approved" | "paid";
export type BonusBase = "basic" | "gross";
export type BonusRounding = "paise" | "rupee" | "rupee_up";

/** One category's rules, as the bonus pages and Settings -> Bonus read them. */
export type BonusRules = {
  percent: number;
  minPercent: number;
  maxPercent: number;
  wageCeiling: number;
  eligibilityCeiling: number;
  minDaysWorked: number;
  enforceMinDays: boolean;
  fyStartMonth: number;
  base: BonusBase;
  includeLeavers: boolean;
  rounding: BonusRounding;
};

export type BonusRulesSummary = BonusRules & {
  category: BonusCategory;
  /** The settings this login's branch keeps a value of its own for. */
  branchOwn: (keyof BonusRules)[];
  warnings: string[];
};

/** One employee's preview row (nothing saved yet). */
export type BonusPreviewRow = {
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  department: string | null;
  employmentType: string;
  category: BonusCategory;
  employeeStatus: string;
  leftDuringYear: boolean;
  monthlyWage: number;
  eligible: boolean;
  reason: string | null;
  notes: string[];
  recordsConsidered: number;
  daysWorked: number;
  minDaysWorked: number;
  meetsMinDays: boolean;
  calculationBase: number;
  bonusPercent: number;
  bonusAmount: number;
  base: BonusBase;
};

export type BonusPreview = {
  category: BonusCategory;
  financialYear: string;
  fyMonths: string;
  fyOptions: string[];
  rules: BonusRulesSummary;
  results: BonusPreviewRow[];
  totalEmployees: number;
  totalEligible: number;
  totalBonusAmount: number;
  avgBonusAmount: number;
  leavers: number;
};

/** One register row (saved by Generate). */
export type BonusRow = {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  department: string | null;
  employeeStatus: string;
  leftDuringYear: boolean;
  financialYear: string;
  category: BonusCategory;
  recordsConsidered: number;
  daysWorked: number | null;
  calculationBase: number;
  bonusPercentApplied: number;
  bonusAmount: number;
  status: BonusStatus;
  notes: string | null;
  computedBy: string | null;
  createdAt: string | null;
  statusChangedAt: string | null;
  statusChangedBy: string | null;
};

export type BonusRegister = {
  category: BonusCategory;
  financialYear: string | null;
  fyMonths: string | null;
  fyOptions: string[];
  currentYear: string;
  rules: BonusRulesSummary;
  results: BonusRow[];
};

export type BonusStatusChange = {
  id: number;
  fromStatus: BonusStatus;
  toStatus: BonusStatus;
  changedBy: string;
  changedAt: string | null;
  note: string;
};

export type BonusHistory = {
  id: number;
  status: BonusStatus;
  computedBy: string | null;
  createdAt: string | null;
  results: BonusStatusChange[];
};

export type BonusYearSummary = {
  financialYear: string;
  fyMonths: string;
  generated: boolean;
  status: BonusStatus | null;
  employees: number;
  total: number;
  byStatus: Record<BonusStatus, { count: number; amount: number }> | null;
};

export type BonusCategoryCard = {
  category: BonusCategory;
  label: string;
  currentYear: string;
  rules: BonusRulesSummary;
  years: BonusYearSummary[];
  preview: {
    financialYear: string;
    totalEmployees: number;
    totalEligible: number;
    totalBonusAmount: number;
    avgBonusAmount: number;
    leavers: number;
  } | null;
  canEdit: boolean;
  canOpenSettings: boolean;
};

export type BonusSummary = { categories: BonusCategoryCard[] };

export type BonusSettingsResponse = {
  category: BonusCategory;
  label: string;
  /** "company": a save changes the company's values; "branch": this login's branch keeps its own. */
  scope: "company" | "branch";
  branchName: string | null;
  settings: BonusRules;
  company: BonusRules;
  defaults: BonusRules;
  branchOwn: (keyof BonusRules)[];
  warnings: string[];
  fyMonths: string;
  updatedAt: string | null;
  updatedBy: string | null;
};

// ── keys ──

export const bonusSummaryKey = () => ["/api/bonus/summary"] as const;
export const bonusPreviewKey = (category: BonusCategory, fy: string) =>
  ["/api/bonus", category, "calculate", fy] as const;
export const bonusRegisterKey = (category: BonusCategory, fy: string) =>
  ["/api/bonus", category, "register", fy] as const;
export const bonusHistoryKey = (category: BonusCategory, id: number) =>
  ["/api/bonus", category, "history", id] as const;
export const bonusSettingsKey = (category: BonusCategory) => ["/api/bonus-settings", category] as const;

const q = (fy: string) => (fy ? `?financialYear=${encodeURIComponent(fy)}` : "");

// ── the pages ──

export const useBonusSummary = () =>
  useQuery<BonusSummary>({
    queryKey: bonusSummaryKey(),
    queryFn: () => customFetch<BonusSummary>("/api/bonus/summary"),
  });

export const useBonusRegister = (category: BonusCategory, fy: string) =>
  useQuery<BonusRegister>({
    queryKey: bonusRegisterKey(category, fy),
    queryFn: () => customFetch<BonusRegister>(`/api/bonus/${category}${q(fy)}`),
  });

export const useBonusPreview = (category: BonusCategory, fy: string, enabled = true) =>
  useQuery<BonusPreview>({
    queryKey: bonusPreviewKey(category, fy),
    queryFn: () => customFetch<BonusPreview>(`/api/bonus/${category}/calculate${q(fy)}`),
    enabled,
  });

export const useBonusHistory = (category: BonusCategory, id: number | null) =>
  useQuery<BonusHistory>({
    queryKey: bonusHistoryKey(category, id ?? 0),
    queryFn: () => customFetch<BonusHistory>(`/api/bonus/${category}/${id}/history`),
    enabled: id !== null,
  });

/** Everything a change of one category can move: its pages and the hub (never the other category's). */
function useInvalidateCategory(category: BonusCategory) {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: ["/api/bonus", category] });
    void client.invalidateQueries({ queryKey: bonusSummaryKey() });
  };
}

export const useGenerateBonus = (category: BonusCategory) => {
  const invalidate = useInvalidateCategory(category);
  return useMutation({
    mutationFn: (financialYear: string) =>
      customFetch<{ category: BonusCategory; financialYear: string; generated: number; keptPaid: number }>(
        `/api/bonus/${category}/generate`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ financialYear }) },
      ),
    onSuccess: invalidate,
  });
};

export const useUpdateBonusRow = (category: BonusCategory) => {
  const invalidate = useInvalidateCategory(category);
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: { status?: BonusStatus; notes?: string; note?: string } }) =>
      customFetch<BonusRow>(`/api/bonus/${category}/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: invalidate,
  });
};

// ── Settings -> Bonus ──

export const useBonusSettings = (category: BonusCategory) =>
  useQuery<BonusSettingsResponse>({
    queryKey: bonusSettingsKey(category),
    queryFn: () => customFetch<BonusSettingsResponse>(`/api/bonus-settings/${category}`),
  });

export const useSaveBonusSettings = (category: BonusCategory) => {
  const client = useQueryClient();
  const invalidate = useInvalidateCategory(category);
  return useMutation({
    mutationFn: (changes: Partial<BonusRules>) =>
      customFetch<BonusSettingsResponse>(`/api/bonus-settings/${category}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      }),
    onSuccess: (next) => {
      client.setQueryData(bonusSettingsKey(category), next);
      invalidate();
    },
  });
};
