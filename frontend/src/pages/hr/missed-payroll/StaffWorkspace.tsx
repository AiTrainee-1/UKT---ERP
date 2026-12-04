import { useMemo, useState } from "react";
import { Info, Lock } from "lucide-react";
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
  MISSED_PAYROLL_MODULE,
  MISSED_PAYROLL_PATH,
  MOVED_FROM,
  MOVED_FROM_LABEL,
  NO_FILTERS,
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
  categoryLabels,
  departmentOptions,
  eligible,
  errorText,
  filtersActive,
  filtersFromUrl,
  filtersToUrl,
  fromCounts,
  isFromPill,
  netOf,
  stageEmptyInfo,
  stageNextStep,
  staffPayrollPagePath,
  stageRows,
  stageToUrl,
  stageTotals,
  stateFromUrl,
  unitOptions,
  type FromPill,
  type MissedAction,
  type MissedFilters,
  type Rights,
} from "./logic";
import { BatchPanel, BatchSelect } from "./BatchPanel";
import { useFocusFlash } from "./list-kit";
import { Banner, BankReviewPanel, EmptyState, ResultPanel, StageHead, StageTabs } from "./parts";
import { StaffList } from "./StaffList";
import { FilterSelect, Toolbar } from "./Toolbar";
import type { MissedJobs } from "./useMissedJobs";

const NO_ROWS: MissedRow[] = [];
const KIND = "staff" as const;

type Props = {
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
  month: number;
  year: number;
  /** "November 2026". */
  period: string;
  jobs: MissedJobs;
};

/**
 * The Staff tab (owner 2026-12-03): the people moved here from Staff Payroll -> Hold / New Joiners / Skipped / Not
 * Included once the month was finalized, in stage tabs (Pending -> Generated -> Confirmed -> Finalized -> Paid) that a
 * record leaves as each step is done; per tab its count, net and next step, the moved-from filter, search, department,
 * unit and the exports of the listed (or ticked) people; only that stage's next steps on the ticked ones (Paid: none, no
 * ticks); the figures and attendance sheets. Mounted per month (the page keys it), so ticks and sheets start fresh.
 */
