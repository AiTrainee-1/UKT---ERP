import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, PauseCircle, PlayCircle, SearchX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dateShort, fileStem, inr, monthYear, plural } from "@/components/payroll/kit/format";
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
import { departmentOptions, filterPeople, profilePath } from "@/components/payroll/kit/people-logic";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { FROM, Pill, RowAction } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useProductionHoldPage,
  useProductionPageActions,
  type ProductionHoldRow,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { MoveNote, PayCell } from "./page-kit";
import {
  HOLD_URL_DEFAULTS,
  finalizedNote,
  holdColumns,
  holdSummary,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  paidViaMissed,
  periodPhase,
  unholdBlock,
  unholdProblem,
} from "./page-logic";
import type { ProductionSubPageProps } from "./types";

const KEY = "production_payroll.hold";

/** "Since 3 Dec 2026 · by Priya". */
function heldLine(row: ProductionHoldRow): string {
  const when = row.holdSince
    ? `Since ${dateShort(row.holdSince)}`
    : row.holdFrom
      ? `From ${dateShort(row.holdFrom)}`
      : "Held";
  return row.holdBy ? `${when} · by ${row.holdBy}` : when;
}

/**
 * Hold (owner 2026-12-03): the workers of the cycle whose salary is held in the period. A hold lasts until Unhold (every
 * later period too); Unhold sends the salary back to This Period, only while the period is open. Once the period is
 * finalized a held salary can only be moved to Missed Payroll and paid there on its own. Held salaries are in none of
 * This Period's statement, report or payment batch.
 */
