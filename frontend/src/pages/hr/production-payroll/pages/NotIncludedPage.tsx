import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, SearchX, UserMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileStem, monthYear, plural } from "@/components/payroll/kit/format";
import { EmptyNote } from "@/components/payroll/kit/parts";
import {
  BulkBar,
  BulkButton,
  ConfirmDialog,
  DepartmentCell,
  FilterRow,
  FilterSelect,
  LinkActions,
  ListSkeleton,
  LoadError,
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
import { FROM, Pill } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useProductionNotIncludedPage,
  useProductionPageActions,
  type ProductionNotIncludedRow,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { MoveNote, PayCell } from "./page-kit";
import {
  NOT_INCLUDED_URL_DEFAULTS,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  notIncludedColumns,
  notIncludedShow,
} from "./page-logic";
import type { ProductionSubPageProps } from "./types";

const KEY = "production_payroll.payroll.not_included";

const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * Not Included (owner 2026-12-03, as Staff Payroll's): every inactive worker of the cycle, their status and their payroll
 * of the period if any. The ones who worked or were paid in the period are shown by default (the rest have nothing to
 * pay); once the period is finalized those can be moved to Missed Payroll and paid there on their own.
 */
export function NotIncludedPage({ cycle, period, periodLabel, label, url, setUrl }: ProductionSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useProductionNotIncludedPage(cycle, period);
  const { data: settings } = usePayrollSettings();
  const actions = useProductionPageActions();
  const periodKey = `${cycle}|${period.periodStart}|${period.periodEnd}`;
  const runner = useActionRunner(periodKey);
  const filters = usePageFilters(NOT_INCLUDED_URL_DEFAULTS, url, setUrl);
  const { ni2q, ni2dept } = filters.values;
  const show = notIncludedShow(filters.values.ni2show);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const inScope = useMemo(() => (show === ALL ? rows : rows.filter((r) => r.relevant)), [rows, show]);
  const shown = useMemo(() => filterPeople(inScope, { q: ni2q, dept: ni2dept }), [inScope, ni2q, ni2dept]);
  const depts = useMemo(() => departmentOptions(inScope), [inScope]);
  const relevantCount = data?.relevantCount ?? rows.filter((r) => r.relevant).length;
  const selection = useSelection(periodKey);
  const paging = usePaging(shown, `${periodKey}|${ni2q}|${ni2dept}|${show}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<ProductionNotIncludedRow[] | null>(null);

  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, label });
  const selectable = editable && mayMove;

  const toProfile = (row: ProductionNotIncludedRow) => navigate(profilePath(row.employeeId));
  const toMissed = () => data && navigate(missedPayrollPath(data.missedMonth, data.missedYear));

  const confirmMove = async (list: ProductionNotIncludedRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ cycle, period, employeeIds: ids, from: "not_included" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<ProductionNotIncludedRow>[] = [
    { key: "department", header: "Department", card: "Department", cell: (row) => <DepartmentCell row={row} /> },
    {
      key: "status",
      header: "Status",
      card: "Status",
      cell: (row, { prefix }) => (
        <div className="min-w-0 space-y-1">
          <Pill tone="neutral" testId={`${prefix}-status-${row.employeeId}`}>
            {capitalize(row.status || "inactive")}
          </Pill>
          <p className="text-[11px] text-muted-foreground" data-testid={`${prefix}-days-${row.employeeId}`}>
            {row.daysWorked > 0 ? `Worked ${plural(row.daysWorked, "day")} in the period` : "No work in the period"}
          </p>
          <p className="line-clamp-1 max-w-[16rem] text-xs text-slate-600 2xl:hidden" title={row.reason}>
            {row.reason}
          </p>
        </div>
      ),
    },
    {
      key: "reason",
      header: "Why not in the payroll",
      className: FROM["2xl"],
      cell: (row, { prefix }) => (
        <p
          className="line-clamp-2 max-w-[20rem] text-xs leading-snug text-slate-700"
          title={row.reason}
          data-testid={`${prefix}-reason-${row.employeeId}`}
        >
          {row.reason}
        </p>
      ),
    },
    {
      key: "pay",
      header: "Pay for the period",
      className: "text-right",
      card: "Pay for the period",
      cell: (row, { prefix, card }) => (
        <PayCell
          row={row}
          card={card}
          empty="No payroll"
          emptySub={row.relevant ? "Pay via Missed Payroll" : undefined}
          testId={`${prefix}-pay-${row.employeeId}`}
        />
      ),
    },
  ];

  const rowActions = (row: ProductionNotIncludedRow, prefix: string) => (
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
    columns: notIncludedColumns(),
    filename: fileStem("Production_Payroll", label, "Not_Included"),
    sheetName: "Not included",
    title: "Inactive workers not in the payroll",
    subtitle: `${label} - ${show === ALL ? "every inactive worker of the cycle" : "worked or paid in the period"} - ${plural(shown.length, "worker")}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending ?? [];
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="pcp-not-included-page">
      <PageCard
        icon={UserMinus}
        title={`Inactive workers in ${periodLabel}`}
        count={data ? inScope.length : null}
        aside={
          data ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="pcp-ni2-totals">
              {relevantCount} of {data.count} worked or paid in the period
            </span>
          ) : null
        }
        explanation="Inactive workers are left out of the payroll. The ones who worked or were paid this period can be moved to Missed Payroll once the period is finalized."
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="pcp-ni2"
      >
        {data && !data.finalized && editable && mayMove && relevantCount > 0 && (
          <MoveNote label={label} testId="pcp-ni2-move-note" />
        )}
        {runner.result && <ResultNote result={runner.result} onClose={runner.clearResult} testId="pcp-ni2-result" />}
        <FilterRow
          query={ni2q}
          onQuery={(v) => filters.set({ ni2q: v })}
          shown={shown.length}
          total={inScope.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="pcp-ni2-filter"
        >
          <FilterSelect
            value={show}
            onChange={(v) => filters.set({ ni2show: v })}
            label="Show"
            options={[
              { value: "relevant", label: `Worked or paid this period (${relevantCount})` },
              { value: ALL, label: `All inactive workers (${data?.count ?? rows.length})` },
            ]}
            testId="pcp-ni2-show"
            disabled={isLoading}
          />
          <FilterSelect
            value={ni2dept}
            onChange={(v) => filters.set({ ni2dept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="pcp-ni2-dept"
            disabled={isLoading}
          />
        </FilterRow>

        {isLoading ? (
          <ListSkeleton />
        ) : isError && !data ? (
          <LoadError
            what="the inactive workers"
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
            testId="pcp-ni2-error"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={UserMinus}
            title="No inactive workers on this cycle"
            hint="Every worker of the cycle is active."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-ni2-empty"
          />
        ) : inScope.length === 0 ? (
          <EmptyNote
            icon={UserMinus}
            title={`No inactive worker worked or was paid in ${periodLabel}`}
            hint="Nothing to pay them for this period. The full list of inactive workers is one click away."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-ni2-none-relevant"
            action={
              <Button
                variant="outline"
                size="sm"
                className="mt-1"
                onClick={() => filters.set({ ni2show: ALL })}
                data-testid="pcp-ni2-show-all"
              >
                Show all inactive workers ({rows.length})
              </Button>
            }
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see the rest."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-ni2-no-match"
            action={
              <Button variant="outline" size="sm" className="mt-1" onClick={filters.clear}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <div className={isFetching ? "opacity-70 transition-opacity" : "transition-opacity"}>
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
              prefix="pcp-ni2"
              label="Inactive workers"
              rowClass={(row) => (row.relevant ? undefined : "text-slate-500")}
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
          testId="pcp-ni2-bulk"
        >
          <BulkButton
            label={`Move to Missed Payroll (${move.ids.length})`}
            icon={ArrowRightLeft}
            tone="violet"
            reason={runner.busy ? "Working" : move.reason}
            onClick={() => setPending(picked)}
            testId="pcp-ni2-bulk-move"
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
        testId="pcp-ni2-confirm-move"
      >
        <p>
          Their {periodLabel} salary (the days they worked) is worked out, cleared and paid on the Missed Payroll page
          {data ? ` (${monthYear(data.missedMonth, data.missedYear)})` : ""}, on its own. They stay inactive and listed
          here with their Missed Payroll status.
        </p>
        {pendingRows.length > pendingMovable.length && (
          <p className="text-amber-800">
            {plural(pendingRows.length - pendingMovable.length, "ticked worker")} cannot be moved (nothing to pay, or
            already moved) and {pendingRows.length - pendingMovable.length === 1 ? "is" : "are"} left out.
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
