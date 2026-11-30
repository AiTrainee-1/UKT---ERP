import { useLocation } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  Briefcase,
  FileSignature,
  ListChecks,
  Mail,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  UserMinus,
  UserPlus,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { EmailLogPanel, COMMUNICATION_KEY } from "@/components/hr-automation/EmailLogPanel";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { isHrAutomationQuery } from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import TemplatesTab from "@/pages/hr/gmail-control/TemplatesTab";
import AutomationTab from "./AutomationTab";
import HiringSettingsTab from "./HiringSettingsTab";
import LetterTemplatesTab from "./LetterTemplatesTab";
import OffboardingSettingsTab from "./OffboardingSettingsTab";
import OnboardingSettingsTab from "./OnboardingSettingsTab";
import { EMAIL_TEMPLATE_MODULES, asSettingsTab } from "./logic";

const TABS = [
  { value: "letter-templates", label: "Letter templates", icon: <FileSignature size={13} /> },
  { value: "email-templates", label: "Email templates", icon: <Mail size={13} /> },
  { value: "automation", label: "Automation", icon: <SlidersHorizontal size={13} /> },
  { value: "recruitment", label: "Recruitment", icon: <Briefcase size={13} /> },
  { value: "onboarding", label: "Onboarding", icon: <UserPlus size={13} /> },
  { value: "offboarding", label: "Offboarding", icon: <UserMinus size={13} /> },
  { value: "email-log", label: "Email log", icon: <ListChecks size={13} /> },
];

const URL_DEFAULTS = { tab: "letter-templates" };

const isPageQuery = (q: { queryKey: readonly unknown[] }) =>
  isHrAutomationQuery(q) ||
  String(q.queryKey[0]).startsWith("/api/gmail-control/templates") ||
  q.queryKey[0] === "/api/recruitment/settings";

/**
 * Recruitment -> Settings (/hr/recruitment/settings, Phase 1 of the HR Automation Engine, 2026-11-28): the letters HR
 * issues, the wording of the onboarding / offboarding / recruitment emails, how the engine sends on its own, and the log
 * of every email. One row of tabs (in the address as ?tab=); Phase 2 added Onboarding (Staff Onboarding's timeline,
 * documents, letters and portal), Phase 3 Offboarding (Staff Offboarding's notice, clearance, settlement and exit portal)
 * and Phase 4 Recruitment (hiring requirements, the careers page, AI screening, interviews and applicants). The page is
 * `recruitment.settings`; the letters and emails follow "Emails & letters" (`recruitment.communication`).
 */
export default function RecruitmentSettings() {
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel();
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const tab = asSettingsTab(params.tab);
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isPageQuery }) > 0;
  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  const canEditLetters = !pageViewOnly && level(COMMUNICATION_KEY) === "edit";
  const canEditSettings = !pageViewOnly;

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="recruitment-settings">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
              <Settings2 size={22} className="text-[#006496]" /> Recruitment settings
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Letter templates, email wording and the automatic emails of onboarding, offboarding and recruitment
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => queryClient.invalidateQueries({ predicate: isPageQuery })}
            disabled={fetching}
          >
            <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
          </Button>
        </div>

        <PillTabs
          className="h-auto flex-wrap"
          size="sm"
          items={TABS}
          value={tab}
          onChange={(v) => setParams({ tab: v })}
        />

        {tab === "letter-templates" && <LetterTemplatesTab canEdit={canEditLetters} />}
        {tab === "email-templates" && <TemplatesTab modules={EMAIL_TEMPLATE_MODULES} />}
        {tab === "automation" && <AutomationTab canEdit={canEditSettings} canTryPortal={canEditLetters} />}
        {tab === "recruitment" && <HiringSettingsTab canEdit={canEditSettings} />}
        {tab === "onboarding" && <OnboardingSettingsTab canEdit={canEditSettings} />}
        {tab === "offboarding" && <OffboardingSettingsTab canEdit={canEditSettings} />}
        {tab === "email-log" && (
          <EmailLogPanel
            module="all"
            title="Email log"
            description="every onboarding, offboarding and recruitment email, written by HR or sent automatically"
            pageSize={25}
          />
        )}
      </div>
    </HrLayout>
  );
}
