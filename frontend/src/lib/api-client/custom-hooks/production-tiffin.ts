// production-tiffin: the Production Tiffin Allowance (owner 2026-12-05). Backend: api/production_tiffin.py (the rule and how
// it is paid) and api/production_tiffin_views.py (the API). A production worker earns a fixed amount (Rs 30) for every day
// of a payroll row whose earned shifts reach the minimum (2.00); it is added to the NET outside the gross (PF / ESI stay
// on the wages). A saved rule changes no payroll: a draft week follows it when generated again, a finalized or paid week
// keeps what it paid.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";

export type TiffinCategory = "weekly" | "biweekly" | "monthly";

export type TiffinRule = {
  enabled: boolean;
  minShifts: number;
  amountPerDay: number;
  categories: TiffinCategory[];
  updatedAt: string | null;
  updatedBy: string | null;
  /** Never saved: the built-in default (on, 2.00 shifts, Rs 30, every category). */
  isDefault: boolean;
  /** "On: Rs 30.00 a day with 2.00 shifts or more (Weekly, BiWeekly, Monthly)" or "Off". */
  summary: string;
  categoryLabels: Record<string, string>;
};

export type TiffinSettings = { rule: TiffinRule; companyWide: true; canEdit: boolean };

export type TiffinRuleInput = Partial<{
  enabled: boolean;
  minShifts: number | string;
  amountPerDay: number | string;
  categories: TiffinCategory[];
}>;

/** A worker's line on the Tiffin Allowance tab: what needs attention first. */
export type TiffinState = "included" | "none" | "regenerate" | "locked" | "not_applicable" | "off";

export type TiffinDay = {
  date: string;
  shifts: number;
  inProgress: boolean;
  status: string;
  /** What the payroll paid for the day (0 or the rate). */
  tiffin: number;
};

export type TiffinWeek = {
  payrollId: number;
  periodStart: string | null;
  periodEnd: string | null;
  category: string | null;
  status: string;
  paymentStatus: string;
  frozen: boolean;
  included: number;
  earned: number;
  eligibleDays: number;
  storedDays: number | null;
  state: TiffinState;
};

export type TiffinRow = {
  employeeId: number;
  code: string;
  name: string;
  department: string;
  designation: string;
  unit: { id: number | null; code: string; name: string };
  category: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  days: TiffinDay[];
  totalShifts: number;
  /** The days the rule saved now gives the allowance for. */
  eligibleDates: string[];
  eligibleDays: number;
  /** The days the payroll paid it for. */
  paidDates: string[];
  /** The rate the payroll was paid at (null: weeks at different rates). */
  amountPerDay: number | null;
  /** What the rule saved now gives. */
  earned: number;
  /** What the payroll holds. */
  included: number;
  difference: number;
  state: TiffinState;
  frozen: boolean;
  weeks: TiffinWeek[];
};

export type TiffinPeriod = {
  cycle: TiffinCategory;
  period: { start: string; end: string; fromLabel: string; toLabel: string };
  consolidated: boolean;
  rule: TiffinRule;
  rows: TiffinRow[];
  totals: { workers: number; eligibleWorkers: number; eligibleDays: number; earned: number; included: number };
  counts: Record<TiffinState, number>;
};

const SETTINGS = "/api/production-tiffin-settings";
const ROWS = "/api/payroll/production/tiffin";

export const getTiffinSettingsQueryKey = () => [SETTINGS] as const;

export const useTiffinSettings = (enabled = true) =>
  useQuery<TiffinSettings>({
    queryKey: getTiffinSettingsQueryKey(),
    queryFn: () => customFetch<TiffinSettings>(SETTINGS),
    enabled,
  });

export const getTiffinPeriodQueryKey = (cycle: string, start: string, end: string) =>
  [ROWS, cycle, start, end] as const;

export const useTiffinPeriod = (cycle: string, start: string | null | undefined, end: string | null | undefined) =>
  useQuery<TiffinPeriod>({
    queryKey: getTiffinPeriodQueryKey(cycle, start ?? "", end ?? ""),
    queryFn: () => {
      const params = new URLSearchParams({ cycle, periodStart: start ?? "", periodEnd: end ?? "" });
      return customFetch<TiffinPeriod>(`${ROWS}?${params.toString()}`);
    },
    enabled: Boolean(start && end),
    placeholderData: keepPreviousData,
  });

/** PUT the rule. The tab's lists are refreshed too (their "what the rule gives now" changes). */
export const useSaveTiffinSettings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TiffinRuleInput) =>
      customFetch<TiffinSettings>(SETTINGS, { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: (fresh) => {
      queryClient.setQueryData(getTiffinSettingsQueryKey(), fresh);
      void queryClient.invalidateQueries({ queryKey: [ROWS] });
    },
  });
};
