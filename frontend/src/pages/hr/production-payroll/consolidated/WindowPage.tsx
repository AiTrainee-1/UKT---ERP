import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  AlertTriangle,
  ChevronDown,
  CircleDollarSign,
  FileSpreadsheet,
  FileText,
  ListChecks,
  PauseCircle,
  PlayCircle,
  SearchX,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ExportItem } from "@/components/payroll/kit/ExportMenu";
import { fileStem, inr, plural } from "@/components/payroll/kit/format";
import { EmptyNote, KpiTile } from "@/components/payroll/kit/parts";
import {
  BulkBar,
  BulkButton,
  DepartmentCell,
  FilterRow,
  FilterSelect,
  ListSkeleton,
  LoadError,
  PageCard,
  PageNote,
  PeopleList,
  PersonLink,
  ResultNote,
  departmentChoices,
  tableExports,
  usePaging,
  useSelection,
  type PeopleColumn,
} from "@/components/payroll/kit/people-kit";
import { departmentOptions, filterPeople, profilePath } from "@/components/payroll/kit/people-logic";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { formatCount } from "@/components/payroll/panels/records";
import { useToast } from "@/hooks/use-toast";
import {
  downloadConsolidatedStatement,
  usePayrollSettings,
  type ConsolidatedCycle,
  type CyclePeriod,
  type ProductionPaymentBatch,
  type WindowRows,
  type WindowStatus,
  type WindowWorker,
} from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { FROM, Pill, RowAction } from "@/pages/hr/settlement/table-kit";
import { BatchPanel } from "../this-period/BatchPanel";
import {
  WEEK_STATUS_TONE,
  WORKER_SHOWS,
  matchesShow,
  weekStatusShort,
  windowColumns,
  workerPayment,
  workerShowFromUrl,
  workerWeeksText,
  type WorkerShow,
} from "./logic";
import { WindowWeeks } from "./WindowBar";
import { useWindowHold } from "./WindowHold";
import { WindowWorkflow } from "./WindowWorkflow";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined);

