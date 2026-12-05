import { useLocation } from "wouter";
import { History, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyNote, PayrollLoader } from "@/components/payroll/kit/parts";
import { openPayrollDetails } from "@/components/payroll/kit/url-state";
import { PayrollRecordList, type RecordLayout } from "@/components/payroll/panels/records";
import {
  useConsolidatedHistory,
  useListProductionPayroll,
  useProductionHistoryStatus,
  type ConsolidatedCycle,
  type ProductionPaymentBatch,
} from "@/lib/api-client/custom-hooks";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { BatchPanel } from "../this-period/BatchPanel";
import { WorkflowCard } from "../this-period/WorkflowCard";
import { historyOptionLabel, pickHistory, windowParam } from "./logic";

/**
 * History of a BiWeekly / Monthly page (owner 2026-12-04): the category's OLD per-cycle pay periods, from before Weekly
 * payroll became the single source of truth. Read only: where each stood (Generated / Payroll Done / Paid), its payment
 * batches with their bank files, and its payroll rows. An old finalized period that is not paid yet can still be marked
 * paid here; nothing else changes. Picked with a select (never another row of tabs); the period is in the address.
 */
export function HistoryView({
  cycle,
  label,
  url,
  setUrl,
}: {
  cycle: ConsolidatedCycle;
  /** "BiWeekly" */
  label: string;
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
}) {
  const [, navigate] = useLocation();
  const history = useConsolidatedHistory(cycle);
  const periods = history.data?.periods ?? [];
  const picked = pickHistory(periods, url.hist);
  const status = useProductionHistoryStatus(cycle, picked);
  const runs = useListProductionPayroll(
    picked ? { cycle, periodStart: picked.periodStart, periodEnd: picked.periodEnd } : undefined,
    { enabled: !!picked },
  );
  const periodLabel = picked ? `${label} ${picked.label}` : label;
  const viewBatch = (batch: ProductionPaymentBatch) => {
    setUrl({ batch: String(batch.id) });
    requestAnimationFrame(() =>
      document.getElementById("pcp-batches")?.scrollIntoView?.({ behavior: "smooth", block: "start" }),
    );
  };

  if (history.isLoading) return <PayrollLoader label="Loading the old pay periods" />;
  if (history.isError || !history.data) {
    return (
      <EmptyNote
        icon={RefreshCw}
        title="The old pay periods could not be loaded"
        hint="Check the connection and try again."
        testId="pcw-history-error"
        action={
          <Button variant="outline" className="mt-2" onClick={() => void history.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!picked) {
    return (
      <EmptyNote
        icon={History}
        title={`${label} has no old pay periods`}
        hint={`Every ${label} payment is made by window now, from the weeks of Weekly payroll.`}
        testId="pcw-history-empty"
      />
    );
  }

  return (
    <div className="min-w-0 space-y-4" data-testid="pcw-history">
      <div
        className="clay-card flex flex-wrap items-center gap-2 rounded-2xl border border-slate-100 bg-white px-3 py-2.5 sm:px-4"
        {...{ [VIEW_SAFE_ATTR]: "" }}
      >
        <span className="flex items-center gap-2 text-xs font-semibold text-slate-600">
          <History size={15} className="text-amber-600" aria-hidden /> Old {label} pay period
        </span>
        <select
          value={windowParam(picked)}
          onChange={(e) => setUrl({ hist: e.target.value, batch: "" })}
          aria-label="Old pay period"
          className="h-9 min-w-0 flex-1 basis-72 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
          data-testid="pcw-history-select"
        >
          {periods.map((p) => (
            <option key={windowParam(p)} value={windowParam(p)}>
              {historyOptionLabel(p)}
            </option>
          ))}
        </select>
        <p className="basis-full text-[11px] text-muted-foreground">
          Before 4 Dec 2026 {label} payroll was generated per pay period. These periods stay here to read, with their
          payment batches and bank files; nothing in them can be generated or changed any more.
        </p>
      </div>

      <WorkflowCard
        cycle={cycle}
        period={picked}
        label={periodLabel}
        status={status.data}
        onViewBatch={viewBatch}
        history
      />

      {status.data && (
        <BatchPanel
          batches={status.data.batches}
          allowed={status.data.can.batches}
          paid={status.data.state === "paid"}
          label={periodLabel}
          url={url}
          setUrl={setUrl}
        />
      )}

      <section className="min-w-0 space-y-2" aria-label="The period's payroll" data-testid="pcw-history-records">
        <p className="text-sm font-semibold text-slate-900">Payroll of {periodLabel}</p>
        <PayrollRecordList
          runs={runs.data ?? []}
          kind="production"
          accent="amber"
          loading={runs.isLoading}
          onOpenDetails={(run) => openPayrollDetails(navigate, "production", run.id)}
          showPayment
          layout={url.layout === "cards" ? "cards" : "table"}
          onLayoutChange={(layout: RecordLayout) => setUrl({ layout })}
          empty={
            <EmptyNote
              icon={History}
              title="No payroll rows in this period"
              hint="Its rows were replaced when its weeks were generated on Weekly payroll."
              testId="pcw-history-records-empty"
            />
          }
        />
      </section>
    </div>
  );
}
