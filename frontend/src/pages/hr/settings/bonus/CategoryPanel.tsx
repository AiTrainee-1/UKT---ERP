import { useMemo, useState } from "react";
import { Factory, Users } from "lucide-react";
import { inr2 } from "@/components/payroll/kit/format";
import { Switch } from "@/components/ui/switch";
import type { BonusSettingsResponse } from "@/pages/hr/bonus/api";
import { BASE_LABEL, MONTHS, ROUNDING_LABEL } from "@/pages/hr/bonus/logic";
import { bonusPath, PAGE_TITLE, type BonusCategory } from "@/pages/hr/bonus/routes";
import { PreviewCard, PreviewLine, SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { BONUS_SECTIONS, bonusText, ID_PREFIX } from "../BonusTab.meta";
import { numberOr, RANGES, useDraft } from "../payroll/form";
import { bonusFor, formatPaise, formatPercent, formatYearMonth, fyLabelFor, fyMonths } from "../payroll/preview";
import { ConfirmChanges, NumberInput, SelectInput, StickySave } from "../payroll/ui";
import {
  actWarning,
  BASE_CHOICES,
  changesOf,
  DAYS_RULE,
  errorsOf,
  formOf,
  hasErrors,
  payloadOf,
  type BonusForm,
} from "./form";

const months = (n: number, pay: number) => Array.from({ length: n }, () => pay);

/** The made-up worker each page's examples are about. */
const EXAMPLE: Record<BonusCategory, { label: string; slips: number; pay: number; low: number }> = {
  staff: { label: "A staff member with Basic ₹10,000.00 on 12 payslips", slips: 12, pay: 10_000, low: 6_000 },
  // every production payslip is one week's pay (the 2026-12-04 production payroll redesign): 52 a year
  production: { label: "A worker paid weekly, 52 payslips of ₹3,600.00", slips: 52, pay: 3_600, low: 2_400 },
};

/**
 * Settings -> Bonus -> one category ("Staff bonus settings" or "Production bonus settings"): every rule the category's
 * bonus page follows, each explained with a live example from the values on screen, and one Save that sends only what
 * changed (the server logs each change old -> new). Nothing here touches the other category.
 */
export function CategoryPanel({
  category,
  data,
  readOnly,
  saving,
  onSave,
}: {
  category: BonusCategory;
  data: BonusSettingsResponse;
  readOnly: boolean;
  saving: boolean;
  onSave: (changes: ReturnType<typeof payloadOf>) => Promise<boolean>;
}) {
  const saved = useMemo(() => formOf(data.settings), [data.settings]);
  const draft = useDraft<BonusForm>(saved);
  const { form, set } = draft;
  const errors = errorsOf(form, saved);
  const invalid = hasErrors(errors);
  const warning = actWarning(form);
  const [confirming, setConfirming] = useState(false);
  const id = (name: string) => `${ID_PREFIX[category]}-${name}`;
  const block = (name: string) => ({ id: id(name), ...bonusText(id(name)) });
  const own = new Set<string>(data.branchOwn);
  const ownNote = (key: string) =>
    data.scope === "branch" && own.has(key) ? (
      <p className="text-[11px] font-semibold text-amber-700" data-testid={`bonus-own-${key}`}>
        Your branch's own value (the company's is{" "}
        {key === "wageCeiling" || key === "eligibilityCeiling"
          ? inr2(Number(data.company[key]))
          : String(data.company[key as keyof typeof data.company])}
        )
      </p>
    ) : null;

  const value = (key: "percent" | "wageCeiling" | "eligibilityCeiling") =>
    numberOr(form[key], RANGES[key === "percent" ? "percent" : "amount"], Number(saved[key]) || 0);
  const percent = value("percent");
  const wageCeiling = value("wageCeiling");
  const eligibility = value("eligibilityCeiling");
  const minDays = numberOr(form.minDaysWorked, DAYS_RULE, Number(saved.minDaysWorked) || 0);
  const fyStart = Number(form.fyStartMonth) || 4;
  const rules = { wageCeiling, eligibilityCeiling: eligibility, percent };
  const ex = EXAMPLE[category];
  const verdict = (b: ReturnType<typeof bonusFor>) => (b.eligible ? `bonus ${formatPaise(b.amount)}` : "not eligible");
  const high = bonusFor({ ...rules, slipBasics: months(ex.slips, ex.pay) });
  const low = bonusFor({ ...rules, slipBasics: months(ex.slips, ex.low) });
  const now = new Date();
  const fyNow = fyLabelFor(now.getFullYear(), now.getMonth() + 1, fyStart);
  const fy = fyMonths(fyNow, fyStart);
  const rounded = { paise: 462.78, rupee: 463, rupee_up: 463 }[form.rounding];
  const who = category === "staff" ? "staff member" : "production worker";
  const page = PAGE_TITLE[category];
  const affects = (what: string) => [{ where: page, what, to: bonusPath(category) }];
  const changes = changesOf(category, draft.changed, saved, form);

  const save = async () => {
    if (await onSave(payloadOf(form, draft.changed))) draft.discard();
  };

  return (
    <div className="space-y-4" data-testid={`bonus-settings-${category}`}>
      <SettingsSection
        icon={category === "staff" ? Users : Factory}
        title={BONUS_SECTIONS[category]}
        purpose={`How the ${page.toLowerCase()} page works out each ${who}'s statutory bonus for a financial year (Payment of Bonus Act, 1965). Nothing is paid by itself: HR previews the figures and writes the register with Generate there. The other category is never affected.`}
        usedBy={[
          { label: page, to: bonusPath(category) },
          { label: "Bonus management", to: "/hr/bonus" },
          { label: "Full and final settlement" },
        ]}
        testId={`bonus-section-${category}`}
      >
        <SettingBlock
          {...block("percent")}
          labelFor={`${id("percent")}-input`}
          defaultText="8.33%"
          affects={affects(
            "bonus = the year's bonus wage x this rate, in the preview and when Generate writes the register (each row keeps the rate it was generated with).",
          )}
          note="Generating a year again updates its rows with the rate of that moment; a row already marked Paid is never changed."
          preview={
            <PreviewCard
              scenario={`${ex.label}, wage ceiling ${inr2(wageCeiling)}, eligibility limit ${inr2(eligibility)}, rate ${formatPercent(percent)}.`}
            >
              <PreviewLine label={`Pay ${inr2(ex.pay)} a payslip`} result={verdict(high)} />
              <PreviewLine label={`Pay ${inr2(ex.low)} a payslip`} result={verdict(low)} />
            </PreviewCard>
          }
        >
          <NumberInput
            id={`${id("percent")}-input`}
            value={form.percent}
            onChange={(v) => set("percent", v)}
            unit="%"
            error={errors.percent}
            hint={`Between ${form.minPercent || "?"}% and ${form.maxPercent || "?"}% (the band below). Up to 2 decimals.`}
            disabled={readOnly}
          />
          {warning && !errors.percent && (
            <p
              className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800"
              data-testid={`${id("act-warning")}`}
            >
              {warning}
            </p>
          )}
          {ownNote("percent")}
        </SettingBlock>

        <SettingBlock {...block("band")} labelFor={`${id("band")}-min`} defaultText="8.33% to 20%">
          <div className="flex flex-wrap items-start gap-4">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-slate-500">Lowest</span>
              <NumberInput
                id={`${id("band")}-min`}
                value={form.minPercent}
                onChange={(v) => set("minPercent", v)}
                unit="%"
                error={errors.minPercent}
                disabled={readOnly}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${id("band")}-max`} className="block text-[11px] font-semibold text-slate-500">
                Highest
              </label>
              <NumberInput
                id={`${id("band")}-max`}
                value={form.maxPercent}
                onChange={(v) => set("maxPercent", v)}
                unit="%"
                error={errors.maxPercent}
                disabled={readOnly}
              />
            </div>
          </div>
          {ownNote("minPercent")}
          {ownNote("maxPercent")}
        </SettingBlock>

        <SettingBlock
          {...block("wage-ceiling")}
          labelFor={`${id("wage-ceiling")}-input`}
          defaultText="₹7,000.00"
          affects={affects(
            `a ${who}'s bonus wage = the sum, over the year's payslips, of the smaller of each payslip's wage and this ceiling.`,
          )}
          note={
            category === "staff"
              ? "Applied per payslip: a staff member has 12 monthly payslips a year, each capped separately."
              : "Applied per payslip: every production payslip is one week's pay, so a worker has about 52 a year, each capped separately."
          }
          preview={
            <PreviewCard scenario={`Rate ${formatPercent(percent)}, ceiling ${inr2(wageCeiling)}.`}>
              <PreviewLine
                label={`${ex.slips} payslips of ${inr2(ex.pay)}`}
                result={`wage ${formatPaise(high.base)}`}
              />
              <PreviewLine label={`${ex.slips} payslips of ${inr2(ex.low)}`} result={`wage ${formatPaise(low.base)}`} />
            </PreviewCard>
          }
        >
          <NumberInput
            id={`${id("wage-ceiling")}-input`}
            value={form.wageCeiling}
            onChange={(v) => set("wageCeiling", v)}
            prefix="₹"
            unit="per payslip"
            error={errors.wageCeiling}
            disabled={readOnly}
          />
          {ownNote("wageCeiling")}
        </SettingBlock>

        <SettingBlock
          {...block("eligibility")}
          labelFor={`${id("eligibility")}-input`}
          defaultText="₹21,000.00"
          affects={affects(
            'people above it are listed with "Monthly wage ... exceeds the ... eligibility ceiling" and skipped by Generate.',
          )}
          preview={
            <PreviewCard scenario={`Limit ${inr2(eligibility)} on the year's latest payslip wage.`}>
              {[eligibility, eligibility + 1].map((pay) => (
                <PreviewLine
                  key={pay}
                  label={`Latest payslip wage ${inr2(pay)}`}
                  result={bonusFor({ ...rules, slipBasics: [pay] }).eligible ? "eligible" : "not eligible"}
                />
              ))}
            </PreviewCard>
          }
        >
          <NumberInput
            id={`${id("eligibility")}-input`}
            value={form.eligibilityCeiling}
            onChange={(v) => set("eligibilityCeiling", v)}
            prefix="₹"
            error={errors.eligibilityCeiling}
            hint="At or below this latest wage, an employee is eligible."
            disabled={readOnly}
          />
          {ownNote("eligibilityCeiling")}
        </SettingBlock>

        <SettingBlock
          {...block("min-days")}
          labelFor={`${id("min-days")}-input`}
          defaultText="30 days, not enforced"
          affects={affects(
            "each row shows the days worked; when enforced, fewer days than this make the person not eligible (and Generate skips them).",
          )}
          note="Off keeps the figures exactly as before the split: the days are shown, nobody is left out for them."
          preview={
            <PreviewCard scenario={`Minimum ${minDays} days, ${form.enforceMinDays ? "enforced" : "not enforced"}.`}>
              <PreviewLine
                label={`Worked ${Math.max(0, minDays - 6)} days`}
                result={form.enforceMinDays ? "not eligible" : "eligible, flagged"}
                tone={form.enforceMinDays ? "bad" : "warn"}
              />
              <PreviewLine label={`Worked ${minDays} days`} result="eligible" tone="good" />
            </PreviewCard>
          }
        >
          <NumberInput
            id={`${id("min-days")}-input`}
            value={form.minDaysWorked}
            onChange={(v) => set("minDaysWorked", v)}
            unit="days"
            error={errors.minDaysWorked}
            disabled={readOnly}
          />
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <Switch
              checked={form.enforceMinDays}
              onCheckedChange={(v) => set("enforceMinDays", v)}
              disabled={readOnly}
              aria-label="Leave out employees below the minimum days"
              data-testid={`${id("enforce")}`}
            />
            Leave out employees below the minimum
          </label>
          {ownNote("minDaysWorked")}
          {ownNote("enforceMinDays")}
        </SettingBlock>

        <SettingBlock
          {...block("base")}
          labelFor={`${id("base")}-input`}
          defaultText={BASE_LABEL[category][BASE_CHOICES[category][0]]}
          affects={affects(
            "what each payslip adds to the bonus wage before the ceiling, and the wage compared with the eligibility limit.",
          )}
          note={
            category === "production"
              ? "The Basic share comes from each worker's rate split (Promotion & Increment). A worker without one counts the whole pay, and the row says so."
              : undefined
          }
          preview={
            category === "production" ? (
              <PreviewCard scenario="A weekly payslip of ₹3,000.00: 6 shifts at ₹500.00, of which Basic ₹300.00 a shift.">
                <PreviewLine
                  label="Counts towards the bonus wage"
                  result={form.base === "basic" ? "₹1,800.00 (60%)" : "₹3,000.00 (all of it)"}
                />
              </PreviewCard>
            ) : (
              <PreviewCard scenario="A staff payslip with Basic ₹10,000.00 and gross earned ₹20,000.00.">
                <PreviewLine
                  label="Counts towards the bonus wage"
                  result={form.base === "gross" ? "₹20,000.00 (gross)" : "₹10,000.00 (Basic)"}
                />
              </PreviewCard>
            )
          }
        >
          <SelectInput
            id={`${id("base")}-input`}
            value={form.base}
            onChange={(v) => set("base", v as BonusForm["base"])}
            options={BASE_CHOICES[category].map((b) => ({ value: b, label: BASE_LABEL[category][b] }))}
            disabled={readOnly}
          />
          {ownNote("base")}
        </SettingBlock>

        <SettingBlock
          {...block("leavers")}
          labelFor={`${id("leavers")}-input`}
          defaultText="Off"
          affects={affects(
            "the preview, Generate and the register list them with a Left mark; a generated row also feeds their full and final settlement.",
          )}
        >
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <Switch
              id={`${id("leavers")}-input`}
              checked={form.includeLeavers}
              onCheckedChange={(v) => set("includeLeavers", v)}
              disabled={readOnly}
              data-testid={`${id("leavers")}-switch`}
            />
            {form.includeLeavers ? "Included" : "Left out"}
          </label>
          {ownNote("includeLeavers")}
        </SettingBlock>

        <SettingBlock
          {...block("fy-start")}
          labelFor={`${id("fy-start")}-input`}
          defaultText="April"
          affects={affects("which payslips make up a year, and the year the page opens on.")}
          note="Changing it re-cuts which payslips belong to a year. A register already generated keeps its amounts until Generate is run again for that year. Payroll reports and the MD portal keep the company financial year (Staff Payroll, Payroll Rules)."
          preview={
            <PreviewCard scenario={`Year starting in ${MONTHS[fyStart - 1] ?? fyStart}.`}>
              <PreviewLine label={`FY ${fyNow}`} result={`${formatYearMonth(fy[0])} - ${formatYearMonth(fy[11])}`} />
            </PreviewCard>
          }
        >
          <SelectInput
            id={`${id("fy-start")}-input`}
            value={form.fyStartMonth}
            onChange={(v) => set("fyStartMonth", v)}
            options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))}
            disabled={readOnly}
          />
          {ownNote("fyStartMonth")}
        </SettingBlock>

        <SettingBlock
          {...block("rounding")}
          labelFor={`${id("rounding")}-input`}
          defaultText={ROUNDING_LABEL.paise}
          affects={affects("every bonus amount in the preview and the register.")}
          preview={
            <PreviewCard scenario="₹5,555.55 at 8.33% = ₹462.7773.">
              <PreviewLine label="Bonus" result={`₹${rounded.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`} />
            </PreviewCard>
          }
        >
          <SelectInput
            id={`${id("rounding")}-input`}
            value={form.rounding}
            onChange={(v) => set("rounding", v as BonusForm["rounding"])}
            options={(["paise", "rupee", "rupee_up"] as const).map((r) => ({ value: r, label: ROUNDING_LABEL[r] }))}
            disabled={readOnly}
          />
          {ownNote("rounding")}
        </SettingBlock>
      </SettingsSection>

      <StickySave
        dirty={draft.dirty}
        saving={saving}
        onSave={() => setConfirming(true)}
        onDiscard={draft.discard}
        saveLabel={`Save ${BONUS_SECTIONS[category].toLowerCase()}`}
        disabled={readOnly || invalid || !draft.dirty}
        hint={invalid ? "Fix the values marked in red first." : undefined}
      />

      <ConfirmChanges
        open={confirming}
        onOpenChange={setConfirming}
        title={`Save the new ${category} bonus rules?`}
        changes={changes}
        confirmLabel="Save changes"
        onConfirm={() => void save()}
      >
        <p>
          The {page.toLowerCase()} page's figures follow them at once. A register already generated keeps its amounts
          until Generate is run again for that year. {category === "staff" ? "Production workers" : "Staff"} are not
          affected.
        </p>
        {data.scope === "branch" && (
          <p>You are signed in to a branch: this applies to {data.branchName ?? "your branch"}'s employees only.</p>
        )}
        {warning && <p className="text-amber-700">{warning}</p>}
      </ConfirmChanges>
    </div>
  );
}
