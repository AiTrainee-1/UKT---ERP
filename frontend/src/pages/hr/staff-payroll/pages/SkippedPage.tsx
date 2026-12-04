import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, CheckCircle2, CircleSlash, Hourglass, RefreshCw, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dateShort, fileStem, inr, plural } from "@/components/payroll/kit/format";
import { EmptyNote, PayrollLoader, SkeletonRows } from "@/components/payroll/kit/parts";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { FROM, Figure, Pill, muted } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useStaffPageActions,
  useStaffSkippedPage,
  type StaffSkippedRow,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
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
  MoveNote,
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
} from "./page-kit";
import {
  ALL,
  SKIPPED_REASONS,
  SKIPPED_REASON_META,
  SKIPPED_URL_DEFAULTS,
  departmentOptions,
  filterPeople,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  profilePath,
  skippedColumns,
  skippedReason,
} from "./page-logic";
import type { StaffSubPageProps } from "./types";

const KEY = "payroll.skipped";

/** The reason (its kind as a pill, the engine's words) and how to fix it. */
function ReasonCell({ row, onSetSalary, testId }: { row: StaffSkippedRow; onSetSalary: () => void; testId: string }) {
  const meta = SKIPPED_REASON_META[row.reasonCode] ?? { label: row.reasonCode, tone: "neutral" as const };
  return (
    <div className="min-w-0 max-w-[26rem] space-y-1" data-testid={testId} data-reason={row.reasonCode}>
      <Pill tone={meta.tone}>{meta.label}</Pill>
      <p className="line-clamp-2 text-sm leading-snug text-slate-800" title={row.reason}>
        {row.reason}
      </p>
      {row.fix && (
        <p className="line-clamp-2 text-xs leading-snug text-slate-500" title={row.fix} data-testid={`${testId}-fix`}>
          <span className="font-semibold text-slate-600">How to fix: </span>
          {row.fix}
        </p>
      )}
      {row.reasonCode === "no_salary" && (
        <button
          type="button"
          onClick={onSetSalary}
          className="text-xs font-semibold text-indigo-700 hover:underline"
          data-testid={`${testId}-set-salary`}
        >
          Set salary
        </button>
      )}
    </div>
  );
}

/**
 * Skipped (owner 2026-12-03): staff employees added to the payroll and not on hold who have no payroll of the month, for a
 * reason other than Hold or New Joiner - with the reason and how to fix it. The server checks each one against the payroll
 * rules (a few seconds). Once the month is finalized they can be moved to Missed Payroll and paid there on their own.
 */
