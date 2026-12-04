// payroll-auto-generation: Staff Payroll -> Payroll -> Rules -> Automatic generation (owner 2026-12-03). Backend:
// api/payroll_auto_generation.py + payroll_auto_generation_views.py. Once a day at the time HR sets (India time) the draft
// staff payroll of the open months (the current month, and the previous one until it is confirmed) is worked out again,
// exactly as Generate does it. It never confirms, finalizes or pays a month, and never touches a confirmed / finalized /
// paid one. Manual Generate stays as it is.
// Production cycles (2026-12-03): a second switch, at the same daily time. Each run then also works out, for Weekly,
// BiWeekly and Monthly, every period that has ended from the cycle's next due period on (the same helper Generate uses
// with no period); never a confirmed / finalized period, never confirms, finalizes or pays.
import { keepPreviousData, useMutation, useQuery, useQueryClient, type Query } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";

/** One month the next run would look at. */
export type AutoGenerationMonth = {
  month: number;
  year: number;
  /** "November 2026" */
  label: string;
  /** false: confirmed, finalized or paid, so the run leaves it alone (`reason` says which). */
  willGenerate: boolean;
  reason: string;
};

/** A staff employee a run skipped (the engine's reason, as Generate gives it). */
export type AutoGenerationSkippedEmployee = {
  employeeId: number | null;
  employeeCode: string;
  name: string;
  reason: string;
};

/** What one run did with one month. */
export type AutoGenerationRunMonth = {
  month: number;
  year: number;
  label: string;
  /** "generated": worked out; "skipped": left alone (frozen month), `reason` says why. */
  action: "generated" | "skipped";
  generated: number;
  skipped: number;
  reason: string;
  /** The first skipped employees (at most 25 a month; `skipped` is the full count). */
  skippedDetails: AutoGenerationSkippedEmployee[];
};

/** One production period the next run would look at. */
export type AutoGenerationProductionPeriod = {
  periodStart: string;
  periodEnd: string;
  /** "30 Nov – 7 Dec 2026" */
  label: string;
  /** false: confirmed or finalized, so the run leaves it alone (`reason` says which). */
  willGenerate: boolean;
  reason: string;
};

/** What the next run would do for one production cycle. */
export type AutoGenerationProductionCycle = {
  cycle: "weekly" | "biweekly" | "monthly";
  label: string;
  /** false: the cycle's period rule is not complete (`reason` says what is missing). */
  configured: boolean;
  /** Why nothing is due yet, or how many more ended periods wait for later runs. */
  reason: string;
  periods: AutoGenerationProductionPeriod[];
  more: number;
};

/** What one run did with one production period. */
export type AutoGenerationRunPeriod = {
  cycle: string | null;
  cycleLabel: string;
  periodStart: string | null;
  periodEnd: string | null;
  /** "Weekly 30 Nov – 7 Dec 2026" */
  label: string;
  action: "generated" | "skipped";
  generated: number;
  skipped: number;
  /** Draft payslips of an earlier rule's periods the run replaced. */
  replaced: number;
  reason: string;
  skippedDetails: AutoGenerationSkippedEmployee[];
};

export type AutoGenerationRunStatus = "running" | "success" | "partial" | "skipped" | "failed";

/** One run: the daily scheduled one or Run now. */
export type AutoGenerationRun = {
  id: number;
  trigger: "schedule" | "manual";
  /** "Scheduled" | "Run now" */
  triggerLabel: string;
  status: AutoGenerationRunStatus;
  startedAt: string;
  finishedAt: string | null;
  durationSeconds: number | null;
  /** Who pressed Run now ("Automatic payroll generation" for a scheduled run). */
  runBy: string | null;
  months: AutoGenerationRunMonth[];
  /** The production periods the run worked out or left alone (absent from an older server; [] while switched off). */
  production?: AutoGenerationRunPeriod[];
  generated: number;
  skipped: number;
  message: string;
  error: string | null;
};

