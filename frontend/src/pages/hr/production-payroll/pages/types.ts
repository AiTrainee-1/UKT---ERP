import type { CyclePeriod, PayCycle, ProductionPeriodPagesStatus } from "@/lib/api-client/custom-hooks";

/**
 * What a Production Payroll cycle page's Payroll tab gives each sub-page (This Period, Hold, New Joiners, Skipped, Not
 * Included, Moved out, Rules). The page's state lives in the address: a sub-page keeps its own filters there (prefixed,
 * e.g. "h" for Hold) and updates them with ONE setUrl patch per change (two calls in one handler lose the first).
 */
export type ProductionSubPageProps = {
  cycle: PayCycle;
  period: CyclePeriod;
  /** "2 Feb - 8 Feb 2026" */
  periodLabel: string;
  /** "Weekly 2 Feb - 8 Feb 2026" (the cycle and the period: what the dialogs and notes name). */
  label: string;
  /** The period's workflow status (open / confirmed / finalized / paid, and what this login may do); undefined while loading. */
  status: ProductionPeriodPagesStatus | undefined;
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
};
