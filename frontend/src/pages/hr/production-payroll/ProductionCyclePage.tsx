import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Factory, Loader2, RefreshCw, Settings as SettingsIcon, Users } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import HrLayout from "@/components/HrLayout";
import { EmptyNote, PayrollLoader } from "@/components/payroll/kit/parts";
import { useIsRefreshingPayroll, useRefreshPayroll } from "@/components/payroll/kit/use-payroll-actions";
import { periodParam, useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Separator } from "@/components/ui/separator";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import {
  PAY_CYCLE_INFO,
  useProductionCycles,
  useProductionPeriodWorkflow,
  useProductionPeriods,
  type CyclePeriod,
  type PayCycle,
} from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { pickVisible, useLevel, useViewOnlyLock, ViewOnlyTabNote, visibleItems } from "@/lib/tab-access";
import { SetupNeeded, UnassignedNotice, cycleSettingsHref, errorText } from "./CycleNotices";
import { EmployeesTab } from "./EmployeesTab";
import { ExcessTab } from "./ExcessTab";
import {
  PRODUCTION_TABS,
  cycleBlurb,
  defaultPeriod,
  isProductionTab,
  periodFromUrl,
  samePeriod,
  type ProductionTab,
} from "./logic";
import { PayrollSubTabs, PayrollTab } from "./PayrollTab";
import { PRODUCTION_PAGE_URL_DEFAULTS } from "./payroll-tab-logic";
import { PayslipTab } from "./PayslipTab";
import { periodStateOf } from "./period-workflow";
import { PeriodStateChip } from "./PeriodStateChip";
import { PeriodPicker } from "./PeriodPicker";
import { TiffinTab } from "./tiffin/TiffinTab";

// Each tab's own permission key (the same on every cycle page); a key with no setting follows "production_payroll".
const TAB_KEY: Record<ProductionTab, string> = {
  payroll: "production_payroll.payroll",
  employees: "production_payroll.employees",
  salary: "production_payroll.salary",
  tiffin: "production_payroll.tiffin",
  payslip: "production_payroll.payslip",
};

// The "salary" tab is the Excess tab since 2026-11-20 (same value and permission key, so old links and roles keep working).
const TAB_LABEL: Record<ProductionTab, string> = {
  payroll: "Payroll",
  employees: "Employees",
  salary: "Excess",
  tiffin: "Tiffin Allowance",
  payslip: "Payslip",
};

/**
 * The Weekly Production Payroll page (owner 2026-12-04: Weekly payroll is the single source of truth): every production
 * worker's week is generated, finalized and (for the Weekly workers) paid here; the BiWeekly and Monthly pages are
 * consolidated/ConsolidatedCyclePage.tsx. The page's state (tab, pay period, view, filters) lives in the address, so a
 * reload, a shared link and Back from a payroll's details page all land on the same screen; the week is chosen once, here,
 * for every tab (Payroll, Employees, Excess and Payslip).
 */
