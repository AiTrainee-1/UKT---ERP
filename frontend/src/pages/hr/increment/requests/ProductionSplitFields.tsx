import { CheckCircle2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PRODUCTION_OTHERS, checkProductionSplit } from "@/lib/production-split";
import { rupees, type SplitKey, type SplitValues } from "@/lib/salary-split";
import { cn } from "@/lib/utils";

/**
 * A production rate's split (lib/production-split.ts): Basic and the optional others, which must add up to the rate per
 * shift exactly. Descriptive only: production pay is still shifts worked × the rate.
 */
export default function ProductionSplitFields({
  rate,
  values,
  onChange,
  onReset,
  testId = "production-split",
}: {
  rate: string;
  values: SplitValues;
  onChange: (key: SplitKey, value: string) => void;
  /** Put the whole rate back in Basic. */
  onReset: () => void;
  testId?: string;
}) {
  const check = checkProductionSplit(rate, values);
  const haveRate = check.ratePaise !== null && check.ratePaise > 0;
  const field = (key: SplitKey, label: string) => (
    <div key={key} className="space-y-1">
      <Label className="text-xs" htmlFor={`psplit-${key}`}>
        {label} (₹)
      </Label>
      <Input
        id={`psplit-${key}`}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={values[key]}
        onChange={(e) => onChange(key, e.target.value)}
        aria-invalid={haveRate && check.fieldErrors[key] ? true : undefined}
        data-testid={`psplit-input-${key}`}
      />
      {haveRate && check.fieldErrors[key] && (
        <p className="text-[11px] text-red-600" role="alert">
          {check.fieldErrors[key]}
        </p>
      )}
    </div>
  );
  return (
    <div
      className={cn(
        "space-y-3 rounded-xl border p-3.5",
        haveRate && !check.ok ? "border-red-300 bg-red-50/40" : "border-border bg-muted/20",
      )}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-muted-foreground">Basic and other components</p>
        <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onReset}>
          <RotateCcw size={12} aria-hidden /> All in Basic
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {field("basic", "Basic")}
        {PRODUCTION_OTHERS.map((f) => field(f.key, f.label))}
      </div>
      <div
        className={cn(
          "flex items-center justify-between rounded-lg px-3 py-2 text-xs font-semibold",
          !haveRate
            ? "bg-muted text-muted-foreground"
            : check.ok
              ? "bg-green-50 text-green-800"
              : "bg-red-100 text-red-800",
        )}
        data-testid={`${testId}-total`}
      >
        <span>Total {haveRate ? `(must be ${rupees(check.ratePaise!)})` : ""}</span>
        <span className="flex items-center gap-1.5 tabular-nums">
          {rupees(check.sumPaise)}
          {haveRate &&
            (check.ok ? (
              <CheckCircle2 size={13} aria-hidden />
            ) : (
              check.difference !== 0 && (
                <span className="font-medium">
                  — {rupees(Math.abs(check.difference))} {check.difference < 0 ? "over" : "short"}
                </span>
              )
            ))}
        </span>
      </div>
    </div>
  );
}
