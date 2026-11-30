import { useState, type ReactNode } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  ClipboardCheck,
  FileSignature,
  History,
  LayoutDashboard,
  Mail,
  RefreshCw,
  Settings2,
  ShieldCheck,
  UserPlus,
  Users,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Button } from "@/components/ui/button";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useOnboardingOverview } from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { ViewOnlyTabNote, useLevel, useViewOnlyLock } from "@/lib/tab-access";
import CandidatePage from "./candidate/CandidatePage";
import { isOnboardingPageQuery, tilesOf } from "./logic";
import NewCandidateDialog from "./NewCandidateDialog";
import {
  ONBOARDING_BASE,
  ONBOARDING_TABS,
  ONBOARDING_TAB_KEY,
  ONBOARDING_TAB_LABEL,
  candidateAddress,
  candidatePath,
  tabOf,
  tabPath,
  type OnboardingTab,
} from "./routes";
import CandidatesTab from "./tabs/CandidatesTab";
import EmailTab from "./tabs/EmailTab";
import OverviewTab from "./tabs/OverviewTab";
import { ApprovalTab, HistoryTab, LettersTab, VerificationTab } from "./tabs/QueueTabs";

const TAB_ICON: Record<OnboardingTab, ReactNode> = {
  overview: <LayoutDashboard size={13} />,
  candidates: <Users size={13} />,
  verification: <ClipboardCheck size={13} />,
  letters: <FileSignature size={13} />,
  approval: <ShieldCheck size={13} />,
  email: <Mail size={13} />,
  history: <History size={13} />,
};

/** The address keys each tab's own list owns: they stay with their tab when another tab is opened. */
const OWN_KEYS = {
  candidates: ["status", "q", "department", "branch", "source", "overdue", "page", "new"],
  verification: ["status", "q", "page"],
  letters: ["status", "q", "page"],
  approval: ["status", "q", "page"],
  history: ["status", "q", "page"],
  email: ["show"],
} as const;

/**
 * Recruitment -> Staff Onboarding (/hr/recruitment/onboarding, Phase 2, 2026-11-28): the owner's "Manage your upcoming
 * employees". ONE row of tabs, each its own address (as the Compensation pages): Overview | Candidates | Verification |
 * Company letters | Final approval | Email automation | History. "New candidate" registers a selected candidate and starts
 * the automation. A tab the role may not see is left out (its key under `recruitment.onboarding` follows the page until set).
 */
function OnboardingHome() {
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const level = useLevel();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isOnboardingPageQuery }) > 0;
  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  const visible = ONBOARDING_TABS.filter((t) => level(ONBOARDING_TAB_KEY[t]) !== "hidden");
  const asked = tabOf(location);
  const overview = useOnboardingOverview(visible.length > 0);
  const tiles = tilesOf(overview.data);
  const newOpen = new URLSearchParams(search).get("new") === "1";
  const [dialogOpen, setDialogOpen] = useState(false);

  const tab = asked && visible.includes(asked) ? asked : null;
  const tabLevel = tab ? level(ONBOARDING_TAB_KEY[tab]) : "hidden";
  const tabViewOnly = !pageViewOnly && tabLevel === "view";
  useViewOnlyLock(tabViewOnly, tab);
  const candidatesLevel = level(ONBOARDING_TAB_KEY.candidates);
  const canEdit = !pageViewOnly && candidatesLevel === "edit";
  const tabEdit = !pageViewOnly && tabLevel === "edit";

  if (visible.length === 0) {
    return (
      <HrLayout>
        <p
          className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
          data-testid="onboarding-nothing-open"
        >
          Nothing on this page is open to your role.
        </p>
      </HrLayout>
    );
  }
  if (!tab) {
    // the bare address, an unknown tab or a hidden one: the first tab the role may open (the query goes along)
    return <Redirect to={`${tabPath(visible[0])}${search && asked ? `?${search}` : ""}`} replace />;
  }

  const closeNew = () => {
    setDialogOpen(false);
    if (newOpen) {
      const params = new URLSearchParams(search);
      params.delete("new");
      const rest = params.toString();
      navigate(`${location}${rest ? `?${rest}` : ""}`, { replace: true });
    }
  };

  const items = visible.map((t) => ({
    value: t,
    label: ONBOARDING_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(t === "verification" && tiles.underVerification ? { count: tiles.underVerification } : {}),
    ...(t === "approval" && tiles.readyToInsert ? { count: tiles.readyToInsert } : {}),
  }));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="onboarding-page">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
              <UserPlus size={22} className="text-[#006496]" aria-hidden /> Staff Onboarding
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Manage your upcoming employees: register a selected candidate, verify what they send, approve and insert
              them into HRMS.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => queryClient.invalidateQueries({ predicate: isOnboardingPageQuery })}
              disabled={fetching}
            >
              <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
            </Button>
            {level("recruitment.settings") !== "hidden" && (
              <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
                <Link href="/hr/recruitment/settings?tab=onboarding">
                  <Settings2 size={13} /> Settings
                </Link>
              </Button>
            )}
            {canEdit && (
              <Button
                size="sm"
                className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
                onClick={() => setDialogOpen(true)}
                data-testid="new-candidate"
              >
                <UserPlus size={13} /> New candidate
              </Button>
            )}
          </div>
        </div>

        <SubtabBar base={ONBOARDING_BASE} items={items} value={tab} testId="onboarding-tabs" ownKeys={OWN_KEYS} />

        <ViewOnlyTabNote show={tabViewOnly} />

        {tab === "overview" && <OverviewTab />}
        {tab === "candidates" && <CandidatesTab canEdit={canEdit} />}
        {tab === "verification" && <VerificationTab />}
        {tab === "letters" && <LettersTab canEdit={tabEdit} />}
        {tab === "approval" && <ApprovalTab />}
        {tab === "email" && <EmailTab />}
        {tab === "history" && <HistoryTab canEdit={canEdit} />}
      </div>
      <NewCandidateDialog open={canEdit && (dialogOpen || newOpen)} onClose={closeNew} />
    </HrLayout>
  );
}

/**
 * Every address under /hr/recruitment/onboarding: a candidate's page (/candidates/<id>/<tab>) or the module's tabs. A
 * candidate address without a tab opens the Timeline.
 */
export default function StaffOnboarding() {
  const [location] = useLocation();
  const search = useSearch();
  const candidate = candidateAddress(location);
  if (candidate) {
    if (!candidate.tab) return <Redirect to={`${candidatePath(candidate.id)}${search ? `?${search}` : ""}`} replace />;
    return <CandidatePage key={candidate.id} id={candidate.id} tab={candidate.tab} />;
  }
  return <OnboardingHome />;
}