export function SkippedPage({ month, year, periodLabel, url, setUrl }: StaffSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useStaffSkippedPage(month, year);
  const { data: settings } = usePayrollSettings();
  const actions = useStaffPageActions();
  const runner = useActionRunner(`${month}-${year}`);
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
  const selection = useSelection(`${month}-${year}`);
  const paging = usePaging(shown, `${month}-${year}|${skq}|${skdept}|${reason}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<StaffSkippedRow[] | null>(null);

  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, periodLabel });
  const selectable = editable && mayMove;
  const checking = isFetching && !isLoading;

  const toProfile = (row: StaffSkippedRow, tab?: "salary") => navigate(profilePath(row.employeeId, tab));
  const toMissed = () => navigate(missedPayrollPath(month, year));

  const confirmMove = async (list: StaffSkippedRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ month, year, employeeIds: ids, from: "skipped" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<StaffSkippedRow>[] = [
    { key: "department", header: "Department", card: "Department", cell: (row) => <DepartmentCell row={row} /> },
    {
      key: "joined",
      header: "Joined",
      className: FROM["2xl"],
      card: "Joined",
      cell: (row) => (
        <span className="whitespace-nowrap text-sm tabular-nums text-slate-700">{dateShort(row.joinDate)}</span>
      ),
    },
    {
      key: "salary",
      header: "Monthly salary",
      className: cn(FROM["2xl"], "text-right"),
      card: "Monthly salary",
      cell: (row) => (row.salary ? <Figure value={inr(row.salary)} /> : <Figure value="No salary" tone="red" />),
    },
    {
      key: "reason",
      header: "Reason and how to fix it",
      card: "Reason",
      wide: true,
      cell: (row, { prefix }) => (
        <ReasonCell
          row={row}
          onSetSalary={() => toProfile(row, "salary")}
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

  const rowActions = (row: StaffSkippedRow, prefix: string) => (
    <LinkActions
      row={row}
      prefix={prefix}
      onDetails={(id) => openPayrollDetails(navigate, "staff", id)}
      onProfile={() => toProfile(row)}
      onMissed={toMissed}
    />
  );

  const exportItems = tableExports({
    rows: shown,
    columns: skippedColumns(),
    filename: fileStem("Staff_Payroll", "Skipped", periodLabel),
    sheetName: "Skipped",
    title: "Skipped employees: reasons and how to fix them",
    subtitle: `${periodLabel} - ${plural(shown.length, "employee")}${shown.length < rows.length ? " (filtered)" : ""}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending ?? [];
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="staff-skipped-page">
      <PageCard
        icon={CircleSlash}
        title={`Skipped in ${periodLabel}`}
        count={data ? data.count : null}
        explanation="Added to the payroll and not on hold, but with no payroll this month: the reason and how to fix it. Fix the cause and generate again, or move them to Missed Payroll once the month is finalized."
        actions={
          <Button
            variant="outline"
            size="sm"
            className="h-9 gap-2"
            onClick={() => void refetch()}
            disabled={isFetching}
            data-testid="staff-skipped-check-again"
          >
            <RefreshCw size={14} className={cn(isFetching && "animate-spin")} /> Check again
          </Button>
        }
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="staff-skipped"
      >
        {data && !data.finalized && editable && mayMove && rows.length > 0 && (
          <MoveNote periodLabel={periodLabel} testId="staff-skipped-move-note" />
        )}
        {runner.result && (
          <ResultNote result={runner.result} onClose={runner.clearResult} testId="staff-skipped-result" />
        )}
        <FilterRow
          query={skq}
          onQuery={(v) => filters.set({ skq: v })}
          shown={shown.length}
          total={rows.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="staff-skipped-filter"
        >
          <FilterSelect
            value={skdept}
            onChange={(v) => filters.set({ skdept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="staff-skipped-dept"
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
            testId="staff-skipped-reason"
            disabled={isLoading}
          />
        </FilterRow>

        {isLoading ? (
          <div className="mt-2 px-4 pb-4 sm:px-5" role="status" data-testid="staff-skipped-loading">
            <PayrollLoader label="Checking who the payroll left out, and why" className="-mb-2" />
            <p className="-mt-3 mb-3 text-center text-[11px] text-muted-foreground">
              Each employee is checked against the payroll rules: this takes a few seconds.
            </p>
            <SkeletonRows rows={4} />
          </div>
        ) : isError && !data ? (
          <LoadError
            what="the skipped employees"
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
            testId="staff-skipped-error"
          />
        ) : data && !data.generated ? (
          <EmptyNote
            icon={Hourglass}
            title={`The payroll of ${periodLabel} is not generated yet`}
            hint="Nobody is skipped until the month is generated. Generate it on This Month: anyone it leaves out shows here with the reason."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-skipped-not-generated"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={CheckCircle2}
            title={`Nobody is skipped in ${periodLabel}`}
            hint="Every added staff employee who is not on hold has a payroll this month."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-skipped-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see everyone skipped."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-skipped-no-match"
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
              prefix="staff-skipped"
              label="Skipped employees"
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
          testId="staff-skipped-bulk"
        >
          <BulkButton
            label={`Move to Missed Payroll (${move.ids.length})`}
            icon={ArrowRightLeft}
            tone="violet"
            reason={runner.busy ? "Working" : move.reason}
            onClick={() => setPending(picked)}
            testId="staff-skipped-bulk-move"
          />
        </BulkBar>
      )}

      <ConfirmDialog
        open={pending !== null}
        title={`Move ${plural(pendingMovable.length, "employee")} to Missed Payroll?`}
        people={pendingMovable}
        confirmLabel={`Move to Missed Payroll (${pendingMovable.length})`}
        tone="violet"
        busy={runner.busy}
        onConfirm={() => void confirmMove(pendingRows)}
        onCancel={() => setPending(null)}
        testId="staff-skipped-confirm-move"
      >
        <p>
          Their {periodLabel} salary is generated, cleared and paid on the Missed Payroll page, on its own. They stay
          listed here with their Missed Payroll status.
        </p>
        <p>Fix the reason as well (a salary on the profile, attendance), or the same thing happens next month.</p>
        {pendingRows.length > pendingMovable.length && (
          <p className="text-amber-800">
            {plural(pendingRows.length - pendingMovable.length, "ticked employee")} cannot be moved and{" "}
            {pendingRows.length - pendingMovable.length === 1 ? "is" : "are"} left out.
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
