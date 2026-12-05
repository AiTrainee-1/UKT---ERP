import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CalendarDays, Factory, Loader2, RefreshCw, Settings as SettingsIcon, Users } from "lucide-react";
import { Link, useLocation } from "wouter";
import HrLayout from "@/components/HrLayout";
import { PayrollLoader } from "@/components/payroll/kit/parts";
import { PeopleAccent } from "@/components/payroll/kit/people-kit";
import { openPayrollDetails, useUrlParams } from "@/components/payroll/kit/url-state";
import { useIsRefreshingPayroll, useRefreshPayroll } from "@/components/payroll/kit/use-payroll-actions";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Separator } from "@/components/ui/separator";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import {
  PAY_CYCLE_INFO,
  useConsolidatedRows,
  useConsolidatedWindow,
  useConsolidatedWindows,
  useProductionCycles,
  type ConsolidatedCycle,
  type CyclePeriod,
} from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { pickVisible, useLevel, useViewOnlyLock, ViewOnlyTabNote, visibleItems } from "@/lib/tab-access";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { PeriodError, SetupNeeded, cycleSettingsHref, errorText } from "../CycleNotices";
import { cycleBlurb, formatPeriod } from "../logic";
import { MovedOutView } from "../MovedOutView";
import { TiffinTab } from "../tiffin/TiffinTab";
import { HistoryView } from "./HistoryView";
import {
  CONSOLIDATED_URL_DEFAULTS,
  CONSOLIDATED_VIEWS,
  CONSOLIDATED_VIEW_KEY,
  CONSOLIDATED_VIEW_LABEL,
  WINDOW_WEEKS,
  defaultWindow,
  resolveConsolidatedView,
  sameWindow,
  windowFromUrl,
  windowParam,
  type ConsolidatedView,
} from "./logic";
import { WindowPicker } from "./WindowBar";
import { WindowHoldPage } from "./WindowHoldPage";
import { WindowPage } from "./WindowPage";

const STATE_TONE = { open: "neutral", ready: "info", finalized: "accent", paid: "success" } as const;

/**
 * The BiWeekly / Monthly Production Payroll page (owner 2026-12-04: WEEKLY payroll is the single source of truth). Nothing
 * is generated here: a window of 2 (BiWeekly) or 4 (Monthly) weeks consolidates the category's finalized weeks of Weekly
 * payroll. One row of sub-tabs: This Window (its weeks, Finalize / Unlock / Mark as Paid, the payment batch and the
 * workers with their weeks added up), Hold, Moved out, and History (the old per-cycle periods, read only). The window,
 * the sub-tab and the filters live in the address.
 */
