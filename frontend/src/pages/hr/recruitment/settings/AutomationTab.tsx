import { useMemo, useState } from "react";
import { Clock, ExternalLink, KeyRound, Loader2, Mail, Users } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  hrAutomationErrorText,
  useCreatePortalTestLink,
  useHrAutomationSettings,
  useUpdateHrAutomationSettings,
  type HrAutomationSettings,
  type HrAutomationSettingsInput,
} from "@/lib/api-client/custom-hooks";
import { Field, ToggleField } from "@/pages/hr/settings/kit/Field";
import { SaveBar } from "@/pages/hr/settings/kit/SaveBar";
import { SettingBlock } from "@/pages/hr/settings/kit/SettingBlock";
import { useDraft } from "@/pages/hr/settings/identity/useDraft";
import { formatWhen, isEmail } from "@/components/hr-automation/shared";
import { automationProblems, limitsWith, tidyEmails, timeValue, windowSentence } from "./logic";

const DEFAULTS: HrAutomationSettingsInput = {
  queueEnabled: true,
  retryMinutes: 15,
  maxAttempts: 3,
  sendingHoursStart: null,
  sendingHoursEnd: null,
  portalLinkDays: 7,
  otpMinutes: 10,
  otpMaxAttempts: 5,
  sessionHours: 12,
  defaultCc: "",
  hrNotifyEmails: "",
};

const inputOf = (s: HrAutomationSettings | undefined): HrAutomationSettingsInput =>
  s
    ? {
        queueEnabled: !!s.queueEnabled,
        retryMinutes: s.retryMinutes,
        maxAttempts: s.maxAttempts,
        sendingHoursStart: timeValue(s.sendingHoursStart) || null,
        sendingHoursEnd: timeValue(s.sendingHoursEnd) || null,
        portalLinkDays: s.portalLinkDays,
        otpMinutes: s.otpMinutes,
        otpMaxAttempts: s.otpMaxAttempts,
        sessionHours: s.sessionHours,
        defaultCc: s.defaultCc ?? "",
        hrNotifyEmails: s.hrNotifyEmails ?? "",
        // the two module switches only when the server sends them (an older one does not)
        ...(typeof s.onboardingEmailsEnabled === "boolean"
          ? { onboardingEmailsEnabled: s.onboardingEmailsEnabled }
          : {}),
        ...(typeof s.offboardingEmailsEnabled === "boolean"
          ? { offboardingEmailsEnabled: s.offboardingEmailsEnabled }
          : {}),
      }
    : DEFAULTS;

type NumberKey = "retryMinutes" | "maxAttempts" | "portalLinkDays" | "otpMinutes" | "otpMaxAttempts" | "sessionHours";

/** A "test" portal link for an address HR picks: open it to see the one-time-code screens a new joiner will see. */
function PortalTry({ allowed }: { allowed: boolean }) {
  const make = useCreatePortalTestLink();
  const [email, setEmail] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const link = make.data;
  const submit = () => {
    if (!isEmail(email)) {
      setProblem("Write the email address the code should go to.");
      return;
    }
    setProblem(null);
    make.mutate(email.trim(), {
      onError: (err) => setProblem(hrAutomationErrorText(err, "The test link could not be made.")),
    });
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          aria-label="Email address for the test code"
          disabled={!allowed}
          className="h-9 min-w-0 flex-1 basis-56 rounded-xl"
          data-testid="portal-try-email"
        />
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={submit}
          disabled={!allowed || make.isPending}
          data-testid="portal-try-make"
        >
          {make.isPending ? <Loader2 size={13} className="animate-spin" /> : <KeyRound size={13} />}
          Make a test link
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {problem}
        </p>
      )}
      {link && !problem && (
        <div
          className="rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-900 ring-1 ring-emerald-200"
          data-testid="portal-try-link"
        >
          <p>
            A test link for <b>{link.email}</b>, working until {formatWhen(link.expiresAt)}.{" "}
            <a
              href={link.url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-0.5 font-semibold text-[#006496] hover:underline"
            >
              Open the test portal <ExternalLink size={11} aria-hidden />
            </a>
          </p>
          <p className="mt-1 break-all font-mono text-[11px] text-emerald-800">{link.url}</p>
        </div>
      )}
    </div>
  );
}

/**
 * How the engine sends on its own: the queue on / off, retries, the hours scheduled reminders may go out, the portal link
 * and its code, and who is always copied. One Save for the whole form (company-wide, as the Loan & Advance settings).
 */
