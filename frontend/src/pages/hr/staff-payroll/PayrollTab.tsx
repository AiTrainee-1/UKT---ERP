import { BookOpenCheck, CircleSlash, ListChecks, PauseCircle, UserMinus, UserPlus } from "lucide-react";
import { ViewSwitch, type ViewOption } from "@/components/payroll/kit/ViewSwitch";
import { usePayrollMonthStatus, useStaffPageCounts, type StaffPageCounts } from "@/lib/api-client/custom-hooks";
import { pickVisible, useLevel, useViewOnlyLock, ViewOnlyTabNote, visibleItems } from "@/lib/tab-access";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { HoldPage } from "./pages/HoldPage";
import { NewJoinersPage } from "./pages/NewJoinersPage";
import { NotIncludedPage } from "./pages/NotIncludedPage";
import { SkippedPage } from "./pages/SkippedPage";
import type { StaffSubPageProps } from "./pages/types";
import { RulesPage } from "./rules/RulesPage";
import { ThisMonthPage } from "./this-month/ThisMonthPage";
import { STAFF_VIEWS, STAFF_VIEW_KEY, resolveStaffView, staffPeriodLabel, type StaffView } from "./logic";

type UrlSetter = (patch: Record<string, string>) => void;

/** The sub-tab open now: the one the address asks for (old names too) when this role may see it, else the first it may. */
export function useStaffView(url: Record<string, string>) {
  const level = useLevel();
  const visibleViews = visibleItems(STAFF_VIEWS, (v) => STAFF_VIEW_KEY[v], level);
  const view: StaffView = pickVisible(resolveStaffView(url.view), visibleViews);
  return { view, visibleViews, level };
}

const VIEW_LABEL: Record<StaffView, string> = {
  this_month: "This Month",
  hold: "Hold",
  new_joiners: "New Joiners",
  skipped: "Skipped",
  not_included: "Not Included",
  rules: "Rules",
};

const VIEW_ICON: Record<StaffView, ViewOption<StaffView>["icon"]> = {
  this_month: ListChecks,
  hold: PauseCircle,
  new_joiners: UserPlus,
  skipped: CircleSlash,
  not_included: UserMinus,
  rules: BookOpenCheck,
};

/** The count on each sub-tab (Rules has none); null while the counts load, none when they could not be loaded. */
export function subTabCount(
  view: StaffView,
  counts: StaffPageCounts | undefined,
  loading: boolean,
): number | null | undefined {
  if (view === "rules") return undefined;
  if (loading) return null;
  if (!counts) return undefined;
  const byView: Record<Exclude<StaffView, "rules">, number> = {
    this_month: counts.thisMonth,
    hold: counts.hold,
    new_joiners: counts.newJoiners,
    skipped: counts.skipped,
    not_included: counts.notIncluded,
  };
  return byView[view];
}

// The pages that ask HR to act draw the eye while they list anyone.
const VIEW_TONE: Partial<Record<StaffView, ViewOption<StaffView>["tone"]>> = {
  hold: "warning",
  new_joiners: "warning",
  skipped: "warning",
};

/**
 * The Payroll tab's sub-tabs, directly under the page's own tabs (owner 2026-12-03): This Month | Hold | New Joiners |
 * Skipped | Not Included | Rules, each with its count. They only move between pages, so a View-only role may use them
 * ("New Joiners" would otherwise read as a "new" button to the view-only lock).
 */
export function PayrollSubTabs({
  month,
  year,
  url,
  setUrl,
}: {
  month: number;
  year: number;
  url: Record<string, string>;
  setUrl: UrlSetter;
}) {
  const { view, visibleViews } = useStaffView(url);
  const counts = useStaffPageCounts(month, year, visibleViews.length > 0);
  if (visibleViews.length === 0) return null;
  const options: ViewOption<StaffView>[] = visibleViews.map((v) => ({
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
        onChange={(next) => setUrl({ view: next })}
        accent="indigo"
        ariaLabel="Payroll pages"
        wrap
      />
    </div>
  );
}

/**
 * The Payroll tab of the Staff Payroll page: the sub-page the sub-tabs above chose, for the one month the page header
 * chose. Every sub-page gets the month's workflow status (open / confirmed / finalized / paid) and the address.
 */
export function PayrollTab({
  month,
  year,
  url,
  setUrl,
  onPeriodChange,
}: {
  month: number;
  year: number;
  url: Record<string, string>;
  setUrl: UrlSetter;
  onPeriodChange: (month: number, year: number) => void;
}) {
  const { view, visibleViews, level } = useStaffView(url);
  const monthStatus = usePayrollMonthStatus(month, year);
  // A sub-page this role may only VIEW while the Payroll tab itself is editable (StaffPayroll locks a View-only tab).
  const viewLocked = visibleViews.length > 0 && level("payroll") !== "view" && level(STAFF_VIEW_KEY[view]) === "view";
  useViewOnlyLock(viewLocked, view);

  const props: StaffSubPageProps = {
    month,
    year,
    periodLabel: staffPeriodLabel({ month, year }),
    status: monthStatus.data,
    url,
    setUrl,
  };

  return (
    <div className="space-y-5" data-testid="staff-payroll-tab" data-view={view}>
      <ViewOnlyTabNote show={viewLocked} />
      {visibleViews.length === 0 ? (
        <p
          className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
          data-testid="staff-nothing-open"
        >
          Nothing on this page is open to your role.
        </p>
      ) : view === "this_month" ? (
        <ThisMonthPage {...props} onPeriodChange={onPeriodChange} />
      ) : view === "hold" ? (
        <HoldPage {...props} />
      ) : view === "new_joiners" ? (
        <NewJoinersPage {...props} />
      ) : view === "skipped" ? (
        <SkippedPage {...props} />
      ) : view === "not_included" ? (
        <NotIncludedPage {...props} />
      ) : (
        <RulesPage {...props} />
      )}
    </div>
  );
}
