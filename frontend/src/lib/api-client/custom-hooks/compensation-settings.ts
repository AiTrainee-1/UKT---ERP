// compensation-settings: the Settings -> Compensation tab's API (and the same body, read-only, for the Compensation page).
// Every feature of the Compensation overhaul has its own switch here; the master switch stays Settings -> Payroll ->
// OT / Compensation (PayrollSettings.compensationFeatureEnabled) and is only REPORTED here as `masterEnabled`.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";

/** One row of the Type 1 table: this much extra work after the shift end earns this many minutes the next morning. */
export type CompensationAllowanceRule = {
  id: number;
  label: string;
  enabled: boolean;
  /** Minutes of work past the shift end (60 = 1 hour). */
  minExtraMinutes: number;
  /** Minutes added to the next working day's first-punch limit. */
  allowanceMinutes: number;
  sortOrder: number;
};

/** One row of the Type 2 ladder: a last punch-out before `untilMinutes` earns `shifts`. */
export type CompensationShiftRule = {
  id: number;
  label: string;
  enabled: boolean;
  /** Minutes since the OT day's midnight (a punch after midnight is 1440 + its clock minutes); null = no upper limit. */
  untilMinutes: number | null;
  /** 0.25 / 0.5 / 0.75 / 1 */
  shifts: number;
  sortOrder: number;
};

/**
 * The claim workflow (2026-11-19): from `from` on, Type 1 allowances, Type 2 OT credits and birthday credits are given only
 * after a claim (by the employee in the apps, or by HR) is approved by the employee's Department Head. The server set the
 * date once (the day the workflow started); a save may move it LATER only (never earlier than `minFrom`, never cleared), so
 * days before it keep the old rules. An older backend sends none.
 */
export type CompensationClaimsInfo = {
  from: string | null;
  /** "19 Nov 2026": the server's own words for `from`. Absent on an older backend. */
  fromText?: string | null;
  /**
   * The earliest date a save may move `from` to (YYYY-MM-DD): the later of the saved date and today. Absent on an older
   * backend (which then takes the same rule: never earlier than the saved date or today).
   */
  minFrom?: string | null;
  /** The server's explanation of the date. */
  help?: string;
  /** From this day (1 Nov 2026) OT is placed on a chosen date and Type 1 is no longer automatic (2026-11-30, read-only).
   *  Absent on an older backend. */
  otClaimsFrom?: string | null;
  /** "1 Nov 2026": the server's own words for `otClaimsFrom`. */
  otClaimsFromText?: string | null;
};

/** The four kinds of compensation the claim window applies to (2026-12-01). */
export type CompensationExpiryTypes = {
  otAllowance: boolean;
  otShift: boolean;
  holidayWork: boolean;
  balance: boolean;
};

/**
 * Claim window & expiry (owner brief 2026-12-01): compensation earned on day E can be requested and used only inside its
 * window, then it expires. `validity` "month" = the month it was earned (an earning on or after `carryFromDay` runs to
 * `carryUntilDay` of the next month while `carryForwardEnabled`); "days" = `validityDays` after it was earned.
 * `useDayInWindow`: the day it is used on must be inside the window too. `pendingStaysValid`: a request sent in time stays
 * valid until it is decided. `appliesFrom`: only compensation earned from that day (null = everything). `note` and
 * `examples` are read-only (the examples are worked out for the SAVED values). Absent on an older backend.
 */
export type CompensationExpirySettings = {
  enabled: boolean;
  validity: "month" | "days";
  validityDays: number;
  /** The claim deadline (2026-12-02): compensation earned in a month can be requested until this day of the next month
   *  (0 = the end of the earned month). 0..28, 8 by default. Absent on an older backend. */
  claimUntilDay?: number;
  carryForwardEnabled: boolean;
  carryFromDay: number;
  carryUntilDay: number;
  useDayInWindow: boolean;
  pendingStaysValid: boolean;
  types: CompensationExpiryTypes;
  appliesFrom: string | null;
  // ── read-only (the server ignores them on a save) ──
  /** The server's words for each kind ({otAllowance: "OT allowance (Type 1)", ...}). */
  typeLabels?: Record<string, string> | null;
  /** The saved rule in one sentence. */
  ruleText?: string | null;
  /** "Changes apply from the moment they are saved. Compensation that already expired is never restored ..." */
  note?: string | null;
  help?: string | null;
  /** Worked out by the server for the SAVED values, from this month's days. */
  examples?: {
    earned: string;
    useBy: string;
    usableFrom?: string | null;
    usableUntil?: string | null;
    claimBy?: string | null;
    label?: string | null;
  }[];
};

/** What a save sends of it (the read-only `note` / `examples` never). */
export type CompensationExpiryInput = Partial<
  Omit<CompensationExpirySettings, "note" | "examples" | "types" | "typeLabels" | "ruleText" | "help">
> & {
  types?: Partial<CompensationExpiryTypes>;
};

/** One entry of the quarters rule's dated history. */
export type QuarterRuleHistoryEntry = { from: string | null; on: boolean };

