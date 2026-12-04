import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, CheckCircle2, CircleSlash, Hourglass, RefreshCw, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileStem, monthYear, plural } from "@/components/payroll/kit/format";
import { EmptyNote, PayrollLoader, SkeletonRows } from "@/components/payroll/kit/parts";
import {
  BulkBar,
  BulkButton,
  ConfirmDialog,
  DepartmentCell,
  FilterRow,
  FilterSelect,
  LinkActions,
  LoadError,
  MissedPill,
  PageCard,
  PeopleList,
  PersonLink,
  ResultNote,
  departmentChoices,
  tableExports,
  useActionRunner,
  usePageFilters,
  usePaging,
  useSelection,
  type PeopleColumn,
} from "@/components/payroll/kit/people-kit";
import { ALL, departmentOptions, filterPeople, profilePath } from "@/components/payroll/kit/people-logic";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { FROM, Pill, muted } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useProductionPageActions,
  useProductionSkippedPage,
  type ProductionSkippedRow,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { MoveNote, RateCell } from "./page-kit";
import {
  SKIPPED_REASONS,
  SKIPPED_REASON_META,
  SKIPPED_URL_DEFAULTS,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  skippedColumns,
  skippedReason,
} from "./page-logic";
import type { ProductionSubPageProps } from "./types";

const KEY = "production_payroll.payroll.skipped";

/** The reason (its kind as a pill, the engine's words), the days it concerns, and how to fix it. */
function ReasonCell({ row, onSetRate, testId }: { row: ProductionSkippedRow; onSetRate: () => void; testId: string }) {
  const meta = SKIPPED_REASON_META[row.reasonCode] ?? { label: row.reasonCode, tone: "neutral" as const };
  return (
    <div className="min-w-0 max-w-[26rem] space-y-1" data-testid={testId} data-reason={row.reasonCode}>
      <Pill tone={meta.tone}>{meta.label}</Pill>
      <p className="line-clamp-2 text-sm leading-snug text-slate-800" title={row.reason}>
        {row.reason}
      </p>
      {row.coverage.note && (
        <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground" title={row.coverage.note}>
          {row.coverage.note}
        </p>
      )}
      {row.fix && (
        <p className="line-clamp-2 text-xs leading-snug text-slate-500" title={row.fix} data-testid={`${testId}-fix`}>
          <span className="font-semibold text-slate-600">How to fix: </span>
          {row.fix}
        </p>
      )}
      {row.reasonCode === "no_salary" && (
        <button
          type="button"
          onClick={onSetRate}
          className="text-xs font-semibold text-amber-700 hover:underline"
          data-testid={`${testId}-set-salary`}
        >
          Set salary per shift
        </button>
      )}
    </div>
  );
}

/**
 * Skipped (owner 2026-12-03, as Staff Payroll's): workers of the cycle, not on hold and not waiting in New Joiners, who
 * have no payroll of the period - with the reason and how to fix it. The server checks each one against the payroll rules
 * (a few seconds). Once the period is finalized they can be moved to Missed Payroll and paid there on their own.
 */
