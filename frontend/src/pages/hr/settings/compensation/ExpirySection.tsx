import { Hourglass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { CompensationExpirySettings } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { leavePath, otPath } from "@/pages/hr/compensation/routes";
import { Field, ToggleField } from "../kit/Field";
import { PreviewCard, PreviewLine, SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { COMPENSATION_SECTIONS, compensationText } from "../CompensationTab.meta";
import {
  EXPIRY_DEFAULTS,
  EXPIRY_NOTE_DEFAULT,
  EXPIRY_TYPES,
  expiryActive,
  expiryDraftFrom,
  expiryExamples,
  typesText,
  type ExpiryDraft,
} from "./expiry";
import { prettyDate } from "./form";
import { Problem, masterOffNote, notes, type SectionProps } from "./ui";

const block = (id: string) => ({ id, ...compensationText(id) });

const VALIDITY = [
  {
    value: "month" as const,
    title: "Within the month it was earned",
    text: "Claimed by the deadline below and used on a day of the month it was earned (unless the month-end carry-forward is on).",
  },
  {
    value: "days" as const,
    title: "A number of days after it was earned",
    text: "Claimed within that many days after the day it was earned, and used on a day of that month.",
  },
];

/** What the server says about the saved rule (read-only); all optional. */
export type ExpiryInfo = Pick<CompensationExpirySettings, "note" | "ruleText" | "examples" | "typeLabels">;

/**
 * Claim window & expiry (owner brief 2026-12-01): compensation earned on a day can be requested, and used, only inside its
 * window; what is not requested by the end of it expires every night. Everything under the master switch is greyed out
 * while it is off; the month-end carry-forward only with the month rule. The example is worked out in the browser from the
 * values on screen (expiry.ts), so HR sees what a change does before saving.
 */
export function ExpirySection({
  draft,
  patch,
  readOnly,
  masterOn,
  validation,
  info,
}: SectionProps & { info: ExpiryInfo | null }) {
  // an older server does not report the rule: it is shown with the defaults, and nothing can be changed or sent
  const unsupported = draft.expiry === null;
  const d: ExpiryDraft = draft.expiry ?? expiryDraftFrom(EXPIRY_DEFAULTS)!;
  const errors = validation.expiry;
  const locked = readOnly || unsupported;
  const active = expiryActive(d);
  const set = (change: Partial<ExpiryDraft>) => {
    if (draft.expiry) patch({ expiry: { ...draft.expiry, ...change } });
  };
  const examples = expiryExamples(d);
  const serverNote = info?.note || EXPIRY_NOTE_DEFAULT;
  const typeLabel = (key: string, fallback: string) => info?.typeLabels?.[key] || fallback;
  const offText = "Automatic expiry is off, so this does nothing until it is switched on.";

  return (
    <SettingsSection
      id="compensation-expiry"
      icon={Hourglass}
      title={COMPENSATION_SECTIONS.expiry}
      purpose="Compensation earned on a day (an OT allowance, an OT shift value, Sunday or holiday work, a credit in the balance) can be requested, and used, only inside its claim window. What is not requested by the end of its window expires automatically. Staff only. Birthday Compensation follows the same request deadline (the 8th of the next month by default); its days stay in the birthday month."
      usedBy={[
        { label: "OT Detection", to: otPath("type-1") },
        { label: "Compensation Leave", to: leavePath("holiday-work") },
        { label: "Employee apps" },
      ]}
      testId="compensation-expiry"
    >
      {unsupported && (
        <p
          className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-900 ring-1 ring-amber-200"
          data-testid="expiry-unsupported"
        >
          The server does not report the claim window yet, so these settings are shown with their defaults and cannot be
          changed here.
        </p>
      )}
      <p
        className="mb-2 rounded-lg bg-slate-50 px-3 py-2 text-[12px] leading-snug text-slate-600 ring-1 ring-slate-200"
        data-testid="expiry-note"
      >
        {serverNote}
      </p>

      <SettingBlock
        {...block("expiry-enabled")}
        labelFor="compensation-expiry-switch"
        defaultText="On"
        affects={[
          {
            where: "OT Detection",
            what: "an OT allowance or an OT shift value past its window can no longer be claimed or assigned, and shows as Expired",
            to: otPath("type-1"),
          },
          {
            where: "Compensation Leave - Sunday & holiday work",
            what: "a Sunday or holiday worked can be claimed only while its window is open; the balance loses expired credits with an 'Expired' entry",
            to: leavePath("holiday-work"),
          },
          {
            where: "Employee apps",
            what: "every claimable item and credit shows 'Use by <date>'; expired ones show as Expired",
          },
        ]}
        note={notes(masterOffNote(masterOn))}
      >
        <ToggleField
          id="compensation-expiry-switch"
          checked={d.enabled}
          onChange={(v) => set({ enabled: v })}
          onLabel="Compensation expires at the end of its window"
          offLabel="Nothing expires"
          disabled={locked}
        >
          Switching it off keeps everything not yet expired; what already expired is not restored.
        </ToggleField>
      </SettingBlock>

      <SettingBlock
        {...block("expiry-validity")}
        defaultText="Within the month it was earned"
        affects={[
          {
            where: "Every compensation request",
            what: "the last day it can be requested comes from this period (and the claim deadline below)",
          },
          {
            where: "Calendars (Assign date, Choose date, the apps)",
            what: "only days inside the window can be picked",
          },
        ]}
        note={!d.enabled ? offText : undefined}
        preview={
          <PreviewCard
            title="Example"
            scenario={
              d.enabled
                ? "Worked out from the values on screen: until when compensation earned on these days can be claimed, and on which days it is used."
                : "Automatic expiry is off."
            }
            testId="expiry-preview"
          >
            {examples.map((x) => (
              <div key={x.key} className="space-y-0.5">
                <PreviewLine label={x.label} result={x.result} tone={x.tone} testId={`expiry-example-${x.earned}`} />
                {x.note && <p className="px-1 text-[11px] leading-snug text-gray-500">{x.note}</p>}
              </div>
            ))}
            {info?.ruleText && (
              <p className="px-1 pt-1 text-[11px] leading-snug text-gray-500" data-testid="expiry-rule-text">
                Saved rule: {info.ruleText}
              </p>
            )}
          </PreviewCard>
        }
      >
        <div role="radiogroup" aria-label="Claim validity period" className="grid gap-2 sm:grid-cols-2">
          {VALIDITY.map((v) => {
            const on = d.validity === v.value;
            return (
              <button
                key={v.value}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={locked || !active.validity}
                onClick={() => set({ validity: v.value })}
                data-testid={`expiry-validity-${v.value}`}
                className={cn(
                  "rounded-2xl border-2 p-3 text-left transition-all disabled:cursor-not-allowed disabled:opacity-60",
                  on ? "settings-clay !border-blue-400" : "settings-glass !border-transparent hover:!border-blue-200",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-gray-900">{v.title}</span>
                  {on && (
                    <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                      Selected
                    </span>
                  )}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-gray-500">{v.text}</span>
              </button>
            );
          })}
        </div>
        <Field
          label="Days after it was earned"
          htmlFor="compensation-expiry-days"
          unit="days"
          hint={active.days ? "From 1 to 366." : "Used only with “A number of days after it was earned”."}
          error={errors.validityDays}
        >
          <Input
            id="compensation-expiry-days"
            inputMode="numeric"
            value={d.validityDays}
            disabled={locked || !active.days}
            aria-invalid={errors.validityDays ? true : undefined}
            onChange={(e) => set({ validityDays: e.target.value })}
            className={cn("w-28", errors.validityDays && "border-red-400")}
          />
        </Field>
      </SettingBlock>

      <SettingBlock
        {...block("expiry-claim-until")}
        labelFor="compensation-expiry-claim-until"
        defaultText="8"
        affects={[
          {
            where: "Every compensation request",
            what: "compensation earned in a month can be requested until this day of the next month; after it, it expires",
          },
          {
            where: "OT Detection, Compensation Leave and the employee apps",
            what: "every claimable item shows 'Claim by <date> (for a <month> day)'",
          },
        ]}
        note={
          !d.enabled
            ? offText
            : d.validity === "days"
              ? "Used only with “Within the month it was earned”: the days rule has its own number of days."
              : undefined
        }
      >
        <Field
          label="Claim deadline: until day"
          htmlFor="compensation-expiry-claim-until"
          unit="of the next month"
          hint="0 to 28. 0 = the end of the month it was earned in."
          error={errors.claimUntilDay}
        >
          <Input
            id="compensation-expiry-claim-until"
            inputMode="numeric"
            value={d.claimUntilDay}
            disabled={locked || !active.claimUntil}
            aria-invalid={errors.claimUntilDay ? true : undefined}
            onChange={(e) => set({ claimUntilDay: e.target.value })}
            className={cn("w-24", errors.claimUntilDay && "border-red-400")}
          />
        </Field>
      </SettingBlock>

      <SettingBlock
        {...block("expiry-carry")}
        labelFor="compensation-expiry-carry-switch"
        defaultText="Off"
        affects={[
          {
            where: "Every compensation request",
            what: "an earning on a month-end day can also be used on the first days of the next month",
          },
        ]}
        note={
          !d.enabled
            ? offText
            : d.validity === "days"
              ? "Used only with “Within the month it was earned”: the days rule has no month end."
              : undefined
        }
      >
        <ToggleField
          id="compensation-expiry-carry-switch"
          checked={d.carryForwardEnabled}
          onChange={(v) => set({ carryForwardEnabled: v })}
          onLabel="Month-end earnings carry into the next month"
          offLabel="Every earning ends with its month"
          disabled={locked || !active.carry}
        />
      </SettingBlock>

      <SettingBlock
        {...block("expiry-carry-from")}
        labelFor="compensation-expiry-carry-from"
        defaultText="29"
        affects={[
          {
            where: "Every compensation request",
            what: "an earning on this day of the month or later carries forward",
          },
        ]}
        note={active.carry && !d.carryForwardEnabled ? "Month-end carry-forward is off." : undefined}
      >
        <Field
          label="Earned on or after day"
          htmlFor="compensation-expiry-carry-from"
          unit="of the month"
          hint="From 2 to 31."
          error={errors.carryFromDay}
        >
          <Input
            id="compensation-expiry-carry-from"
            inputMode="numeric"
            value={d.carryFromDay}
            disabled={locked || !active.carryDays}
            aria-invalid={errors.carryFromDay ? true : undefined}
            onChange={(e) => set({ carryFromDay: e.target.value })}
            className={cn("w-24", errors.carryFromDay && "border-red-400")}
          />
        </Field>
      </SettingBlock>

      <SettingBlock
        {...block("expiry-carry-until")}
        labelFor="compensation-expiry-carry-until"
        defaultText="2"
        affects={[
          {
            where: "Every compensation request",
            what: "a month-end earning can be requested and used up to and including this day of the next month",
          },
        ]}
        note={active.carry && !d.carryForwardEnabled ? "Month-end carry-forward is off." : undefined}
      >
        <Field
          label="Usable until day"
          htmlFor="compensation-expiry-carry-until"
          unit="of the next month"
          hint="From 1 to 28 (every month has it)."
          error={errors.carryUntilDay}
        >
          <Input
            id="compensation-expiry-carry-until"
            inputMode="numeric"
            value={d.carryUntilDay}
            disabled={locked || !active.carryDays}
            aria-invalid={errors.carryUntilDay ? true : undefined}
            onChange={(e) => set({ carryUntilDay: e.target.value })}
            className={cn("w-24", errors.carryUntilDay && "border-red-400")}
          />
        </Field>
      </SettingBlock>

      <SettingBlock
        {...block("expiry-use-day")}
        labelFor="compensation-expiry-use-day-switch"
        defaultText="On"
        affects={[
          {
            where: "Calendars (Assign date, Choose date, the apps)",
            what: "days outside the window are greyed out with the reason; a request for one is refused",
          },
        ]}
        note={!d.enabled ? offText : undefined}
      >
        <ToggleField
          id="compensation-expiry-use-day-switch"
          checked={d.useDayInWindow}
          onChange={(v) => set({ useDayInWindow: v })}
          onLabel="The used day must be inside the window"
          offLabel="Only the request date is checked"
          disabled={locked || !d.enabled}
        />
      </SettingBlock>

      <SettingBlock
        {...block("expiry-pending")}
        labelFor="compensation-expiry-pending-switch"
        defaultText="On"
        affects={[
          {
            where: "Approvals and Requests",
            what: "a request sent in time can still be approved after its window ends (on), or is cancelled by the nightly job (off)",
          },
        ]}
        note={!d.enabled ? offText : undefined}
      >
        <ToggleField
          id="compensation-expiry-pending-switch"
          checked={d.pendingStaysValid}
          onChange={(v) => set({ pendingStaysValid: v })}
          onLabel="Requests sent in time stay valid until decided"
          offLabel="Requests still waiting at the window end are cancelled"
          disabled={locked || !d.enabled}
        />
      </SettingBlock>

      <SettingBlock
        {...block("expiry-types")}
        defaultText="All four kinds"
        affects={[
          { where: "OT Detection", what: "OT allowances (Type 1) and OT shift values (Type 2)", to: otPath("type-1") },
          {
            where: "Compensation Leave",
            what: "Sunday / holiday work and the credits in the compensation balance",
            to: leavePath("holiday-work"),
          },
        ]}
        note={!d.enabled ? offText : undefined}
      >
        <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Applies to" data-testid="expiry-types">
          {EXPIRY_TYPES.map((t) => (
            <label
              key={t.key}
              htmlFor={`compensation-expiry-type-${t.key}`}
              className={cn(
                "flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2.5",
                (locked || !d.enabled) && "opacity-60",
              )}
            >
              <Checkbox
                id={`compensation-expiry-type-${t.key}`}
                checked={d.types[t.key]}
                disabled={locked || !d.enabled}
                onCheckedChange={(v) => set({ types: { ...d.types, [t.key]: v === true } })}
                data-testid={`expiry-type-${t.key}`}
                className="mt-0.5"
              />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-gray-900">{typeLabel(t.key, t.label)}</span>
                <span className="block text-xs text-gray-500">{t.hint}</span>
              </span>
            </label>
          ))}
        </div>
        {errors.types ? (
          <Problem testId="expiry-types-error">{errors.types}</Problem>
        ) : (
          <p className="text-xs text-gray-500" data-testid="expiry-types-summary">
            Expires: {typesText(d.types)}.
          </p>
        )}
      </SettingBlock>

      <SettingBlock
        {...block("expiry-applies-from")}
        labelFor="compensation-expiry-applies-from"
        defaultText="Empty (everything)"
        affects={[
          {
            where: "Every compensation request",
            what: "compensation earned before this date never expires",
          },
        ]}
        note={!d.enabled ? offText : undefined}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="compensation-expiry-applies-from"
            type="date"
            value={d.appliesFrom}
            disabled={locked || !d.enabled}
            aria-invalid={errors.appliesFrom ? true : undefined}
            onChange={(e) => set({ appliesFrom: e.target.value })}
            className={cn("w-44", errors.appliesFrom && "border-red-400")}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={locked || !d.enabled || d.appliesFrom === ""}
            onClick={() => set({ appliesFrom: "" })}
            data-testid="expiry-applies-from-clear"
          >
            Clear (everything)
          </Button>
        </div>
        {errors.appliesFrom ? (
          <Problem testId="expiry-applies-from-error">{errors.appliesFrom}</Problem>
        ) : (
          <p className="text-xs text-gray-500" data-testid="expiry-applies-from-note">
            {d.appliesFrom
              ? `Compensation earned on or after ${prettyDate(d.appliesFrom)} expires; anything earned before it never does.`
              : "Empty: the rule applies to everything, whenever it was earned."}
          </p>
        )}
      </SettingBlock>
    </SettingsSection>
  );
}
