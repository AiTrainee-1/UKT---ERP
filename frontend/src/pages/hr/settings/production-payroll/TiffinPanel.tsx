import { useMemo, useState } from "react";
import { Link } from "wouter";
import { CalendarCheck, Soup } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import {
  useSaveTiffinSettings,
  useTiffinSettings,
  type TiffinCategory,
  type TiffinRule,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { PreviewCard, PreviewLine, SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { PRODUCTION_SECTIONS, productionText } from "../ProductionPayrollTab.meta";
import { saveErrorText, useDraft } from "../payroll/form";
import { formatRupees } from "../payroll/preview";
import { BranchNotice, NumberInput, StickySave } from "../payroll/ui";
import { Tile } from "./CycleCard";

const block = (id: string) => ({ id, ...productionText(id) });

const CATEGORIES: { value: TiffinCategory; label: string; hint: string }[] = [
  { value: "weekly", label: "Weekly", hint: "Workers paid every week" },
  { value: "biweekly", label: "BiWeekly", hint: "Workers paid every 2 weeks" },
  { value: "monthly", label: "Monthly", hint: "Workers paid every 4 weeks" },
];

/** The brief's example week: the shifts earned on five days. */
const EXAMPLE_SHIFTS = [1, 2, 2.5, 3, 1.5];

export type TiffinForm = {
  enabled: boolean;
  minShifts: string;
  amountPerDay: string;
  /** The categories in their fixed order, joined by commas (so the draft compares them as one value). */
  categories: string;
};

export function tiffinForm(rule: TiffinRule | undefined): TiffinForm {
  return {
    enabled: rule?.enabled ?? true,
    minShifts: (rule?.minShifts ?? 2).toFixed(2),
    amountPerDay: (rule?.amountPerDay ?? 30).toFixed(2),
    categories: (rule?.categories ?? ["weekly", "biweekly", "monthly"]).join(","),
  };
}

export const categoriesOf = (form: TiffinForm): TiffinCategory[] =>
  CATEGORIES.map((c) => c.value).filter((c) => form.categories.split(",").includes(c));

const DECIMALS_2 = /^\d+(\.\d{1,2})?$/;

/** The server's checks (production_tiffin.parse_rule), so a value is refused before it is sent. */
export function tiffinErrors(form: TiffinForm): Partial<Record<keyof TiffinForm, string>> {
  const errors: Partial<Record<keyof TiffinForm, string>> = {};
  const min = form.minShifts.trim();
  if (!DECIMALS_2.test(min)) errors.minShifts = "Enter the shifts as a number with at most 2 decimals (for example 2).";
  else if (Number(min) < 0.25 || Number(min) > 3)
    errors.minShifts = "Between 0.25 and 3.00 (a day earns at most 3 shifts).";
  const amount = form.amountPerDay.trim();
  if (!DECIMALS_2.test(amount)) errors.amountPerDay = "Enter an amount in rupees with at most 2 decimals.";
  else if (Number(amount) <= 0 || Number(amount) > 10000) errors.amountPerDay = "More than ₹0 and at most ₹10,000.";
  if (form.enabled && categoriesOf(form).length === 0)
    errors.categories = "Choose at least one pay category, or turn the Tiffin Allowance off.";
  return errors;
}

/**
 * Settings -> Production Payroll -> Tiffin Allowance (owner 2026-12-05): the company's one rule, saved on its own
 * (PUT /api/production-tiffin-settings). A production worker earns the amount for every day whose earned shifts reach the
 * minimum; it is added to the pay outside the gross (PF / ESI and the bonus stay on the wages). Saving changes no payroll:
 * a draft week picks the rule up when it is generated again, a finalized or paid week keeps what it paid. A branch login
 * sees the rule but cannot change it.
 */
export function TiffinPanel({ readOnly }: { readOnly: boolean }) {
  const { toast } = useToast();
  const { data, isLoading, isError, refetch } = useTiffinSettings();
  const save = useSaveTiffinSettings();
  const saved = useMemo(() => tiffinForm(data?.rule), [data]);
  const draft = useDraft(saved);
  const [saving, setSaving] = useState(false);
  const { form, set } = draft;
  const locked = readOnly || data?.canEdit === false;
  const errors = tiffinErrors(form);
  const invalid = Object.keys(errors).length > 0;

  const minShifts = Number(form.minShifts) || 0;
  const amount = Number(form.amountPerDay) || 0;
  const example = EXAMPLE_SHIFTS.map((shifts) => ({
    shifts,
    earns: form.enabled && !errors.minShifts && shifts >= minShifts,
  }));
  const exampleTotal = example.filter((d) => d.earns).length * (errors.amountPerDay ? 0 : amount);

  const toggleCategory = (value: TiffinCategory, on: boolean) => {
    const now = new Set(categoriesOf(form));
    if (on) now.add(value);
    else now.delete(value);
    set(
      "categories",
      CATEGORIES.map((c) => c.value)
        .filter((c) => now.has(c))
        .join(","),
    );
  };

  const onSave = async () => {
    setSaving(true);
    try {
      await save.mutateAsync({
        enabled: form.enabled,
        minShifts: form.minShifts.trim(),
        amountPerDay: form.amountPerDay.trim(),
        categories: categoriesOf(form),
      });
      draft.discard();
      toast({
        title: "Tiffin Allowance saved",
        description:
          "Draft weeks pick it up when they are generated again; finalized and paid weeks keep what they paid.",
      });
    } catch (err) {
      toast({ title: "Failed to save the Tiffin Allowance", description: saveErrorText(err), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-3" data-testid="tiffin-settings-loading">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800">
        Could not load the Tiffin Allowance settings.
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const card = "rounded-xl border border-slate-200 bg-white p-4 sm:p-5";
  const updated = data.rule.updatedAt
    ? `Saved ${new Date(data.rule.updatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}${
        data.rule.updatedBy ? ` by ${data.rule.updatedBy}` : ""
      }`
    : "Never saved: the company's rule is in use (on, 2.00 shifts, ₹30 a day, every category)";

  return (
    <div className="space-y-4" data-testid="production-tiffin-settings">
      {data.canEdit === false && (
        <BranchNotice>
          The Tiffin Allowance is one rule for the whole company: you see it here, an administrator changes it.
        </BranchNotice>
      )}

      <ul className="grid gap-3 sm:grid-cols-3" data-testid="tiffin-glance">
        <li className="flex min-w-0">
          <Tile
            label="Tiffin Allowance"
            value={form.enabled ? "On" : "Off"}
            tone={form.enabled ? "accent" : "plain"}
            sub={updated}
          />
        </li>
        <li className="flex min-w-0">
          <Tile
            label="A day earns it with"
            value={`${errors.minShifts ? form.minShifts : minShifts.toFixed(2)} shifts or more`}
            sub="The shifts the day earned, as the wages pay them (a day still in progress earns nothing)."
          />
        </li>
        <li className="flex min-w-0">
          <Tile
            label="Amount per day"
            value={errors.amountPerDay ? form.amountPerDay : formatRupees(amount)}
            sub={
              <Link
                href="/hr/production-payroll/weekly"
                className="font-semibold text-[#006496] hover:underline"
                data-view-safe
              >
                See it on the Tiffin Allowance tab
              </Link>
            }
          />
        </li>
      </ul>
      {draft.dirty && (
        <p className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
          The cards show your changes, which are not saved yet
        </p>
      )}

      <SettingsSection
        icon={Soup}
        title={PRODUCTION_SECTIONS.tiffin}
        purpose="A fixed amount for every day a production worker earns the minimum shifts (a day worker who stays on into the night). It is added to the pay automatically when the payroll is generated."
        usedBy={[
          { label: "Weekly payroll", to: "/hr/production-payroll/weekly" },
          { label: "BiWeekly payroll", to: "/hr/production-payroll/biweekly" },
          { label: "Monthly payroll", to: "/hr/production-payroll/monthly" },
        ]}
        testId="production-tiffin-section"
      >
        <SettingBlock
          {...block("tiffin-enabled")}
          labelFor="tiffin-enabled-input"
          defaultText="On"
          className={cn(card, "mt-3")}
          affects={[
            {
              where: "Production Payroll",
              what: "Generate adds the allowance to each worker's pay, payslip, salary statement and bank file.",
              to: "/hr/production-payroll/weekly",
            },
          ]}
        >
          <div className="flex items-center gap-3">
            <Switch
              id="tiffin-enabled-input"
              checked={form.enabled}
              onCheckedChange={(v) => set("enabled", v)}
              disabled={locked}
              data-testid="tiffin-enabled-switch"
            />
            <span className="text-sm font-medium text-slate-700">
              {form.enabled ? "Paid on every generated production payroll" : "Not paid"}
            </span>
          </div>
        </SettingBlock>

        <SettingBlock
          {...block("tiffin-min-shifts")}
          labelFor="tiffin-min-shifts-input"
          defaultText="2.00 shifts"
          className={cn(card, "mt-3")}
          preview={
            <PreviewCard scenario="One worker's week: the shifts each day earned.">
              {example.map((d, i) => (
                <PreviewLine
                  key={i}
                  label={`Day ${i + 1}: ${d.shifts.toFixed(2)} shifts`}
                  result={d.earns && !errors.amountPerDay ? formatRupees(amount) : "₹0"}
                />
              ))}
              <PreviewLine label="Tiffin Allowance for the week" result={formatRupees(exampleTotal)} />
            </PreviewCard>
          }
        >
          <NumberInput
            id="tiffin-min-shifts-input"
            value={form.minShifts}
            onChange={(v) => set("minShifts", v)}
            unit="shifts"
            placeholder="2"
            error={errors.minShifts}
            hint="A day that earns at least this many shifts earns the allowance (0.25 to 3.00)."
            disabled={locked}
          />
        </SettingBlock>

        <SettingBlock
          {...block("tiffin-amount")}
          labelFor="tiffin-amount-input"
          defaultText="₹30"
          className={cn(card, "mt-3")}
        >
          <NumberInput
            id="tiffin-amount-input"
            value={form.amountPerDay}
            onChange={(v) => set("amountPerDay", v)}
            prefix="₹"
            placeholder="30"
            error={errors.amountPerDay}
            hint="Paid once for each day that earns it, never twice for the same day."
            disabled={locked}
          />
        </SettingBlock>

        <SettingBlock {...block("tiffin-categories")} defaultText="All three" className={cn(card, "mt-3")}>
          <div className="space-y-2" role="group" aria-label="Pay categories">
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((c) => {
                const on = categoriesOf(form).includes(c.value);
                return (
                  <label
                    key={c.value}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm",
                      on ? "border-[#9cc3dc] bg-[#eff6fb] text-slate-900" : "border-slate-200 bg-white text-slate-600",
                      locked && "cursor-not-allowed opacity-70",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[#006496]"
                      checked={on}
                      disabled={locked}
                      onChange={(e) => toggleCategory(c.value, e.target.checked)}
                      data-testid={`tiffin-category-${c.value}`}
                    />
                    <span className="font-semibold">{c.label}</span>
                    <span className="hidden text-xs text-slate-500 sm:inline">{c.hint}</span>
                  </label>
                );
              })}
            </div>
            {errors.categories && (
              <p role="alert" className="text-xs font-medium text-red-600">
                {errors.categories}
              </p>
            )}
          </div>
        </SettingBlock>

        <SettingBlock {...block("tiffin-history")} className={cn(card, "mt-3")}>
          <p className="flex items-start gap-2 text-sm text-slate-600">
            <CalendarCheck size={15} className="mt-0.5 shrink-0 text-slate-400" />
            Saving changes no payroll by itself. Generate a draft week again to apply the new rule to it; the Tiffin
            Allowance tab marks the workers whose draft holds a different amount.
          </p>
        </SettingBlock>
      </SettingsSection>

      <StickySave
        dirty={draft.dirty}
        saving={saving}
        onSave={() => void onSave()}
        onDiscard={draft.discard}
        saveLabel="Save Tiffin Allowance"
        disabled={locked || invalid || saving || !draft.dirty}
        hint={invalid ? "Fix the values marked in red first." : undefined}
      />
    </div>
  );
}