export default function ConsolidatedCyclePage({ cycle }: { cycle: ConsolidatedCycle }) {
  const info = PAY_CYCLE_INFO[cycle];
  const [url, setUrl] = useUrlParams(CONSOLIDATED_URL_DEFAULTS);
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const level = useLevel();
  const refresh = useRefreshPayroll();
  const refreshing = useIsRefreshingPayroll();

  // only the sub-tabs this role may see (the Payroll tab's key hides them all)
  const payrollHidden = level("production_payroll.payroll") === "hidden";
  const visibleViews = payrollHidden ? [] : visibleItems(CONSOLIDATED_VIEWS, (v) => CONSOLIDATED_VIEW_KEY[v], level);
  const view: ConsolidatedView = pickVisible(resolveConsolidatedView(url.view), visibleViews);
  const viewLocked =
    visibleViews.length > 0 &&
    !isRouteViewOnly(user, location, moduleForPath(location)) &&
    level(CONSOLIDATED_VIEW_KEY[view]) === "view";
  useViewOnlyLock(viewLocked, view);

  // the window in the address, else the one due next. A window the list does not offer (an old one, after a reload or
  // Back) is asked for around its first day; when even that list does not have it, it is no longer a window (the first
  // week changed in Settings) and the page moves onto the window that now holds that day.
  const [back, setBack] = useState(6);
  const [around, setAround] = useState<string | null>(null);
  const urlWindow = useMemo(() => windowFromUrl(url.window), [url.window]);
  const windows = useConsolidatedWindows(cycle, { back, ...(around ? { around } : {}) });
  const list = useMemo(() => windows.data?.windows ?? [], [windows.data]);
  const window = useMemo(() => urlWindow ?? defaultWindow(list), [urlWindow, list]);

  useEffect(() => {
    if (!urlWindow || !windows.data || windows.isFetching) return;
    if (list.some((w) => sameWindow(w, urlWindow))) return;
    if (around !== urlWindow.periodStart) {
      setAround(urlWindow.periodStart);
      return;
    }
    const holding = list.find((w) => w.periodStart <= urlWindow.periodStart && urlWindow.periodStart <= w.periodEnd);
    setUrl({ window: holding ? windowParam(holding) : "" });
  }, [urlWindow, around, windows.data, windows.isFetching, list, setUrl]);

  const onWindowPage = view === "window" || view === "hold";
  // the Tiffin Allowance sub-tab follows the window picker too (its own list, not the window's rows)
  const showsWindow = onWindowPage || view === "tiffin";
  const known = !!window && list.some((w) => sameWindow(w, window));
  const status = useConsolidatedWindow(cycle, onWindowPage && known ? window : null);
  const rows = useConsolidatedRows(cycle, onWindowPage && known ? window : null);
  const cycles = useProductionCycles();
  const summary = cycles.data?.cycles.find((c) => c.cycle === cycle);
  const label = window ? `${info.label} ${formatPeriod(window)}` : info.label;
  const changeWindow = (next: CyclePeriod) => setUrl({ window: windowParam(next), batch: "" });
  const setupProblem =
    windows.isError && /first week/i.test(errorText(windows.error, "")) ? errorText(windows.error, "") : null;

  let body: ReactNode;
  if (visibleViews.length === 0) {
    body = (
      <p
        className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
        data-testid="pcw-nothing-open"
      >
        Nothing on this page is open to your role.
      </p>
    );
  } else if (view === "moved") {
    body = <MovedOutView cycle={cycle} onOpenDetails={(id) => openPayrollDetails(navigate, "production", id)} />;
  } else if (view === "history") {
    body = <HistoryView cycle={cycle} label={info.label} url={url} setUrl={setUrl} />;
  } else if (setupProblem) {
    body = <SetupNeeded cycle={cycle} problem={setupProblem} />;
  } else if (windows.isError) {
    body = <PeriodError error={windows.error} onRetry={() => void windows.refetch()} retrying={windows.isFetching} />;
  } else if (windows.isLoading || !window || !known) {
    body = <PayrollLoader label="Loading the windows" />;
  } else if (view === "tiffin") {
    body = <TiffinTab cycle={cycle} period={window} url={url} setUrl={setUrl} />;
  } else if (view === "hold") {
    body = (
      <WindowHoldPage
        cycle={cycle}
        window={window}
        label={label}
        status={status.data}
        rowsQuery={rows}
        url={url}
        setUrl={setUrl}
      />
    );
  } else {
    body = (
      <WindowPage
        cycle={cycle}
        window={window}
        label={label}
        status={status.data}
        statusQuery={status}
        rowsQuery={rows}
        url={url}
        setUrl={setUrl}
      />
    );
  }

  const state = status.data?.state;
  return (
    <HrLayout>
      <PeopleAccent accent="amber">
        <div className="min-w-0 space-y-6" data-testid={`production-payroll-${cycle}`} data-view={view}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex flex-wrap items-center gap-2 text-2xl font-black text-gray-900">
                <Factory size={22} className="text-amber-600" /> Production Payroll
                <span
                  className="rounded-full bg-amber-100 px-3 py-0.5 text-sm font-bold text-amber-800"
                  data-testid="pcp-cycle-badge"
                >
                  {info.label}
                </span>
                {onWindowPage && state && (
                  <Pill tone={STATE_TONE[state]} testId="pcw-header-state">
                    {status.data!.stateLabel}
                  </Pill>
                )}
              </h2>
              <p className="mt-0.5 text-sm text-muted-foreground" data-testid="pcw-blurb">
                {cycleBlurb(cycle)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" size="sm" className="h-9 gap-2">
                <Link href="/hr/production-payroll/weekly" data-testid="pcw-open-weekly">
                  <CalendarDays size={14} /> Weekly payroll
                </Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="h-9 gap-2">
                <Link href="/hr/employees/productionEmployee">
                  <Users size={14} /> Production Employees
                  {summary ? <span className="text-muted-foreground">({summary.assigned})</span> : null}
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
                data-testid="pcw-refresh"
              >
                {refreshing ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
              </Button>
            </div>
          </div>

          {visibleViews.length > 0 && (
            <PillTabs
              items={visibleViews.map((v) => ({
                value: v,
                label: CONSOLIDATED_VIEW_LABEL[v],
                ...(v === "hold" && onWindowPage && status.data ? { count: status.data.counts.held } : {}),
              }))}
              value={view}
              onChange={(next) => setUrl({ view: next, batch: "" })}
              baseColor="#d97706"
            />
          )}

          <Separator />

          <ViewOnlyTabNote show={viewLocked} />

          {showsWindow && !setupProblem && list.length > 0 && window && (
            <WindowPicker
              windows={list}
              window={window}
              onChange={changeWindow}
              onOlder={back < 26 ? () => setBack((b) => Math.min(26, b + 6)) : undefined}
              loading={windows.isFetching}
              weeksPerWindow={WINDOW_WEEKS[cycle]}
            />
          )}

          {body}
        </div>
      </PeopleAccent>
    </HrLayout>
  );
}
