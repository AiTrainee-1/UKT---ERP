import { useState, type ReactNode } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  FileSignature,
  History,
  LayoutDashboard,
  ListChecks,
  Mail,
  MessageSquareQuote,
  RefreshCw,
  Settings2,
  ShieldCheck,
  UserMinus,
  UserX,
  Wallet,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Button } from "@/components/ui/button";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useOffboardingOverview } from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { ViewOnlyTabNote, useLevel, useViewOnlyLock } from "@/lib/tab-access";
import { isOffboardingPageQuery, tilesOf } from "./logic";
import RegisterOfflineDialog from "./RegisterOfflineDialog";
import RequestPage from "./request/RequestPage";
import {
  OFFBOARDING_BASE,
  OFFBOARDING_SETTINGS_PATH,
  OFFBOARDING_TABS,
  OFFBOARDING_TAB_KEY,
  OFFBOARDING_TAB_LABEL,
  isSettingsAddress,
  requestAddress,
  requestPath,
  tabOf,
  tabPath,
  type OffboardingTab,
} from "./routes";
import EmailTab from "./tabs/EmailTab";
import InterviewTab from "./tabs/InterviewTab";
import OverviewTab from "./tabs/OverviewTab";
import { ApprovalTab, ClearanceTab, DocumentsTab, HistoryTab, NoticeTab, SettlementTab } from "./tabs/QueueTabs";
import RequestsTab from "./tabs/RequestsTab";

const TAB_ICON: Record<OffboardingTab, ReactNode> = {
  overview: <LayoutDashboard size={13} />,
  requests: <ListChecks size={13} />,
  "notice-period": <CalendarClock size={13} />,
  clearance: <ShieldCheck size={13} />,
  "exit-interview": <MessageSquareQuote size={13} />,
  settlement: <Wallet size={13} />,
  documents: <FileSignature size={13} />,
  approvals: <UserX size={13} />,
  "email-automation": <Mail size={13} />,
  history: <History size={13} />,
};

/** The address keys each tab's own list owns: they stay with their tab when another tab is opened. */
const OWN_KEYS = {
  requests: ["stage", "q", "department", "branch", "source", "lwd", "page", "new"],
  "notice-period": ["stage", "q", "page"],
  clearance: ["dept", "q", "page"],
  "exit-interview": ["show", "q", "page"],
  settlement: ["status", "q", "page"],
  documents: ["stage", "q", "page"],
  approvals: ["stage", "q", "page"],
  history: ["stage", "q", "page"],
  "email-automation": ["show"],
} as const;

/**
 * Staff Offboarding (/hr/resignation, Phase 3, 2026-11-28): the owner's "Resignation & Exit Management". ONE row of tabs,
 * each its own address (as Staff Onboarding): Overview | Requests | Notice period | Clearance | Exit interview |
 * Settlement | Exit documents | Final approval | Email automation | History. "Register offline resignation" records a
 * resignation handed in on paper. A tab the role may not see is left out (its key under `recruitment.resignations`
 * follows the page until set).
 */
function OffboardingHome() {
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const level = useLevel();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isOffboardingPageQuery }) > 0;
  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  const visible = OFFBOARDING_TABS.filter((t) => level(OFFBOARDING_TAB_KEY[t]) !== "hidden");
  const asked = tabOf(location);
  const overview = useOffboardingOverview(visible.length > 0);
  const tiles = tilesOf(overview.data);
  const newOpen = new URLSearchParams(search).get("new") === "1";
  const [dialogOpen, setDialogOpen] = useState(false);

  const tab = asked && visible.includes(asked) ? asked : null;
  const tabLevel = tab ? level(OFFBOARDING_TAB_KEY[tab]) : "hidden";
  const tabViewOnly = !pageViewOnly && tabLevel === "view";
  useViewOnlyLock(tabViewOnly, tab);
  const requestsEdit = !pageViewOnly && level(OFFBOARDING_TAB_KEY.requests) === "edit";
  const tabEdit = !pageViewOnly && tabLevel === "edit";
  const canEmail = !pageViewOnly && level("recruitment.communication") === "edit";

  if (visible.length === 0) {
    return (
      <HrLayout>
        <p
          className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
          data-testid="offboarding-nothing-open"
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
    label: OFFBOARDING_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(t === "requests" && tiles.approvalPending ? { count: tiles.approvalPending } : {}),
    ...(t === "clearance" && tiles.clearancePending ? { count: tiles.clearancePending } : {}),
    ...(t === "approvals" && tiles.readyForSeparation ? { count: tiles.readyForSeparation } : {}),
  }));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="offboarding-page">
        <div className="flex flex-wrap items-start justify-between gap-4">
          {/* the title shares its row with the buttons: without a basis its long description took the whole row */}
          <div className="min-w-0 flex-1 basis-72">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
              <UserMinus size={22} className="text-[#006496]" aria-hidden /> Staff Offboarding
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Resignation &amp; exit management: approval, notice period, clearance, settlement, exit documents and the
              final separation. The employee stays active until HR confirms the separation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => queryClient.invalidateQueries({ predicate: isOffboardingPageQuery })}
              disabled={fetching}
            >
              <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
            </Button>
            {level("recruitment.settings") !== "hidden" && (
              <Button asChild variant="outline" size="sm" className="gap-1.5 text-xs">
                <Link href={OFFBOARDING_SETTINGS_PATH}>
                  <Settings2 size={13} /> Settings
                </Link>
              </Button>
            )}
            {requestsEdit && (
              <Button
                size="sm"
                className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
                onClick={() => setDialogOpen(true)}
                data-testid="register-offline"
              >
                <UserMinus size={13} /> Register offline resignation
              </Button>
            )}
          </div>
        </div>

        <SubtabBar base={OFFBOARDING_BASE} items={items} value={tab} testId="offboarding-tabs" ownKeys={OWN_KEYS} />

        <ViewOnlyTabNote show={tabViewOnly} />

        {tab === "overview" && <OverviewTab />}
        {tab === "requests" && <RequestsTab canEmail={canEmail} />}
        {tab === "notice-period" && <NoticeTab />}
        {tab === "clearance" && <ClearanceTab canEdit={tabEdit} />}
        {tab === "exit-interview" && <InterviewTab />}
        {tab === "settlement" && <SettlementTab />}
        {tab === "documents" && <DocumentsTab canEdit={tabEdit} />}
        {tab === "approvals" && <ApprovalTab canEdit={tabEdit} />}
        {tab === "email-automation" && <EmailTab />}
        {tab === "history" && <HistoryTab />}
      </div>
      <RegisterOfflineDialog open={requestsEdit && (dialogOpen || newOpen)} onClose={closeNew} />
    </HrLayout>
  );
}

/**
 * Every address under /hr/resignation: a resignation's page (/requests/<id>/<tab>), the settings address (it opens
 * Recruitment settings, the Offboarding tab) or the module's tabs. A resignation address without a tab opens the Timeline.
 */
export default function StaffOffboarding() {
  const [location] = useLocation();
  const search = useSearch();
  if (isSettingsAddress(location)) return <Redirect to={OFFBOARDING_SETTINGS_PATH} replace />;
  const request = requestAddress(location);
  if (request) {
    if (!request.tab) return <Redirect to={`${requestPath(request.id)}${search ? `?${search}` : ""}`} replace />;
    return <RequestPage key={request.id} id={request.id} tab={request.tab} />;
  }
  return <OffboardingHome />;
}