export default function ProductionCyclePage({ cycle }: { cycle: PayCycle }) {
  const info = PAY_CYCLE_INFO[cycle];
  const [url, setUrl] = useUrlParams(PRODUCTION_PAGE_URL_DEFAULTS);
  // The Payroll tab's sub-pages keep their own (prefixed) filters in the address: they read every key of it, not only the
  // page's own defaults.
  const search = useSearch();
  const pageUrl = useMemo(() => ({ ...Object.fromEntries(new URLSearchParams(search)), ...url }), [search, url]);
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel();
  // Only the tabs this role may see: a hidden tab is never shown (or mounted), also when the address asks for it.
  const visibleTabs = visibleItems(PRODUCTION_TABS, (t) => TAB_KEY[t], level);
  const tab: ProductionTab = pickVisible(isProductionTab(url.tab) ? url.tab : "payroll", visibleTabs);
  // A tab this role may only VIEW on a page it may edit: lock that tab's change buttons (HrLayout locks a View-only page).
  const tabViewOnly =
    visibleTabs.length > 0 &&
    !isRouteViewOnly(user, location, moduleForPath(location)) &&
    level(TAB_KEY[tab]) === "view";
  useViewOnlyLock(tabViewOnly, tab);
  const refresh = useRefreshPayroll();
  const refreshing = useIsRefreshingPayroll();

  // An older period is opened by a date inside it: the list is asked for it, then the page moves onto it.
  const [around, setAround] = useState<string | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  const cycles = useProductionCycles();
  const periods = useProductionPeriods(cycle, around);
  const summary = cycles.data?.cycles.find((c) => c.cycle === cycle);
  const needsSetup = !!summary && !summary.configured;
  // the Weekly roster is every active production worker (2026-12-04); an older server only knows who is assigned
  const rosterCount = summary ? (summary.roster ?? summary.assigned) : null;

  // The period in the address, else the one the cycle is due to pay next (the page follows it until one is chosen).
  const urlPeriod = useMemo(() => periodFromUrl(url.period), [url.period]);
  const periodRows = periods.data?.periods;
  const period = useMemo(() => urlPeriod ?? defaultPeriod(periodRows ?? []), [urlPeriod, periodRows]);

  useEffect(() => {
    if (!wanted || !periods.data || periods.isFetching) return;
    const holding = periods.data.periods.find((p) => p.periodStart <= wanted && wanted <= p.periodEnd);
    if (holding) setUrl({ period: periodParam(holding) });
    setWanted(null);
  }, [wanted, periods.data, periods.isFetching, setUrl]);

  // A period in the address that the list does not offer (an old one, after a reload or Back) is added to the list.
  useEffect(() => {
    if (!urlPeriod || around || wanted || !periods.data || periods.isFetching) return;
    if (!periods.data.periods.some((p) => samePeriod(p, urlPeriod))) setAround(urlPeriod.periodStart);
  }, [urlPeriod, around, wanted, periods.data, periods.isFetching]);

  // ... and when even the list around its first day does not have it, it is no longer a period of this cycle (its dates
  // were changed in Settings since, 2026-12-04): the page moves onto the period that now holds that day (else the one
  // due next), so it never keeps asking the server about a period that does not exist any more.
  useEffect(() => {
    if (!urlPeriod || around !== urlPeriod.periodStart || wanted || !periods.data || periods.isFetching) return;
    if (periods.data.periods.some((p) => samePeriod(p, urlPeriod))) return;
    const day = urlPeriod.periodStart;
    const holding = periods.data.periods.find((p) => p.periodStart <= day && day <= p.periodEnd);
    setUrl({ period: holding ? periodParam(holding) : "" });
  }, [urlPeriod, around, wanted, periods.data, periods.isFetching, setUrl]);

  const pickDate = (date: string) => {
    setAround(date);
    setWanted(date);
  };
  const changePeriod = useCallback((next: CyclePeriod) => setUrl({ period: periodParam(next) }), [setUrl]);
  // Every tab keeps its own filters under its own keys, so switching tabs never mixes them (and the filters of a tab
  // that was left are still there when it is opened again).
  const changeTab = (next: string) => {
    if (visibleTabs.includes(next as ProductionTab)) setUrl({ tab: next });
  };

  const showPeriodBar = visibleTabs.length > 0 && !cycles.isLoading && !needsSetup;
  // where the chosen pay period stands (Not generated / Generated / Payroll Done / Paid), beside the cycle's name
  const periodWorkflow = useProductionPeriodWorkflow(cycle, showPeriodBar ? period : null);

  let body: ReactNode;
  if (visibleTabs.length === 0) {
    body = (
      <p
        className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
        data-testid="pcp-nothing-open"
      >
        Nothing on this page is open to your role.
      </p>
    );
  } else if (cycles.isLoading) {
    body = <PayrollLoader label="Loading the pay cycle" />;
  } else if (needsSetup) {
    body = <SetupNeeded cycle={cycle} problem={summary?.configError ?? "The period of this cycle is not set up."} />;
  } else if (!period) {
    body = periods.isError ? (
      <EmptyNote
        icon={AlertTriangle}
        title="The pay periods could not be loaded"
        hint={errorText(periods.error, "The server did not answer.")}
        testId="pcp-periods-error"
        action={
          <Button variant="outline" className="mt-2" onClick={() => void periods.refetch()}>
            Try again
          </Button>
        }
      />
    ) : periods.isLoading ? (
      <PayrollLoader label="Loading the pay periods" />
    ) : (
      <EmptyNote
        icon={AlertTriangle}
        title={`No pay period is available for the ${info.label} cycle`}
        hint="Check the period rule of this cycle in Settings."
        testId="pcp-no-period"
      />
    );
  } else if (tab === "payroll") {
    body = <PayrollTab cycle={cycle} period={period} url={pageUrl} setUrl={setUrl} onPeriodChange={changePeriod} />;
  } else if (tab === "employees") {
    body = <EmployeesTab cycle={cycle} period={period} url={url} setUrl={setUrl} onPeriodChange={changePeriod} />;
  } else if (tab === "payslip") {
    body = <PayslipTab cycle={cycle} period={period} url={url} setUrl={setUrl} />;
  } else if (tab === "tiffin") {
    body = <TiffinTab cycle={cycle} period={period} url={url} setUrl={setUrl} />;
  } else {
    body = <ExcessTab cycle={cycle} period={period} />;
  }

  return (
    <HrLayout>
      <div className="space-y-6" data-testid={`production-payroll-${cycle}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-2xl font-black text-gray-900">
              <Factory size={22} className="text-amber-600" /> Production Payroll
              <span
                className="rounded-full bg-amber-100 px-3 py-0.5 text-sm font-bold text-amber-800"
                data-testid="pcp-cycle-badge"
              >
                {info.label}
              </span>
              {showPeriodBar && periodWorkflow.data && (
                <PeriodStateChip state={periodStateOf(periodWorkflow.data.state)} testId="pcp-header-state" />
              )}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">{cycleBlurb(cycle)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm" className="h-9 gap-2">
              <Link href="/hr/employees/productionEmployee">
                <Users size={14} /> Production Employees
                {rosterCount !== null ? <span className="text-muted-foreground">({rosterCount})</span> : null}
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm" className="h-9 gap-2">
              <Link href={cycleSettingsHref(cycle)}>
                <SettingsIcon size={14} /> {info.label} settings
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-9 w-9 rounded-xl"
              aria-label="Reload the payroll figures"
              title="Reload the payroll figures"
              onClick={() => void refresh()}
              disabled={refreshing}
              data-testid="pcp-refresh"
            >
              {refreshing ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
            </Button>
          </div>
        </div>

        <UnassignedNotice unassigned={cycles.data?.unassigned ?? 0} />

        {/* the Payroll tab's own sub-pages sit directly under the page's tabs (owner 2026-12-03, as Staff Payroll's) */}
        <div className="space-y-3">
          <PillTabs
            items={visibleTabs.map((t) => ({
              value: t,
              label: TAB_LABEL[t],
              ...(t === "employees" && rosterCount !== null ? { count: rosterCount } : {}),
            }))}
            value={tab}
            onChange={changeTab}
            baseColor="#d97706"
          />
          {tab === "payroll" && showPeriodBar && (
            <PayrollSubTabs cycle={cycle} period={period} url={pageUrl} setUrl={setUrl} />
          )}
        </div>

        <Separator />

        <ViewOnlyTabNote show={tabViewOnly} />

        {showPeriodBar && (
          <PeriodPicker
            cycle={cycle}
            periods={periods.data}
            period={period}
            onChange={changePeriod}
            onPickDate={pickDate}
            loading={periods.isLoading}
            workflow={periodWorkflow.data}
          />
        )}

        {body}
      </div>
    </HrLayout>
  );
}
