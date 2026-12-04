// production-schedule: the production pay-cycle SCHEDULE (owner 2026-12-03). Backend: api/production_schedule.py,
// production_schedule_actions.py, production_schedule_views.py. Each cycle's period rule has a dated history: a rule
// changed after a period was finalized applies from the day after the last finalized (or paid) day, with one longer
// changeover period first, so finalized and paid periods never move. Settings -> Production Payroll -> each cycle shows
// the server's own answer (never its own maths), Reset realigns a cycle after its last finalized period, and "Remove
// generated payroll" deletes the DRAFT payroll of one period.
import { useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";
import type { PayCycle, WeekStart } from "./production-cycles";

const ROOT = "/api/payroll/production/schedule";

/** One period as the schedule answers it. */
export type SchedulePeriod = {
  periodStart: string;
  periodEnd: string;
  /** The period's own length (a changeover period after a rule change is longer than the cycle). */
  days: number;
  /** "30 Nov – 7 Dec 2026" */
  label: string;
  periodEnded?: boolean;
};

/** One rule of a cycle's history, oldest first; effectiveFrom null = from the very beginning. */
export type ScheduleRule = {
  effectiveFrom: string | null;
  weekStart: WeekStart;
  firstStart: string | null;
  days: number;
  /** "Tuesday weeks" / "Monday weeks, counted from Mon 2 Nov 2026" */
  text: string;
};

/** The DRAFT payroll of one period of the cycle (what Reset / Remove delete, or the new periods replace). */
export type DraftGroup = SchedulePeriod & {
  people: number;
  /** Of them, workers who are not active any more (their drafts go too). */
  inactive: number;
  net: number;
  /** Still a period of the schedule (false: an earlier rule's period). */
  onSchedule: boolean | null;
};

export type ScheduleView = {
  /** The period holding today. */
  current: SchedulePeriod | null;
  next: SchedulePeriod | null;
  then: SchedulePeriod[];
  history: ScheduleRule[];
  /** "Tuesday weeks from 30 Nov 2026; Monday weeks before." (null: one rule for every day) */
  historyText: string | null;
  /** The schedule starts right after the last finalized day (false: a rule changed before 2026-12-03; Reset fixes it). */
  aligned: boolean;
};

export type ResetPlan = {
  cycle: PayCycle;
  label: string;
  frontier: string | null;
  effectiveFrom: string | null;
  after: ScheduleView | null;
  drafts: DraftGroup[];
  people: number;
  net: number;
  problem: string | null;
};

/** GET /api/payroll/production/schedule?cycle= */
export type ProductionSchedule = {
  cycle: PayCycle;
  label: string;
  /** The cycle's last finalized or paid day (null: nothing final yet). */
  frontier: string | null;
  history: ScheduleRule[];
  historyText: string | null;
  configError: string | null;
  aligned: boolean;
  current: SchedulePeriod | null;
  next: SchedulePeriod | null;
  then: SchedulePeriod[];
  /** Periods with DRAFT payroll, newest first: what "Remove generated payroll" can pick. */
  generatedPeriods: DraftGroup[];
  reset: ResetPlan;
  wholeCompany: boolean;
  can: { reset: boolean; remove: boolean };
  why: { reset: string | null; remove: string | null };
};

export type ScheduleChange = {
  cycle: PayCycle;
  label: string;
  old: { weekStart: WeekStart; anchorDate: string | null };
  new: { weekStart: WeekStart; anchorDate: string | null };
  frontier: string | null;
  effectiveFrom: string | null;
  firstPeriod: SchedulePeriod | null;
  gridChanged: boolean;
  realigned: boolean;
  /** The first period start was moved forward to the start weekday. */
  anchorMoved: boolean;
};

/** GET /api/payroll/production/schedule/preview: what saving the values on screen would do (nothing saved). */
export type SchedulePreview = {
  cycle: PayCycle;
  label: string;
  frontier: string | null;
  /** Why the values cannot be saved (the server's own refusal), or null. */
  problem: string | null;
  current: (ScheduleView & { error?: string }) | { error: string } | null;
  proposed:
    | (ScheduleView & {
        weekStart: WeekStart;
        anchorDate: string | null;
        firstPeriod: SchedulePeriod | null;
        effectiveFrom: string | null;
      })
    | null;
  change: ScheduleChange | null;
  /** Drafts of the cycle after the frontier that the new periods replace when generated. */
  draftsReplaced: DraftGroup[];
  gapDays: { from: string; to: string }[];
};

export type RemovalRow = {
  payrollId: number;
  employeeId: number;
  employeeCode: string;
  name: string;
  employeeStatus: string;
  net: number;
  cleared: boolean;
  parked: boolean;
};

export type RemovalPlan = SchedulePeriod & {
  cycle: PayCycle;
  label: string;
  rows: RemovalRow[];
  people: number;
  inactive: number;
  net: number;
  /** Rows that stay (paid, or added on the Missed Payroll page), each with why. */
  kept: (RemovalRow & { why: string })[];
  /** Excess / Detection entries of the removed drafts: they stay with the period and apply when it is generated again. */
  excess: { entryId: number; employeeId: number; kind: string; amount: number; remark: string }[];
  refusal: string | null;
  can?: boolean;
  why?: string | null;
};

export type ResetResult = {
  cycle: PayCycle;
  label: string;
  frontier: string | null;
  effectiveFrom: string | null;
  after: ScheduleView;
  removed: DraftGroup[];
  people: number;
  net: number;
};

export const getProductionScheduleQueryKey = (cycle: PayCycle) => [ROOT, cycle] as const;

export const useProductionSchedule = (cycle: PayCycle, options?: { enabled?: boolean }) =>
  useQuery<ProductionSchedule>({
    queryKey: getProductionScheduleQueryKey(cycle),
    queryFn: () => customFetch<ProductionSchedule>(`${ROOT}?cycle=${cycle}`),
    enabled: options?.enabled ?? true,
    retry: false,
  });

export type SchedulePreviewInput = { weekStart: string; anchorDate: string };

export const getSchedulePreviewQueryKey = (cycle: PayCycle, values: SchedulePreviewInput) =>
  [`${ROOT}/preview`, cycle, values.weekStart, values.anchorDate] as const;

/** The server's answer for values not saved yet (asked only while `enabled`: the values differ from the saved ones). */
export const useSchedulePreview = (cycle: PayCycle, values: SchedulePreviewInput, enabled: boolean) =>
  useQuery<SchedulePreview>({
    queryKey: getSchedulePreviewQueryKey(cycle, values),
    queryFn: () =>
      customFetch<SchedulePreview>(
        `${ROOT}/preview?${new URLSearchParams({ cycle, weekStart: values.weekStart, anchorDate: values.anchorDate }).toString()}`,
      ),
    enabled,
    retry: false,
    staleTime: 15_000,
  });

export type RemovalTarget = { cycle: PayCycle; periodStart: string; periodEnd: string };

export const useRemovalPlan = (target: RemovalTarget | null) =>
  useQuery<RemovalPlan>({
    queryKey: [`${ROOT}/remove-preview`, target?.cycle, target?.periodStart, target?.periodEnd],
    queryFn: () =>
      customFetch<RemovalPlan>(
        `${ROOT}/remove-preview?${new URLSearchParams({
          cycle: target!.cycle,
          periodStart: target!.periodStart,
          periodEnd: target!.periodEnd,
        }).toString()}`,
      ),
    enabled: target !== null,
    retry: false,
  });

/** Every production payroll screen's data and the settings: asked again after a Reset or a Remove. */
const touchedByScheduleChange = (query: Query) => {
  const head = query.queryKey[0];
  return typeof head === "string" && (head.startsWith("/api/payroll/production") || head === "/api/payroll-settings");
};

export const useResetProductionSchedule = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { cycle: PayCycle; reason?: string }) =>
      customFetch<ResetResult>(`${ROOT}/reset`, {
        method: "POST",
        body: JSON.stringify({ ...input, confirm: true }),
      }),
    onSuccess: () => void queryClient.invalidateQueries({ predicate: touchedByScheduleChange }),
  });
};

export const useRemoveGeneratedPayroll = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RemovalTarget & { reason: string }) =>
      customFetch<RemovalPlan & { reason: string }>(`${ROOT}/remove`, {
        method: "POST",
        body: JSON.stringify({ ...input, confirm: true }),
      }),
    onSuccess: () => void queryClient.invalidateQueries({ predicate: touchedByScheduleChange }),
  });
};
