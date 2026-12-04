import { useMemo, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataPagination } from "@/components/ui/DataPagination";
import { canApprove, canEdit, isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import {
  useMissedPayrollBatches,
  useMissedPayrollList,
  type MissedRow,
} from "@/lib/api-client/custom-hooks/missed-payroll";
import { moduleForPath } from "@/lib/permission-modules";
import { ProgressPanel } from "../salary-slip-center/JobPanels";
import {
  NO_SELECTION,
  PAGE_SIZE,
  deselectRows,
  hiddenSelected,
  listSelection,
  paginate,
  selectRows,
  shiftMonth,
  toggleId,
  type Selection,
} from "../salary-slip-center/logic";
import { ListSkeleton } from "../salary-slip-center/parts";
import { DoneDialog, PaidDialog, RemoveDialog } from "./ActionDialogs";
import { AttendanceSheet } from "./AttendanceSheet";
import { BulkBar, ExportMenu } from "./BulkBar";
import { EntrySheet } from "./EntrySheet";
import {
  ALL,
  MAIN_PAYROLL,
  MISSED_CATEGORIES,
  MISSED_PAYROLL_MODULE,
  MISSED_PAYROLL_PATH,
  NO_FILTERS,
  VIEWS,
  VIEW_LABEL,
  WHOLE_COMPANY_ONLY,
  pageOfRow,
  batchFromUrl,
  exportBlock,
  inBatch,
  stageExportRows,
  withFigures,
  stageHeadFacts,
  stageOf,
  tickBlock,
  tickable,
  categoryCounts,
  categoryLabels,
  departmentOptions,
  eligible,
  errorText,
  filtersActive,
  filtersFromUrl,
  filtersToUrl,
  isCategoryPill,
  isView,
  netOf,
  stageEmptyInfo,
  stageNextStep,
  stageRows,
  stageToUrl,
  stageTotals,
  stateFromUrl,
  unitOptions,
  viewCounts,
  type CategoryPill,
  type MissedAction,
  type MissedFilters,
  type MissedView,
  type Rights,
} from "./logic";
import { BatchPanel, BatchSelect } from "./BatchPanel";
import { useFocusFlash } from "./list-kit";
import { Banner, BankReviewPanel, EmptyState, ResultPanel, StageHead, StageTabs } from "./parts";
import { RowList } from "./RowList";
import { FilterSelect, Toolbar } from "./Toolbar";
import type { MissedJobs } from "./useMissedJobs";

const NO_ROWS: MissedRow[] = [];
const KIND = "production" as const;

type Props = {
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
  month: number;
  year: number;
  /** "November 2026". */
  period: string;
  jobs: MissedJobs;
  /** Opens another month (the empty list's "previous month"). */
  onPeriod: (month: number, year: number) => void;
};

/**
 * The Production tab, worked out as it is since 2026-11-23 (the workers the Production Payroll missed, classified
 * automatically), grouped by the same stage tabs as Staff (owner 2026-12-03): Pending = no entry yet, with its view
 * (Missed / Inactive / Not cleared) and reason as dropdowns; then Generated, Confirmed (API: cleared), Finalized (API:
 * done) and Paid, which a record leaves as each step is done. Only the stage's next steps on the ticked ones (Paid: none,
 * no ticks). Mounted per month (the page keys it), so ticks and sheets start fresh.
 */
export function ProductionWorkspace({ url, setUrl, month, year, period, jobs, onPeriod }: Props) {
  const { user } = useAuth();
  const { stage, view, category } = stateFromUrl(url);
  const list = useMissedPayrollList(KIND, month, year);
  const data = list.data;
  const moduleKey = moduleForPath(MISSED_PAYROLL_PATH) ?? MISSED_PAYROLL_MODULE;
  // Generate and every status change need the page's Edit right, as the server says it for this login and as the role says it
  const mayEdit = data?.canEdit === true && canEdit(user, moduleKey);
  const layoutViewOnly = isRouteViewOnly(user, MISSED_PAYROLL_PATH, moduleKey);
  const rights: Rights = {
    canEdit: mayEdit,
    wholeCompany: data?.wholeCompany ?? false,
    mayClear: canApprove(user, "payroll_mark_cleared"),
    mayDone: canApprove(user, "payroll_finalize"),
    mayPay: canApprove(user, "payroll_mark_paid"),
  };

  const filters = useMemo(() => filtersFromUrl(url), [url]);
  const employees = data?.employees ?? NO_ROWS;
  const labels = useMemo(() => categoryLabels(data?.categories), [data]);
  // the Paid tab lists one payment batch, or every paid one
  const batchId = stage === "paid" ? batchFromUrl(url) : null;
  const batchesQ = useMissedPayrollBatches(KIND, month, year, stage === "paid");
  const rows = useMemo(() => {
    const listed = stageRows(employees, KIND, stage, { filters, view, category });
    return stage === "paid" ? inBatch(listed, batchId) : listed;
  }, [employees, stage, filters, view, category, batchId]);
  const stageAll = useMemo(
    () => stageRows(employees, KIND, stage, { filters: NO_FILTERS, view, category }),
    [employees, stage, view, category],
  );
  const totals = useMemo(() => (data ? stageTotals(employees, KIND, { filters }) : null), [data, employees, filters]);
  const counts = useMemo(() => (data ? viewCounts(employees, filters) : null), [data, employees, filters]);
  const catCounts = useMemo(() => (data ? categoryCounts(employees, filters) : null), [data, employees, filters]);
  const paged = paginate(rows, Number(url.page));
  const departments = useMemo(() => departmentOptions(data?.departments ?? []), [data]);
  const units = useMemo(() => unitOptions(data?.units ?? []), [data]);
  const filtered = filtersActive(filters);

  // the ticks belong to one stage (and Pending's view): another list, so nothing stays ticked
  const listKey = `${stage}-${view}`;
  const [tickState, setTicks] = useState<{ key: string; ids: Selection }>({ key: listKey, ids: NO_SELECTION });
  const selection = tickState.key === listKey ? tickState.ids : NO_SELECTION;
  const setSelection = (next: (s: Selection) => Selection) =>
    setTicks((t) => ({ key: listKey, ids: next(t.key === listKey ? t.ids : NO_SELECTION) }));
  // fresh from the list, still in this stage and still workable (a record that moved on is no longer ticked)
  const chosen = useMemo(
    () => stageAll.filter((e) => selection.has(e.id) && tickable(e, KIND, stage)),
    [stageAll, selection, stage],
  );
  const hidden = hiddenSelected(new Set(chosen.map((r) => r.id)), rows);
  // only the rows waiting at this stage that a next step can take (never one that moved on, never a paid one)
  const selectable = useMemo(() => rows.filter((r) => tickable(r, KIND, stage)), [rows, stage]);
  const facts = stageHeadFacts(rows, stage);
  // "View in <stage>" lands here: the record is scrolled to and glows
  const flashId = useFocusFlash(url.focus, rows.length > 0);
  const viewIn = (row: MissedRow) => {
    const target = stageOf(row);
    const page = pageOfRow(stageRows(employees, KIND, target, { filters }), row.id, PAGE_SIZE);
    setUrl({ stage: target, st: ALL, focus: String(row.id), page: String(page) });
  };

  const [figuresId, setFiguresId] = useState<number | null>(null);
  const [attendanceId, setAttendanceId] = useState<number | null>(null);
  // from the list, so a sheet follows a Generate made while it is open
  const figuresRow = figuresId === null ? null : (employees.find((e) => e.id === figuresId && e.entry) ?? null);
  const attendanceRow = attendanceId === null ? null : (employees.find((e) => e.id === attendanceId) ?? null);
  const [doneRows, setDoneRows] = useState<MissedRow[] | null>(null);
  const [paidRows, setPaidRows] = useState<MissedRow[] | null>(null);
  const [removeRows, setRemoveRows] = useState<MissedRow[] | null>(null);

  const selectView = (next: MissedView) => setUrl({ view: next, page: "1" });
  const pickCategory = (next: CategoryPill) => setUrl({ cat: next, page: "1" });
  const patchFilters = (patch: Partial<MissedFilters>) => setUrl(filtersToUrl(patch));
  const clearFilters = () => setUrl(filtersToUrl(NO_FILTERS));
  const toggleAll = () =>
    setSelection((s) =>
      listSelection(s, selectable) === "all" ? deselectRows(s, selectable) : selectRows(s, selectable),
    );
  const unselect = (done: readonly MissedRow[]) => setSelection((s) => deselectRows(s, done));

  const onAction = (action: MissedAction) => {
    if (action === "generate") {
      void jobs.generate(chosen);
      return;
    }
    const target = eligible(chosen, action, KIND);
    if (target.length === 0) return;
    if (action === "done") setDoneRows(target);
    else if (action === "paid") setPaidRows(target);
    else if (action === "discard") setRemoveRows(target);
    else void jobs.change(action, target);
  };
  const confirmDone = async () => {
    if (!doneRows) return;
    await jobs.change("done", doneRows);
    setDoneRows(null);
  };
  const confirmPaid = async (paidOn: string) => {
    if (!paidRows) return;
    if (await jobs.change("paid", paidRows, paidOn)) unselect(paidRows);
    setPaidRows(null);
  };
  const confirmRemove = async () => {
    if (!removeRows) return;
    await jobs.change("discard", removeRows);
    setRemoveRows(null);
  };

  const failed = list.isError && !data;
  const empty = stageEmptyInfo(KIND, stage, filtered, employees.length, period, view);
  const showing =
    rows.length > 0 ? `Showing ${paged.from}-${paged.to} of ${paged.total}` : data ? "Showing 0 employees" : null;
  const main = MAIN_PAYROLL[KIND];
  const loading = list.isLoading;
  const pendingNotCleared = stage === "pending" && view === "not_cleared";
  // a stage's export: only the rows AT the stage (the ticked ones among them), never the ones that moved on
  const exportRows = stageExportRows(rows, chosen, stage);

  return (
    <div className="space-y-4" data-testid="mp-production">
      <StageTabs value={stage} totals={totals} onChange={(next) => setUrl(stageToUrl(next))} />

      {data && (
        <div className="space-y-2" data-testid="mp-banners">
          {!data.monthStarted && (
            <Banner tone="slate" icon={Info} testId="mp-banner-not-started">
              {period} has not started yet: nothing can be generated for it.
            </Banner>
          )}
          {data.monthStarted && !data.monthEnded && (
            <Banner tone="amber" icon={AlertTriangle} testId="mp-banner-not-ended">
              {period} is not over yet: production pay is worked out only once the month has ended. You can check the
              list now and generate from the day after the last day of the month.
            </Banner>
          )}
          {data.monthStarted && !data.mainGenerated && (
            <Banner tone="amber" icon={AlertTriangle} testId="mp-banner-main">
              The {main} has not been generated for {period} yet: generate it there first. This page is for the
              employees it missed.
            </Banner>
          )}
          {!data.wholeCompany && mayEdit && (
            <Banner tone="slate" icon={Info} testId="mp-banner-unit">
              {WHOLE_COMPANY_ONLY} You can generate, confirm and download here.
            </Banner>
          )}
          {!mayEdit && !layoutViewOnly && (
            <Banner tone="slate" icon={Info} testId="mp-banner-view-only">
              You can check the list, the figures and download the files. Generate and the status changes need edit
              rights on this page.
            </Banner>
          )}
        </div>
      )}

      <Toolbar
        head={
          <StageHead
            stage={stage}
            // Pending covers every list (Missed / Inactive / Not cleared): the same number as its tab; the "Which list"
            // select below says how many of them the list on screen shows
            waiting={stage === "pending" && totals ? totals.pending.count : facts.waiting}
            movedOn={facts.movedOn}
            net={stage === "paid" ? netOf(rows) : facts.net}
            next={stageNextStep(KIND, stage)}
          />
        }
        choosers={
          stage === "pending" ? (
            <>
              <FilterSelect
                value={view}
                onChange={(v) => isView(v) && selectView(v)}
                label="Which list"
                options={VIEWS.map((v) => ({ value: v, label: VIEW_LABEL[v], count: counts ? counts[v] : null }))}
                testId="mp-view"
                className="h-10 min-w-0 xl:w-48"
              />
              {view === "missed" && (
                <FilterSelect
                  value={category}
                  onChange={(v) => isCategoryPill(v) && pickCategory(v)}
                  label="Why they were missed"
                  options={[
                    { value: ALL, label: "All reasons", count: catCounts?.all ?? null },
                    ...MISSED_CATEGORIES.map((c) => ({
                      value: c,
                      label: labels[c],
                      count: catCounts ? catCounts[c] : null,
                    })),
                  ]}
                  testId="mp-cat"
                  className="h-10 min-w-0 xl:w-52"
                />
              )}
            </>
          ) : stage === "paid" ? (
            <BatchSelect
              value={batchId === null ? ALL : String(batchId)}
              batches={batchesQ.data?.batches}
              paidCount={totals ? totals.paid.count : null}
              onChange={(v) => setUrl({ batch: v, page: "1", focus: "" })}
            />
          ) : undefined
        }
        filters={filters}
        onChange={patchFilters}
        departments={departments}
        units={units}
        showing={showing}
        filtered={filtered}
        onClear={clearFilters}
        files={
          stage !== "paid" ? (
            <ExportMenu
              count={withFigures(exportRows).length}
              busy={jobs.busy}
              label={chosen.length > 0 ? `Export (${chosen.length} selected)` : "Export"}
              scope={chosen.length > 0 ? "ticked" : "listed"}
              disabledReason={exportBlock(stage, exportRows)}
              onDownload={(request) => void jobs.download(exportRows, request, stage)}
              testId="mp-export"
              tall
            />
          ) : undefined
        }
      />

      {stage === "paid" && data && (totals?.paid.count ?? 0) > 0 && (
        <BatchPanel
          batchId={batchId}
          paidRows={rows}
          batchCount={batchesQ.data?.batches.length ?? 0}
          period={period}
          jobs={jobs}
        />
      )}

      {pendingNotCleared && (
        <Banner tone="slate" icon={Info} testId="mp-not-cleared-note">
          These employees are in the {period} {main} but not marked Cleared. They are listed only to check: mark them
          Cleared on their Payroll Details page. Generating them here would pay them twice.
        </Banner>
      )}

      {(chosen.length > 0 || jobs.progress) && (
        <div className="sticky top-0 z-20 space-y-2">
          {chosen.length > 0 && (
            <BulkBar
              kind={KIND}
              stage={stage}
              rows={chosen}
              hidden={hidden}
              rights={rights}
              busy={jobs.busy}
              onAction={onAction}
              onClearSelection={() => setSelection(() => NO_SELECTION)}
            />
          )}
          {jobs.progress && <ProgressPanel progress={jobs.progress} />}
        </div>
      )}

      {jobs.report && <ResultPanel report={jobs.report} onClose={jobs.closeReport} />}
      {jobs.bank && (
        <BankReviewPanel
          review={jobs.bank}
          period={period}
          busy={jobs.busy}
          onConfirm={() => void jobs.confirmBankFile()}
          onCancel={jobs.closeBank}
        />
      )}

      {loading ? (
        <ListSkeleton />
      ) : failed ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 p-4"
          data-testid="mp-load-error"
        >
          <p className="text-sm text-red-800">
            <b>Could not load the production list for {period}.</b> {errorText(list.error)}
          </p>
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          info={empty}
          onClear={clearFilters}
          onPrevious={() => {
            const prev = shiftMonth({ month, year }, -1);
            onPeriod(prev.month, prev.year);
          }}
        />
      ) : (
        <>
          <RowList
            kind={KIND}
            rows={paged.rows}
            stage={stage}
            allRows={rows}
            tickBlock={(row) => tickBlock(row, KIND, stage)}
            onViewIn={viewIn}
            flashId={flashId}
            selection={selection}
            onToggle={(row) => setSelection((sel) => toggleId(sel, row.id))}
            onToggleAll={toggleAll}
            onFigures={(row) => setFiguresId(row.id)}
            onAttendance={(row) => setAttendanceId(row.id)}
            onGenerate={mayEdit ? (row) => void jobs.generate([row]) : undefined}
            categoryLabels={labels}
            showUnit={units.length > 1}
            busy={jobs.busy}
          />
          <DataPagination
            page={paged.page}
            totalPages={paged.totalPages}
            totalItems={paged.total}
            pageSize={PAGE_SIZE}
            onPageChange={(p) => setUrl({ page: String(p) })}
          />
        </>
      )}

      <EntrySheet
        row={figuresRow}
        kind={KIND}
        period={period}
        categoryLabels={labels}
        canGenerate={mayEdit}
        busy={jobs.busy}
        onGenerate={(row) => void jobs.generate([row])}
        onAttendance={(row) => {
          setFiguresId(null);
          setAttendanceId(row.id);
        }}
        onClose={() => setFiguresId(null)}
      />
      <AttendanceSheet
        row={attendanceRow}
        kind={KIND}
        month={month}
        year={year}
        period={period}
        onClose={() => setAttendanceId(null)}
      />
      <DoneDialog
        rows={doneRows}
        kind={KIND}
        period={period}
        pending={jobs.busy}
        onConfirm={() => void confirmDone()}
        onClose={() => setDoneRows(null)}
      />
      <PaidDialog
        rows={paidRows}
        kind={KIND}
        period={period}
        pending={jobs.busy}
        onConfirm={(paidOn) => void confirmPaid(paidOn)}
        onClose={() => setPaidRows(null)}
      />
      <RemoveDialog
        rows={removeRows}
        pending={jobs.busy}
        onConfirm={() => void confirmRemove()}
        onClose={() => setRemoveRows(null)}
      />
    </div>
  );
}
