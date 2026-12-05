import { Link } from "wouter";
import { ArrowUpRight, Gift, IndianRupee } from "lucide-react";
import type { PayrollSettingsItem } from "@/lib/api-client/custom-hooks";
import { PreviewCard, PreviewLine, SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { PRODUCTION_SECTIONS, productionText } from "../ProductionPayrollTab.meta";
import { numberOr, RANGES, type Draft } from "../payroll/form";
import { formatPaise, formatRupees, productionPay } from "../payroll/preview";
import { NumberInput, StickySave } from "../payroll/ui";
import { cn } from "@/lib/utils";
import { Tile } from "./CycleCard";
import { payBonusErrors, type PayBonusForm } from "./sections";

const block = (id: string) => ({ id, ...productionText(id) });

/**
 * Settings -> Production Payroll -> "Pay & Bonus": the Salary Per Shift suggested for a new production employee. The
 * production statutory bonus moved to Settings -> Bonus -> Production bonus settings on 2026-12-04 (every rule of it,
 * apart from staff); this sub-tab keeps its old address (#prod-bonus-percent) as a pointer there. One Save for the
 * sub-tab; it sends only the values that were changed.
 */
export function PayBonusPanel({
  draft,
  saved,
  readOnly,
  saving,
  busy,
  onSave,
}: {
  draft: Draft<PayBonusForm>;
  saved: PayBonusForm;
  /** The saved settings (kept for callers; the bonus values are no longer read here). */
  settings: PayrollSettingsItem;
  readOnly: boolean;
  saving: boolean;
  /** Another save of this tab is running. */
  busy: boolean;
  onSave: () => Promise<void>;
}) {
  const { form, set } = draft;
  const errors = payBonusErrors(form, saved);
  const invalid = Object.keys(errors).length > 0;
  const perShift = numberOr(
    form.defaultSalaryPerShift,
    RANGES.perShift,
    numberOr(saved.defaultSalaryPerShift, RANGES.perShift, 0),
  );

  /** The look of a setting drawn as a card of its own. */
  const card = "rounded-xl border border-slate-200 bg-white p-4 first:border-t first:pt-4 sm:p-5 sm:first:pt-5";

  return (
    <div className="space-y-4" data-testid="production-pay-bonus">
      <ul className="grid gap-3 sm:grid-cols-2" data-testid="pay-bonus-glance">
        <li className="flex min-w-0" data-testid="pay-bonus-glance-default-salary-per-shift">
          <Tile
            label="Suggested rate per shift"
            value={perShift > 0 ? `${formatRupees(perShift)} a shift` : "No suggestion"}
            tone={draft.changed.includes("defaultSalaryPerShift") ? "accent" : "plain"}
            sub={
              <>
                <span className="block">Pre-fills Salary Per Shift on Add Employee for a new production employee.</span>
                <span className="mt-1 block font-medium text-slate-700">
                  Example:{" "}
                  {perShift > 0
                    ? `26 shifts at ${formatRupees(perShift)} = ${formatPaise(productionPay({ ratePerShift: perShift, shifts: 26 }).gross)}`
                    : "The box on Add Employee starts empty."}
                </span>
                <button
                  type="button"
                  data-view-safe
                  className="mt-1.5 inline-block font-semibold text-[#006496] hover:underline"
                  onClick={() =>
                    document
                      .getElementById("default-salary-per-shift")
                      ?.scrollIntoView({ behavior: "smooth", block: "center" })
                  }
                >
                  {readOnly ? "See it below" : "Change it below"}
                </button>
              </>
            }
          />
        </li>
        <li className="flex min-w-0" data-testid="pay-bonus-glance-prod-bonus">
          <Tile
            label="Production bonus"
            value="Own settings"
            sub={
              <>
                <span className="block">
                  Rate, wage ceiling, eligibility, minimum days, wage base, leavers, year and rounding.
                </span>
                <Link
                  href="/hr/settings?tab=bonus#production-bonus-percent"
                  className="mt-1.5 inline-block font-semibold text-[#006496] hover:underline"
                  data-view-safe
                >
                  Open Production bonus settings
                </Link>
              </>
            }
          />
        </li>
      </ul>
      {draft.dirty && (
        <p
          className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200"
          data-testid="pay-bonus-glance-unsaved"
        >
          The cards show your changes, which are not saved yet
        </p>
      )}

      <SettingsSection
        icon={IndianRupee}
        title={PRODUCTION_SECTIONS.pay}
        purpose="The Salary Per Shift suggested when a new production employee is added. Pay itself is worked out from each employee's own rate."
        usedBy={[{ label: "Add Employee", to: "/hr/employees/new" }]}
        testId="production-pay-section"
      >
        <SettingBlock
          {...block("default-salary-per-shift")}
          labelFor="default-salary-per-shift-input"
          defaultText="₹0 (no suggestion)"
          className={cn(card, "mt-3")}
          affects={[
            {
              where: "Add Employee",
              what: "pre-fills Salary Per Shift when Employment Type is Production and the box is still empty; existing employees keep their own rate.",
              to: "/hr/employees/new",
            },
          ]}
          preview={
            <PreviewCard scenario="Adding a new production employee.">
              <PreviewLine
                label="Salary Per Shift box"
                result={perShift > 0 ? `shows ${formatRupees(perShift)}` : "left empty (0 = no suggestion)"}
              />
              {perShift > 0 && (
                <PreviewLine
                  label="20.5 shifts at that rate, if it is kept"
                  result={formatPaise(productionPay({ ratePerShift: perShift, shifts: 20.5 }).gross)}
                />
              )}
            </PreviewCard>
          }
        >
          <NumberInput
            id="default-salary-per-shift-input"
            value={form.defaultSalaryPerShift}
            onChange={(v) => set("defaultSalaryPerShift", v)}
            prefix="₹"
            placeholder="e.g. 300"
            error={errors.defaultSalaryPerShift}
            hint="0 = no suggestion. Production pay itself is worked out from the shifts earned and each employee's own rate."
            disabled={readOnly}
          />
        </SettingBlock>
      </SettingsSection>

      <SettingsSection
        icon={Gift}
        title={PRODUCTION_SECTIONS.bonus}
        usedBy={[{ label: "Production bonus", to: "/hr/bonus/production" }]}
        testId="production-bonus-moved"
      >
        <SettingBlock {...block("prod-bonus-percent")}>
          <Link
            href="/hr/settings?tab=bonus#production-bonus-percent"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900"
            data-view-safe
            data-testid="production-bonus-moved-link"
          >
            Open Production bonus settings <ArrowUpRight size={13} />
          </Link>
        </SettingBlock>
      </SettingsSection>

      <StickySave
        dirty={draft.dirty}
        saving={saving}
        onSave={() => void onSave()}
        onDiscard={draft.discard}
        saveLabel="Save Pay & Bonus settings"
        disabled={readOnly || invalid || busy || !draft.dirty}
        hint={invalid ? "Fix the values marked in red first." : undefined}
      />
    </div>
  );
}
