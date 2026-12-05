import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BarChart3, CalendarDays, FileSpreadsheet, FileText, Info, Loader2 } from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { RefreshButton } from "@/components/PageRefreshBar";
import { Chip, EmptyNote } from "@/components/payroll/kit/parts";
import { ExportMenu } from "@/components/payroll/kit/ExportMenu";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCompany } from "../report-log/useCompany";
import { AttentionList } from "./AttentionList";
import { CategoryGrid } from "./CategoryGrid";
import { CategoryDistribution, DepartmentChart, WeeklyTrend } from "./Charts";
import { CategorySheet } from "./CategorySheet";
import { EmployeeSheet } from "./EmployeeSheet";
import { FilterBar, useDebouncedSearch } from "./FilterBar";
import { HodView } from "./HodView";
import { MonthPicker } from "./MonthPicker";
import { Insights, SummaryBand, resultSentence } from "./Overview";
import { errorText, fetchCategories, useAnalyticsSummary } from "./api";
import {
  buildInsights,
  dataGapNote,
  employeeParams,
  filterWords,
  rangeLabel,
  serverParams,
  type InsightAction,
  type LevelFilter,
} from "./logic";
import {
  CLEAR_PATCH,
  PAGE_TITLE,
  PAGE_URL_DEFAULTS,
  monthPatch,
  pageFilters,
  pageNarrowed,
  pageStateFromUrl,
  todayIso,
  type PageUrl,
} from "./month";
import type { AnalyticsTab } from "./types";

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView?.({ behavior: "smooth", block: "start" });

const SUBTITLE: Record<AnalyticsTab, string> = {
  staff:
    "Staff with recurring attendance issues or unusual patterns in the month, and why: leave, late, missing punches, On-Duty, the Department Heads.",
  production:
    "Production employees with recurring attendance issues in the month, and why: days off, late, night work, continuous leave.",
};

/**
 * HR Analytics, one page per type (owner 2026-12-04: /hr/analytics/staff and /hr/analytics/production): who has recurring
 * attendance issues or unusual behaviour, and why, without opening attendance records one by one. The month comes first
 * (‹ November 2026 ›, its name opens the year's months) and is always in the address; the page lists ONLY the employees
 * with records in it (the server's rule, period.with_records), the figures, lists, choices and exports included. A week
 * of the month or a custom range, the department, an employee and the search narrow it further. Insights first, numbers
 * after. Read only.
 */