export function HoldPage({ cycle, period, periodLabel, label, status, url, setUrl }: ProductionSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useProductionHoldPage(cycle, period);
  const { data: settings } = usePayrollSettings();
  const actions = useProductionPageActions();
  const periodKey = `${cycle}|${period.periodStart}|${period.periodEnd}`;
  const runner = useActionRunner(periodKey);
  const filters = usePageFilters(HOLD_URL_DEFAULTS, url, setUrl);
  const { hq, hdept } = filters.values;

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const shown = useMemo(() => filterPeople(rows, { q: hq, dept: hdept }), [rows, hq, hdept]);
  const depts = useMemo(() => departmentOptions(rows), [rows]);
  const selection = useSelection(periodKey);
  const paging = usePaging(shown, `${periodKey}|${hq}|${hdept}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<{ action: "unhold" | "move"; rows: ProductionHoldRow[] } | null>(null);

  // Open: Unhold works. Confirmed: Unhold is shown, closed (Undo confirm first). Finalized: Unhold is gone (nobody goes
  // back into a finalized period's payroll) and Move to Missed Payroll is the only action (owner 2026-12-03).
  const phase = periodPhase(data, status);
  const finalized = phase === "finalized";
  const ctx = { phase, loading: !status, label, mayUnhold: !!status?.can.unhold };
  const showUnhold = editable && !finalized;
  const unhold = unholdBlock(picked, ctx);
  const rowUnholdReason = unholdProblem(ctx);
  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, label });
  // the tick boxes are for Unhold and Move: a View-only role, or a login with neither, gets none
  const selectable = editable && (finalized ? mayMove : phase === "confirmed" || !status || ctx.mayUnhold || mayMove);

  const missedMonth = data ? { month: data.missedMonth, year: data.missedYear } : null;
  const toProfile = (row: ProductionHoldRow) => navigate(profilePath(row.employeeId));
  const toMissed = () => missedMonth && navigate(missedPayrollPath(missedMonth.month, missedMonth.year));

  const confirmUnhold = async (list: ProductionHoldRow[]) => {
    const ids = list.map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.hold.mutateAsync({ cycle, period, employeeIds: ids, hold: false }),
      (answer) => holdSummary(answer, list, label),
      "Could not unhold",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };
  const confirmMove = async (list: ProductionHoldRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ cycle, period, employeeIds: ids, from: "hold" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<ProductionHoldRow>[] = [
    { key: "department", header: "Department", card: "Department", cell: (row) => <DepartmentCell row={row} /> },
    {
      key: "hold",
      header: "Hold",
      card: "Hold",
      cell: (row, { prefix }) => (
        <div className="min-w-0 space-y-1">
          {paidViaMissed(row) ? (
            <Pill tone="success" testId={`${prefix}-hold-${row.employeeId}`} className="max-w-full">
              Paid through Missed Payroll
            </Pill>
          ) : (
            <Pill
              tone={row.untilUnhold ? "warning" : "neutral"}
              testId={`${prefix}-hold-${row.employeeId}`}
              className="max-w-full"
            >
              {row.untilUnhold ? "Held until Unhold" : "This period only"}
            </Pill>
          )}
          <p className="text-[11px] text-muted-foreground" data-testid={`${prefix}-since-${row.employeeId}`}>
            {heldLine(row)}
          </p>
          {row.holdReason && (
            <p className="line-clamp-1 text-xs italic text-slate-600 2xl:hidden" title={row.holdReason}>
              &ldquo;{row.holdReason}&rdquo;
            </p>
          )}
        </div>
      ),
    },
    {
      key: "reason",
      header: "Reason",
      className: FROM["2xl"],
      cell: (row, { prefix }) =>
        row.holdReason ? (
          <p
            className="line-clamp-2 max-w-[16rem] text-xs leading-snug text-slate-700"
            title={row.holdReason}
            data-testid={`${prefix}-reason-${row.employeeId}`}
          >
            {row.holdReason}
          </p>
        ) : (
          <span className="text-xs text-muted-foreground">No reason given</span>
        ),
    },
    {
      key: "net",
      header: "Net held",
      className: "text-right",
      card: "Net held",
      cell: (row, { prefix, card }) => (
        <PayCell
          row={row}
          card={card}
          viaMissed={paidViaMissed(row)}
          empty={row.notWorkedOut ? "Not worked out yet" : "No payroll"}
          // a frozen period is never generated again
          emptySub={phase === "open" ? "Held once generated" : "No payroll this period"}
          testId={`${prefix}-pay-${row.employeeId}`}
        />
      ),
    },
  ];

  const rowActions = (row: ProductionHoldRow, prefix: string) => (
    <>
      {showUnhold && (
        <RowAction
          label={rowUnholdReason ?? "Unhold: back to This Period"}
          icon={<PlayCircle size={15} />}
          color="emerald"
          onClick={() => setPending({ action: "unhold", rows: [row] })}
          disabled={!!rowUnholdReason || runner.busy}
          aria={`Unhold ${row.name}'s salary`}
          testId={`${prefix}-unhold-${row.employeeId}`}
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

  const exportItems = tableExports({
    rows: shown,
    columns: holdColumns(),
    filename: fileStem("Production_Payroll", label, "Hold"),
    sheetName: "Hold",
    title: "Production salaries on hold",
    subtitle: `${label} - ${plural(shown.length, "worker")}${shown.length < rows.length ? " (filtered)" : ""}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending?.rows ?? [];
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="pcp-hold-page">
      <PageCard
        icon={PauseCircle}
        title={`Salaries on hold in ${periodLabel}`}
        count={data ? data.count : null}
        aside={
          data && data.count > 0 ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="pcp-hold-net">
              Net held {inr(data.netTotal)}
            </span>
          ) : null
        }
        explanation="A hold lasts until Unhold, every later period too. Held salaries stay out of This Period, its statement, report and payment batch."
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="pcp-hold"
      >
        {finalized && rows.length > 0 && (
          <PageNote testId="pcp-hold-finalized-note">{finalizedNote("hold", label)}</PageNote>
        )}
        {data && !finalized && editable && mayMove && rows.length > 0 && (
          <MoveNote label={label} testId="pcp-hold-move-note" />
        )}
        {runner.result && <ResultNote result={runner.result} onClose={runner.clearResult} testId="pcp-hold-result" />}
        <FilterRow
          query={hq}
          onQuery={(v) => filters.set({ hq: v })}
          shown={shown.length}
          total={rows.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="pcp-hold-filter"
        >
          <FilterSelect
            value={hdept}
            onChange={(v) => filters.set({ hdept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="pcp-hold-dept"
            disabled={isLoading}
          />
        </FilterRow>

        {isLoading ? (
          <ListSkeleton />
        ) : isError && !data ? (
          <LoadError
            what="the salaries on hold"
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
            testId="pcp-hold-error"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={PauseCircle}
            title="No salary is on hold"
            hint="Hold a worker from This Period: their salary waits here until you unhold it."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-hold-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see everyone on hold."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcp-hold-no-match"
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
              prefix="pcp-hold"
              label="Salaries on hold"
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
          note={[showUnhold ? rowUnholdReason : null, mayMove ? move.reason : null]}
          testId="pcp-hold-bulk"
        >
          {showUnhold && (
            <BulkButton
              label={`Unhold (${unhold.ids.length})`}
              icon={PlayCircle}
              tone="emerald"
              reason={runner.busy ? "Working" : unhold.reason}
              onClick={() => setPending({ action: "unhold", rows: picked })}
              testId="pcp-hold-bulk-unhold"
            />
          )}
          {mayMove && (
            <BulkButton
              label={`Move to Missed Payroll (${move.ids.length})`}
              icon={ArrowRightLeft}
              tone="violet"
              reason={runner.busy ? "Working" : move.reason}
              onClick={() => setPending({ action: "move", rows: picked })}
              testId="pcp-hold-bulk-move"
            />
          )}
        </BulkBar>
      )}

      <ConfirmDialog
        open={pending?.action === "unhold"}
        title={
          pendingRows.length === 1
            ? `Unhold ${pendingRows[0].name}'s salary?`
            : `Unhold ${pendingRows.length} salaries?`
        }
        people={pendingRows}
        confirmLabel={`Unhold (${pendingRows.length})`}
        tone="emerald"
        busy={runner.busy}
        onConfirm={() => void confirmUnhold(pendingRows)}
        onCancel={() => setPending(null)}
        testId="pcp-hold-confirm-unhold"
      >
        <p>
          Their salary goes back to This Period from {label} and stays in every later period: it is in the period&apos;s
          statement, report and payment again.
        </p>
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
        testId="pcp-hold-confirm-move"
      >
        <p>
          Their {periodLabel} salary is worked out, cleared and paid on the Missed Payroll page
          {missedMonth ? ` (${monthYear(missedMonth.month, missedMonth.year)})` : ""}, on its own. They stay listed here
          with their Missed Payroll status.
        </p>
        <p>
          The hold on later periods does not change: to release it, unhold them from the next period&apos;s Hold page.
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
