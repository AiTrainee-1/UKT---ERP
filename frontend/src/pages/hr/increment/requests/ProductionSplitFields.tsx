import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  OTHERS_LABEL,
  OVERALL_LABEL,
  PRODUCTION_PAY_HINT,
  SHIFT_SALARY_LABEL,
  checkProductionSplit,
  type ProductionSplitKey,
  type ProductionSplitValues,
} from "@/lib/production-split";
import { rupees } from "@/lib/salary-split";
import { cn } from "@/lib/utils";

/**
 * A production worker's salary structure (lib/production-split.ts, owner 2026-12-05): the Per-Day Shift Salary and Others
 * typed in, and the Overall Shift Salary they make (= what one shift pays) shown live. Production pay is earned shifts ×
 * the Overall Shift Salary; PF / ESI are worked out on the Per-Day Shift Salary part only.
 */
export default function ProductionSplitFields({
  values,
  onChange,
  showErrors = false,
  hint = true,
  labelPrefix = "",
  labelClassName = "text-xs",
  idPrefix = "psplit",
  testId = "production-split",
  className,
}: {
  values: ProductionSplitValues;
  onChange: (key: ProductionSplitKey, value: string) => void;
  /** Show every problem (after a Save was tried); otherwise only a box holding something that is not an amount. */
  showErrors?: boolean;
  /** The one-line "Pay = earned shifts × ..." note under the boxes. */
  hint?: boolean;
  /** Put before each label ("New " on the raise form). */
  labelPrefix?: string;
  labelClassName?: string;
  idPrefix?: string;
  testId?: string;
  className?: string;
}) {
  const check = checkProductionSplit(values);
  const errorOf = (key: ProductionSplitKey) => {
    const e = check.fieldErrors[key];
    if (!e) return null;
    return showErrors || String(values[key] ?? "").trim() ? e : null;
  };
  const field = (key: ProductionSplitKey, label: string, required: boolean) => {
    const error = errorOf(key);
    return (
      <div className="space-y-1">
        <Label className={labelClassName} htmlFor={`${idPrefix}-${key}`}>
          {labelPrefix}
          {label} (₹){required ? " *" : ""}
        </Label>
        <Input
          id={`${idPrefix}-${key}`}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder={key === "others" ? "0" : "e.g. 350"}
          value={values[key]}
          onChange={(e) => onChange(key, e.target.value)}
          aria-invalid={error ? true : undefined}
          data-testid={`${testId}-${key}`}
        />
        {error && (
          <p className="text-[11px] text-red-600" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  };
  return (
    <div className={cn("space-y-2", className)} data-testid={testId}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {field("shiftSalary", SHIFT_SALARY_LABEL, true)}
        {field("others", OTHERS_LABEL, false)}
        <div className="space-y-1">
          <p className={cn("font-medium leading-none", labelClassName)}>
            {labelPrefix}
            {OVERALL_LABEL} (₹)
          </p>
          <div
            className="flex h-9 items-center justify-between gap-2 rounded-md border border-dashed bg-muted/40 px-3 text-sm"
            aria-live="polite"
            data-testid={`${testId}-overall`}
          >
            <span className="font-semibold tabular-nums text-slate-900">
              {check.overallPaise !== null ? rupees(check.overallPaise) : "—"}
            </span>
            <span className="text-[11px] text-muted-foreground">a shift</span>
          </div>
        </div>
      </div>
      {hint && <p className="text-[11px] text-muted-foreground">{PRODUCTION_PAY_HINT}</p>}
    </div>
  );
}
