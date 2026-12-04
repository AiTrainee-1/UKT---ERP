import { useState } from "react";
import { ChevronDown, History, Landmark, Layers } from "lucide-react";
import { dateShort, dateTime, inr } from "@/components/payroll/kit/format";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useMissedPayrollBatch,
  type MissedBatch,
  type MissedBatchDetail,
  type MissedRow,
} from "@/lib/api-client/custom-hooks/missed-payroll";
import { cn } from "@/lib/utils";
import { CardField } from "../settlement/table-kit";
import { ExportMenu } from "./BulkBar";
import { ALL, batchLabel, employeeCount, errorText, netOf, withFigures } from "./logic";
import { FilterSelect } from "./Toolbar";
import type { MissedJobs } from "./useMissedJobs";

const BANK_HINT = "The bank file is made per payment batch: pick a batch above.";

/** The bank file's download history of a batch (newest first), folded away until opened. */
function History_({ detail }: { detail: MissedBatchDetail }) {
  const [open, setOpen] = useState(false);
  const n = detail.exports.length;
  return (
    <div className="rounded-xl border border-slate-100 bg-white/60">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        disabled={n === 0}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:text-muted-foreground"
        data-testid="mp-batch-history-toggle"
      >
        <span className="inline-flex items-center gap-1.5">
          <History size={13} aria-hidden />
          {n === 0 ? "Bank file not downloaded yet" : `Bank-file history (${n})`}
        </span>
        {n > 0 && <ChevronDown size={14} className={cn("transition-transform", open && "rotate-180")} />}
      </button>
      {open && n > 0 && (
        <ul className="max-h-48 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100 text-xs">
          {detail.exports.map((x) => (
            <li
              key={x.id}
              className="flex flex-wrap gap-x-2 px-3 py-1.5 text-slate-700"
              data-testid="mp-batch-history-row"
            >
              <span className="tabular-nums">{dateTime(x.exportedAt)}</span>
              {x.exportedBy && <span className="text-muted-foreground">by {x.exportedBy}</span>}
              <span className="min-w-0 truncate font-mono text-[11px] text-slate-500" title={x.fileName}>
                {x.fileName}
              </span>
              <span className="tabular-nums">
                {employeeCount(x.rows)} · {inr(x.total, 2)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One payment batch: its code, when and by whom, the day paid, how many and the total, its exports and history. */
function BatchCard({ batchId, jobs }: { batchId: number; jobs: MissedJobs }) {
  const query = useMissedPayrollBatch(batchId);
  const detail = query.data;
  if (query.isLoading) return <Skeleton className="h-28 w-full rounded-2xl" data-testid="mp-batch-loading" />;
  if (query.isError || !detail) {
    return (
      <p className="rounded-2xl bg-red-50 px-3.5 py-2.5 text-sm text-red-800" data-testid="mp-batch-error">
        This payment batch could not be loaded. {query.isError ? errorText(query.error) : ""}
      </p>
    );
  }
  const batch: MissedBatch = detail;
  return (
    <div className="clay-card space-y-3 rounded-2xl bg-card p-3.5" data-testid="mp-batch-card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Layers size={15} className="text-indigo-600" aria-hidden />
            <span className="font-mono" data-testid="mp-batch-code">
              {detail.code}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            Paid together in one Mark as paid. Nobody in it is ever in another batch or bank file.
          </p>
        </div>
        <ExportMenu
          count={detail.employeeCount}
          busy={jobs.busy}
          label="Export this batch"
          scope="in this batch"
          onDownload={(request) => void jobs.downloadBatch(batch, request)}
          onBankFile={() => void jobs.startBankFile(batch)}
          testId="mp-batch-export"
          tall
        />
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-slate-100 bg-slate-50/60 p-3 sm:grid-cols-3 xl:grid-cols-5">
        <CardField label="Created">
          <span data-testid="mp-batch-created">
            {dateTime(detail.createdAt)}
            {detail.createdBy && <span className="text-muted-foreground"> by {detail.createdBy}</span>}
          </span>
        </CardField>
        <CardField label="Paid on">{dateShort(detail.paidOn)}</CardField>
        <CardField label="People">
          <span className="tabular-nums" data-testid="mp-batch-count">
            {detail.employeeCount}
          </span>
        </CardField>
        <CardField label="Total net">
          <span className="font-semibold tabular-nums" data-testid="mp-batch-total">
            {inr(detail.totalNet, 2)}
          </span>
        </CardField>
        <CardField label="Bank file">
          <span className="inline-flex items-center gap-1 tabular-nums" data-testid="mp-batch-downloads">
            <Landmark size={12} aria-hidden /> downloaded {detail.exports.length}{" "}
            {detail.exports.length === 1 ? "time" : "times"}
          </span>
        </CardField>
      </dl>
      <History_ detail={detail} />
    </div>
  );
}

/**
 * The Paid tab's payment batches (owner 2026-12-03), under the batch picker: a picked batch's summary, its exports
 * (salary statement, Missed Payroll statement, bank file) and its bank-file history; "All paid" has the statements of
 * every paid one listed, never a bank file (that is per batch).
 */
export function BatchPanel({
  batchId,
  paidRows,
  batchCount,
  period,
  jobs,
}: {
  /** The picked batch, or null for every paid one. */
  batchId: number | null;
  /** "All paid": the paid rows listed (under the filters). */
  paidRows: MissedRow[];
  batchCount: number;
  /** "November 2026". */
  period: string;
  jobs: MissedJobs;
}) {
  if (batchId !== null) return <BatchCard key={batchId} batchId={batchId} jobs={jobs} />;
  const ready = withFigures(paidRows);
  return (
    <div
      className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-card p-3.5"
      data-testid="mp-batch-all"
    >
      <div className="min-w-0">
        <p className="text-sm font-semibold text-slate-900">
          All paid in {period}: {employeeCount(paidRows.length)} · net {inr(netOf(paidRows))}
        </p>
        <p className="text-xs text-muted-foreground">
          {batchCount} payment {batchCount === 1 ? "batch" : "batches"}. {BANK_HINT}
        </p>
      </div>
      <ExportMenu
        count={ready.length}
        busy={jobs.busy}
        label="Export all paid"
        scope="listed"
        onDownload={(request) => void jobs.download(ready, request, "paid")}
        bankHint={BANK_HINT}
        testId="mp-batch-export"
        tall
      />
    </div>
  );
}

/** The Paid tab's batch picker (a select, not another row of tabs): every paid one, or one payment batch. */
export function BatchSelect({
  value,
  batches,
  paidCount,
  onChange,
}: {
  /** The batch id in the address, or "all". */
  value: string;
  /** The month's batches, newest first (undefined while they load). */
  batches: MissedBatch[] | undefined;
  /** How many are paid in all (under the filters). */
  paidCount: number | null;
  onChange: (value: string) => void;
}) {
  return (
    <FilterSelect
      value={value}
      onChange={onChange}
      label="Payment batch"
      options={[
        { value: ALL, label: "All paid", count: paidCount },
        ...(batches ?? []).map((b) => ({ value: String(b.id), label: batchLabel(b) })),
      ]}
      testId="mp-batch"
      className="h-10 min-w-0 xl:w-[27rem]"
    />
  );
}
