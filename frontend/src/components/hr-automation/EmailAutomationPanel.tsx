import { AlertTriangle, CalendarClock, CheckCircle2, Mail, PauseCircle, Pencil, XCircle } from "lucide-react";
import { Link } from "wouter";
import { KpiTile, SectionCard } from "@/components/payroll/kit/parts";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useLevel } from "@/lib/tab-access";
import {
  hrAutomationErrorText,
  useGmailControlTemplates,
  useHrEmailStats,
  useUpdateGmailControlTemplate,
  type HrAutomationModule,
} from "@/lib/api-client/custom-hooks";
import { COMMUNICATION_KEY, EmailLogPanel } from "./EmailLogPanel";
import { EmailQueuePanel } from "./EmailQueuePanel";
import { moduleLabel } from "./shared";

/** Where the wording of every email type is edited (Recruitment settings -> Email templates). */
export const EMAIL_TEMPLATES_PATH = "/hr/recruitment/settings?tab=email-templates";

export type AutomationSection = "overview" | "queue" | "log";

/**
 * A module's automatic email at a glance: the figures (sent / scheduled / failed / not sent, the mail provider and whether
 * this server may send at all), the module's automatic email types with their on / off switch (the Gmail Control switch)
 * and a link to their wording, then the queue and the log. `show` picks the parts, so a page that has a tab for each can
 * place them one per tab (one row of tabs, never a tab inside a tab).
 */
export function EmailAutomationPanel({
  module,
  show = ["overview", "queue", "log"],
}: {
  module: HrAutomationModule;
  show?: AutomationSection[];
}) {
  const { toast } = useToast();
  const stats = useHrEmailStats(module);
  const templates = useGmailControlTemplates();
  const update = useUpdateGmailControlTemplate();
  const mayEdit = useLevel()(COMMUNICATION_KEY) === "edit";
  const types = (templates.data ?? []).filter((t) => t.category === module);
  const s = stats.data;

  const toggle = (emailType: string, label: string, isEnabled: boolean) =>
    update.mutate(
      { emailType, data: { isEnabled } },
      {
        onSuccess: () => toast({ title: `${label}: ${isEnabled ? "switched on" : "switched off"}` }),
        onError: (err) =>
          toast({
            title: "Couldn't change the switch",
            description: hrAutomationErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );

  return (
    <div className="space-y-5" data-testid={`email-automation-${module}`}>
      {show.includes("overview") && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <KpiTile
              label="Sent"
              value={s?.sent ?? 0}
              icon={CheckCircle2}
              tone="bg-emerald-50 text-emerald-800"
              loading={stats.isLoading}
              testId="automation-sent"
            />
            <KpiTile
              label="Scheduled"
              value={s?.scheduled ?? 0}
              icon={CalendarClock}
              tone="bg-blue-50 text-blue-800"
              loading={stats.isLoading}
              testId="automation-scheduled"
            />
            <KpiTile
              label="Failed"
              value={s?.failed ?? 0}
              icon={XCircle}
              tone="bg-red-50 text-red-800"
              loading={stats.isLoading}
              testId="automation-failed"
            />
            <KpiTile
              label="Not sent"
              value={s?.blocked ?? 0}
              sub="held back by a switch or this server"
              icon={PauseCircle}
              tone="bg-amber-50 text-amber-800"
              loading={stats.isLoading}
              testId="automation-blocked"
            />
          </div>

          {stats.isError ? (
            <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">
              {hrAutomationErrorText(stats.error, "The figures could not be loaded.")}
            </p>
          ) : s && !s.sendingAllowed ? (
            <div
              className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200"
              data-testid="automation-blocked-notice"
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                <b>No email can be sent from this server right now.</b> {s.blockReason ?? ""} Emails are still logged as
                not sent.
              </span>
            </div>
          ) : s ? (
            <p className="flex items-center gap-1.5 text-xs text-slate-500" data-testid="automation-provider">
              <Mail size={13} aria-hidden /> Sent through {s.provider}
            </p>
          ) : null}

          <SectionCard
            title={`${moduleLabel(module)}: automatic emails`}
            description="Each email the system sends on its own. Switch one off to stop it going out; the wording is edited in Email templates."
            icon={Mail}
            testId="automation-types"
          >
            {templates.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : templates.isError ? (
              <p role="alert" className="text-sm text-red-700">
                {hrAutomationErrorText(templates.error, "The email types could not be loaded.")}
              </p>
            ) : types.length === 0 ? (
              <p className="text-sm text-slate-500">This module has no automatic emails yet.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {types.map((t) => (
                  <li
                    key={t.emailType}
                    className="flex flex-wrap items-center gap-3 py-2.5"
                    data-testid={`type-${t.emailType}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900">{t.label}</p>
                      {t.description && <p className="text-xs text-slate-500">{t.description}</p>}
                      {t.moduleEnabled === false && (
                        <p className="text-xs font-medium text-amber-700">
                          All {moduleLabel(module).toLowerCase()} emails are switched off
                          {module === "recruitment" ? " in Gmail Control" : " in Recruitment settings, Automation"}.
                        </p>
                      )}
                    </div>
                    <Link
                      href={EMAIL_TEMPLATES_PATH}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#006496] hover:underline"
                    >
                      <Pencil size={11} aria-hidden /> Edit wording
                    </Link>
                    <Switch
                      checked={t.isEnabled}
                      onCheckedChange={(on) => toggle(t.emailType, t.label, on)}
                      disabled={!mayEdit || update.isPending}
                      aria-label={`${t.label}: send automatically`}
                      data-testid={`type-switch-${t.emailType}`}
                    />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </>
      )}

      {show.includes("queue") && <EmailQueuePanel module={module} />}
      {show.includes("log") && <EmailLogPanel module={module} title={`${moduleLabel(module)} emails`} />}
    </div>
  );
}

export default EmailAutomationPanel;
