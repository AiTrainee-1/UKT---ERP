import { useMemo, useState } from "react";
import { Download, FileSpreadsheet, FileText, Lock, Play, RefreshCw, SearchX, Sheet, Users } from "lucide-react";
import { useLocation } from "wouter";
import PayrollGenerationPipeline from "@/components/PayrollGenerationPipeline";
import { Button } from "@/components/ui/button";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import { dateTime, fileStem, plural } from "@/components/payroll/kit/format";
import { EmptyNote } from "@/components/payroll/kit/parts";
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
import { MONTH_NAMES } from "@/components/payroll/BreakdownDrawer";
import { canApprove, useAuth } from "@/contexts/AuthContext";
import { usePayrollGeneration } from "@/contexts/PayrollGenerationContext";
import { useListDepartments, useListPayrollRuns } from "@/lib/api-client";
import {
  usePayrollIssues,
  usePayrollRules,
  usePayrollSettings,
  type PayrollRunItem,
} from "@/lib/api-client/custom-hooks";
import { inCategory } from "@/lib/departments";
import { exportPayrollToExcel } from "@/lib/payrollExcelExport";
import { downloadReportFile } from "@/lib/report-download";
import { Gate, useLevel } from "@/lib/tab-access";
import { GenerateDialog } from "../GenerateDialog";
import { STATEMENT_REPORT_ID, onlyStaff, staffScope, statementQuery } from "../logic";
import type { StaffSubPageProps } from "../pages/types";
import { HoldDialog } from "./HoldDialog";
import { PAYROLL_REPORT_COLUMNS, generateBlocked, isFrozen, mayHoldFromRows } from "./logic";
import { WorkflowStepper } from "./WorkflowStepper";

// The month's issues (the badges on the rows and the issue filter) still follow the old Issues view's key.
const ISSUES_KEY = "payroll.issues";

/**
 * This Month (owner 2026-12-03): the month's regular payroll and where it is processed. Its exports (the Salary Statement,
 * the payroll report, the bank file), Generate Payroll, the workflow (Generated -> Confirmed -> Finalized -> Paid with
 * the next step's button) and the records, one department at a time, each with Hold salary while the month is open. The
 * server lists only the regular payroll: held salaries, new joiners not added and Missed Payroll rows are on their own
 * pages and never in this page's statement, bank file or report.
 */
