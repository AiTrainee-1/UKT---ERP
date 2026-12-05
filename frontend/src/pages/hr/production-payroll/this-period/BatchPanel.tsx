import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  History,
  Landmark,
  Layers,
  Loader2,
  Sheet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import { dateShort, dateTime, inr, plural } from "@/components/payroll/kit/format";
import { useToast } from "@/hooks/use-toast";
import {
  downloadProductionBatchFile,
  getProductionBankCheckQueryKey,
  useProductionBankCheck,
  useProductionBatch,
  type ProductionBatchDetail,
  type ProductionPaymentBatch,
} from "@/lib/api-client/custom-hooks";
import { Gate, useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { CardField } from "@/pages/hr/settlement/table-kit";
import { batchLabel, leftOutByReason, pickBatch } from "./logic";

const errorText = (err: unknown) => (err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined);

/** Every query a bank-file download changes: the batch (its history), the batch lists and the period's / window's status. */
const refreshesAfterDownload = (key: readonly unknown[]): boolean =>
  typeof key[0] === "string" &&
  (key[0].startsWith("/api/payroll/production/batch") ||
    key[0] === "/api/payroll/production/period-workflow" ||
    key[0] === "/api/payroll/production/consolidated/window");

/** The bank file's download history of a batch (newest first), folded away until opened. */
function DownloadHistory({ detail }: { detail: ProductionBatchDetail }) {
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
        data-testid="pcp-batch-history-toggle"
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
              data-testid="pcp-batch-history-row"
            >
              <span className="tabular-nums">{dateTime(x.exportedAt)}</span>
              {x.exportedBy && <span className="text-muted-foreground">by {x.exportedBy}</span>}
              <span className="min-w-0 truncate font-mono text-[11px] text-slate-500" title={x.fileName}>
                {x.fileName}
              </span>
              <span className="tabular-nums">
                {plural(x.rows, "worker")} · {inr(x.total, 2)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The bank check of a batch, in the page: who its bank file pays (with bank details) and the total, and who it leaves out
 * and why. Nothing is downloaded until "Download bank file" is pressed; downloading again only adds to the history.
 */
function BankReview({
  batch,
  downloads,
  onDone,
}: {
  batch: ProductionPaymentBatch;
  /** How often its bank file was downloaded already. */
  downloads: number;
  onDone: () => void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const check = useProductionBankCheck(batch.id);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, []);

  const download = async () => {
    setBusy(true);
    try {
      const name = await downloadProductionBatchFile(batch.id, { kind: "bank-file" }, `${batch.code}-Bank-File.xlsx`);
      toast({ title: "Bank file downloaded", description: `${name}: written to the batch's bank-file history.` });
      await queryClient.invalidateQueries({ predicate: (q) => refreshesAfterDownload(q.queryKey) });
      onDone();
    } catch (err) {
      toast({ title: "Could not download the bank file", description: errorText(err), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (check.isLoading) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="pcp-bank-checking">
        <Loader2 size={13} className="animate-spin" /> Checking who the bank file of {batch.code} pays
      </p>
    );
  }
  if (check.isError || !check.data) {
    return (
      <div
        className="flex flex-wrap items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800"
        data-testid="pcp-bank-check-error"
      >
        <span>Could not check the bank file. {errorText(check.error)}</span>
        <Button size="sm" variant="outline" className="h-7 bg-white" onClick={onDone}>
          Close
        </Button>
      </div>
    );
  }
  const data = check.data;
  const included = data.included.length;
  const reasons = leftOutByReason(data);
  return (
    <div
      ref={ref}
      className={cn(
        "space-y-2 rounded-xl border p-3",
        included > 0 ? "border-emerald-200 bg-emerald-50/70" : "border-red-200 bg-red-50/70",
      )}
      data-testid="pcp-bank-review"
    >
      {included > 0 ? (
        <p className="text-sm text-gray-800" data-testid="pcp-bank-included">
          <CheckCircle2 size={13} className="mr-1 inline text-emerald-600" />
          {plural(included, "worker")} will be paid by bank transfer, total{" "}
          <span className="font-bold tabular-nums text-gray-900">{inr(data.total, 2)}</span>.
          {downloads > 0 ? " Downloaded before: downloading again only adds a line to its history." : ""}
        </p>
      ) : (
        <p className="text-sm font-semibold text-red-800" data-testid="pcp-bank-none">
          Nobody in this batch can be paid by bank transfer: nobody of it has bank details.
        </p>
      )}
      {data.leftOut.length > 0 && (
        <div className="space-y-1 rounded-lg bg-white/70 p-2" data-testid="pcp-bank-left-out">
          <p className="text-xs font-semibold text-gray-800">
            {plural(data.leftOut.length, "worker")} left out:{" "}
            <span className="font-normal text-gray-600">
              {reasons.map((r) => `${r.reason} (${r.count})`).join(" · ")}
            </span>
          </p>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto pr-1 text-xs text-gray-700">
            {data.leftOut.map((row) => (
              <li key={row.payrollId} className="flex flex-wrap gap-x-2">
                <span className="font-mono text-gray-500">{row.code}</span>
                <span className="font-medium">{row.name}</span>
                <span className="text-gray-500">— {row.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
          disabled={busy || included === 0}
          onClick={() => void download()}
          data-testid="pcp-bank-confirm"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Landmark size={14} />}
          Download bank file ({plural(included, "worker")})
        </Button>
        <Button size="sm" variant="outline" className="bg-white" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** One payment batch: its code, when and by whom, the day paid, how many and the total, its exports and history. */
function BatchCard({ batch, label }: { batch: ProductionPaymentBatch; label: string }) {
  const queryClient = useQueryClient();
  const query = useProductionBatch(batch.id);
  const [checking, setChecking] = useState(false);
  const detail = query.data;
  const downloads = detail?.exports.length ?? batch.bankExports ?? 0;

  // the bank file always runs a fresh check first (who has bank details now)
  const startBankFile = () => {
    queryClient.removeQueries({ queryKey: getProductionBankCheckQueryKey(batch.id) });
    setChecking(true);
  };

  const file = (key: string, what: string, hint: string, icon: ExportItem["icon"], run: () => Promise<string>) => ({
    key,
    label: what,
    hint,
    icon,
    run: async () => {
      await run();
    },
  });
  const exportItems: ExportItem[] = [
    file(
      "statement-pdf",
      "Salary statement (PDF)",
      batch.cycle === "weekly"
        ? `The printed Production Salary Statement of the ${plural(batch.employeeCount, "worker")} this batch paid`
        : "The printed Production Salary Statement of this batch: one line per worker with their weeks added up",
      FileText,
      () =>
        downloadProductionBatchFile(batch.id, { kind: "statement", fmt: "pdf" }, `${batch.code}-Salary-Statement.pdf`),
    ),
    file("statement-xlsx", "Salary statement (Excel)", "The same statement as an Excel workbook", FileSpreadsheet, () =>
      downloadProductionBatchFile(batch.id, { kind: "statement", fmt: "xlsx" }, `${batch.code}-Salary-Statement.xlsx`),
    ),
    file(
      "report-xlsx",
      "Payroll statement (Excel)",
      "One row per worker: shifts, gross, excess, deductions, net and the bank details",
      Sheet,
      () => downloadProductionBatchFile(batch.id, { kind: "report" }, `${batch.code}-Payroll-Statement.xlsx`),
    ),
  ];

  return (
    <div className="clay-card space-y-3 rounded-2xl bg-card p-3.5" data-testid="pcp-batch-card" data-batch={batch.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
            <Layers size={15} className="text-amber-600" aria-hidden />
            <span className="font-mono" data-testid="pcp-batch-code">
              {batch.code}
            </span>
          </p>
          <p className="text-xs text-muted-foreground">
            Paid together in one Mark as Paid of {label}. Nobody in it is ever in another batch or bank file.
          </p>
        </div>
        <Gate k="production_payroll.exports">
          <div className="flex flex-wrap items-center gap-2">
            <ExportMenu
              items={exportItems}
              label="Export this batch"
              heading={`Payment batch ${batch.code}`}
              testId="pcp-batch-export"
            />
            <Button
              variant="outline"
              className="h-9 gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
              onClick={startBankFile}
              disabled={checking}
              title="Checks who the bank file pays first; every download is written to the batch's history"
              data-testid="pcp-batch-bank"
            >
              <Landmark size={14} /> Bank file
            </Button>
          </div>
        </Gate>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-slate-100 bg-slate-50/60 p-3 sm:grid-cols-3 xl:grid-cols-5">
        <CardField label="Created">
          <span data-testid="pcp-batch-created">
            {dateTime(batch.createdAt)}
            {batch.createdBy && <span className="text-muted-foreground"> by {batch.createdBy}</span>}
          </span>
        </CardField>
        <CardField label="Paid on">
          <span data-testid="pcp-batch-paid-on">{dateShort(batch.paidOn)}</span>
        </CardField>
        <CardField label="Workers">
          <span className="tabular-nums" data-testid="pcp-batch-count">
            {detail?.workers ? detail.workers.length : batch.cycle === "weekly" ? batch.employeeCount : "…"}
            {batch.cycle !== "weekly" && (
              <span className="block text-[11px] font-normal text-muted-foreground">
                {plural(batch.employeeCount, "weekly row")}
              </span>
            )}
          </span>
        </CardField>
        <CardField label="Total net">
          <span className="font-semibold tabular-nums" data-testid="pcp-batch-total">
            {inr(batch.totalNet, 2)}
          </span>
        </CardField>
        <CardField label="Bank file">
          <span className="inline-flex items-center gap-1 tabular-nums" data-testid="pcp-batch-downloads">
            <Landmark size={12} aria-hidden /> downloaded {downloads} {downloads === 1 ? "time" : "times"}
          </span>
        </CardField>
      </dl>
      {checking && <BankReview batch={batch} downloads={downloads} onDone={() => setChecking(false)} />}
      {query.isLoading ? (
        <Skeleton className="h-9 w-full rounded-xl" data-testid="pcp-batch-loading" />
      ) : detail ? (
        <DownloadHistory detail={detail} />
      ) : (
        <p className="text-xs text-red-700" data-testid="pcp-batch-error">
          The bank-file history could not be loaded. {errorText(query.error)}
        </p>
      )}
    </div>
  );
}

/**
 * The payment batches of a week (This Period) or of a BiWeekly / Monthly window once it is paid (owner 2026-12-03): every
 * Mark as Paid made one numbered batch ("PPB-W-2026-11-001", "PPB-B-2026-12-001"). A select picks the batch (never another
 * row of tabs); its card has its code, when and by whom it was made, the paid day, how many and the total, its exports
 * (Salary statement PDF / Excel, payroll statement, bank file after a check) and the bank file's download history. The
 * batch is in the address (?batch=). A window's bank file pays each worker ONE line: the sum of their weekly nets.
 */
export function BatchPanel({
  batches: given,
  allowed,
  paid,
  label,
  explanation = "Each Mark as Paid is one numbered batch. The bank file is made per batch, and every download is logged.",
  url,
  setUrl,
}: {
  /** The period's / window's batches, newest first. */
  batches: readonly ProductionPaymentBatch[] | undefined;
  /** The server lets this login see the batches (status.can.batches). */
  allowed: boolean;
  /** The period / window is marked paid. */
  paid: boolean;
  /** "Weekly 2 Feb - 8 Feb 2026" */
  label: string;
  explanation?: string;
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
}) {
  const level = useLevel();
  const batches = given ?? [];
  if (!allowed || level("production_payroll.batches") === "hidden") return null;
  if (!paid && batches.length === 0) return null;
  const picked = pickBatch(batches, url.batch);

  return (
    <section id="pcp-batches" className="min-w-0 space-y-3" aria-label="Payment batches" data-testid="pcp-batches">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">Payment batches</p>
          <p className="text-xs text-muted-foreground">{explanation}</p>
        </div>
        {batches.length > 0 && (
          <select
            value={picked ? String(picked.id) : ""}
            onChange={(e) => setUrl({ batch: e.target.value })}
            aria-label="Payment batch"
            className="h-10 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 sm:w-auto sm:max-w-[30rem]"
            data-testid="pcp-batch-select"
          >
            {batches.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {batchLabel(b)}
              </option>
            ))}
          </select>
        )}
      </div>
      {picked ? (
        <BatchCard key={picked.id} batch={picked} label={label} />
      ) : (
        <p
          className="rounded-2xl bg-slate-50 px-3.5 py-2.5 text-sm text-slate-600 ring-1 ring-slate-100"
          data-testid="pcp-batches-none"
        >
          {label} was paid before payment batches existed: it has no batch, so no bank file is made here.
        </p>
      )}
    </section>
  );
}
