import { BookOpenCheck, CircleSlash, ListChecks, LogOut, PauseCircle, UserMinus, UserPlus } from "lucide-react";
import { useLocation } from "wouter";
import { PeopleAccent } from "@/components/payroll/kit/people-kit";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { ViewSwitch, type ViewOption } from "@/components/payroll/kit/ViewSwitch";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import {
  PAY_CYCLE_INFO,
  useProductionPageCounts,
  useProductionPeriodPagesStatus,
  type CyclePeriod,
  type PayCycle,
  type ProductionPageCounts,
} from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { pickVisible, useLevel, useViewOnlyLock, ViewOnlyTabNote, visibleItems } from "@/lib/tab-access";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import {
  PRODUCTION_VIEWS,
  PRODUCTION_VIEW_KEY,
  formatPeriod,
  resolveProductionView,
  type ProductionView,
  type UrlSetter,
} from "./logic";
import { MovedOutView } from "./MovedOutView";
import { HoldPage } from "./pages/HoldPage";
import { NewJoinersPage } from "./pages/NewJoinersPage";
import { NotIncludedPage } from "./pages/NotIncludedPage";
import { SkippedPage } from "./pages/SkippedPage";
import type { ProductionSubPageProps } from "./pages/types";
import { RulesPage } from "./rules/RulesPage";
import { ThisPeriodPage } from "./this-period/ThisPeriodPage";

/** The sub-page open now: the one the address asks for (old names too) when this role may see it, else the first it may. */
export function useProductionView(url: Record<string, string>) {
  const level = useLevel();
  const visibleViews = visibleItems(PRODUCTION_VIEWS, (v) => PRODUCTION_VIEW_KEY[v], level);
  const view: ProductionView = pickVisible(resolveProductionView(url.view), visibleViews);
  return { view, visibleViews, level };
}

const VIEW_LABEL: Record<ProductionView, string> = {
  this_period: "This Period",
  hold: "Hold",
  new_joiners: "New Joiners",
  skipped: "Skipped",
  not_included: "Not Included",
  moved: "Moved out",
  rules: "Rules",
};

const VIEW_ICON: Record<ProductionView, ViewOption<ProductionView>["icon"]> = {
  this_period: ListChecks,
  hold: PauseCircle,
  new_joiners: UserPlus,
  skipped: CircleSlash,
  not_included: UserMinus,
  moved: LogOut,
  rules: BookOpenCheck,
};

// The pages that ask HR to act draw the eye while they list anyone.
const VIEW_TONE: Partial<Record<ProductionView, ViewOption<ProductionView>["tone"]>> = {
  hold: "warning",
  new_joiners: "warning",
  skipped: "warning",
};

/**
 * The count on each sub-tab (Moved out and Rules have none); null while the counts load, none when they could not be
 * loaded. Not Included counts what it lists when opened: the inactive workers who worked or were paid in the period.
 */
export function subTabCount(
  view: ProductionView,
  counts: ProductionPageCounts | undefined,
  loading: boolean,
): number | null | undefined {
  if (view === "rules" || view === "moved") return undefined;
  if (loading) return null;
  if (!counts) return undefined;
  const byView: Record<Exclude<ProductionView, "rules" | "moved">, number> = {
    this_period: counts.thisPeriod,
    hold: counts.hold,
    new_joiners: counts.newJoiners,
    skipped: counts.skipped,
    not_included: counts.notIncludedRelevant,
  };
  return byView[view];
}

/**
 * The Payroll tab's sub-tabs, directly under the cycle page's own tabs (owner 2026-12-03, as Staff Payroll's): This Period
 * | Hold | New Joiners | Skipped | Not Included | Moved out | Rules, each with its count for the pay period on the page.
 * They only move between pages, so a View-only role may use them ("New Joiners" would otherwise read as a "new" button to
 * the view-only lock). The one other row of choices on a sub-page is a select, never a third row of tabs.
 */
export function PayrollSubTabs({
  cycle,
  period,
  url,
  setUrl,
}: {
  cycle: PayCycle;
  period: CyclePeriod | null;
  url: Record<string, string>;
  setUrl: UrlSetter;
}) {
  const { view, visibleViews } = useProductionView(url);
  const counts = useProductionPageCounts(cycle, period, visibleViews.length > 0);
  if (visibleViews.length === 0) return null;
  const options: ViewOption<ProductionView>[] = visibleViews.map((v) => ({
    value: v,
    label: VIEW_LABEL[v],
    icon: VIEW_ICON[v],
    count: subTabCount(v, counts.data, counts.isLoading),
    tone: VIEW_TONE[v],
  }));
  return (
    <div className="min-w-0" {...{ [VIEW_SAFE_ATTR]: "" }}>
      <ViewSwitch
        options={options}
        value={view}
        // a sub-page change keeps the period (This Period is the default, so it leaves the address)
        onChange={(next) => setUrl({ view: next })}
        accent="amber"
        ariaLabel="Payroll pages"
        wrap
      />
    </div>
  );
}

/**
 * The Payroll tab of a cycle page: the sub-page the sub-tabs above chose, for the one pay period the page chose. Every
 * sub-page gets the period's workflow status (open / confirmed / finalized / paid) and the address.
 */
export function PayrollTab({
  cycle,
  period,
  url,
  setUrl,
  onPeriodChange,
}: {
  cycle: PayCycle;
  period: CyclePeriod;
  url: Record<string, string>;
  setUrl: UrlSetter;
  /** Called as a run starts, so the page keeps showing this period while it is generated. */
  onPeriodChange: (period: CyclePeriod) => void;
}) {
  const [location, navigate] = useLocation();
  const { user } = useAuth();
  const { view, visibleViews, level } = useProductionView(url);
  // the same request (and cache) as the page header's status chip, typed with Confirm / frozen / the batches
  const status = useProductionPeriodPagesStatus(cycle, period);
  // A sub-page this role may only VIEW while the page and the Payroll tab are editable (those have their own locks).
  const viewLocked =
    visibleViews.length > 0 &&
    !isRouteViewOnly(user, location, moduleForPath(location)) &&
    level("production_payroll.payroll") !== "view" &&
    level(PRODUCTION_VIEW_KEY[view]) === "view";
  useViewOnlyLock(viewLocked, view);

  const periodLabel = formatPeriod(period);
  const props: ProductionSubPageProps = {
    cycle,
    period,
    periodLabel,
    label: `${PAY_CYCLE_INFO[cycle].label} ${periodLabel}`,
    status: status.data,
    url,
    setUrl,
  };

  return (
    <PeopleAccent accent="amber">
      <div className="min-w-0 space-y-5" data-testid="pcp-payroll-tab" data-view={view}>
        <ViewOnlyTabNote show={viewLocked} />
        {visibleViews.length === 0 ? (
          <p
            className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
            data-testid="pcp-views-nothing-open"
          >
            Nothing on this page is open to your role.
          </p>
        ) : view === "this_period" ? (
          <ThisPeriodPage {...props} onPeriodChange={onPeriodChange} />
        ) : view === "hold" ? (
          <HoldPage {...props} />
        ) : view === "new_joiners" ? (
          <NewJoinersPage {...props} />
        ) : view === "skipped" ? (
          <SkippedPage {...props} />
        ) : view === "not_included" ? (
          <NotIncludedPage {...props} />
        ) : view === "moved" ? (
          <MovedOutView cycle={cycle} onOpenDetails={(id) => openPayrollDetails(navigate, "production", id)} />
        ) : (
          <RulesPage {...props} />
        )}
      </div>
    </PeopleAccent>
  );
}
