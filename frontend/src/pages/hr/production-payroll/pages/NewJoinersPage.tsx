import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, SearchX, UserCheck, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileStem, inr, monthYear, plural } from "@/components/payroll/kit/format";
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
  PageNote,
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
import { FROM, Pill, RowAction } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useProductionNewJoinersPage,
  useProductionPageActions,
  type ProductionNewJoinerPageRow,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { newJoinerDays, newJoinerReason } from "../period-workflow";
import { MoveNote, PayCell, RateCell } from "./page-kit";
import {
  NEW_JOINERS_URL_DEFAULTS,
  addBlock,
  addPeriodProblem,
  addSummary,
  finalizedNote,
  joinerWhy,
  matchesWhy,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  newJoinerColumns,
  periodPhase,
} from "./page-logic";
import type { ProductionSubPageProps } from "./types";

const KEY = "production_payroll.new_joiners";

/**
 * New Joiners (owner 2026-11-16, a page of its own since 2026-12-03): the workers of the cycle who joined during the period
 * or moved here from another pay cycle. Their payroll of the period is worked out, then parked here - out of This Period,
 * its statement and its payment batch - until HR checks it and presses Add to Payroll (only while the period is open).
 * Once the period is finalized their salary of the period can be moved to Missed Payroll instead.
 */
