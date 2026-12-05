import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { BarChart3, CalendarClock, History, IndianRupee, LayoutGrid, Percent, TrendingUp, Users } from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PillTabs } from "@/components/ui/pill-tabs";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useListEmployeesLite } from "@/lib/api-client";
import { moduleForPath } from "@/lib/permission-modules";
import { ViewOnlyTabNote, pickVisible, useLevel, useViewOnlyLock, visibleItems } from "@/lib/tab-access";
import { formatMoney } from "./career/common";
import { monthsLabel, todayYmd } from "./career/dates";
import { PersonCell, StatCard } from "./career/parts";
import { useIncrementHistory } from "./increment/api";
import DueTab from "./increment/DueTab";
import HistoryTab from "./increment/HistoryTab";
import InsightsTab from "./increment/InsightsTab";
import OverviewTab from "./increment/OverviewTab";
import type { RevisionKind } from "./increment/requests/api";
import { KIND_META, kindOfEmployment, kindPath } from "./increment/requests/logic";
import {
  dueForIncrement,
  fullName,
  NO_DUE_FILTERS,
  NO_FILTERS,
  salaryPath,
  summarizeIncrements,
  type DueFilters,
  type HistoryFilters,
  type IncrementEmployee,
  type IncrementRecord,
} from "./increment/logic";
import SalaryTimeline from "./increment/SalaryTimeline";

type TabKey = "overview" | "history" | "due" | "insights";

const TABS: readonly TabKey[] = ["overview", "history", "due", "insights"];
// Each tab's own key (Account Management -> Roles & Permissions -> Promotion & Increment). The Overview is the page's own.
const TAB_PERMISSION: Record<TabKey, string | undefined> = {
  overview: undefined,
  history: "increment.history",
  due: "increment.due",
  insights: "increment.insights",
};
const KINDS: readonly RevisionKind[] = ["staff", "production"];

/**
 * Promotion & Increment hub (owner 2026-12-04): the Staff and Production request pages at a glance, then every salary
 * change that took effect (History), who may be due for one, and the company-wide picture. No salary is changed here:
 * a change is a request raised on the Staff or Production page, approved through a secure link before it takes effect.
 */
