import { EmailAutomationPanel, type AutomationSection } from "@/components/hr-automation/EmailAutomationPanel";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { NativeSelect } from "../parts";

const URL_DEFAULTS = { show: "overview" };

const CHOICES: { value: AutomationSection; label: string }[] = [
  { value: "overview", label: "Automatic emails and figures" },
  { value: "queue", label: "Scheduled emails (the queue)" },
  { value: "log", label: "Email log" },
];

/**
 * The offboarding emails (the owner's Gmail transactional automation): the phase 1 panel for the module, one part at a
 * time, picked from a dropdown (never a second row of tabs): the figures and the on / off switch of each automatic email,
 * the queue with Send now / Retry / Cancel, or the log with Resend.
 */
export default function EmailTab() {
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const show = (CHOICES.find((c) => c.value === params.show)?.value ?? "overview") as AutomationSection;
  return (
    <div className="space-y-4" data-testid="email-tab">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="off-email-show" className="text-xs font-semibold text-slate-600">
          Show
        </label>
        <NativeSelect
          id="off-email-show"
          value={show}
          onChange={(v) => setParams({ show: v })}
          label="Show"
          className="w-full sm:w-72"
          testId="email-show"
        >
          {CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <EmailAutomationPanel module="offboarding" show={[show]} />
    </div>
  );
}