export type CompensationSettings = {
  /** Settings -> Payroll -> OT / Compensation: while it is off none of the features below acts. */
  masterEnabled: boolean;
  allowance: { enabled: boolean; effectiveFrom: string | null };
  shift: {
    enabled: boolean;
    minExtraMinutes: number;
    relaxationEnabled: boolean;
    payEnabled: boolean;
    /**
     * Staff OT credit by quarters of the employee's own working shift (rounded down, at most 1.00) instead of the
     * last-punch ladder. Absent on an older backend.
     */
    quarterRule?: boolean;
    /**
     * When the quarters rule was on / off: a day follows the entry in force on it (`from` null = since the claims date),
     * so a change never re-detects an earlier day. Read-only; absent on an older backend, empty while never changed.
     */
    quarterRuleHistory?: QuarterRuleHistoryEntry[];
  };
  /** Absent on an older backend. */
  claims?: CompensationClaimsInfo | null;
  /** The OT claims date (2026-11-30) if a server sends it at the top level (the backend sends `claims.otClaimsFrom`). */
  otClaimsFrom?: string | null;
  /** Claim window & expiry (2026-12-01). Absent on an older backend. */
  expiry?: CompensationExpirySettings | null;
  windows: { enabled: boolean };
  holidayWork: { enabled: boolean };
  birthday: { enabled: boolean; effectiveFrom: string | null };
  allowanceRules: CompensationAllowanceRule[];
  shiftRules: CompensationShiftRule[];
  updatedBy: string | null;
  updatedAt: string | null;
};

/**
 * What a save sends: the same body minus the read-only keys (`claims` only when its date is moved). A top-level group that is left out is left alone; the
 * two rule arrays REPLACE the whole set (a row with an `id` is updated, a row without one is created, an id that is
 * missing is deleted).
 */
export type CompensationSettingsInput = {
  allowance?: { enabled?: boolean; effectiveFrom?: string | null };
  shift?: {
    enabled?: boolean;
    minExtraMinutes?: number;
    relaxationEnabled?: boolean;
    payEnabled?: boolean;
    quarterRule?: boolean;
  };
  windows?: { enabled?: boolean };
  holidayWork?: { enabled?: boolean };
  birthday?: { enabled?: boolean; effectiveFrom?: string | null };
  /** Moves the claims date LATER (the server refuses an earlier date or a blank one with a 400 and its reason). */
  claims?: { from?: string };
  /** Claim window & expiry (2026-12-01); sent only when the server reports the block. */
  expiry?: CompensationExpiryInput;
  allowanceRules?: (Omit<CompensationAllowanceRule, "id"> & { id?: number })[];
  shiftRules?: (Omit<CompensationShiftRule, "id"> & { id?: number })[];
};

const SETTINGS_PATH = "/api/compensation/settings";
const CONFIG_PATH = "/api/compensation/config";

export const getCompensationSettingsQueryKey = () => [SETTINGS_PATH] as const;
export const getCompensationConfigQueryKey = () => [CONFIG_PATH] as const;

/** The Settings tab's own read (needs the Settings -> Compensation permission). */
export const useCompensationSettings = () =>
  useQuery<CompensationSettings>({
    queryKey: getCompensationSettingsQueryKey(),
    queryFn: () => customFetch<CompensationSettings>(SETTINGS_PATH),
  });

/** The same body for the Compensation page (needs only the Compensation page permission; read-only). */
export const useCompensationConfig = () =>
  useQuery<CompensationSettings>({
    queryKey: getCompensationConfigQueryKey(),
    queryFn: () => customFetch<CompensationSettings>(CONFIG_PATH),
  });

/** What a save gives back: the settings as they now are, and the server's warnings about the result (plain sentences). */
export type CompensationSaveResult = { settings: CompensationSettings; warnings: string[] };

/**
 * Saves the tab and returns the settings as they now are (the server fills in the ids of new rows, today's date for a
 * feature switched on again, and the order of the rows) with its warnings. The server answers a save with the new body plus
 * `warnings`; an answer without the body is followed by a read. Every other Compensation query is marked stale so an open
 * Compensation page re-reads what the new rules suggest.
 */
export const useUpdateCompensationSettings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: CompensationSettingsInput): Promise<CompensationSaveResult> => {
      const answer = await customFetch<(Partial<CompensationSettings> & { warnings?: unknown }) | null>(SETTINGS_PATH, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      const warnings = Array.isArray(answer?.warnings)
        ? answer.warnings.filter((w): w is string => typeof w === "string")
        : [];
      if (answer && Array.isArray(answer.allowanceRules) && Array.isArray(answer.shiftRules)) {
        const { warnings: _warnings, ...settings } = answer as CompensationSettings & { warnings?: unknown };
        return { settings, warnings };
      }
      return { settings: await customFetch<CompensationSettings>(SETTINGS_PATH), warnings };
    },
    onSuccess: ({ settings }) => {
      queryClient.setQueryData(getCompensationSettingsQueryKey(), settings);
      return queryClient.invalidateQueries({
        predicate: (q) => {
          const head = q.queryKey[0];
          return typeof head === "string" && head.startsWith("/api/compensation") && head !== SETTINGS_PATH;
        },
      });
    },
  });
};
