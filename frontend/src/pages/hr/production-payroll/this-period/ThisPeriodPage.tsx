import { useMemo, useState } from "react";
import { FileSpreadsheet, FileText, Lock, Play, RefreshCw, SearchX, Sheet, Users } from "lucide-react";
import { Link, useLocation } from "wouter";
import PayrollGenerationPipeline from "@/components/PayrollGenerationPipeline";
import { Button } from "@/components/ui/button";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import { dateTime, fileStem, plural } from "@/components/payroll/kit/format";
import { EmptyNote, PayrollLoader } from "@/components/payroll/kit/parts";
import { useMarkPaid } from "@/components/payroll/kit/use-payroll-actions";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import {
  ALL,
  DEFAULT_FILTERS,
  PayrollFilterBar,
  applyPayrollFilters,
  buildIssueIndex,
  buildIssueSummaries,
  filtersFromUrl,
  filtersToUrl,
  hasChanges,
} from "@/components/payroll/panels/filters";
import {
  DepartmentTabs,
  PayrollRecordList,
  departmentGroups,
  pickDepartment,
  runsOfDepartment,
  type RecordLayout,
} from "@/components/payroll/panels/records";
import { canApprove, useAuth } from "@/contexts/AuthContext";
import { usePayrollGeneration } from "@/contexts/PayrollGenerationContext";
import { useListDepartments } from "@/lib/api-client";
import {
  PAY_CYCLE_INFO,
  useListProductionPayroll,
  usePayrollIssues,
  usePayrollRules,
  usePayrollSettings,
  useProductionPeriodStatus,
  type CyclePeriod,
  type PayCategory,
  type PayrollRunItem,
  type ProductionPaymentBatch,
  type ProductionPayrollItem,
} from "@/lib/api-client/custom-hooks";
import { inCategory } from "@/lib/departments";
import { downloadReportFile } from "@/lib/report-download";
import { Gate, useLevel } from "@/lib/tab-access";
import { NotEndedNote, PeriodError } from "../CycleNotices";
import { GenerateDialog } from "../GenerateDialog";
import { productionScope } from "../logic";
import { PRODUCTION_STATEMENT_REPORT_ID, productionStatementQuery } from "../payroll-tab-logic";
import type { ProductionSubPageProps } from "../pages/types";
import { BatchPanel } from "./BatchPanel";
import { HoldDialog } from "./HoldDialog";
import {
  PAYROLL_REPORT_COLUMNS,
  PAY_CATEGORY_LABEL,
  PAY_CATEGORY_ORDER,
  generateBlocked,
  isFrozen,
  mayHoldFromRows,
} from "./logic";
import { StampChangesNote, UnassignedWarning, WeekCategoryStrip } from "./WeekCategories";
import { WorkflowCard } from "./WorkflowCard";

/** The pay category the records are filtered to (`pcat` in the address): "all", or one of the four. */
const categoryFromUrl = (raw: string | undefined): PayCategory | "all" =>
  (PAY_CATEGORY_ORDER as readonly string[]).includes(raw ?? "") ? (raw as PayCategory) : "all";

/** A row's pay category: its stamp (a row from before the stamp counts as Weekly). */
const rowCategory = (run: PayrollRunItem): PayCategory => (run as ProductionPayrollItem).payCategory ?? "weekly";

// The period's issues (the badges on the rows and the issue filter) still follow the old Issues view's key.
const ISSUES_KEY = "production_payroll.payroll.issues";

/**
 * This Period of the Weekly page (owner 2026-12-04: WEEKLY payroll is the single source of truth): the week's regular
 * payroll for EVERY production worker, each row marked with the worker's pay category, and where it is processed. Its
 * exports (the Production Salary Statement of the Weekly workers and the payroll report of the rows shown), Generate
 * Payroll, the week by pay category, a warning while workers with no pay category block Finalize, the workflow
 * (Generated -> Finalized -> Paid with the next step's button; no Confirm step), the payment batches once it is paid (the
 * Weekly workers only; the bank file is made per batch), and the records, one department at a time, each with Hold salary
 * while the week is open. BiWeekly / Monthly rows are listed but paid with their window on their own page. Held salaries,
 * new joiners not added and Missed Payroll rows are on their own pages and never in this page's statement, report or
 * batches.
 */
