import { Fragment, useState } from "react";
import { AlertTriangle, ChevronRight, History } from "lucide-react";
import { plural } from "@/components/payroll/kit/format";
import { EmptyNote, SkeletonRows } from "@/components/payroll/kit/parts";
import { DataPagination } from "@/components/ui/DataPagination";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAutoGenerationRuns, type AutoGenerationRun } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { durationText, istDateTime, runByText, runMonthText, runStatusMeta, serverMessage, shortMonth } from "./logic";

export const RUNS_PAGE_SIZE = 10;

/** What one run did, month by month, with the employees it skipped and why. */
function RunDetail({ run }: { run: AutoGenerationRun }) {
  return (
    <div className="space-y-3 py-1" data-testid={`autogen-run-detail-${run.id}`}>
      {run.error && (
        <p className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{run.error}</span>
        </p>
      )}
      {run.message && <p className="text-xs text-slate-600">{run.message}</p>}
      {run.months.map((m) => (
        <div key={`${m.year}-${m.month}`} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-slate-900">
            {m.label}
            <span className="text-xs font-medium text-muted-foreground">{runMonthText(m)}</span>
          </p>
          {m.reason && <p className="mt-0.5 text-xs text-muted-foreground">{m.reason}</p>}
          {m.skippedDetails.length > 0 && (
            <div className="mt-2">
              <p className="text-xs font-semibold text-slate-700">
                Skipped
                {m.skipped > m.skippedDetails.length ? ` (first ${m.skippedDetails.length} of ${m.skipped})` : ""}
              </p>
              <ul className="mt-1 space-y-1">
                {m.skippedDetails.map((s, i) => (
                  <li key={`${s.employeeId ?? s.name}-${i}`} className="text-xs text-slate-600">
                    <span className="font-semibold text-slate-800">{s.name || "Employee"}</span>
                    {s.employeeCode && <span className="font-mono text-muted-foreground"> · {s.employeeCode}</span>}
                    <span className="text-muted-foreground"> · {s.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * The automatic generation's history, newest first: when each run started, scheduled or Run now (and by whom), what it
 * did per month, and how it ended. A row opens to the months' details and the employees skipped.
 */
export function RunHistory({ poll }: { poll: boolean }) {
  const [page, setPage] = useState(1);
  const runs = useAutoGenerationRuns(page, RUNS_PAGE_SIZE, { poll });
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const data = runs.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <section className="min-w-0" data-testid="autogen-history">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="flex items-center gap-2 text-[13px] font-semibold text-slate-700">
          <History size={14} className="text-slate-400" aria-hidden /> History
        </h4>
        {data && data.total > 0 && (
          <p className="text-xs text-muted-foreground" data-testid="autogen-history-count">
            {plural(data.total, "run")}
          </p>
        )}
      </div>

      {runs.isLoading ? (
        <SkeletonRows rows={3} className="mt-2" />
      ) : runs.isError && !data ? (
        <p className="mt-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">
          Could not load the history. {serverMessage(runs.error)}
        </p>
      ) : !data || data.items.length === 0 ? (
        <EmptyNote
          icon={History}
          title="No runs yet"
          hint="Each scheduled run and each Run now is listed here, with what it did."
          testId="autogen-history-empty"
          className="mt-2"
        />
      ) : (
        <div className="mt-2 overflow-hidden rounded-xl border border-slate-100">
          <Table data-testid="autogen-history-table">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Started</TableHead>
                <TableHead className="hidden md:table-cell">How</TableHead>
                <TableHead>Months</TableHead>
                <TableHead className="pr-4 text-right">Result</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((run) => {
                const opened = open.has(run.id);
                const status = runStatusMeta(run.status);
                const when = istDateTime(run.startedAt);
                const took = durationText(run.durationSeconds);
                return (
                  <Fragment key={run.id}>
                    <TableRow
                      className={cn("align-top", opened && "bg-slate-50/70")}
                      data-testid={`autogen-run-${run.id}`}
                    >
                      <TableCell className="pl-4">
                        <button
                          type="button"
                          onClick={() => toggle(run.id)}
                          aria-expanded={opened}
                          aria-label={`${opened ? "Hide" : "Show"} the details of ${when}`}
                          className="flex items-start gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                          data-testid={`autogen-run-toggle-${run.id}`}
                        >
                          <ChevronRight
                            size={15}
                            aria-hidden
                            className={cn("mt-0.5 shrink-0 text-slate-400 transition-transform", opened && "rotate-90")}
                          />
                          <span className="min-w-0">
                            <span className="block whitespace-nowrap text-sm font-semibold text-slate-900">{when}</span>
                            <span className="block text-xs text-muted-foreground md:hidden">{runByText(run)}</span>
                            {took && <span className="block text-xs text-muted-foreground">Took {took}</span>}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell className="hidden text-sm text-slate-700 md:table-cell">{runByText(run)}</TableCell>
                      <TableCell>
                        {run.months.length === 0 ? (
                          <span className="text-xs text-muted-foreground">{run.message || "—"}</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {run.months.map((m) => (
                              <li key={`${m.year}-${m.month}`} className="text-xs text-slate-700">
                                <span className="font-semibold text-slate-900">{shortMonth(m)}</span>{" "}
                                <span className="text-muted-foreground">{runMonthText(m)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <span title={status.hint}>
                          <Pill tone={status.tone} testId={`autogen-run-status-${run.id}`}>
                            {status.label}
                          </Pill>
                        </span>
                      </TableCell>
                    </TableRow>
                    {opened && (
                      <TableRow className="bg-slate-50/40 hover:bg-slate-50/40">
                        <TableCell colSpan={4} className="px-4">
                          <RunDetail run={run} />
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {data && (
        <DataPagination
          page={data.page}
          totalPages={totalPages}
          totalItems={data.total}
          pageSize={data.pageSize}
          onPageChange={setPage}
          className="mt-3"
        />
      )}
    </section>
  );
}