export default function Increment() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const today = todayYmd();

  const employeesQuery = useListEmployeesLite({ status: "active" });
  const historyQuery = useIncrementHistory();

  const employees = useMemo<IncrementEmployee[]>(() => employeesQuery.data ?? [], [employeesQuery.data]);
  const records = useMemo<IncrementRecord[]>(() => historyQuery.data?.results ?? [], [historyQuery.data]);
  const total = historyQuery.data?.total ?? 0;

  const level = useLevel();
  // Only the tabs this role may see: a hidden tab is never shown (or mounted).
  const visibleTabs = visibleItems(TABS, (t) => TAB_PERMISSION[t], level);
  const [askedTab, setTab] = useState<TabKey>("overview");
  const tab = pickVisible(askedTab, visibleTabs);
  // The pages this role may open, and those it may raise requests on (the "give an increment" jumps go there).
  const kinds = KINDS.filter((k) => level(KIND_META[k].permission) !== "hidden");
  const canRaise = (k: RevisionKind) => level(KIND_META[k].permission) === "edit";
  const canOpenApply = KINDS.some(canRaise);
  // A tab this role may only VIEW on a page it may edit: lock that tab's change buttons (HrLayout locks a View-only page).
  const tabKey = TAB_PERMISSION[tab];
  const tabViewOnly =
    visibleTabs.length > 0 &&
    !!tabKey &&
    !isRouteViewOnly(user, location, moduleForPath(location)) &&
    level(tabKey) === "view";
  useViewOnlyLock(tabViewOnly, tab);
  const [historyFilters, setHistoryFilters] = useState<HistoryFilters>(NO_FILTERS);
  const [dueFilters, setDueFilters] = useState<DueFilters>(NO_DUE_FILTERS);
  const [threshold, setThreshold] = useState(12);
  const [timelineFor, setTimelineFor] = useState<IncrementRecord | null>(null);

  const summary = useMemo(() => summarizeIncrements(records, today), [records, today]);
  const due = useMemo(
    () => dueForIncrement(employees, records, threshold, today),
    [employees, records, threshold, today],
  );
  const loadingStats = historyQuery.isLoading;

  const retry = () => {
    historyQuery.refetch();
    employeesQuery.refetch();
  };

  // "Give an increment": the employee's own page (Staff or Production) with the raise form open for them.
  const openApply = (employeeId: number) => {
    const employee = employees.find((e) => e.id === employeeId);
    if (!employee) {
      toast({ title: "That employee is not active, so an increment cannot be given", variant: "destructive" });
      return;
    }
    const kind = kindOfEmployment(employee.employmentType);
    if (!canRaise(kind)) {
      toast({
        title: `Your role cannot raise ${KIND_META[kind].short.toLowerCase()} salary changes`,
        variant: "destructive",
      });
      return;
    }
    setTimelineFor(null);
    navigate(kindPath(kind, employeeId));
  };

  const timelineEmployee = timelineFor ? (employees.find((e) => e.id === timelineFor.employeeId) ?? null) : null;
  const timelineSteps = salaryPath(timelineFor ? records.filter((r) => r.employeeId === timelineFor.employeeId) : []);
  const startSalary = timelineSteps.length ? timelineSteps[timelineSteps.length - 1].from : null;

  return (
    <HrLayout>
      <div className="space-y-5" data-ui-area="payroll">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-2xl font-black text-gray-900">Promotion &amp; Increment</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Every salary change is a request, approved before it takes effect
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard
            testId="stat-total"
            label="Total increments"
            value={summary.total}
            sub={`${summary.thisYear.count} this year`}
            icon={History}
            tone="bg-slate-100 text-slate-800"
            loading={loadingStats}
          />
          <StatCard
            testId="stat-employees"
            label="Employees incremented"
            value={summary.employees}
            sub={employeesQuery.isLoading ? undefined : `of ${employees.length} active`}
            icon={Users}
            tone="bg-blue-50 text-blue-800"
            loading={loadingStats}
          />
          <StatCard
            testId="stat-amount"
            label="Total amount increased"
            value={formatMoney(summary.totalAmount)}
            sub={`${formatMoney(summary.thisYear.amount)} this year`}
            icon={IndianRupee}
            tone="bg-green-50 text-green-800"
            loading={loadingStats}
          />
          <StatCard
            testId="stat-avg"
            label="Average increment"
            value={`${summary.avgPercent}%`}
            sub={summary.thisYear.count ? `${summary.thisYear.avgPercent}% this year` : "none this year"}
            icon={Percent}
            tone="bg-purple-50 text-purple-800"
            loading={loadingStats}
          />
          <div className="col-span-2 lg:col-span-1">
            <StatCard
              testId="stat-due"
              label="Due for an increment"
              value={due.rows.length}
              sub={`no increment in ${monthsLabel(threshold)} or more`}
              icon={CalendarClock}
              tone="bg-amber-50 text-amber-800"
              loading={loadingStats || employeesQuery.isLoading}
            />
          </div>
        </div>

        <div>
          {visibleTabs.length === 0 && (
            <p
              className="rounded-2xl border bg-white p-6 text-center text-sm text-muted-foreground"
              data-testid="increment-nothing-open"
            >
              Nothing on this page is open to your role.
            </p>
          )}
          {visibleTabs.length > 0 && (
            <PillTabs
              items={visibleItems(
                [
                  { value: "overview", label: "Overview", icon: <LayoutGrid size={14} /> },
                  { value: "history", label: "History", icon: <History size={14} />, count: total || records.length },
                  {
                    value: "due",
                    label: "Due for increment",
                    icon: <CalendarClock size={14} />,
                    count: due.rows.length,
                  },
                  { value: "insights", label: "Insights", icon: <BarChart3 size={14} /> },
                ],
                (t) => TAB_PERMISSION[t.value as TabKey],
                level,
              )}
              value={tab}
              onChange={(v) => setTab(v as TabKey)}
            />
          )}
          {tabViewOnly && (
            <div className="mt-3">
              <ViewOnlyTabNote show />
            </div>
          )}

          {visibleTabs.length > 0 && tab === "overview" && <OverviewTab kinds={[...kinds]} />}
          {visibleTabs.length > 0 && tab === "history" && (
            <HistoryTab
              records={records}
              total={total}
              loading={historyQuery.isLoading}
              failed={historyQuery.isError}
              onRetry={retry}
              filters={historyFilters}
              onFilters={setHistoryFilters}
              onTimeline={setTimelineFor}
              onApply={canOpenApply ? openApply : undefined}
              today={today}
            />
          )}
          {visibleTabs.length > 0 && tab === "due" && (
            <DueTab
              employees={employees}
              increments={records}
              loading={historyQuery.isLoading || employeesQuery.isLoading}
              failed={historyQuery.isError || employeesQuery.isError}
              onRetry={retry}
              filters={dueFilters}
              onFilters={setDueFilters}
              threshold={threshold}
              onThreshold={setThreshold}
              today={today}
              onApply={canOpenApply ? openApply : undefined}
            />
          )}
          {visibleTabs.length > 0 && tab === "insights" && (
            <InsightsTab
              records={records}
              loading={historyQuery.isLoading}
              failed={historyQuery.isError}
              onRetry={retry}
              today={today}
            />
          )}
        </div>

        <Dialog open={timelineFor !== null} onOpenChange={(o) => !o && setTimelineFor(null)}>
          <DialogContent className="max-w-lg" data-testid="timeline-dialog">
            <DialogHeader>
              <DialogTitle>Salary history</DialogTitle>
              <DialogDescription className="sr-only">
                Every salary change that took effect for this employee, newest first.
              </DialogDescription>
            </DialogHeader>
            {timelineFor && (
              <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
                <PersonCell
                  name={timelineEmployee ? fullName(timelineEmployee) : timelineFor.employeeName}
                  code={timelineFor.employeeCode}
                  photoUrl={timelineEmployee?.photoUrl}
                  size={44}
                  sub={[timelineFor.designation, timelineFor.department].filter(Boolean).join(" · ") || undefined}
                />
                <SalaryTimeline steps={timelineSteps} startSalary={startSalary} />
              </div>
            )}
            {timelineEmployee && canRaise(kindOfEmployment(timelineEmployee.employmentType)) && (
              <Button
                className="gap-1.5 bg-green-600 hover:bg-green-700"
                onClick={() => openApply(timelineEmployee.id)}
              >
                <TrendingUp size={14} /> Give {timelineEmployee.firstName} an increment
              </Button>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </HrLayout>
  );
}