export function ThisPeriodPage({
  cycle,
  period,
  periodLabel,
  label,
  status,
  url,
  setUrl,
  onPeriodChange,
}: ProductionSubPageProps & { onPeriodChange: (period: CyclePeriod) => void }) {
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const level = useLevel();
  const [showGenerate, setShowGenerate] = useState(false);
  const [holding, setHolding] = useState<PayrollRunItem | null>(null);
  const { markPaid, markingId } = useMarkPaid("production");
  const info = PAY_CYCLE_INFO[cycle];
  const canSeeIssues = level(ISSUES_KEY) !== "hidden";
  const mayGenerate = level("production_payroll.generate") !== "hidden";
  const frozen = isFrozen(status);
  const blockedGenerate = generateBlocked(status, label);
  // Mark as Cleared is an approval of its own (payroll_mark_cleared); the period's status says it for this login
  const mayMarkCleared = status ? status.can.markCleared : canApprove(user, "payroll_mark_cleared");
  const mayHold = mayHoldFromRows(status, level("production_payroll.hold"));

  const scope = useMemo(() => productionScope(cycle, period), [cycle, period]);
  // The department is picked with the tabs above the records, never by the filter: an old address naming one is ignored.
  const filters = useMemo(() => ({ ...filtersFromUrl(url), dept: ALL }), [url]);
  const category = categoryFromUrl(url.pcat);

  const { showPipeline, progress, dismiss: dismissPipeline } = usePayrollGeneration();
  // production payroll lists production departments only (owner 2026-11-16: every department is Staff or Production)
  const departments = useListDepartments();
  // The roster answers "who is on this cycle, and who cannot be paid": the Generate dialog and the empty states read it.
  const roster = useProductionPeriodStatus(cycle, period);
  // the period's regular payroll (held, parked and Missed Payroll rows are left out by the server)
  const runsQuery = useListProductionPayroll({
    cycle,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
  });
  // A production row already is a payroll row (`ProductionPayrollItem` extends `PayrollRunItem`): the panels take it as it is.
  const runs = useMemo(() => runsQuery.data ?? [], [runsQuery.data]);
  const issuesQuery = usePayrollIssues(canSeeIssues ? scope : null);
  const rulesQuery = usePayrollRules(level("production_payroll.payroll.rules") !== "hidden" ? scope : null);
  const { data: settings } = usePayrollSettings();

  const issues = issuesQuery.data;
  const issueIndex = useMemo(() => buildIssueIndex(issues?.issues ?? []), [issues]);
  const issueSummaries = useMemo(() => buildIssueSummaries(issues?.issues ?? []), [issues]);
  const rulesByEmployee = useMemo(
    () => new Map((rulesQuery.data?.employees ?? []).map((e) => [e.employeeId, e])),
    [rulesQuery.data],
  );
  const shown = useMemo(
    () =>
      applyPayrollFilters(runs, filters, issues ? issueIndex : undefined).filter(
        (run) => category === "all" || rowCategory(run) === category,
      ),
    [runs, filters, issues, issueIndex, category],
  );
  // The records list one department at a time; the filters, the exports and the counts still cover every department.
  const groups = useMemo(() => departmentGroups(shown), [shown]);
  const activeDept = pickDepartment(groups, url.pdept);
  const deptRuns = useMemo(() => runsOfDepartment(shown, activeDept), [shown, activeDept]);
  const filtered = hasChanges(filters) || category !== "all";
  const rosterSize = roster.data?.employees.length;

  const resetFilters = () => setUrl({ ...(filtersToUrl(DEFAULT_FILTERS) as Record<string, string>), pcat: "" });
  // "View batch" in Mark as Paid's toast: This Period with that batch picked, scrolled into view
  const viewBatch = (batch: ProductionPaymentBatch) => {
    setUrl({ view: "", batch: String(batch.id) });
    window.setTimeout(() => document.getElementById("pcp-batches")?.scrollIntoView?.({ behavior: "smooth" }), 150);
  };

  // Both statement files are the Report Center's Production Salary Statement (Reports > HR Reports), so the two can never
  // differ: the printed format of Staff's Salary Statement, unit by unit, with the production columns. For a week it lists
  // the Weekly workers only (the ones this page pays); BiWeekly / Monthly workers are on their own page's statement.
  const weeklyRows = runs.filter((run) => rowCategory(run) === "weekly").length;
  const statementItem = (format: "xlsx" | "pdf"): ExportItem => ({
    key: `statement-${format}`,
    label: `Production Salary Statement (${format === "pdf" ? "PDF" : "Excel"})`,
    hint: `Weekly workers only (${plural(weeklyRows, "worker")}): the printed statement for ${label}, unit by unit, every department with sub totals and a grand total. BiWeekly and Monthly workers are on their own page's statement.`,
    icon: format === "pdf" ? FileText : FileSpreadsheet,
    disabled: weeklyRows === 0,
    run: async () => {
      await downloadReportFile({
        reportId: PRODUCTION_STATEMENT_REPORT_ID,
        title: `Production Salary Statement ${label}`,
        format,
        query: productionStatementQuery(cycle, period, filters.status),
      });
    },
  });
  const reportItem: ExportItem = {
    key: "report-xlsx",
    label: "Payroll report (Excel)",
    hint: `${plural(shown.length, "record")}${filtered ? " as filtered" : " of every pay category"}: pay category, shifts, gross, excess, deductions, net, Cleared and payment status`,
    icon: Sheet,
    disabled: shown.length === 0,
    run: async () => {
      const { exportTableToExcel } = await import("@/components/payroll/kit/export-table");
      await exportTableToExcel<ProductionPayrollItem>({
        rows: shown as ProductionPayrollItem[],
        columns: PAYROLL_REPORT_COLUMNS,
        filename: fileStem("Production_Payroll_Report", info.label, period.periodStart, period.periodEnd),
        sheetName: "Payroll report",
        company: settings?.companyName || "UKTextiles",
        subtitle: `${label} - This Period${category !== "all" ? `, ${PAY_CATEGORY_LABEL[category]} workers` : ""}${filtered ? ", filtered" : ""}`,
        title: "Production payroll report",
      });
    },
  };
  const exportItems: ExportItem[] = [statementItem("xlsx"), statementItem("pdf"), reportItem];

  const generateButton = (testId: string, className: string) => (
    <Gate k="production_payroll.generate">
      <span title={blockedGenerate || undefined}>
        <Button
          className={className}
          disabled={!roster.data || !!blockedGenerate}
          onClick={() => setShowGenerate(true)}
          data-testid={testId}
        >
          <Play size={14} /> Generate Payroll
        </Button>
      </span>
    </Gate>
  );

  // Why the list is empty, and what to do about it: the filters, nobody on the cycle, or nothing generated yet.
  const empty =
    runs.length > 0 ? (
      <EmptyNote
        icon={SearchX}
        title="No payroll record matches these filters"
        hint="Change or clear the filters to see the rest."
        testId="pcp-empty-filters"
        action={
          <Button variant="outline" className="mt-2" onClick={resetFilters}>
            Reset filters
          </Button>
        }
      />
    ) : roster.isLoading ? (
      <PayrollLoader label="Checking who is on this cycle" />
    ) : rosterSize === 0 ? (
      <EmptyNote
        icon={Users}
        title="There are no active production workers yet"
        hint="The week is generated for every active production worker (Weekly, BiWeekly, Monthly and those with no pay category yet)."
        testId="pcp-empty-roster"
        action={
          <Button asChild className="mt-2 gap-2 bg-amber-600 hover:bg-amber-700">
            <Link href="/hr/employees/productionEmployee">Open Production Employees</Link>
          </Button>
        }
      />
    ) : (
      <EmptyNote
        icon={Users}
        title="No payroll in This Period yet"
        hint={`${periodLabel}: click "Generate Payroll" to compute it from attendance for every production worker. Held workers and new joiners are on their own pages.`}
        testId="pcp-empty-period"
        action={generateButton("pcp-empty-generate", "mt-2 gap-2 bg-amber-600 hover:bg-amber-700")}
      />
    );

  if (roster.isError) {
    return (
      <div className="space-y-5" data-testid="pcp-this-period">
        <PeriodError error={roster.error} onRetry={() => void roster.refetch()} retrying={roster.isFetching} />
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="pcp-this-period">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-gray-900" data-testid="pcp-record-count">
            {runsQuery.isLoading ? periodLabel : `${periodLabel} · ${plural(runs.length, "record")}`}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {issues?.detectedAt
              ? `Last computed ${dateTime(issues.detectedAt)}`
              : status?.lastComputedAt
                ? `Last computed ${dateTime(status.lastComputedAt)}`
                : "Production payroll of the week for every production worker, worked out from attendance"}
            {frozen && (
              <span
                className="inline-flex items-center gap-1 font-semibold text-violet-700"
                data-testid="pcp-period-locked"
              >
                <Lock size={11} /> Finalized: locked
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Gate k="production_payroll.exports">
            <ExportMenu items={exportItems} label="Export" heading={`Export ${label} payroll`} testId="pcp-export" />
          </Gate>
          {generateButton("pcp-generate-open", "h-9 gap-2 bg-amber-600 hover:bg-amber-700")}
        </div>
      </div>

      <PayrollGenerationPipeline active={showPipeline} data={progress} onDismiss={dismissPipeline} />
      {roster.data && !roster.data.periodEnded && <NotEndedNote period={period} />}
      <WeekCategoryStrip
        status={status}
        active={category}
        onPick={(next) => setUrl({ pcat: next === "all" ? "" : next })}
      />
      <UnassignedWarning status={status} period={period} />
      <StampChangesNote status={status} />
      <WorkflowCard cycle={cycle} period={period} label={label} status={status} onViewBatch={viewBatch} />
      {status && (
        <BatchPanel
          batches={status.batches}
          allowed={status.can.batches}
          paid={status.state === "paid"}
          label={label}
          explanation="Each Mark as Paid is one numbered batch of the Weekly workers it paid. The bank file is made per batch, and every download is logged."
          url={url}
          setUrl={setUrl}
        />
      )}

      {runsQuery.isError ? (
        <EmptyNote
          icon={RefreshCw}
          title="The payroll records could not be loaded"
          hint="Check the connection and try again."
          testId="pcp-records-error"
          action={
            <Button variant="outline" className="mt-2" onClick={() => void runsQuery.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          <PayrollFilterBar
            value={filters}
            onChange={(next) => setUrl(filtersToUrl(next) as Record<string, string>)}
            departments={inCategory<{ id: number; name: string; category?: string | null }>(
              departments.data,
              "production",
            )}
            issueOptions={issues?.summary.byCode}
            issuesLoading={issuesQuery.isLoading}
            shown={shown.length}
            total={runs.length}
            disabled={runsQuery.isLoading}
            testIdPrefix="pcp-pf"
            hideDepartment
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={category}
              onChange={(e) => setUrl({ pcat: e.target.value === "all" ? "" : e.target.value })}
              aria-label="Pay category"
              className="h-9 min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
              data-testid="pcp-category-filter"
            >
              <option value="all">Every pay category</option>
              {PAY_CATEGORY_ORDER.map((c) => (
                <option key={c} value={c}>
                  {c === "weekly" ? "Weekly workers (paid here)" : `${PAY_CATEGORY_LABEL[c]} workers`}
                </option>
              ))}
            </select>
            {category !== "all" && (
              <span className="text-xs text-muted-foreground" data-testid="pcp-category-shown">
                Showing {PAY_CATEGORY_LABEL[category]} workers only
              </span>
            )}
          </div>
          <DepartmentTabs
            groups={groups}
            active={activeDept}
            accent="amber"
            onChange={(id) => setUrl({ pdept: id })}
            testIdPrefix="pcp-dept"
          />
          <PayrollRecordList
            runs={deptRuns}
            kind="production"
            accent="amber"
            loading={runsQuery.isLoading}
            issuesByPayroll={issueSummaries}
            issuesLoading={issuesQuery.isLoading}
            rulesByEmployee={rulesByEmployee}
            rulesLoading={rulesQuery.isLoading}
            onOpenDetails={(run) => openPayrollDetails(navigate, "production", run.id)}
            onOpenIssues={(run) => openPayrollDetails(navigate, "production", run.id, "attendance")}
            onMarkPaid={frozen || !mayMarkCleared ? undefined : (run) => void markPaid(run)}
            markingId={markingId}
            onHold={mayHold ? setHolding : undefined}
            showPayment
            layout={url.layout === "cards" ? "cards" : "table"}
            onLayoutChange={(layout: RecordLayout) => setUrl({ layout })}
            empty={empty}
            testId="pcp-records"
          />
        </div>
      )}

      <HoldDialog run={holding} cycle={cycle} period={period} label={label} onClose={() => setHolding(null)} />
      {showGenerate && mayGenerate && roster.data && (
        <GenerateDialog
          cycle={cycle}
          period={period}
          status={roster.data}
          onClose={() => setShowGenerate(false)}
          onStarted={onPeriodChange}
        />
      )}
    </div>
  );
}
