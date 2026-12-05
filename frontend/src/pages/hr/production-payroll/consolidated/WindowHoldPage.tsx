import { useMemo } from "react";
import { useLocation } from "wouter";
import { PauseCircle, PlayCircle, SearchX, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fileStem, inr, plural } from "@/components/payroll/kit/format";
import { EmptyNote } from "@/components/payroll/kit/parts";
import {
  BulkBar,
  BulkButton,
  DepartmentCell,
  FilterRow,
  ListSkeleton,
  LoadError,
  PageCard,
  PageNote,
  PeopleList,
  PersonLink,
  ResultNote,
  tableExports,
  usePaging,
  useSelection,
  type PeopleColumn,
} from "@/components/payroll/kit/people-kit";
import { filterPeople, profilePath } from "@/components/payroll/kit/people-logic";
import {
  usePayrollSettings,
  type ConsolidatedCycle,
  type CyclePeriod,
  type WindowRows,
  type WindowStatus,
  type WindowWorker,
} from "@/lib/api-client/custom-hooks";
import { Pill, RowAction } from "@/pages/hr/settlement/table-kit";
import { windowColumns } from "./logic";
import { useWindowHold } from "./WindowHold";

/**
 * Hold of a BiWeekly / Monthly page (owner 2026-12-04): the window's workers whose salary is held - by a hold until Unhold
 * (set here or on This Window) or by a held week on the Weekly page. A held worker is never paid by the window; Unhold
 * (while the window is not finalized) puts their weeks back into its payroll. Once the window is finalized, a held salary
 * is paid through Missed Payroll from the Hold list of its week on the Weekly page.
 */
