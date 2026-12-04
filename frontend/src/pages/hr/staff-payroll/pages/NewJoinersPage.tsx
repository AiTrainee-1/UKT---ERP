import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, SearchX, UserCheck, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dateShort, fileStem, inr, plural } from "@/components/payroll/kit/format";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { Figure, Pill, RowAction } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useStaffNewJoinersPage,
  useStaffPageActions,
  type StaffNewJoinerRow,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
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
  MonthNote,
  MoveNote,
  PageCard,
  PayCell,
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
  NEW_JOINERS_URL_DEFAULTS,
  addBlock,
  addMonthProblem,
  addSummary,
  departmentOptions,
  filterPeople,
  finalizedNote,
  joinedWhen,
  matchesJoined,
  missedPayrollPath,
  monthPhase,
  moveBlock,
  moveSummary,
  newJoinerColumns,
  profilePath,
} from "./page-logic";
import type { StaffSubPageProps } from "./types";

const KEY = "payroll.new_joiners";

/** "November" of "November 2026". */
const monthWord = (periodLabel: string) => periodLabel.split(" ")[0] ?? periodLabel;

/** The monthly salary and its two mandatory 50% portions (as recorded on the profile, or plain halves). */
function SalaryCell({ row, onSetSalary, testId }: { row: StaffNewJoinerRow; onSetSalary: () => void; testId: string }) {
  if (!row.salary)
    return (
      <div className="space-y-1" data-testid={testId}>
        <Figure value="No salary" tone="red" />
        <button
          type="button"
          onClick={onSetSalary}
          className="text-xs font-semibold text-indigo-700 hover:underline"
          data-testid={`${testId}-set`}
        >
          Set salary
        </button>
      </div>
    );
  const p = row.portions;
  return (
    <div data-testid={testId}>
      <Figure
        value={inr(row.salary)}
        strong
        sub={
          p ? (
            <span
              title={
                p.recorded
                  ? "The two 50% portions recorded on the profile"
                  : "No split recorded on the profile yet: shown as plain halves"
              }
            >
              {inr(p.first)} + {inr(p.second)}
              {p.recorded ? "" : " (halves)"}
            </span>
          ) : undefined
        }
      />
    </div>
  );
}

/**
 * New Joiners (owner 2026-12-03): every staff employee not added to the regular payroll yet (joined this month, or earlier
 * and never added). HR checks the details and salary and presses Add to Payroll; only then do they join This Month (and
 * every later month). Once the month is finalized their salary of the month can be moved to Missed Payroll instead.
 */