export type AutoGenerationConfig = {
  /** The staff switch (the staff months). */
  enabled: boolean;
  /** The production cycles' switch (absent from an older server). */
  productionEnabled?: boolean;
  /** What the next run (or Run now) would do per production cycle. */
  production?: AutoGenerationProductionCycle[];
  /** "23:30", India time */
  runAt: string;
  /** "Asia/Kolkata" */
  timezone: string;
  updatedAt: string | null;
  updatedBy: string | null;
  lastRunAt: string | null;
  /** The last run that finished (success, or partial: some employees skipped). */
  lastSuccessAt: string | null;
  /** When the next scheduled run starts; null while switched off. */
  nextRunAt: string | null;
  /** What the next run would do (or Run now, while switched off), oldest month first. */
  months: AutoGenerationMonth[];
  /** What Run now does (today's months): differs from `months` only when the next run falls in another month. */
  runNowMonths: AutoGenerationMonth[];
  /** A run is working now. */
  running: boolean;
  lastRun: AutoGenerationRun | null;
  /** May change the settings and press Run now: payroll edit rights and a whole-company login. */
  canEdit: boolean;
};

export type AutoGenerationRunsPage = {
  items: AutoGenerationRun[];
  total: number;
  page: number;
  pageSize: number;
};

export type AutoGenerationInput = Partial<{ enabled: boolean; productionEnabled: boolean; runAt: string }>;

const ROOT = "/api/payroll/auto-generation";
const RUNS = `${ROOT}/runs`;
/** How often the page asks again while a run is working. */
export const AUTO_GENERATION_POLL_MS = 3000;

export const getAutoGenerationQueryKey = () => [ROOT] as const;

export const useAutoGeneration = (options?: { enabled?: boolean }) =>
  useQuery<AutoGenerationConfig>({
    queryKey: getAutoGenerationQueryKey(),
    queryFn: () => customFetch<AutoGenerationConfig>(ROOT),
    enabled: options?.enabled ?? true,
    // while a run works, follow it until it is done
    refetchInterval: (query) => (query.state.data?.running ? AUTO_GENERATION_POLL_MS : false),
  });

export const getAutoGenerationRunsQueryKey = (page: number, pageSize: number) => [RUNS, page, pageSize] as const;

export const useAutoGenerationRuns = (page: number, pageSize = 10, options?: { poll?: boolean; enabled?: boolean }) =>
  useQuery<AutoGenerationRunsPage>({
    queryKey: getAutoGenerationRunsQueryKey(page, pageSize),
    queryFn: () =>
      customFetch<AutoGenerationRunsPage>(
        `${RUNS}?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) }).toString()}`,
      ),
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
    refetchInterval: options?.poll ? AUTO_GENERATION_POLL_MS : false,
  });

const ownQuery = (query: Query) => {
  const head = query.queryKey[0];
  return typeof head === "string" && head.startsWith(ROOT);
};

export const useSaveAutoGeneration = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AutoGenerationInput) =>
      customFetch<AutoGenerationConfig>(ROOT, { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: (saved) => {
      queryClient.setQueryData(getAutoGenerationQueryKey(), saved);
      void queryClient.invalidateQueries({ predicate: ownQuery });
    },
  });
};

export const useRunAutoGenerationNow = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => customFetch<AutoGenerationRun>(`${ROOT}/run-now`, { method: "POST", body: "{}" }),
    onSuccess: () => {
      // the run works on in the background: the settings say "running" and are followed until it is done
      void queryClient.invalidateQueries({ predicate: ownQuery });
    },
  });
};

/** Every staff payroll screen's data (the run regenerated the open months' drafts): asked again once a run is done. */
export const isPayrollQuery = (query: Query) => {
  const head = query.queryKey[0];
  return typeof head === "string" && head.startsWith("/api/payroll") && !head.startsWith(ROOT);
};