export function NewJoinersPage({ cycle, period, periodLabel, label, status, url, setUrl }: ProductionSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useProductionNewJoinersPage(cycle, period);
  const { data: settings } = usePayrollSettings();
  const actions = useProductionPageActions();
  const periodKey = `${cycle}|${period.periodStart}|${period.periodEnd}`;
  const runner = useActionRunner(periodKey);
  const filters = usePageFilters(NEW_JOINERS_URL_DEFAULTS, url, setUrl);
  const { njq, njdept } = filters.values;
  const why = joinerWhy(filters.values.njwhy);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const shown = useMemo(
    () => filterPeople(rows, { q: njq, dept: njdept }, (r) => matchesWhy(r, why)),
    [rows, njq, njdept, why],
  );
  const depts = useMemo(() => departmentOptions(rows), [rows]);
  const joined = rows.filter((r) => r.parkedReason === "new_joiner").length;
  const selection = useSelection(periodKey);
  const paging = usePaging(shown, `${periodKey}|${njq}|${njdept}|${why}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<{ action: "add" | "move"; rows: ProductionNewJoinerPageRow[] } | null>(null);

  // Open: Add to Payroll works. Confirmed: it is shown, closed (Undo confirm first). Finalized: it is gone (nobody goes
  // back into a finalized period's payroll) and Move to Missed Payroll is the only action (owner 2026-12-03).
  const phase = periodPhase(data, status);
  const finalized = phase === "finalized";
  const ctx = { phase, loading: !status, label, mayAdd: !!status?.can.addToPayroll };
  const showAdd = editable && !finalized;
  const periodAddProblem = addPeriodProblem(ctx);
  const add = addBlock(picked, ctx);
  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, label });
  const selectable = editable && (finalized ? mayMove : phase === "confirmed" || !status || ctx.mayAdd || mayMove);
  const addReason = (row: ProductionNewJoinerPageRow): string | null =>
    periodAddProblem ?? (row.canAdd ? null : (row.addProblem ?? "Cannot be added"));

  const missedMonth = data ? monthYear(data.missedMonth, data.missedYear) : null;
  const toProfile = (row: ProductionNewJoinerPageRow, tab?: "salary") => navigate(profilePath(row.employeeId, tab));
  const toMissed = () => data && navigate(missedPayrollPath(data.missedMonth, data.missedYear));

  const confirmAdd = async (list: ProductionNewJoinerPageRow[]) => {
    const ids = list.filter((r) => r.canAdd).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.add.mutateAsync({ cycle, period, employeeIds: ids }),
      (answer) => addSummary(answer, label),
      "Could not add to the payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };
  const confirmMove = async (list: ProductionNewJoinerPageRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ cycle, period, employeeIds: ids, from: "new_joiners" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<ProductionNewJoinerPageRow>[] = [
    { key: "department", header: "Department", card: "Department", cell: (row) => <DepartmentCell row={row} /> },
    {
      key: "why",
      header: "Why here",
      card: "Why here",
      wide: true,
      cell: (row, { prefix }) => (
        <div className="min-w-0 max-w-[22rem] space-y-1">
          <Pill tone={row.parkedReason === "transfer" ? "accent" : "info"} testId={`${prefix}-why-${row.employeeId}`}>
            {row.parkedReason === "transfer" ? "Moved from another cycle" : "Joined this period"}
          </Pill>
          <p className="text-xs text-slate-700" data-testid={`${prefix}-reason-${row.employeeId}`}>
            {newJoinerReason(row)}
          </p>
          <p
            className="text-[11px] leading-snug text-muted-foreground"
            data-testid={`${prefix}-days-${row.employeeId}`}
          >
            {newJoinerDays(row.days)}
          </p>
        </div>
      ),
    },
    {
      key: "rate",
      header: "Rate",
      className: `${FROM["2xl"]} text-right`,
      card: "Rate",
      cell: (row, { card }) => (
        <div className={card ? undefined : "flex justify-end"}>
          <RateCell row={row} />
        </div>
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
          empty="Not worked out"
          emptySub={phase === "open" ? "Worked out when generated" : "No payroll this period"}
          testId={`${prefix}-pay-${row.employeeId}`}
        />
      ),
    },
  ];

  const rowActions = (row: ProductionNewJoinerPageRow, prefix: string) => {
    const reason = addReason(row);
    return (
      <>
        {showAdd && (
          <RowAction
            label={reason ?? "Add to Payroll"}
            icon={<UserPlus size={15} />}
            color="emerald"
            onClick={() => setPending({ action: "add", rows: [row] })}
            disabled={!!reason || runner.busy}
            aria={`Add ${row.name} to the payroll`}
            testId={`${prefix}-add-${row.employeeId}`}
          />
        )}
        {editable && mayMove && row.canMove && (
          <RowAction
            label="Move to Missed Payroll"
            icon={<ArrowRightLeft size={15} />}
            color="violet"
            onClick={() => setPending({ action: "move", rows: [row] })}
            disabled={runner.busy}
            aria={`Move ${row.name}'s salary to Missed Payroll`}
            testId={`${prefix}-move-${row.employeeId}`}
          />
        )}
        <LinkActions
          row={row}
          prefix={prefix}
          onDetails={(id) => openPayrollDetails(navigate, "production", id)}
          onProfile={() => toProfile(row)}
          onMissed={toMissed}
        />
      </>
    );
  };

  const exportItems = tableExports({
    rows: shown,
    columns: newJoinerColumns(),
    filename: fileStem("Production_Payroll", label, "New_Joiners"),
    sheetName: "New joiners",
    title: "New joiners waiting to be added to the payroll",
    subtitle: `${label} - ${plural(shown.length, "worker")}${shown.length < rows.length ? " (filtered)" : ""}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending?.rows ?? [];
  const pendingAddable = pendingRows.filter((r) => r.canAdd);
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="pcp-new-joiners-page">
      <PageCard
        icon={UserPlus}
        title={`New joiners waiting in ${periodLabel}`}
        count={data ? data.count : null}
        aside={
          data && data.count > 0 ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="pcp-nj-net">
              Net waiting {inr(data.netTotal)}
              {data.addedCount > 0 ? ` · ${data.addedCount} added already` : ""}
            </span>
          ) : null
        }
        explanation="Workers who joined during the period or moved here from another pay cycle wait here until HR checks them and presses Add to Payroll. Only then are they in This Period."
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="pcp-nj"
      >
        {finalized && rows.length > 0 && (
          <PageNote testId="pcp-nj-finalized-note">{finalizedNote("new_joiners", label)}</PageNote>
        )}
        {data && !finalized && editable && mayMove && rows.length > 0 && (
          <MoveNote label={label} testId="pcp-nj-move-note" />
        )}
        {runner.result && <ResultNote result={runner.result} onClose={runner.clearResult} testId="pcp-nj-result" />}
        <FilterRow
          query={njq}
          onQuery={(v) => filters.set({ njq: v })}
          shown={shown.length}
          total={rows.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="pcp-nj-filter"
        >
          <FilterSelect
            value={njdept}
            onChange={(v) => filters.set({ njdept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="pcp-nj-dept"
            disabled={isLoading}
          />
          <FilterSelect
            value={why}
            onChange={(v) => filters.set({ njwhy: v })}
            label="Why here"
            options={[
              { value: ALL, label: "Joined or moved here" },
              { value: "new_joiner", label: `Joined this period (${joined})` },
              { value: "transfer", label: `Moved from another cycle (${rows.length - joined})` },
            ]}
            testId="pcp-nj-why"
            disabled={isLoading}
          />
        </FilterRow>

        {isLoading ? (
          <ListSkeleton />
        ) : isError && !data ? (
          <LoadError
            what="the new joiners"
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
            testId="pcp-nj-error"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={UserCheck}
            title="Nobody is waiting in New Joiners"
            hint="A worker who joins during the period, or moves here from another pay cycle, waits here until HR adds them to the payroll."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-nj-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see every new joiner."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-nj-no-match"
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
              prefix="pcp-nj"
              label="New joiners waiting to be added"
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
          note={[showAdd ? periodAddProblem : null, mayMove ? move.reason : null]}
          testId="pcp-nj-bulk"
        >
          {showAdd && (
            <BulkButton
              label={`Add to Payroll (${add.ids.length})`}
              icon={UserPlus}
              tone="emerald"
              reason={runner.busy ? "Working" : add.reason}
              onClick={() => setPending({ action: "add", rows: picked })}
              testId="pcp-nj-bulk-add"
            />
          )}
          {mayMove && (
            <BulkButton
              label={`Move to Missed Payroll (${move.ids.length})`}
              icon={ArrowRightLeft}
              tone="violet"
              reason={runner.busy ? "Working" : move.reason}
              onClick={() => setPending({ action: "move", rows: picked })}
              testId="pcp-nj-bulk-move"
            />
          )}
        </BulkBar>
      )}

      <ConfirmDialog
        open={pending?.action === "add"}
        title={
          pendingAddable.length === 1
            ? `Add ${pendingAddable[0].name} to the payroll?`
            : `Add ${pendingAddable.length} workers to the payroll?`
        }
        people={pendingAddable}
        confirmLabel={`Add to Payroll (${pendingAddable.length})`}
        tone="emerald"
        busy={runner.busy}
        onConfirm={() => void confirmAdd(pendingRows)}
        onCancel={() => setPending(null)}
        testId="pcp-nj-confirm-add"
      >
        <p>
          Their payroll of {label} joins This Period now: it is in the period&apos;s statement, report and payment. A
          day already paid on another cycle is never paid again.
        </p>
        {pendingRows.length > pendingAddable.length && (
          <p className="text-amber-800" data-testid="pcp-nj-confirm-add-left-out">
            {plural(pendingRows.length - pendingAddable.length, "ticked worker")} cannot be added and{" "}
            {pendingRows.length - pendingAddable.length === 1 ? "is" : "are"} left out.
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={pending?.action === "move"}
        title={`Move ${plural(pendingMovable.length, "worker")} to Missed Payroll?`}
        people={pendingMovable}
        confirmLabel={`Move to Missed Payroll (${pendingMovable.length})`}
        tone="violet"
        busy={runner.busy}
        onConfirm={() => void confirmMove(pendingRows)}
        onCancel={() => setPending(null)}
        testId="pcp-nj-confirm-move"
      >
        <p>
          Their {periodLabel} salary is worked out, cleared and paid on the Missed Payroll page
          {missedMonth ? ` (${missedMonth})` : ""}, on its own. They stay listed here with their Missed Payroll status.
        </p>
        <p>
          They are not added to the regular payroll: to pay them in later periods, add them from the next period&apos;s
          New Joiners page.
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
