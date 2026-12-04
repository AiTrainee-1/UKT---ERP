import { Chip } from "@/components/payroll/kit/parts";
import type { PeriodState } from "@/lib/api-client/custom-hooks";
import { PERIOD_STATE_META } from "./period-workflow";

/** The period's state as a chip (page header): Not generated / Generated / Confirmed / Payroll Done / Paid. */
export function PeriodStateChip({ state, testId }: { state: PeriodState; testId?: string }) {
  const meta = PERIOD_STATE_META[state];
  return (
    <span data-testid={testId} data-state={state}>
      <Chip tone={meta.tone} title={meta.hint}>
        {meta.label}
      </Chip>
    </span>
  );
}
