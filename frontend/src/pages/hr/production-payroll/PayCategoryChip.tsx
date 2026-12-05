import { Chip } from "@/components/payroll/kit/parts";
import type { PayCategory } from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { PAY_CATEGORY_LABEL, categoryPaidWhere } from "./this-period/logic";

const TONE: Record<PayCategory, Tone> = {
  weekly: "caution",
  biweekly: "info",
  monthly: "accent",
  unassigned: "danger",
};

/**
 * A worker's pay category as a chip (2026-12-04): Weekly / BiWeekly / Monthly / No pay category, with which page pays
 * them on hover. Nothing when the server did not say (an older answer).
 */
export function PayCategoryChip({ category, testId }: { category: PayCategory | null | undefined; testId?: string }) {
  if (!category) return null;
  return (
    <span data-testid={testId} data-category={category} title={categoryPaidWhere(category)}>
      <Chip tone={TONE[category]}>{PAY_CATEGORY_LABEL[category]}</Chip>
    </span>
  );
}