export function AnalyticsPage({ tab }: { tab: AnalyticsTab }) {
  const company = useCompany();
  const queryClient = useQueryClient();
  const [url, setUrl] = useUrlParams<PageUrl>(PAGE_URL_DEFAULTS);
  const today = todayIso();
  const state = useMemo(() => pageStateFromUrl(url, today), [url, today]);
  const { period } = state;

  // the month is always in the address, so a reload or a shared link opens the same month
  useEffect(() => {
    if (url.month !== period.month) setUrl({ month: period.month });
  }, [url.month, period.month, setUrl]);

  const filters = useMemo(() => pageFilters(tab, state), [tab, state]);
  const params = useMemo(() => serverParams(filters), [filters]);
  const personParams = useMemo(() => employeeParams(filters), [filters]);
  const { data, isError, error, isFetching, isPlaceholderData, refetch } = useAnalyticsSummary(params);
  const summary = data && data.type === tab ? data : undefined;
  const loading = !summary && !isError;
  const updating = !!summary && isFetching && isPlaceholderData;

  const [levelFilter, setLevelFilter] = useState<LevelFilter>("needs");
  const insights = useMemo(() => (summary ? buildInsights(summary) : []), [summary]);

  const patch = useCallback((p: Partial<PageUrl>) => setUrl(p), [setUrl]);
  const search = useDebouncedSearch(state.q, (q) => setUrl({ q: q.trim() }));
  const clearFilters = () => setUrl(CLEAR_PATCH);
  const openCategory = (key: string) => setUrl({ cat: key, person: "" });
  const openEmployee = (id: number) => setUrl({ person: String(id) });
  const pickLevel = (level: LevelFilter) => {
    setLevelFilter(level);
    scrollTo("attention-list");
  };
  const onInsight = (a: InsightAction) => {
    if (a.type === "level") pickLevel(a.level);
    else if (a.type === "category") openCategory(a.key);
    else if (a.type === "employee") openEmployee(a.id);
    else if (a.type === "department") setUrl({ dept: String(a.id) });
    else scrollTo("hod-view");
  };

  const options = summary?.options ?? data?.options;
  const departmentName = options?.departments.find((d) => d.id === filters.dept)?.name ?? null;
  const picked = options?.employees.find((e) => e.id === filters.emp);
  const employeeName = picked ? `${picked.name} (${picked.code})` : null;
  const words = filterWords(filters, { department: departmentName, employee: employeeName });
  // the period asked for, at once (the server answers for the same days: it clamps `to` to today, as we do)
  const periodText = rangeLabel(period.from, period.to);
  const gapNote = dataGapNote(summary?.period.dataGaps);
  const openMeta = summary?.categories.find((c) => c.key === state.cat);

  const exportInput = async () => {
    if (!summary) throw new Error("The figures are still loading.");
    const categories = await fetchCategories(
      queryClient,
      summary.categories.map((c) => c.key),
      params,
    );
    return { ...company.excel, summary, filterText: words, levelFilter, categories, now: new Date() };
  };

  return (
    <HrLayout>
      <div className="min-w-0 space-y-5" data-ui-area="payroll" data-testid="analytics-page" data-tab={tab}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          {/* the title shrinks (and its line wraps) before the month and the buttons leave the row */}
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900" data-testid="analytics-title">
              <BarChart3 size={22} className="text-indigo-600" /> {PAGE_TITLE[tab]}
            </h2>
            <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground">{SUBTITLE[tab]}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Chip tone="info" icon={CalendarDays} className="text-xs">
                <span data-testid="period-label">{periodText}</span>
              </Chip>
              {words.map((w) => (
                <Chip key={w} tone="neutral">
                  {w}
                </Chip>
              ))}
              {updating && (
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500" role="status">
                  <Loader2 size={12} className="animate-spin" /> Updating
                </span>
              )}
            </div>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <MonthPicker
              tab={tab}
              month={period.month}
              active={period.kind === "month"}
              today={today}
              onPick={(m) => setUrl(monthPatch(m))}
              className="sm:w-auto"
            />
            <RefreshButton className="h-10" />
            <ExportMenu
              testId="analytics-export"
              label="Export"
              size="default"
              className="h-10 gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
              heading={`${PAGE_TITLE[tab]} · ${periodText}`}
              disabled={!summary}
              items={[
                {
                  key: "xlsx",
                  label: "Excel (.xlsx)",
                  hint: `Summary, one sheet per category with every record${tab === "staff" ? ", and the HODs" : ""}`,
                  icon: FileSpreadsheet,
                  run: async () => (await import("./export")).downloadPageExcel(await exportInput()),
                },
                {
                  key: "pdf",
                  label: "PDF",
                  hint: "A4 landscape: the figures, the list, each category's top 10",
                  icon: FileText,
                  run: async () => (await import("./export")).downloadPagePdf(await exportInput()),
                },
              ]}
            />
          </div>
        </div>

        <div className="z-20 -mx-1 rounded-2xl border border-slate-200/70 bg-white/80 p-2.5 shadow-sm backdrop-blur md:sticky md:-top-4 lg:-top-6">
          <FilterBar
            filters={filters}
            period={period}
            today={today}
            departments={options?.departments ?? []}
            employees={options?.employees ?? []}
            onChange={patch}
            onClear={clearFilters}
            narrowed={pageNarrowed(state)}
            search={search}
          />
        </div>

        {gapNote && (
          <div
            className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600"
            data-testid="data-gap-note"
          >
            <Info size={14} className="mt-0.5 shrink-0 text-slate-400" />
            <p>{gapNote}. Nobody is counted absent on those days.</p>
          </div>
        )}

        <p className="sr-only" aria-live="polite" data-testid="analytics-live">
          {summary
            ? resultSentence(summary.totals)
            : isError
              ? "The figures could not be loaded."
              : "Loading the figures."}
        </p>

        {isError && !summary ? (
          <EmptyNote
            icon={AlertTriangle}
            title="The analytics could not be loaded"
            hint={errorText(error)}
            action={
              <Button variant="outline" size="sm" onClick={() => refetch()}>
                Retry
              </Button>
            }
            testId="analytics-error"
          />
        ) : (
          <div className={cn("space-y-5 transition-opacity", updating && "opacity-70")}>
            <SummaryBand
              totals={summary?.totals}
              tab={tab}
              loading={loading}
              levelFilter={levelFilter}
              onLevel={pickLevel}
            />
            <Insights insights={insights} loading={loading} onAction={onInsight} />
            <CategoryGrid
              categories={summary?.categories ?? []}
              employees={summary?.employees ?? []}
              weekly={summary?.weekly ?? []}
              loading={loading}
              onOpen={openCategory}
            />
            <AttentionList
              employees={summary?.employees ?? []}
              categories={summary?.categories ?? []}
              query={search.text}
              levelFilter={levelFilter}
              onLevel={setLevelFilter}
              loading={loading}
              onOpenEmployee={openEmployee}
              onOpenCategory={openCategory}
            />
            {tab === "staff" && <HodView hods={summary?.hods ?? []} loading={loading} />}
            <WeeklyTrend weekly={summary?.weekly ?? []} categories={summary?.categories ?? []} loading={loading} />
            <div className="grid min-w-0 gap-5 xl:grid-cols-2">
              <CategoryDistribution categories={summary?.categories ?? []} loading={loading} onOpen={openCategory} />
              <DepartmentChart
                departments={summary?.departments ?? []}
                loading={loading}
                onPick={(id) => setUrl({ dept: String(id) })}
              />
            </div>
          </div>
        )}

        <CategorySheet
          categoryKey={state.cat && !state.person ? state.cat : null}
          meta={openMeta}
          params={params}
          onClose={() => setUrl({ cat: "" })}
          onOpenEmployee={openEmployee}
        />
        <EmployeeSheet
          employeeId={state.person}
          params={personParams}
          company={company.excel}
          backTo={state.cat ? (openMeta?.label ?? "the category") : null}
          onBack={() => setUrl({ person: "" })}
          onClose={() => setUrl({ person: "", cat: "" })}
          onOpenCategory={openCategory}
        />
      </div>
    </HrLayout>
  );
}
