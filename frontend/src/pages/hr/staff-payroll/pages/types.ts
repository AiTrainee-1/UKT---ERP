import type { PayrollMonthStatus } from "@/lib/api-client/custom-hooks";

/**
 * What the Staff Payroll -> Payroll tab gives each sub-page (This Month, Hold, New Joiners, Skipped, Not Included, Rules).
 * The page's state lives in the address: a sub-page keeps its own filters there (prefix them, e.g. "h" for Hold) and
 * updates them with ONE setUrl patch per change (two calls in one handler lose the first).
 */
export type StaffSubPageProps = {
  month: number;
  year: number;
  /** "November 2026" */
  periodLabel: string;
  /** The month's workflow status (open / confirmed / finalized / paid, and what this login may do); undefined while loading. */
  status: PayrollMonthStatus | undefined;
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
};
