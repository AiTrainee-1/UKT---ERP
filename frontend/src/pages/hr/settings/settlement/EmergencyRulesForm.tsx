import { useState } from "react";
import { BadgeIndianRupee, ListChecks, RefreshCw, RotateCcw, Siren, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  useEmergencyLoanSettings,
  useUpdateEmergencyLoanSettings,
} from "@/lib/api-client/custom-hooks/emergency-loans";
import { rulesSummary } from "../../settlement/emergency/logic";
import { errorText } from "../identity/errors";
import { metaOf } from "../identity/meta";
import { SaveFooter } from "../identity/SaveFooter";
import { SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { SETTLEMENT_SETTINGS } from "../SettlementTab.meta";
import {
  ETL_DEFAULTS,
  ETL_LIMITS,
  FIRST_DEDUCTION_OPTIONS,
  ROUNDING_OPTIONS,
  etlChanges,
  etlFieldOf,
  etlFormOf,
  etlProblems,
  etlRulesOf,
  hasEtlProblems,
  tenureCap,
  type EtlForm,
  type EtlKey,
  type EtlNumberKey,
} from "./emergency-rules";
import { NumberRule, ToggleRule } from "./RulesForms";

const meta = (id: string) => metaOf(SETTLEMENT_SETTINGS, id);

/** One of two choices, with what the chosen one means under it. */
function ChoiceRule<V extends string>({
  id,
  label,
  value,
  options,
  onChange,
  disabled,
  problem,
}: {
  id: string;
  label: string;
  value: V;
  options: readonly { value: V; label: string; help: string }[];
  onChange: (next: V) => void;
  disabled: boolean;
  problem?: string;
}) {
  const chosen = options.find((o) => o.value === value);
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-[13px] font-medium text-slate-700">
        {label}
      </label>
      <Select value={value} onValueChange={(v) => onChange(v as V)} disabled={disabled}>
        <SelectTrigger id={id} className="h-9 w-full sm:w-72" data-testid={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {chosen && <p className="text-[12px] text-slate-500">{chosen.help}</p>}
      {problem && (
        <p role="alert" className="text-xs font-medium text-red-600" data-testid={`${id}-problem`}>
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Settings -> Loan & Advance -> Emergency Term Loan Rules (owner 2026-12-05): the Emergency Term Loan's own rules, apart
 * from the Term Loan's. Staff only and no maximum amount are fixed; the most months (up to 12), the EMI rounding, the
 * smallest amount, the default first EMI month, the service needed and one open loan at a time are settings. Read from
 * and saved to /api/emergency-loans/settings; Save sends only what changed.
 */
export function EmergencyRulesForm({ readOnly }: { readOnly: boolean }) {
  const { toast } = useToast();
  const settings = useEmergencyLoanSettings();
  const update = useUpdateEmergencyLoanSettings();
  const saved = settings.data;
  const [draft, setDraft] = useState<EtlForm | null>(null);
  const [server, setServer] = useState<{ key: EtlKey | null; text: string } | null>(null);
  // the PUT has no all-units check of its own: the Settings tab's edit right decides
  const locked = readOnly;

  if (settings.isError) {
    return (
      <div className="settings-glass rounded-xl p-6 text-sm text-slate-600" data-testid="sl-etl-error-load">
        <p className="font-semibold text-slate-900">The Emergency Term Loan rules could not be loaded.</p>
        <p className="mt-1">{errorText(settings.error) ?? "Check the connection and try again."}</p>
        <Button size="sm" variant="outline" className="mt-3 gap-1.5" onClick={() => void settings.refetch()}>
          <RefreshCw size={13} /> Try again
        </Button>
      </div>
    );
  }
  if (!saved) {
    return (
      <div className="space-y-3" data-testid="sl-etl-loading">
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  const cap = tenureCap(saved);
  const form = draft ?? etlFormOf(saved);
  const problems = etlProblems(form, cap);
  const changes = etlChanges(saved, form);
  const dirty = Object.keys(changes).length > 0 || (draft !== null && hasEtlProblems(problems));
  const set = (p: Partial<EtlForm>) => {
    setDraft({ ...form, ...p });
    setServer(null);
  };
  const problem = (key: EtlNumberKey) => problems[key] ?? (server?.key === key ? server.text : undefined);
  const serverOn = (key: EtlKey) => (server?.key === key ? server.text : undefined);
  const range = (key: EtlNumberKey) =>
    key === "maxTenureMonths" ? { min: ETL_LIMITS[key].min, max: cap } : ETL_LIMITS[key];

  const save = async () => {
    if (!dirty || hasEtlProblems(problems)) return;
    try {
      await update.mutateAsync(changes);
      setDraft(null);
      setServer(null);
      toast({ title: "Emergency Term Loan rules saved", description: "New loans follow them at once." });
    } catch (err) {
      const body = err instanceof ApiError ? (err.data as { field?: string } | null) : null;
      setServer({ key: etlFieldOf(body?.field), text: errorText(err) ?? "The rules could not be saved." });
    }
  };

  return (
    <>
      <SettingsSection
        icon={Siren}
        title="Emergency Term Loan rules"
        purpose="The rules of the Emergency Term Loans HR records on Loan & Advance -> Emergency Term Loan, apart from the Term Loan's. Loans already recorded keep their amount, tenure and EMI."
        testId="sl-etl-rules"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <p
              className="flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-[12px] font-semibold text-sky-800"
              data-testid="sl-etl-staff-only"
            >
              <Users size={13} aria-hidden /> Staff employees only
            </p>
            <p
              className="flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-[12px] font-semibold text-indigo-800"
              data-testid="sl-etl-no-maximum"
            >
              <BadgeIndianRupee size={13} aria-hidden /> No maximum amount
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => set(etlFormOf(ETL_DEFAULTS))}
            disabled={locked}
            data-testid="sl-etl-reset"
          >
            <RotateCcw size={13} /> Reset to defaults
          </Button>
        </div>
        <SettingBlock {...meta("sl-etl-tenure")} defaultText="Up to 12 months, rounded up to the whole rupee">
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberRule
              id="sl-etl-max-months"
              label="Most EMI months"
              value={form.maxTenureMonths}
              onChange={(v) => set({ maxTenureMonths: v })}
              unit="monthly EMIs"
              range={range("maxTenureMonths")}
              problem={problem("maxTenureMonths")}
              disabled={locked}
            />
            <ChoiceRule
              id="sl-etl-rounding"
              label="EMI rounded"
              value={form.emiRounding}
              options={ROUNDING_OPTIONS}
              onChange={(v) => set({ emiRounding: v })}
              disabled={locked}
              problem={serverOn("emiRounding")}
            />
          </div>
        </SettingBlock>
        <SettingBlock {...meta("sl-etl-amount")} defaultText="Any amount (0)">
          <NumberRule
            id="sl-etl-min-amount"
            label="Smallest amount"
            prefix="₹"
            value={form.minAmount}
            onChange={(v) => set({ minAmount: v })}
            range={range("minAmount")}
            problem={problem("minAmount")}
            disabled={locked}
          />
        </SettingBlock>
        <SettingBlock {...meta("sl-etl-first")} defaultText="The month after the issue date">
          <ChoiceRule
            id="sl-etl-first-deduction"
            label="First EMI by default in"
            value={form.firstDeduction}
            options={FIRST_DEDUCTION_OPTIONS}
            onChange={(v) => set({ firstDeduction: v })}
            disabled={locked}
            problem={serverOn("firstDeduction")}
          />
        </SettingBlock>
        <SettingBlock {...meta("sl-etl-who")} defaultText="No service needed, one open loan at a time">
          <div className="space-y-4">
            <NumberRule
              id="sl-etl-min-service"
              label="Service needed on the issue date"
              value={form.minServiceMonths}
              onChange={(v) => set({ minServiceMonths: v })}
              unit="completed months (0 = none)"
              range={range("minServiceMonths")}
              problem={problem("minServiceMonths")}
              disabled={locked}
            />
            <ToggleRule
              id="sl-etl-one-open"
              label="One open loan at a time"
              help="On: an employee with an Emergency Term Loan waiting for approval or still being repaid cannot get another. Off: several may run together."
              checked={form.oneOpenAtATime}
              onChange={(v) => set({ oneOpenAtATime: v })}
              disabled={locked}
              problem={serverOn("oneOpenAtATime")}
            />
          </div>
        </SettingBlock>
        {server && !server.key && (
          <p className="text-xs font-medium text-red-600" role="alert" data-testid="sl-etl-error">
            {server.text}
          </p>
        )}
        <div className="settings-clay-inset p-3.5">
          <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-500">
            <ListChecks size={12} aria-hidden /> As the Emergency Term Loan page will show it
          </p>
          <p className="mt-2 text-[13px] leading-snug text-slate-700" data-testid="sl-etl-preview">
            {rulesSummary(etlRulesOf(form, saved))}
          </p>
        </div>
      </SettingsSection>
      <SaveFooter
        dirty={dirty}
        saving={update.isPending}
        onSave={() => void save()}
        onDiscard={() => {
          setDraft(null);
          setServer(null);
        }}
        saveLabel="Save Emergency Term Loan rules"
        disabled={locked || !dirty || hasEtlProblems(problems)}
        hint={hasEtlProblems(problems) ? "Fix the highlighted fields first." : dirty ? "Unsaved changes." : undefined}
      />
    </>
  );
}