export function SkippedPage({ cycle, period, periodLabel, label, url, setUrl }: ProductionSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useProductionSkippedPage(cycle, period);
  const { data: settings } = usePayrollSettings();
  const actions = useProductionPageActions();
  const periodKey = `${cycle}|${period.periodStart}|${period.periodEnd}`;
  const runner = useActionRunner(periodKey);
  const filters = usePageFilters(SKIPPED_URL_DEFAULTS, url, setUrl);
  const { skq, skdept } = filters.values;
  const reason = skippedReason(filters.values.skreason);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const shown = useMemo(
    () => filterPeople(rows, { q: skq, dept: skdept }, (r) => reason === ALL || r.reasonCode === reason),
    [rows, skq, skdept, reason],
  );
  const depts = useMemo(() => departmentOptions(rows), [rows]);
  const reasonCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.reasonCode] = (counts[r.reasonCode] ?? 0) + 1;
    return counts;
  }, [rows]);
  const selection = useSelection(periodKey);
  const paging = usePaging(shown, `${periodKey}|${skq}|${skdept}|${reason}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<ProductionSkippedRow[] | null>(null);

  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, label });
  const selectable = editable && mayMove;
  const checking = isFetching && !isLoading;

  const toProfile = (row: ProductionSkippedRow, tab?: "salary") => navigate(profilePath(row.employeeId, tab));
  const toMissed = () => data && navigate(missedPayrollPath(data.missedMonth, data.missedYear));

  const confirmMove = async (list: ProductionSkippedRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ cycle, period, employeeIds: ids, from: "skipped" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<ProductionSkippedRow>[] = [
    { key: "department", header: "Department", card: "Department", cell: (row) => <DepartmentCell row={row} /> },
    {
      key: "rate",
      header: "Rate",
      className: cn(FROM["2xl"], "text-right"),
      card: "Rate",
      cell: (row) => <RateCell row={row} />,
    },
    {
      key: "reason",
      header: "Reason and how to fix it",
      card: "Reason",
      wide: true,
      cell: (row, { prefix }) => (
        <ReasonCell
          row={row}
          onSetRate={() => toProfile(row, "salary")}
          testId={`${prefix}-reason-${row.employeeId}`}
        />
      ),
    },
    {
      key: "missed",
      header: "Missed Payroll",
      card: "Missed Payroll",
      cell: (row, { prefix }) =>
        row.missed ? (
          <MissedPill row={row} caption={false} testId={`${prefix}-missed-pill-${row.employeeId}`} />
        ) : (
          muted
        ),
    },
  ];

  const rowActions = (row: ProductionSkippedRow, prefix: string) => (
    <LinkActions
      row={row}
      prefix={prefix}
      onDetails={(id) => openPayrollDetails(navigate, "production", id)}
      onProfile={() => toProfile(row)}
      onMissed={toMissed}
    />
  );

  const exportItems = tableExports({
    rows: shown,
    columns: skippedColumns(),
    filename: fileStem("Production_Payroll", label, "Skipped"),
    sheetName: "Skipped",
    title: "Skipped workers: reasons and how to fix them",
    subtitle: `${label} - ${plural(shown.length, "worker")}${shown.length < rows.length ? " (filtered)" : ""}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending ?? [];
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="pcp-skipped-page">
      <PageCard
        icon={CircleSlash}
        title={`Skipped in ${periodLabel}`}
        count={data ? data.count : null}
        explanation="Workers of the cycle, not on hold and not waiting in New Joiners, with no payroll this period: the reason and how to fix it. Fix the cause and generate again, or move them to Missed Payroll once the period is finalized."
        actions={
          <Button
            variant="outline"
            size="sm"
            className="h-9 gap-2"
            onClick={() => void refetch()}
            disabled={isFetching}
            data-testid="pcp-skipped-check-again"
          >
            <RefreshCw size={14} className={cn(isFetching && "animate-spin")} /> Check again
          </Button>
        }
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="pcp-skipped"
      >
        {data && !data.finalized && editable && mayMove && rows.length > 0 && (
          <MoveNote label={label} testId="pcp-skipped-move-note" />
        )}
        {runner.result && (
          <ResultNote result={runner.result} onClose={runner.clearResult} testId="pcp-skipped-result" />
        )}
        <FilterRow
          query={skq}
          onQuery={(v) => filters.set({ skq: v })}
          shown={shown.length}
          total={rows.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="pcp-skipped-filter"
        >
          <FilterSelect
            value={skdept}
            onChange={(v) => filters.set({ skdept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="pcp-skipped-dept"
            disabled={isLoading}
          />
          <FilterSelect
            value={reason}
            onChange={(v) => filters.set({ skreason: v })}
            label="Reason"
            options={[
              { value: ALL, label: "All reasons" },
              ...SKIPPED_REASONS.map((code) => ({
                value: code,
                label: `${SKIPPED_REASON_META[code].label} (${reasonCounts[code] ?? 0})`,
              })),
            ]}
            testId="pcp-skipped-reason"
            disabled={isLoading}
          />
        </FilterRow>

        {isLoading ? (
          <div className="mt-2 px-4 pb-4 sm:px-5" role="status" data-testid="pcp-skipped-loading">
            <PayrollLoader label="Checking who the payroll left out, and why" className="-mb-2" />
            <p className="-mt-3 mb-3 text-center text-[11px] text-muted-foreground">
              Each worker is checked against the payroll rules: this takes a few seconds.
            </p>
            <SkeletonRows rows={4} />
          </div>
        ) : isError && !data ? (
          <LoadError
            what="the skipped workers"
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
            testId="pcp-skipped-error"
          />
        ) : data && !data.generated ? (
          <EmptyNote
            icon={Hourglass}
            title={`The payroll of ${periodLabel} is not generated yet`}
            hint="Nobody is skipped until the period is generated. Generate it on This Period: anyone it leaves out shows here with the reason."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-skipped-not-generated"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={CheckCircle2}
            title={`Nobody is skipped in ${periodLabel}`}
            hint="Every worker of the cycle who is not on hold or waiting in New Joiners has a payroll this period."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-skipped-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see everyone skipped."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-skipped-no-match"
            action={
              <Button variant="outline" size="sm" className="mt-1" onClick={filters.clear}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <div className={checking ? "opacity-70 transition-opacity" : "transition-opacity"}>
            <PeopleList
              rows={paging.items}
              shown={shown}
              columns={columns}
              person={(row, { prefix, size }) => (
                <PersonLink
                  row={row}
                  size={size}
                  onOpen={() => toProfile(row)}
                  testId={`${prefix}-name-${row.employeeId}`}
                />
              )}
              selectable={selectable}
              picked={selection.picked}
              onToggle={selection.toggle}
              onToggleAll={(on) =>
                selection.setMany(
                  shown.map((r) => r.employeeId),
                  on,
                )
              }
              actions={rowActions}
              prefix="pcp-skipped"
              label="Skipped workers"
              page={paging.page}
              totalPages={paging.totalPages}
              onPage={paging.setPage}
            />
          </div>
        )}
      </PageCard>

      {selectable && (
        <BulkBar
          count={picked.length}
          total={shown.length}
          onSelectAll={() =>
            selection.setMany(
              shown.map((r) => r.employeeId),
              true,
            )
          }
          onClear={selection.clear}
          note={move.reason}
          testId="pcp-skipped-bulk"
        >
          <BulkButton
            label={`Move to Missed Payroll (${move.ids.length})`}
            icon={ArrowRightLeft}
            tone="violet"
            reason={runner.busy ? "Working" : move.reason}
            onClick={() => setPending(picked)}
            testId="pcp-skipped-bulk-move"
          />
        </BulkBar>
      )}

      <ConfirmDialog
        open={pending !== null}
        title={`Move ${plural(pendingMovable.length, "worker")} to Missed Payroll?`}
        people={pendingMovable}
        confirmLabel={`Move to Missed Payroll (${pendingMovable.length})`}
        tone="violet"
        busy={runner.busy}
        onConfirm={() => void confirmMove(pendingRows)}
        onCancel={() => setPending(null)}
        testId="pcp-skipped-confirm-move"
      >
        <p>
          Their {periodLabel} salary is worked out, cleared and paid on the Missed Payroll page
          {data ? ` (${monthYear(data.missedMonth, data.missedYear)})` : ""}, on its own. They stay listed here with
          their Missed Payroll status.
        </p>
        <p>
          Fix the reason as well (a salary per shift on the profile, attendance), or the same thing happens next period.
        </p>
        {pendingRows.length > pendingMovable.length && (
          <p className="text-amber-800">
            {plural(pendingRows.length - pendingMovable.length, "ticked worker")} cannot be moved and{" "}
            {pendingRows.length - pendingMovable.length === 1 ? "is" : "are"} left out.
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