export function ThisMonthPage({
  month,
  year,
  periodLabel,
  status,
  url,
  setUrl,
  onPeriodChange,
}: StaffSubPageProps & { onPeriodChange: (month: number, year: number) => void }) {
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const level = useLevel();
  const [showGenerate, setShowGenerate] = useState(false);
  const [holding, setHolding] = useState<PayrollRunItem | null>(null);
  const { markPaid, markingId } = useMarkPaid();
  const canSeeIssues = level(ISSUES_KEY) !== "hidden";
  const frozen = isFrozen(status);
  const blockedGenerate = generateBlocked(status);
  // Mark as Cleared is an approval of its own (payroll_mark_cleared): an account with the switch off does not get the
  // button; a View-only role still sees it disabled; a confirmed or finalized month has every record Cleared already.
  const mayMarkCleared = canApprove(user, "payroll_mark_cleared") && status?.can.markCleared !== false;
  const mayHold = mayHoldFromRows(status, level("payroll.records"));

  const scope = useMemo(() => staffScope({ month, year }), [month, year]);
  // The department is picked with the tabs above the records, never by the filter: an old address naming one is ignored.
  const filters = useMemo(() => ({ ...filtersFromUrl(url), dept: ALL }), [url]);

  const { showPipeline, progress, dismiss: dismissPipeline } = usePayrollGeneration();
  // staff payroll lists staff departments only (owner 2026-11-16: every department is Staff or Production)
  const departments = useListDepartments();
  const runsQuery = useListPayrollRuns({ month, year });
  // Staff payroll only: Production payroll has its own pages.
  const runs = useMemo(() => onlyStaff(runsQuery.data), [runsQuery.data]);
  const issuesQuery = usePayrollIssues(canSeeIssues ? scope : null);
  // each employee's rule chips (the Rules page reads the same cached answer)
  const rulesQuery = usePayrollRules(level("payroll.rules") !== "hidden" ? scope : null);
  const { data: settings } = usePayrollSettings();

  const issues = issuesQuery.data;
  const issueIndex = useMemo(() => buildIssueIndex(issues?.issues ?? []), [issues]);
  const issueSummaries = useMemo(() => buildIssueSummaries(issues?.issues ?? []), [issues]);
  const rulesByEmployee = useMemo(
    () => new Map((rulesQuery.data?.employees ?? []).map((e) => [e.employeeId, e])),
    [rulesQuery.data],
  );
  const shown = useMemo(
    () => applyPayrollFilters(runs, filters, issues ? issueIndex : undefined),
    [runs, filters, issues, issueIndex],
  );
  // The records list one department at a time; the filters, the exports and the counts still cover every department.
  const groups = useMemo(() => departmentGroups(shown), [shown]);
  const activeDept = pickDepartment(groups, url.pdept);
  const deptRuns = useMemo(() => runsOfDepartment(shown, activeDept), [shown, activeDept]);
  const filtered = hasChanges(filters);

  const resetFilters = () => setUrl(filtersToUrl(DEFAULT_FILTERS) as Record<string, string>);

  // Both statement files are the Report Center's Salary Statement (Reports > HR Reports), so the two can never differ. They
  // are split unit by unit (a band per unit, the unit's total), like the Report Log's Late exports.
  const statementItem = (format: "xlsx" | "pdf"): ExportItem => ({
    key: `statement-${format}`,
    label: `Salary Statement (${format === "pdf" ? "PDF" : "Excel"})`,
    hint: `The printed statement for ${periodLabel}, unit by unit: every department with sub totals, a total per unit and a grand total`,
    icon: format === "pdf" ? FileText : FileSpreadsheet,
    disabled: runs.length === 0,
    run: async () => {
      await downloadReportFile({
        reportId: STATEMENT_REPORT_ID,
        title: `Salary Statement ${periodLabel}`,
        format,
        query: statementQuery({ month, year }, filters.status),
      });
    },
  });
  const reportItem: ExportItem = {
    key: "report-xlsx",
    label: "Payroll report (Excel)",
    hint: `${plural(shown.length, "record")}${filtered ? " as filtered" : ""}: days, gross, deductions, net, Cleared and payment status`,
    icon: Sheet,
    disabled: shown.length === 0,
    run: async () => {
      const { exportTableToExcel } = await import("@/components/payroll/kit/export-table");
      await exportTableToExcel<PayrollRunItem>({
        rows: shown,
        columns: PAYROLL_REPORT_COLUMNS,
        filename: fileStem("Staff_Payroll_Report", MONTH_NAMES[month - 1], year),
        sheetName: "Payroll report",
        company: settings?.companyName || "UKTextiles",
        subtitle: `${periodLabel} - This Month${filtered ? ", filtered" : ""}`,
        title: "Staff payroll report",
      });
    },
  };
  const exportItems: ExportItem[] = [statementItem("xlsx"), statementItem("pdf"), reportItem];

  const generateButton = (testId: string, className: string) => (
    <Gate k="payroll.generate">
      <span title={blockedGenerate || undefined}>
        <Button
          className={className}
          disabled={!!blockedGenerate}
          onClick={() => setShowGenerate(true)}
          data-testid={testId}
        >
          <Play size={14} /> Generate Payroll
        </Button>
      </span>
    </Gate>
  );

  const empty =
    runs.length === 0 ? (
      <EmptyNote
        icon={Users}
        title={`No payroll records for ${periodLabel}`}
        hint='Click "Generate Payroll" to compute payroll from attendance data.'
        testId="staff-empty-period"
        action={generateButton("staff-empty-generate", "mt-2 gap-2 bg-indigo-600 hover:bg-indigo-700")}
      />
    ) : (
      <EmptyNote
        icon={SearchX}
        title="No payroll record matches these filters"
        hint="Change or clear the filters to see the rest."
        testId="staff-empty-filters"
        action={
          <Button variant="outline" className="mt-2" onClick={resetFilters}>
            Reset filters
          </Button>
        }
      />
    );

  return (
    <div className="space-y-5" data-testid="staff-this-month">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-gray-900" data-testid="staff-record-count">
            {runsQuery.isLoading ? periodLabel : `${periodLabel} · ${plural(runs.length, "record")}`}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {issues?.detectedAt
              ? `Last computed ${dateTime(issues.detectedAt)}`
              : status?.lastComputedAt
                ? `Last computed ${dateTime(status.lastComputedAt)}`
                : "Staff payroll for the month, worked out from attendance"}
            {frozen && (
              <span
                className="inline-flex items-center gap-1 font-semibold text-violet-700"
                data-testid="staff-month-locked"
              >
                <Lock size={11} /> {status?.locked ? "Finalized: locked" : "Confirmed: frozen"}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Gate k="payroll.exports">
            <ExportMenu
              items={exportItems}
              label="Export"
              heading={`Export ${periodLabel} payroll`}
              testId="staff-export"
            />
            <Button
              variant="outline"
              className="h-9 gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
              disabled={shown.length === 0}
              onClick={() => void exportPayrollToExcel(shown, "Staff", `${MONTH_NAMES[month - 1]}_${year}`)}
              data-testid="staff-export-bank"
            >
              <Download size={14} /> Export bank file
            </Button>
          </Gate>
          {generateButton("staff-generate-open", "h-9 gap-2 bg-indigo-600 hover:bg-indigo-700")}
        </div>
      </div>

      <PayrollGenerationPipeline active={showPipeline} data={progress} onDismiss={dismissPipeline} />
      <WorkflowStepper status={status} />

      {runsQuery.isError ? (
        <EmptyNote
          icon={RefreshCw}
          title="The payroll records could not be loaded"
          hint="Check the connection and try again."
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
            departments={inCategory<{ id: number; name: string; category?: string | null }>(departments.data, "staff")}
            issueOptions={issues?.summary.byCode}
            issuesLoading={issuesQuery.isLoading}
            shown={shown.length}
            total={runs.length}
            disabled={runsQuery.isLoading}
            testIdPrefix="staff-pf"
            hideDepartment
          />
          <DepartmentTabs
            groups={groups}
            active={activeDept}
            accent="indigo"
            onChange={(id) => setUrl({ pdept: id })}
            testIdPrefix="staff-dept"
          />
          <PayrollRecordList
            runs={deptRuns}
            kind="staff"
            accent="indigo"
            loading={runsQuery.isLoading}
            issuesByPayroll={issueSummaries}
            issuesLoading={issuesQuery.isLoading}
            rulesByEmployee={rulesByEmployee}
            rulesLoading={rulesQuery.isLoading}
            onOpenDetails={(run) => openPayrollDetails(navigate, "staff", run.id)}
            onOpenIssues={(run) => openPayrollDetails(navigate, "staff", run.id, "attendance")}
            onMarkPaid={frozen || !mayMarkCleared ? undefined : (run) => void markPaid(run)}
            markingId={markingId}
            onHold={mayHold ? setHolding : undefined}
            layout={url.layout === "cards" ? "cards" : "table"}
            onLayoutChange={(layout: RecordLayout) => setUrl({ layout })}
            empty={empty}
            testId="staff-records"
          />
        </div>
      )}

      <HoldDialog run={holding} month={month} year={year} onClose={() => setHolding(null)} />
      {showGenerate && level("payroll.generate") !== "hidden" && (
        <GenerateDialog
          initialMonth={month}
          initialYear={year}
          onClose={() => setShowGenerate(false)}
          onStarted={onPeriodChange}
        />
      )}
    </div>
  );
}
