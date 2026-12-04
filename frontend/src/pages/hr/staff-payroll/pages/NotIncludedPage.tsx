import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRightLeft, SearchX, UserMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileStem, plural } from "@/components/payroll/kit/format";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { FROM, Pill } from "@/pages/hr/settlement/table-kit";
import {
  usePayrollSettings,
  useStaffNotIncludedPage,
  useStaffPageActions,
  type StaffNotIncludedRow,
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
  NOT_INCLUDED_URL_DEFAULTS,
  departmentOptions,
  filterPeople,
  missedPayrollPath,
  moveBlock,
  moveSummary,
  notIncludedColumns,
  notIncludedShow,
  profilePath,
} from "./page-logic";
import type { StaffSubPageProps } from "./types";

const KEY = "payroll.not_included";

const monthWord = (periodLabel: string) => periodLabel.split(" ")[0] ?? periodLabel;
const capitalize = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * Not Included (owner 2026-12-03): every inactive staff employee, their status and their payroll of the month if any. The
 * ones who worked or were paid in the month are shown first (the rest have nothing to pay); once the month is finalized
 * those can be moved to Missed Payroll and paid there on their own.
 */
export function NotIncludedPage({ month, year, periodLabel, url, setUrl }: StaffSubPageProps) {
  const [, navigate] = useLocation();
  const level = useLevel();
  const editable = level(KEY) !== "view";
  const mayMove = level("missed_payroll") === "edit";
  const { data, isLoading, isError, error, isFetching, refetch } = useStaffNotIncludedPage(month, year);
  const { data: settings } = usePayrollSettings();
  const actions = useStaffPageActions();
  const runner = useActionRunner(`${month}-${year}`);
  const filters = usePageFilters(NOT_INCLUDED_URL_DEFAULTS, url, setUrl);
  const { ni2q, ni2dept } = filters.values;
  const show = notIncludedShow(filters.values.ni2show);
  const word = monthWord(periodLabel);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const inScope = useMemo(() => (show === ALL ? rows : rows.filter((r) => r.relevant)), [rows, show]);
  const shown = useMemo(() => filterPeople(inScope, { q: ni2q, dept: ni2dept }), [inScope, ni2q, ni2dept]);
  const depts = useMemo(() => departmentOptions(inScope), [inScope]);
  const relevantCount = data?.relevantCount ?? rows.filter((r) => r.relevant).length;
  const selection = useSelection(`${month}-${year}`);
  const paging = usePaging(shown, `${month}-${year}|${ni2q}|${ni2dept}|${show}`);
  const picked = shown.filter((r) => selection.picked.has(r.employeeId));
  const [pending, setPending] = useState<StaffNotIncludedRow[] | null>(null);

  const move = moveBlock(picked, { finalized: !!data?.finalized, mayMove, periodLabel });
  const selectable = editable && mayMove;

  const toProfile = (row: StaffNotIncludedRow) => navigate(profilePath(row.employeeId));
  const toMissed = () => navigate(missedPayrollPath(month, year));

  const confirmMove = async (list: StaffNotIncludedRow[]) => {
    const ids = list.filter((r) => r.canMove).map((r) => r.employeeId);
    const ok = await runner.run(
      () => actions.moveToMissed.mutateAsync({ month, year, employeeIds: ids, from: "not_included" }),
      moveSummary,
      "Could not move to Missed Payroll",
    );
    if (ok) selection.setMany(ids, false);
    setPending(null);
  };

  const columns: PeopleColumn<StaffNotIncludedRow>[] = [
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
            {row.daysWorked > 0 ? `Worked ${plural(row.daysWorked, "day")} in ${word}` : `No work in ${word}`}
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
      header: `Pay for ${word.slice(0, 3)}`,
      className: "text-right",
      card: `Pay for ${word}`,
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

  const rowActions = (row: StaffNotIncludedRow, prefix: string) => (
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
    columns: notIncludedColumns(),
    filename: fileStem("Staff_Payroll", "Not_Included", periodLabel),
    sheetName: "Not included",
    title: "Inactive staff not in the payroll",
    subtitle: `${periodLabel} - ${show === ALL ? "every inactive staff employee" : `worked or paid in ${word}`} - ${plural(shown.length, "employee")}`,
    company: settings?.companyName || "UKTextiles",
  });

  const pendingRows = pending ?? [];
  const pendingMovable = pendingRows.filter((r) => r.canMove);

  return (
    <div className="min-w-0 space-y-3" data-testid="staff-not-included-page">
      <PageCard
        icon={UserMinus}
        title={`Inactive staff in ${periodLabel}`}
        count={data ? inScope.length : null}
        aside={
          data ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="staff-ni2-totals">
              {relevantCount} of {data.count} worked or paid in {word}
            </span>
          ) : null
        }
        explanation="Inactive staff employees are left out of the payroll. The ones who worked or were paid this month can be moved to Missed Payroll once the month is finalized."
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={isLoading || shown.length === 0}
        testId="staff-ni2"
      >
        {data && !data.finalized && editable && mayMove && relevantCount > 0 && (
          <MoveNote periodLabel={periodLabel} testId="staff-ni2-move-note" />
        )}
        {runner.result && <ResultNote result={runner.result} onClose={runner.clearResult} testId="staff-ni2-result" />}
        <FilterRow
          query={ni2q}
          onQuery={(v) => filters.set({ ni2q: v })}
          shown={shown.length}
          total={inScope.length}
          narrowed={filters.narrowed > 0}
          onClear={filters.clear}
          testId="staff-ni2-filter"
        >
          <FilterSelect
            value={show}
            onChange={(v) => filters.set({ ni2show: v })}
            label="Show"
            options={[
              { value: "relevant", label: `Worked or paid in ${word} (${relevantCount})` },
              { value: ALL, label: `All inactive staff (${data?.count ?? rows.length})` },
            ]}
            testId="staff-ni2-show"
            disabled={isLoading}
          />
          <FilterSelect
            value={ni2dept}
            onChange={(v) => filters.set({ ni2dept: v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="staff-ni2-dept"
            disabled={isLoading}
          />
        </FilterRow>

        {isLoading ? (
          <ListSkeleton />
        ) : isError && !data ? (
          <LoadError
            what="the inactive staff"
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
            testId="staff-ni2-error"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={UserMinus}
            title="No inactive staff employees"
            hint="Everyone on the staff list is active."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-ni2-empty"
          />
        ) : inScope.length === 0 ? (
          <EmptyNote
            icon={UserMinus}
            title={`No inactive staff employee worked or was paid in ${periodLabel}`}
            hint="Nothing to pay them for this month. The full list of inactive staff is one click away."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-ni2-none-relevant"
            action={
              <Button
                variant="outline"
                size="sm"
                className="mt-1"
                onClick={() => filters.set({ ni2show: ALL })}
                data-testid="staff-ni2-show-all"
              >
                Show all inactive staff ({rows.length})
              </Button>
            }
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see the rest."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="staff-ni2-no-match"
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
              prefix="staff-ni2"
              label="Inactive staff"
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
          testId="staff-ni2-bulk"
        >
          <BulkButton
            label={`Move to Missed Payroll (${move.ids.length})`}
            icon={ArrowRightLeft}
            tone="violet"
            reason={runner.busy ? "Working" : move.reason}
            onClick={() => setPending(picked)}
            testId="staff-ni2-bulk-move"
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
        testId="staff-ni2-confirm-move"
      >
        <p>
          Their {periodLabel} salary (the days they worked) is generated, cleared and paid on the Missed Payroll page,
          on its own. They stay inactive and listed here with their Missed Payroll status.
        </p>
        {pendingRows.length > pendingMovable.length && (
          <p className="text-amber-800">
            {plural(pendingRows.length - pendingMovable.length, "ticked employee")} cannot be moved (nothing to pay, or
            already moved) and {pendingRows.length - pendingMovable.length === 1 ? "is" : "are"} left out.
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