/** One worker's weeks of the window (opened from their row): each week's figures, where it stands, its payroll. */
function WeekBreakdown({
  worker,
  onDetails,
  testId,
}: {
  worker: WindowWorker;
  onDetails: (payrollId: number) => void;
  testId: string;
}) {
  const t = worker.totals;
  return (
    <div className="min-w-0 space-y-2" data-testid={testId}>
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2 2xl:grid-cols-4">
        {worker.weeks.map((week) => {
          const figures = week.net !== undefined;
          return (
            <li
              key={`${week.periodStart}_${week.periodEnd}`}
              className="min-w-0 space-y-1.5 rounded-xl border border-slate-100 bg-white p-2.5"
              data-status={week.status}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <p className="text-xs font-semibold text-slate-800">{week.label}</p>
                <Pill tone={WEEK_STATUS_TONE[week.status]}>
                  {weekStatusShort(week.status, week.statusLabel, week.otherCategoryLabel)}
                </Pill>
              </div>
              {figures ? (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px]">
                  <dt className="text-muted-foreground">Shifts</dt>
                  <dd className="text-right tabular-nums">{formatCount(week.shifts)}</dd>
                  <dt className="text-muted-foreground">Gross</dt>
                  <dd className="text-right tabular-nums">{inr(week.gross)}</dd>
                  {(week.othersAmount ?? 0) !== 0 && (
                    <>
                      <dt className="pl-2 text-muted-foreground">
                        Per-Day Shift Salary
                        {week.shiftSalaryRate != null && <> × {inr(week.shiftSalaryRate)}</>}
                      </dt>
                      <dd className="text-right tabular-nums">{inr(week.shiftSalaryAmount)}</dd>
                      <dt className="pl-2 text-muted-foreground">
                        Others
                        {week.othersRate != null && <> × {inr(week.othersRate)}</>}
                      </dt>
                      <dd className="text-right tabular-nums">{inr(week.othersAmount)}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Deductions</dt>
                  <dd className="text-right tabular-nums text-red-600">{inr(week.deductions)}</dd>
                  <dt className="font-semibold text-slate-700">Net</dt>
                  <dd className="text-right font-semibold tabular-nums text-emerald-700">{inr(week.net)}</dd>
                </dl>
              ) : (
                <p className="text-[11px] text-muted-foreground">{week.statusLabel}</p>
              )}
              {week.partial && <p className="text-[11px] text-sky-800">Pays part of the week (or catch-up days)</p>}
              {week.payrollId !== undefined && (
                <button
                  type="button"
                  onClick={() => onDetails(week.payrollId!)}
                  className="text-[11px] font-semibold text-amber-800 underline-offset-2 hover:underline"
                >
                  Open this week&apos;s payroll details
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <p className="text-[11px] text-slate-600" data-testid={`${testId}-total`}>
        <span className="font-semibold text-slate-800">Window total</span> ({plural(t.weeks, "week")} in the payroll):{" "}
        {formatCount(t.days)} days · {formatCount(t.shifts)} shifts · gross {inr(t.gross)}
        {(t.othersAmount ?? 0) !== 0 && (
          <>
            {" "}
            (Per-Day Shift Salary {inr(t.shiftSalaryAmount)} + Others {inr(t.othersAmount)})
          </>
        )}{" "}
        · deductions {inr(t.deductions)} (PF {inr(t.pf)}, ESI {inr(t.esi)}, advance {inr(t.advance)}, other{" "}
        {inr(t.others)}) · net <span className="font-semibold text-emerald-700">{inr(t.net)}</span>
      </p>
    </div>
  );
}

/**
 * This Window of a BiWeekly / Monthly page (owner 2026-12-04; nothing is generated here): the window's weeks as the
 * Weekly page has them, the workflow (Finalize once every week is finalized, Unlock, Mark as Paid), the window by its
 * numbers, the payment batch once paid, and ONE row per worker with their weeks added up (opened, each week's figures),
 * Hold / Unhold, and the window's Salary Statement (PDF / Excel).
 */
export function WindowPage({
  cycle,
  window,
  label,
  status,
  statusQuery,
  rowsQuery,
  url,
  setUrl,
}: {
  cycle: ConsolidatedCycle;
  window: CyclePeriod;
  /** "BiWeekly 26 Nov - 9 Dec 2026" */
  label: string;
  status: WindowStatus | undefined;
  statusQuery: { isError: boolean; error: unknown; refetch: () => unknown; isFetching: boolean };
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
  const { toast } = useToast();
  const level = useLevel();
  const { data: settings } = usePayrollSettings();
  const key = `${cycle}|${window.periodStart}|${window.periodEnd}`;
  const selection = useSelection(key);
  const hold = useWindowHold({
    cycle,
    window,
    label,
    status,
    resetKey: key,
    onDone: (ids) => selection.setMany(ids, false),
  });
  const [openRows, setOpenRows] = useState<ReadonlySet<number>>(() => new Set());

  const q = url.cq ?? "";
  const dept = url.cdept || "all";
  const show: WorkerShow = workerShowFromUrl(url.cshow);
  const workers = useMemo(() => rowsQuery.data?.workers ?? [], [rowsQuery.data]);
  const shown = useMemo(
    () => filterPeople(workers, { q, dept }, (w) => matchesShow(w, show)),
    [workers, q, dept, show],
  );
  const depts = useMemo(() => departmentOptions(workers), [workers]);
  const paging = usePaging(shown, `${key}|${q}|${dept}|${show}`);
  const picked = shown.filter((w) => selection.picked.has(w.employeeId));
  const narrowed = q.trim() !== "" || dept !== "all" || show !== "all";
  const clear = () => setUrl({ cq: "", cdept: "", cshow: "" });

  const canExport = level("production_payroll.exports") !== "hidden" && !!status?.can.exports;
  const editable = hold.visible && hold.mayEdit && !status?.locked;
  const pickedToHold = picked.filter((w) => !w.held);
  const pickedToUnhold = picked.filter((w) => w.held);
  const toProfile = (w: WindowWorker) => navigate(profilePath(w.employeeId));
  const toDetails = (id: number) => openPayrollDetails(navigate, "production", id);
  const toggleOpen = (id: number) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const viewBatch = (batch: ProductionPaymentBatch) => {
    setUrl({ batch: String(batch.id) });
    requestAnimationFrame(() =>
      document.getElementById("pcp-batches")?.scrollIntoView?.({ behavior: "smooth", block: "start" }),
    );
  };

  const statementItem = (fmt: "pdf" | "xlsx"): ExportItem => ({
    key: `statement-${fmt}`,
    label: `Salary Statement (${fmt === "pdf" ? "PDF" : "Excel"})`,
    hint:
      fmt === "pdf"
        ? `The printed statement of ${label}: one line per worker with their weeks added up, department totals and a grand total`
        : "The same statement as an Excel workbook, with a Weekly details sheet (each worker's weeks)",
    icon: fmt === "pdf" ? FileText : FileSpreadsheet,
    disabled: !canExport || (status?.counts.inPayroll ?? 0) === 0,
    run: async () => {
      try {
        const name = await downloadConsolidatedStatement(
          cycle,
          window,
          fmt,
          `${fileStem("Production_Salary_Statement", label)}.${fmt}`,
        );
        toast({ title: "Salary Statement downloaded", description: name });
      } catch (err) {
        toast({ title: "Could not download the statement", description: errorText(err), variant: "destructive" });
      }
    },
  });
  const exportItems: ExportItem[] = [
    ...(canExport ? [statementItem("pdf"), statementItem("xlsx")] : []),
    ...tableExports({
      rows: shown,
      columns: windowColumns(),
      filename: fileStem("Production_Payroll", label),
      sheetName: "Window",
      title: `${label}: production payroll by worker`,
      subtitle: `${label} - ${plural(shown.length, "worker")}${shown.length < workers.length ? " (filtered)" : ""}`,
      company: settings?.companyName || "UKTextiles",
    }),
  ];

  const columns: PeopleColumn<WindowWorker>[] = [
    {
      key: "department",
      header: "Department",
      className: FROM["2xl"],
      card: "Department",
      cell: (w) => <DepartmentCell row={w} />,
    },
    {
      key: "weeks",
      header: "Weeks",
      card: "Weeks",
      cell: (w, { prefix }) => (
        <div className="min-w-0 space-y-0.5" data-testid={`${prefix}-weeks-${w.employeeId}`}>
          <p className="text-sm text-slate-700">{workerWeeksText(w)}</p>
          {w.missingWeeks.length > 0 && (
            <p className="text-[11px] font-semibold text-red-700">
              {plural(w.missingWeeks.length, "week")} not in the payroll yet
            </p>
          )}
          {w.statuses.includes("new_joiner") && (
            <p className="text-[11px] text-amber-800">Waiting in New Joiners (Weekly page)</p>
          )}
          {w.statuses.includes("other_category") && (
            <p className="text-[11px] text-muted-foreground">A week paid on another page</p>
          )}
        </div>
      ),
    },
    {
      key: "shifts",
      header: "Shifts",
      className: "text-right",
      card: "Shifts",
      cell: (w) => (
        <div className="tabular-nums">
          <p className="text-sm text-slate-800">{formatCount(w.totals.shifts)}</p>
          <p className="text-[11px] text-muted-foreground">{formatCount(w.totals.days)} days</p>
        </div>
      ),
    },
    {
      key: "gross",
      header: "Gross",
      className: cn(FROM["3xl"], "text-right"),
      card: "Gross",
      cell: (w) => (
        <div className="tabular-nums">
          <p className="text-sm text-slate-700">{inr(w.totals.gross)}</p>
          {(w.totals.othersAmount ?? 0) !== 0 && (
            <p className="text-[11px] text-muted-foreground" title="Per-Day Shift Salary + Others">
              {inr(w.totals.shiftSalaryAmount)} + {inr(w.totals.othersAmount)}
            </p>
          )}
        </div>
      ),
    },
    {
      key: "deductions",
      header: "Deductions",
      className: cn(FROM["2xl"], "text-right"),
      card: "Deductions",
      cell: (w) => (
        <span className={cn("text-sm tabular-nums", w.totals.deductions > 0 ? "text-red-600" : "text-slate-500")}>
          {inr(w.totals.deductions)}
        </span>
      ),
    },
    {
      key: "net",
      header: "Net",
      className: "text-right",
      card: "Net",
      cell: (w, { prefix }) => (
        <div className="tabular-nums" data-testid={`${prefix}-net-${w.employeeId}`}>
          <p className="text-sm font-bold text-emerald-700">{inr(w.totals.net)}</p>
          {w.heldNet > 0 && <p className="text-[11px] text-amber-700">{inr(w.heldNet)} held</p>}
        </div>
      ),
    },
    {
      key: "payment",
      header: "Payment",
      card: "Payment",
      cell: (w, { prefix }) => {
        const pay = workerPayment(w);
        return (
          <div className="min-w-0 space-y-0.5">
            <Pill tone={pay.tone} testId={`${prefix}-payment-${w.employeeId}`}>
              {pay.label}
            </Pill>
            {w.payableNet > 0 && w.paymentStatus !== "paid" && !w.held && (
              <p className="text-[11px] tabular-nums text-muted-foreground">To pay {inr(w.payableNet)}</p>
            )}
            {w.bankIssue && <p className="text-[11px] text-amber-700">{w.bankIssue}</p>}
          </div>
        );
      },
    },
  ];

  const rowActions = (w: WindowWorker, prefix: string) => {
    const open = openRows.has(w.employeeId);
    return (
      <>
        <RowAction
          label={open ? "Hide the weeks" : "Show the weeks"}
          icon={<ChevronDown size={15} className={cn("transition-transform", open && "rotate-180")} />}
          color="blue"
          pressed={open}
          onClick={() => toggleOpen(w.employeeId)}
          aria={`${open ? "Hide" : "Show"} ${w.name}'s weeks`}
          testId={`${prefix}-expand-${w.employeeId}`}
        />
        {hold.visible &&
          hold.mayEdit &&
          (w.held ? (
            <RowAction
              label={hold.unholdReason ?? "Unhold: pay them with the window"}
              icon={<PlayCircle size={15} />}
              color="emerald"
              onClick={() => hold.ask({ hold: false, rows: [w] })}
              disabled={!!hold.unholdReason || hold.runner.busy}
              aria={`Unhold ${w.name}'s salary`}
              testId={`${prefix}-unhold-${w.employeeId}`}
            />
          ) : (
            <RowAction
              label={hold.holdReason ?? "Hold salary until Unhold"}
              icon={<PauseCircle size={15} />}
              color="amber"
              onClick={() => hold.ask({ hold: true, rows: [w] })}
              disabled={!!hold.holdReason || hold.runner.busy || w.paymentStatus === "paid"}
              aria={`Hold ${w.name}'s salary`}
              testId={`${prefix}-hold-${w.employeeId}`}
            />
          ))}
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
  };

  const c = status?.counts;
  const tiles: {
    show: WorkerShow;
    label: string;
    value: number | undefined;
    sub: string;
    icon: typeof Users;
    tone: string;
  }[] = [
    {
      show: "all",
      label: "Workers",
      value: c?.workers,
      sub: status ? `Net ${inr(status.totals.net)}` : "",
      icon: Users,
      tone: "bg-amber-50 text-amber-900",
    },
    {
      show: "to_pay",
      label: "To be paid",
      value: c?.notPaid,
      sub: status ? inr(status.totals.payableNet) : "",
      icon: Wallet,
      tone: "bg-sky-50 text-sky-900",
    },
    {
      show: "paid",
      label: "Paid",
      value: c?.paid,
      sub: status ? inr(status.totals.paidNet) : "",
      icon: CircleDollarSign,
      tone: "bg-emerald-50 text-emerald-900",
    },
    {
      show: "held",
      label: "On hold",
      value: c?.held,
      sub: status ? `${inr(status.totals.heldNet)} not paid by the window` : "",
      icon: PauseCircle,
      tone: "bg-orange-50 text-orange-900",
    },
    {
      show: "missing",
      label: "With a week missing",
      value: c?.withMissingWeeks,
      sub: "Not generated or left out of a week",
      icon: AlertTriangle,
      tone: (c?.withMissingWeeks ?? 0) > 0 ? "bg-red-50 text-red-900" : "bg-slate-50 text-slate-700",
    },
  ];

  return (
    <div className="min-w-0 space-y-4" data-testid="pcw-window-page">
      <WindowWeeks weeks={status?.weeks} loading={!status} />

      {statusQuery.isError && !status ? (
        <LoadError
          what="where the window stands"
          error={statusQuery.error}
          onRetry={() => void statusQuery.refetch()}
          retrying={statusQuery.isFetching}
          testId="pcw-status-error"
        />
      ) : (
        <WindowWorkflow cycle={cycle} window={window} label={label} status={status} onViewBatch={viewBatch} />
      )}

      <section
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
        aria-label="The window by its numbers"
        data-testid="pcw-kpis"
      >
        {tiles.map((t) => (
          <KpiTile
            key={t.show}
            label={t.label}
            value={t.value ?? 0}
            sub={t.sub}
            icon={t.icon}
            tone={t.tone}
            loading={!status}
            active={show === t.show && t.show !== "all"}
            onClick={() => setUrl({ cshow: show === t.show || t.show === "all" ? "" : t.show })}
            testId={`pcw-kpi-${t.show}`}
          />
        ))}
      </section>

      {status && (
        <BatchPanel
          batches={status.batches}
          allowed={status.can.batches}
          paid={status.state === "paid"}
          label={label}
          explanation="The window's Mark as Paid makes one numbered batch of everyone it paid. Its bank file pays each worker ONE line: the sum of their weekly nets. Every download is logged."
          url={url}
          setUrl={setUrl}
        />
      )}

      <PageCard
        icon={ListChecks}
        title={`Workers of ${label}`}
        count={rowsQuery.data ? workers.length : null}
        aside={
          rowsQuery.data ? (
            <span className="text-xs font-semibold text-slate-500" data-testid="pcw-list-net">
              Net {inr(rowsQuery.data.totals.net)}
            </span>
          ) : null
        }
        explanation="One line per worker: their weeks of the window added up. Show the weeks of a worker to see each week's figures and open its payroll."
        exportItems={exportItems}
        exportHeading="The window's files"
        exportDisabled={rowsQuery.isLoading}
        testId="pcw-list"
      >
        {status?.locked && (
          <PageNote testId="pcw-locked-note">
            {status.state === "paid"
              ? "The window is paid: nothing in it can change."
              : "The window is finalized: Hold and Unhold are closed until it is unlocked."}
          </PageNote>
        )}
        {hold.runner.result && (
          <ResultNote result={hold.runner.result} onClose={hold.runner.clearResult} testId="pcw-hold-result" />
        )}
        <FilterRow
          query={q}
          onQuery={(v) => setUrl({ cq: v })}
          shown={shown.length}
          total={workers.length}
          narrowed={narrowed}
          onClear={clear}
          testId="pcw-filter"
        >
          <FilterSelect
            value={dept}
            onChange={(v) => setUrl({ cdept: v === "all" ? "" : v })}
            label="Department"
            options={departmentChoices(depts)}
            testId="pcw-dept"
            disabled={rowsQuery.isLoading}
          />
          <FilterSelect
            value={show}
            onChange={(v) => setUrl({ cshow: v === "all" ? "" : v })}
            label="Which workers"
            options={WORKER_SHOWS}
            testId="pcw-show"
            disabled={rowsQuery.isLoading}
          />
        </FilterRow>

        {rowsQuery.isLoading ? (
          <ListSkeleton />
        ) : rowsQuery.isError && !rowsQuery.data ? (
          <LoadError
            what="the window's workers"
            error={rowsQuery.error}
            onRetry={() => void rowsQuery.refetch()}
            retrying={rowsQuery.isFetching}
            testId="pcw-list-error"
          />
        ) : workers.length === 0 ? (
          <EmptyNote
            icon={Users}
            title="Nobody is in this window yet"
            hint="Its workers appear here once their weeks are generated on the Weekly page."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcw-list-empty"
          />
        ) : shown.length === 0 ? (
          <EmptyNote
            icon={SearchX}
            title="Nobody matches these filters"
            hint="Change or clear the filters to see every worker of the window."
            className="mx-4 mb-4 mt-3 sm:mx-5"
            testId="pcw-list-no-match"
            action={
              <Button variant="outline" size="sm" className="mt-1" onClick={clear}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <div className={rowsQuery.isFetching ? "opacity-70 transition-opacity" : "transition-opacity"}>
            <PeopleList
              rows={paging.items}
              shown={shown}
              columns={columns}
              person={(w, { prefix, size }) => (
                <PersonLink
                  row={w}
                  size={size}
                  onOpen={() => toProfile(w)}
                  badge={w.held ? <Pill tone="warning">Held</Pill> : undefined}
                  testId={`${prefix}-name-${w.employeeId}`}
                />
              )}
              selectable={editable}
              picked={selection.picked}
              onToggle={selection.toggle}
              onToggleAll={(on) =>
                selection.setMany(
                  shown.map((w) => w.employeeId),
                  on,
                )
              }
              actions={rowActions}
              expanded={(w) =>
                openRows.has(w.employeeId) ? (
                  <WeekBreakdown worker={w} onDetails={toDetails} testId={`pcw-weeks-of-${w.employeeId}`} />
                ) : null
              }
              prefix="pcw"
              label={`Workers of ${label}`}
              page={paging.page}
              totalPages={paging.totalPages}
              onPage={paging.setPage}
            />
          </div>
        )}
      </PageCard>

      {editable && (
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
          note={[hold.holdReason, hold.unholdReason]}
          testId="pcw-bulk"
        >
          <BulkButton
            label={`Hold (${pickedToHold.length})`}
            icon={PauseCircle}
            reason={
              hold.runner.busy
                ? "Working"
                : (hold.holdReason ?? (pickedToHold.length === 0 ? "Everyone ticked is held already" : null))
            }
            onClick={() => hold.ask({ hold: true, rows: pickedToHold })}
            testId="pcw-bulk-hold"
          />
          <BulkButton
            label={`Unhold (${pickedToUnhold.length})`}
            icon={PlayCircle}
            tone="emerald"
            reason={
              hold.runner.busy
                ? "Working"
                : (hold.unholdReason ?? (pickedToUnhold.length === 0 ? "Nobody ticked is held" : null))
            }
            onClick={() => hold.ask({ hold: false, rows: pickedToUnhold })}
            testId="pcw-bulk-unhold"
          />
        </BulkBar>
      )}

      {hold.dialog}
    </div>
  );
}