export default function AutomationTab({
  canEdit: pageMayEdit,
  canTryPortal = false,
}: {
  canEdit: boolean;
  /** May make a test portal link (Edit on "Emails & letters"). */
  canTryPortal?: boolean;
}) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useHrAutomationSettings();
  const save = useUpdateHrAutomationSettings();
  const saved = useMemo(() => inputOf(data), [data]);
  const { form, set, discard, dirty } = useDraft<HrAutomationSettingsInput>(saved);
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const limits = limitsWith(data?.limits);
  // the server says whether this login may change them (Edit on the page, and not a branch login: they are company-wide)
  const canEdit = pageMayEdit && data?.canChange !== false;
  const problems = automationProblems(form, limits);
  const problem = (key: keyof HrAutomationSettingsInput) => (showProblems ? problems[key] : undefined);

  if (isLoading) return <Skeleton className="h-96 w-full rounded-2xl" />;
  if (isError)
    return (
      <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid="automation-error">
        {hrAutomationErrorText(error, "The automation settings could not be loaded.")}
      </p>
    );

  const number = (key: NumberKey, label: string, unit: string, hint?: string) => (
    <Field label={label} htmlFor={`auto-${key}`} unit={unit} hint={hint} error={problem(key)} className="max-w-[13rem]">
      <Input
        id={`auto-${key}`}
        type="number"
        inputMode="numeric"
        min={limits[key]?.min}
        max={limits[key]?.max}
        value={Number.isFinite(form[key]) ? String(form[key]) : ""}
        onChange={(e) => set(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
        disabled={!canEdit}
        className="h-9 rounded-xl"
        data-testid={`auto-${key}`}
      />
    </Field>
  );

  const onSave = () => {
    setShowProblems(true);
    setServerError(null);
    if (Object.keys(problems).length > 0) return;
    save.mutate(
      {
        ...form,
        sendingHoursStart: form.sendingHoursStart || null,
        sendingHoursEnd: form.sendingHoursEnd || null,
        defaultCc: tidyEmails(form.defaultCc),
        hrNotifyEmails: tidyEmails(form.hrNotifyEmails),
      },
      {
        onSuccess: () => {
          discard();
          setShowProblems(false);
          toast({ title: "Automation settings saved" });
        },
        onError: (err) => setServerError(hrAutomationErrorText(err, "The settings could not be saved.")),
      },
    );
  };

  return (
    <div className="space-y-4" data-testid="automation-tab">
      <SectionCard
        title="Automatic emails"
        description="Reminders and notices the system sends on its own (onboarding, offboarding, recruitment). Emails HR writes by hand always go at once."
        icon={Mail}
      >
        <SettingBlock
          id="queue-enabled"
          title="Send scheduled emails"
          purpose="Off holds every scheduled email in the queue (nothing is lost): they go out when this is switched on again."
          defaultText="On"
        >
          <ToggleField
            id="auto-queueEnabled"
            checked={form.queueEnabled}
            onChange={(on) => set("queueEnabled", on)}
            onLabel="Scheduled emails are sent"
            offLabel="Scheduled emails wait in the queue"
            disabled={!canEdit}
          />
        </SettingBlock>
        <SettingBlock
          id="sending-hours"
          title="Sending hours"
          purpose="Scheduled reminders due outside these hours wait until the window opens. Leave both empty to send at any time."
          defaultText="Any time"
        >
          <div className="flex flex-wrap items-end gap-3">
            <Field label="From" htmlFor="auto-start">
              <Input
                id="auto-start"
                type="time"
                value={form.sendingHoursStart ?? ""}
                onChange={(e) => set("sendingHoursStart", e.target.value || null)}
                disabled={!canEdit}
                className="h-9 w-32 rounded-xl"
                data-testid="auto-start"
              />
            </Field>
            <Field label="Until" htmlFor="auto-end">
              <Input
                id="auto-end"
                type="time"
                value={form.sendingHoursEnd ?? ""}
                onChange={(e) => set("sendingHoursEnd", e.target.value || null)}
                disabled={!canEdit}
                className="h-9 w-32 rounded-xl"
                data-testid="auto-end"
              />
            </Field>
          </div>
          {problem("sendingHoursEnd") ? (
            <p role="alert" className="text-xs font-medium text-red-600">
              {problem("sendingHoursEnd")}
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-xs text-slate-500" data-testid="auto-window">
              <Clock size={12} aria-hidden /> {windowSentence(form.sendingHoursStart, form.sendingHoursEnd)}
            </p>
          )}
        </SettingBlock>
        <SettingBlock
          id="retries"
          title="When an email fails"
          purpose="A scheduled email that could not go is tried again after a wait; after the last try it is marked failed and can be retried by hand from the queue."
          defaultText="Again after 15 minutes, 3 tries"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {number("retryMinutes", "Try again after", "minutes")}
            {number("maxAttempts", "Tries in all", "tries")}
          </div>
        </SettingBlock>
        {(typeof form.onboardingEmailsEnabled === "boolean" || typeof form.offboardingEmailsEnabled === "boolean") && (
          <SettingBlock
            id="module-switches"
            title="Onboarding and offboarding emails"
            purpose="The whole module's emails on or off (they are switched here, not on Gmail Control's Feature Controls). Off: nothing of that module is sent; each email is logged as not sent."
            defaultText="On"
          >
            <div className="space-y-3">
              {typeof form.onboardingEmailsEnabled === "boolean" && (
                <ToggleField
                  id="auto-onboardingEmailsEnabled"
                  checked={form.onboardingEmailsEnabled}
                  onChange={(on) => set("onboardingEmailsEnabled", on)}
                  onLabel="Staff onboarding emails are sent"
                  offLabel="Staff onboarding emails are switched off"
                  disabled={!canEdit}
                />
              )}
              {typeof form.offboardingEmailsEnabled === "boolean" && (
                <ToggleField
                  id="auto-offboardingEmailsEnabled"
                  checked={form.offboardingEmailsEnabled}
                  onChange={(on) => set("offboardingEmailsEnabled", on)}
                  onLabel="Staff offboarding emails are sent"
                  offLabel="Staff offboarding emails are switched off"
                  disabled={!canEdit}
                />
              )}
            </div>
          </SettingBlock>
        )}
      </SectionCard>

      <SectionCard
        title="Candidate and employee portal"
        description="The private link emailed to a new joiner or a leaving employee, and the code that opens it."
        icon={KeyRound}
      >
        <SettingBlock
          id="portal-link"
          title="The link"
          purpose="How long a portal link works after it is sent. Sending a new link replaces the old one."
          defaultText="7 days"
        >
          {number("portalLinkDays", "Link works for", "days")}
        </SettingBlock>
        <SettingBlock
          id="portal-code"
          title="The verification code"
          purpose="The 6-digit code emailed when the link is opened. After too many wrong codes that code stops working and a new one has to be asked for."
          defaultText="10 minutes, 5 wrong codes, 12-hour sessions"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {number("otpMinutes", "Code works for", "minutes")}
            {number("otpMaxAttempts", "Wrong codes allowed", "tries")}
            {number("sessionHours", "Signed in for", "hours")}
          </div>
        </SettingBlock>
        <SettingBlock
          id="portal-try"
          title="Try the portal"
          purpose="Makes a test link (it works for a day) for an address you choose. Opening it asks for a code emailed to that address, exactly as a new joiner or a leaving employee will see it."
        >
          <PortalTry allowed={canTryPortal} />
        </SettingBlock>
      </SectionCard>

      <SectionCard title="Who is copied" description="Addresses separated by commas." icon={Users}>
        <SettingBlock
          id="default-cc"
          title="Always copy (Cc)"
          purpose="Added to every onboarding, offboarding and recruitment email the system sends."
          defaultText="Nobody"
          labelFor="auto-defaultCc"
        >
          <Field label="Addresses" htmlFor="auto-defaultCc" error={problem("defaultCc")}>
            <Input
              id="auto-defaultCc"
              value={form.defaultCc}
              onChange={(e) => set("defaultCc", e.target.value)}
              placeholder="hr@company.com"
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="auto-defaultCc"
            />
          </Field>
        </SettingBlock>
        <SettingBlock
          id="hr-notify"
          title="HR notices go to"
          purpose="Told when a candidate or employee does something on their portal (submits documents, accepts a letter)."
          defaultText="Nobody"
          labelFor="auto-hrNotifyEmails"
        >
          <Field label="Addresses" htmlFor="auto-hrNotifyEmails" error={problem("hrNotifyEmails")}>
            <Input
              id="auto-hrNotifyEmails"
              value={form.hrNotifyEmails}
              onChange={(e) => set("hrNotifyEmails", e.target.value)}
              placeholder="hr@company.com, manager@company.com"
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="auto-hrNotifyEmails"
            />
          </Field>
        </SettingBlock>
      </SectionCard>

      {serverError && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
          data-testid="automation-save-error"
        >
          {serverError}
        </p>
      )}
      <div className="clay-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-100 bg-white px-2 py-1.5">
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={onSave}
          onDiscard={() => {
            discard();
            setShowProblems(false);
          }}
          saveLabel="Save automation settings"
          disabled={!canEdit}
          hint={
            !canEdit
              ? "Your role may look at these settings but not change them."
              : showProblems && Object.keys(problems).length > 0
                ? "Fix the highlighted fields first."
                : undefined
          }
        />
        {data?.updatedAt && (
          <p className="px-3 text-xs text-slate-400">
            Last saved {formatWhen(data.updatedAt)}
            {data.updatedBy ? ` by ${data.updatedBy}` : ""}
          </p>
        )}
      </div>
    </div>
  );
}