export function StaffWorkspace({ url, setUrl, month, year, period, jobs }: Props) {
  const { user } = useAuth();
  const list = useMissedPayrollList(KIND, month, year);
  const data = list.data;
  const moduleKey = moduleForPath(MISSED_PAYROLL_PATH) ?? MISSED_PAYROLL_MODULE;
  const mayEdit = data?.canEdit === true && canEdit(user, moduleKey);
  const layoutViewOnly = isRouteViewOnly(user, MISSED_PAYROLL_PATH, moduleKey);
  const rights: Rights = {
    canEdit: mayEdit,
    wholeCompany: data?.wholeCompany ?? false,
    mayClear: canApprove(user, "payroll_mark_cleared"),
    mayDone: canApprove(user, "payroll_finalize"),
    mayPay: canApprove(user, "payroll_mark_paid"),
  };

  const { stage, from } = stateFromUrl(url);
  const filters = useMemo(() => filtersFromUrl(url), [url]);
  const employees = data?.employees ?? NO_ROWS;
  const labels = useMemo(() => categoryLabels(data?.categories), [data]);
  const narrowing = useMemo(() => ({ filters, from }), [filters, from]);
  // the Paid tab lists one payment batch, or every paid one
  const batchId = stage === "paid" ? batchFromUrl(url) : null;
  const batchesQ = useMissedPayrollBatches(KIND, month, year, stage === "paid");
  const rows = useMemo(() => {
    const listed = stageRows(employees, KIND, stage, narrowing);
    return stage === "paid" ? inBatch(listed, batchId) : listed;
  }, [employees, stage, narrowing, batchId]);
  const totals = useMemo(() => (data ? stageTotals(employees, KIND, narrowing) : null), [data, employees, narrowing]);
  // on Paid with a batch picked, the moved-from counts cover that batch only (the rows the list shows)
  const frCounts = useMemo(
    () => fromCounts(stage === "paid" ? inBatch(employees, batchId) : employees, filters, stage),
    [employees, filters, stage, batchId],
  );
  // the whole stage, the filters aside: what stays ticked when a filter hides someone
  const stageAll = useMemo(() => stageRows(employees, KIND, stage, { filters: NO_FILTERS }), [employees, stage]);
  const paged = paginate(rows, Number(url.page));
  const departments = useMemo(() => departmentOptions(data?.departments ?? []), [data]);
  const units = useMemo(() => unitOptions(data?.units ?? []), [data]);
  const filtered = filtersActive(filters) || from !== ALL;

  // the ticks belong to one stage: another tab is another list, so nothing stays ticked
  const [tickState, setTicks] = useState<{ stage: string; ids: Selection }>({ stage, ids: NO_SELECTION });
  const selection = tickState.stage === stage ? tickState.ids : NO_SELECTION;
  const setSelection = (next: (s: Selection) => Selection) =>
    setTicks((t) => ({ stage, ids: next(t.stage === stage ? t.ids : NO_SELECTION) }));
  // fresh from the list, still in this stage and still workable: a record that moved on is no longer ticked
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
    const page = pageOfRow(stageRows(employees, KIND, target, narrowing), row.id, PAGE_SIZE);
    setUrl({ stage: target, st: ALL, focus: String(row.id), page: String(page) });
  };

  const [figuresId, setFiguresId] = useState<number | null>(null);
  const [attendanceId, setAttendanceId] = useState<number | null>(null);
  const figuresRow = figuresId === null ? null : (employees.find((e) => e.id === figuresId && e.entry) ?? null);
  const attendanceRow = attendanceId === null ? null : (employees.find((e) => e.id === attendanceId) ?? null);
  const [doneRows, setDoneRows] = useState<MissedRow[] | null>(null);
  const [paidRows, setPaidRows] = useState<MissedRow[] | null>(null);
  const [removeRows, setRemoveRows] = useState<MissedRow[] | null>(null);

  const patchFilters = (patch: Partial<MissedFilters>) => setUrl(filtersToUrl(patch));
  const clearFilters = () => setUrl({ ...filtersToUrl(NO_FILTERS), from: ALL });
  const pickFrom = (next: FromPill) => setUrl({ from: next, page: "1" });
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
    if (await jobs.change("discard", removeRows)) unselect(removeRows);
    setRemoveRows(null);
  };

  const loading = list.isLoading;
  const failed = list.isError && !data;
  const empty = stageEmptyInfo(KIND, stage, filtered, employees.length, period);
  const showing =
    rows.length > 0 ? `Showing ${paged.from}-${paged.to} of ${paged.total}` : data ? "Showing 0 people" : null;
  // the exports take the ticked people, else everyone listed in this stage
  // a stage's export: only the rows AT the stage (the ticked ones among them), never the ones that moved on
  const exportRows = stageExportRows(rows, chosen, stage);
  const notFinalized = data?.mainState === "open" || data?.mainState === "confirmed";

  return (
    <div className="space-y-4" data-testid="mp-staff">
      <StageTabs value={stage} totals={totals} onChange={(next) => setUrl(stageToUrl(next))} />

      {data && (notFinalized || (!data.wholeCompany && mayEdit) || (!mayEdit && !layoutViewOnly)) && (
        <div className="space-y-2" data-testid="mp-banners">
          {notFinalized && (
            <Banner tone="indigo" icon={Lock} testId="mp-banner-not-finalized">
              {period} is not finalized on the Staff Payroll yet
              {data.mainState === "confirmed" ? " (confirmed, waiting for Finalize)" : ""}. Once it is, the people it
              did not pay can be moved here from Hold, New Joiners, Skipped and Not Included.
            </Banner>
          )}
          {!data.wholeCompany && mayEdit && (
            <Banner tone="slate" icon={Info} testId="mp-banner-unit">
              {WHOLE_COMPANY_ONLY} You can generate, confirm and download here.
            </Banner>
          )}
          {!mayEdit && !layoutViewOnly && (
            <Banner tone="slate" icon={Info} testId="mp-banner-view-only">
              You can check the list and the figures and download the files. Generate and the status changes need edit
              rights on this page.
            </Banner>
          )}
        </div>
      )}

      <Toolbar
        head={
          <StageHead
            stage={stage}
            waiting={facts.waiting}
            movedOn={facts.movedOn}
            net={stage === "paid" ? netOf(rows) : facts.net}
            next={stageNextStep(KIND, stage)}
          />
        }
        choosers={
          <>
            {stage === "paid" && (
              <BatchSelect
                value={batchId === null ? ALL : String(batchId)}
                batches={batchesQ.data?.batches}
                paidCount={totals ? totals.paid.count : null}
                onChange={(v) => setUrl({ batch: v, page: "1", focus: "" })}
              />
            )}
            <FilterSelect
              value={from}
              onChange={(v) => isFromPill(v) && pickFrom(v)}
              label="Filter by the Staff Payroll page they were moved from"
              options={[
                { value: ALL, label: "Moved from any page", count: data ? frCounts.all : null },
                ...MOVED_FROM.map((o) => ({
                  value: o,
                  label: MOVED_FROM_LABEL[o],
                  count: data ? frCounts[o] : null,
                })),
              ]}
              testId="mp-from"
              className="h-10 min-w-0 xl:w-52"
            />
          </>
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
            <b>Could not load the staff list for {period}.</b> {errorText(list.error)}
          </p>
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState info={empty} onClear={clearFilters} staffPayrollHref={staffPayrollPagePath(month, year)} />
      ) : (
        <>
          <StaffList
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
            onRemove={mayEdit ? (row) => setRemoveRows([row]) : undefined}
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
        kind={KIND}
        pending={jobs.busy}
        onConfirm={() => void confirmRemove()}
        onClose={() => setRemoveRows(null)}
      />
    </div>
  );
}