export function WindowHoldPage({
  cycle,
  window,
  label,
  status,
  rowsQuery,
  url,
  setUrl,
}: {
  cycle: ConsolidatedCycle;
  window: CyclePeriod;
  label: string;
  status: WindowStatus | undefined;
  rowsQuery: {
    data: WindowRows | undefined;
    isLoading: boolean;
    isError: boolean;
    error: unknown;
    isFetching: boolean;
    refetch: () => unknown;
  };
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
}) {
  const [, navigate] = useLocation();
  const { data: settings } = usePayrollSettings();
  const key = `${cycle}|${window.periodStart}|${window.periodEnd}|hold`;
  const selection = useSelection(key);
  const hold = useWindowHold({
    cycle,
    window,
    label,
    status,
    resetKey: key,
    onDone: (ids) => selection.setMany(ids, false),
  });
  const q = url.hq ?? "";
  const rows = useMemo(() => (rowsQuery.data?.workers ?? []).filter((w) => w.held), [rowsQuery.data]);
  const shown = useMemo(() => filterPeople(rows, { q, dept: "all" }), [rows, q]);
  const paging = usePaging(shown, `${key}|${q}`);
  const picked = shown.filter((w) => selection.picked.has(w.employeeId));
  const selectable = hold.visible && hold.mayEdit && !status?.locked;
  const heldNet = rows.reduce((sum, w) => sum + w.heldNet, 0);
  const toProfile = (w: WindowWorker) => navigate(profilePath(w.employeeId));

  const columns: PeopleColumn<WindowWorker>[] = [
    { key: "department", header: "Department", card: "Department", cell: (w) => <DepartmentCell row={w} /> },
    {
      key: "hold",
      header: "Hold",
      card: "Hold",
      cell: (w, { prefix }) => (
        <div className="min-w-0 space-y-0.5">
          <Pill tone={w.heldByStanding ? "warning" : "neutral"} testId={`${prefix}-hold-${w.employeeId}`}>
            {w.heldByStanding ? "Held until Unhold" : "A week held on the Weekly page"}
          </Pill>
          <p className="text-[11px] text-muted-foreground">
            {plural(w.weeks.filter((x) => x.status === "held").length, "week")} of the window held
          </p>
        </div>
      ),
    },
    {
      key: "net",
      header: "Net held",
      className: "text-right",
      card: "Net held",
      cell: (w, { prefix }) => (
        <span
          className="text-sm font-semibold tabular-nums text-amber-800"
          data-testid={`${prefix}-net-${w.employeeId}`}
        >
          {inr(w.heldNet)}
        </span>
      ),
    },
  ];

  const rowActions = (w: WindowWorker, prefix: string) => (
    <>
      {hold.visible && hold.mayEdit && (
        <RowAction
          label={hold.unholdReason ?? "Unhold: pay them with the window"}
          icon={<PlayCircle size={15} />}
          color="emerald"
          onClick={() => hold.ask({ hold: false, rows: [w] })}
          disabled={!!hold.unholdReason || hold.runner.busy}
          aria={`Unhold ${w.name}'s salary`}
          testId={`${prefix}-unhold-${w.employeeId}`}
        />
      )}
      <RowAction
        label="Open profile"
        icon={<UserRound size={15} />}
        color="blue"
        onClick={() => toProfile(w)}
        aria={`Open ${w.name}'s profile`}
        testId={`${prefix}-profile-${w.employeeId}`}
      />
    </>
  );

  const exportItems = tableExports({
    rows: shown,
    columns: windowColumns(),
    filename: fileStem("Production_Payroll", label, "Hold"),
    sheetName: "Hold",
    title: "Production salaries on hold",
    subtitle: `${label} - ${plural(shown.length, "worker")}${shown.length < rows.length ? " (filtered)" : ""}`,
    company: settings?.companyName || "UKTextiles",
  });

  return (
    <div className="min-w-0 space-y-3" data-testid="pcw-hold-page">
      <PageCard
        icon={PauseCircle}
        title={`Salaries on hold in ${label}`}
        count={rowsQuery.data ? rows.length : null}
        aside={
          rows.length > 0 ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="pcw-hold-net">
              Net held {inr(heldNet)}
            </span>
          ) : null
        }
        explanation="A held worker is never paid by the window. A hold lasts until Unhold, the later windows too. Once the window is finalized, a held salary is paid through Missed Payroll from the Hold list of its week on the Weekly page."
        exportItems={exportItems}
        exportHeading="The list as filtered"
        exportDisabled={rowsQuery.isLoading || shown.length === 0}
        testId="pcw-hold"
      >
        {status?.locked && rows.length > 0 && (
          <PageNote testId="pcw-hold-locked-note">
            The window is finalized: Unhold is closed until it is unlocked. Move a held salary to Missed Payroll from
            the Hold list of its week on the Weekly page.
          </PageNote>
        )}
        {hold.runner.result && (
          <ResultNote result={hold.runner.result} onClose={hold.runner.clearResult} testId="pcw-hold-page-result" />
        )}
        <FilterRow
          query={q}
          onQuery={(v) => setUrl({ hq: v })}
          shown={shown.length}
          total={rows.length}
          narrowed={q.trim() !== ""}
          onClear={() => setUrl({ hq: "" })}
          testId="pcw-hold-filter"
        />
        {rowsQuery.isLoading ? (
          <ListSkeleton />
        ) : rowsQuery.isError && !rowsQuery.data ? (
          <LoadError
            what="the salaries on hold"
            error={rowsQuery.error}
            onRetry={() => void rowsQuery.refetch()}
            retrying={rowsQuery.isFetching}
            testId="pcw-hold-error"
          />
        ) : rows.length === 0 ? (
          <EmptyNote
            icon={PauseCircle}
            title="No salary is on hold in this window"
            hint="Hold a worker from This Window: their salary waits here until you unhold it."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcw-hold-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches the search"
            hint="Change or clear the search to see everyone on hold."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcw-hold-no-match"
            action={
              <Button variant="outline" size="sm" className="mt-1" onClick={() => setUrl({ hq: "" })}>
                Clear the search
              </Button>
            }
          />
        ) : (
          <PeopleList
            rows={paging.items}
            shown={shown}
            columns={columns}
            person={(w, { prefix, size }) => (
              <PersonLink row={w} size={size} onOpen={() => toProfile(w)} testId={`${prefix}-name-${w.employeeId}`} />
            )}
            selectable={selectable}
            picked={selection.picked}
            onToggle={selection.toggle}
            onToggleAll={(on) =>
              selection.setMany(
                shown.map((w) => w.employeeId),
                on,
              )
            }
            actions={rowActions}
            prefix="pcw-held"
            label="Salaries on hold"
            page={paging.page}
            totalPages={paging.totalPages}
            onPage={paging.setPage}
          />
        )}
      </PageCard>

      {selectable && (
        <BulkBar
          count={picked.length}
          total={shown.length}
          onSelectAll={() =>
            selection.setMany(
              shown.map((w) => w.employeeId),
              true,
            )
          }
          onClear={selection.clear}
          note={hold.unholdReason}
          testId="pcw-hold-bulk"
        >
          <BulkButton
            label={`Unhold (${picked.length})`}
            icon={PlayCircle}
            tone="emerald"
            reason={hold.runner.busy ? "Working" : hold.unholdReason}
            onClick={() => hold.ask({ hold: false, rows: picked })}
            testId="pcw-hold-bulk-unhold"
          />
        </BulkBar>
      )}

      {hold.dialog}
    </div>
  );
}