export function NewJoinersPage({ month, year, periodLabel, status, url, setUrl }: StaffSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useStaffNewJoinersPage(month, year);
  const { data: settings } = usePayrollSettings();
  const actions = useStaffPageActions();
  const runner = useActionRunner(`${month}-${year}`);
  const filters = usePageFilters(NEW_JOINERS_URL_DEFAULTS, url, setUrl);
  const { njq, njdept } = filters.values;
  const when = joinedWhen(filters.values.njwhen);
  const word = monthWord(periodLabel);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const shown = useMemo(
    () => filterPeople(rows, { q: njq, dept: njdept }, (r) => matchesJoined(r, when)),
    [rows, njq, njdept, when],
  );
  const depts = useMemo(() => departmentOptions(rows), [rows]);
  const joinedNow = rows.filter((r) => r.joinedThisMonth).length;
  const selection = useSelection(`${month}-${year}`);
  const paging = usePaging(shown, `${month}-${year}|${njq}|${njdept}|${when}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<{ action: "add" | "move"; rows: StaffNewJoinerRow[] } | null>(null);

  // Open: Add to Payroll works. Confirmed: it is shown, closed (Undo confirm first). Finalized: it is gone (nobody goes
  // back into a finalized month's payroll) and Move to Missed Payroll is the only action (owner 2026-12-03).
  const phase = monthPhase(data, status);
  const finalized = phase === "finalized";
  const monthCtx = { phase, loading: !status, periodLabel, mayAdd: !!status?.can.addToPayroll };
  const showAdd = editable && !finalized;
  const monthAddProblem = addMonthProblem(monthCtx);
  const add = addBlock(picked, monthCtx);
  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, periodLabel });
  const selectable = editable && (finalized ? mayMove : phase === "confirmed" || !status || monthCtx.mayAdd || mayMove);
  const addReason = (row: StaffNewJoinerRow): string | null =>
    monthAddProblem ?? (row.canAdd ? null : (row.addProblem ?? "Cannot be added"));

  const toProfile = (row: StaffNewJoinerRow, tab?: "salary") => navigate(profilePath(row.employeeId, tab));
  const toMissed = () => navigate(missedPayrollPath(month, year));

  const confirmAdd = async (list: StaffNewJoinerRow[]) => {
    const ids = list.filter((r) => r.canAdd).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.add.mutateAsync({ month, year, employeeIds: ids }),
      (answer) => addSummary(answer, periodLabel),
      "Could not add to the payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };
  const confirmMove = async (list: StaffNewJoinerRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ month, year, employeeIds: ids, from: "new_joiners" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<StaffNewJoinerRow>[] = [
    { key: "department", header: "Department", card: "Department", cell: (row) => <DepartmentCell row={row} /> },
    {
      key: "joined",
      header: "Joined",
      card: "Joined",
      cell: (row, { prefix }) => (
        <div className="space-y-1">
          <p className="whitespace-nowrap text-sm tabular-nums text-slate-700">{dateShort(row.joinDate)}</p>
          {row.joinedThisMonth ? (
            <Pill tone="info" testId={`${prefix}-joined-${row.employeeId}`}>
              Joined this month
            </Pill>
          ) : (
            <p className="text-[11px] text-muted-foreground">Joined earlier, not added</p>
          )}
        </div>
      ),
    },
    {
      key: "salary",
      header: "Monthly salary",
      className: "text-right",
      card: "Monthly salary",
      cell: (row, { prefix, card }) => (
        <div className={card ? undefined : "flex justify-end"}>
          <SalaryCell
            row={row}
            onSetSalary={() => toProfile(row, "salary")}
            testId={`${prefix}-salary-${row.employeeId}`}
          />
        </div>
      ),
    },
    {
      key: "pay",
      header: `Pay for ${word.slice(0, 3)}`,
      className: "text-right",
      card: `Pay for ${word}`,
      cell: (row, { prefix, card }) => (
        <PayCell
          row={row}
          card={card}
          empty="Not worked out"
          emptySub={phase === "open" ? "Worked out when added" : "No payroll this month"}
          testId={`${prefix}-pay-${row.employeeId}`}
        />
      ),
    },
  ];

  const rowActions = (row: StaffNewJoinerRow, prefix: string) => {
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
          onDetails={(id) => openPayrollDetails(navigate, "staff", id)}
          onProfile={() => toProfile(row)}
          onMissed={toMissed}
        />
      </>
    );
  };

  const exportItems = tableExports({
    rows: shown,
    columns: newJoinerColumns(),
    filename: fileStem("Staff_Payroll", "New_Joiners", periodLabel),
    sheetName: "New joiners",
    title: "New joiners waiting to be added to the payroll",
    subtitle: `${periodLabel} - ${plural(shown.length, "employee")}${shown.length < rows.length ? " (filtered)" : ""}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending?.rows ?? [];
  const pendingAddable = pendingRows.filter((r) => r.canAdd);
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="staff-new-joiners-page">
      <PageCard
        icon={UserPlus}
        title={`New joiners waiting for ${periodLabel}`}
        count={data ? data.count : null}
        aside={
          data && joinedNow > 0 ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="staff-nj-joined-now">
              {joinedNow} joined in {word}
            </span>
          ) : null
        }
        explanation="Every new staff employee waits here until HR checks their details and salary and presses Add to Payroll. Only then do they join This Month."
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="staff-nj"
      >
        {finalized && rows.length > 0 && (
          <MonthNote testId="staff-nj-finalized-note">{finalizedNote("new_joiners", periodLabel)}</MonthNote>
        )}
        {data && !finalized && editable && mayMove && rows.length > 0 && (
          <MoveNote periodLabel={periodLabel} testId="staff-nj-move-note" />
        )}
        {runner.result && <ResultNote result={runner.result} onClose={runner.clearResult} testId="staff-nj-result" />}
        <FilterRow
          query={njq}
          onQuery={(v) => filters.set({ njq: v })}
          shown={shown.length}
          total={rows.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="staff-nj-filter"
        >
          <FilterSelect
            value={njdept}
            onChange={(v) => filters.set({ njdept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="staff-nj-dept"
            disabled={isLoading}
          />
          <FilterSelect
            value={when}
            onChange={(v) => filters.set({ njwhen: v })}
            label="Joined"
            options={[
              { value: ALL, label: "Joined any time" },
              { value: "this_month", label: `Joined in ${word} (${joinedNow})` },
              { value: "earlier", label: `Joined earlier (${rows.length - joinedNow})` },
            ]}
            testId="staff-nj-when"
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
            testId="staff-nj-error"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={UserCheck}
            title="Every staff employee is in the payroll"
            hint="A new staff employee shows here until HR checks their details and adds them to the payroll."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-nj-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see every new joiner."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-nj-no-match"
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
              prefix="staff-nj"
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
          note={[showAdd ? monthAddProblem : null, mayMove ? move.reason : null]}
          testId="staff-nj-bulk"
        >
          {showAdd && (
            <BulkButton
              label={`Add to Payroll (${add.ids.length})`}
              icon={UserPlus}
              tone="emerald"
              reason={runner.busy ? "Working" : add.reason}
              onClick={() => setPending({ action: "add", rows: picked })}
              testId="staff-nj-bulk-add"
            />
          )}
          {mayMove && (
            <BulkButton
              label={`Move to Missed Payroll (${move.ids.length})`}
              icon={ArrowRightLeft}
              tone="violet"
              reason={runner.busy ? "Working" : move.reason}
              onClick={() => setPending({ action: "move", rows: picked })}
              testId="staff-nj-bulk-move"
            />
          )}
        </BulkBar>
      )}

      <ConfirmDialog
        open={pending?.action === "add"}
        title={
          pendingAddable.length === 1
            ? `Add ${pendingAddable[0].name} to the payroll?`
            : `Add ${pendingAddable.length} employees to the payroll?`
        }
        people={pendingAddable}
        confirmLabel={`Add to Payroll (${pendingAddable.length})`}
        tone="emerald"
        busy={runner.busy}
        onConfirm={() => void confirmAdd(pendingRows)}
        onCancel={() => setPending(null)}
        testId="staff-nj-confirm-add"
      >
        <p>
          They join This Month from {periodLabel} and stay in every later month. Their {periodLabel} payroll is worked
          out now if the month is already generated.
        </p>
        {pendingRows.length > pendingAddable.length && (
          <p className="text-amber-800" data-testid="staff-nj-confirm-add-left-out">
            {plural(pendingRows.length - pendingAddable.length, "ticked employee")} without a monthly salary{" "}
            {pendingRows.length - pendingAddable.length === 1 ? "is" : "are"} left out: set the salary on the profile
            first.
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={pending?.action === "move"}
        title={`Move ${plural(pendingMovable.length, "employee")} to Missed Payroll?`}
        people={pendingMovable}
        confirmLabel={`Move to Missed Payroll (${pendingMovable.length})`}
        tone="violet"
        busy={runner.busy}
        onConfirm={() => void confirmMove(pendingRows)}
        onCancel={() => setPending(null)}
        testId="staff-nj-confirm-move"
      >
        <p>
          Their {periodLabel} salary is generated, cleared and paid on the Missed Payroll page, on its own. They stay
          listed here with their Missed Payroll status.
        </p>
        <p>
          They are not added to the regular payroll: to pay them in later months, add them from the next month&apos;s
          New Joiners page.
        </p>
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
