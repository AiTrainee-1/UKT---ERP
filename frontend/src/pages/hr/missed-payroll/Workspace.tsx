import { useMemo } from "react";
import { CalendarX2 } from "lucide-react";
import { RefreshButton } from "@/components/PageRefreshBar";
import { PillTabs } from "@/components/ui/pill-tabs";
import type { MissedKind } from "@/lib/api-client/custom-hooks/missed-payroll";
import { monthLabel, resolvePeriod } from "../salary-slip-center/logic";
import { PeriodPicker } from "../salary-slip-center/PeriodPicker";
import { ACCENT } from "../salary-slip-center/parts";
import { ALL, KINDS, KIND_LABEL, batchToUrl, isKind, stateFromUrl } from "./logic";
import { ProductionWorkspace } from "./ProductionWorkspace";
import { StaffWorkspace } from "./StaffWorkspace";
import { useMissedJobs } from "./useMissedJobs";

type Props = {
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
};

const ABOUT: Record<MissedKind, string> = {
  staff:
    "Staff the regular payroll did not pay, moved here from Staff Payroll once the month is finalized. Generate, confirm " +
    "and finalize each salary, then mark it paid. Paid separately: never added to the month's This Month list, totals, " +
    "statement or bank file.",
  production:
    "Workers the Production Payroll missed for a month: work their pay out here, Clear it, then Done adds them to the " +
    "month's payroll and Paid closes it. Separate from the payroll pages.",
};

/**
 * The Missed Payroll page under its title: the month (in the address), the one row of tabs (Staff | Production) and the
 * tab's own workspace, mounted per tab and month so its ticks, sheets and dialogs start fresh. The long jobs (Generate,
 * the status steps, the files) live here so a running one keeps the month and the tab where they are.
 */
export function Workspace({ url, setUrl }: Props) {
  const { month, year } = useMemo(() => resolvePeriod({ month: url.month, year: url.year }), [url.month, url.year]);
  const { kind } = stateFromUrl(url);
  const period = monthLabel(month, year);
  // "View batch" in the toast after Mark as Paid: the Paid tab with that batch picked
  const jobs = useMissedJobs({ kind, month, year, period, onPaidBatch: (batch) => setUrl(batchToUrl(batch.id)) });

  const changePeriod = (m: number, y: number) => {
    jobs.closeBank();
    jobs.closeReport();
    setUrl({ month: String(m), year: String(y), page: "1" });
  };
  const selectKind = (next: MissedKind) => {
    jobs.closeBank();
    jobs.closeReport();
    setUrl({
      tab: next,
      stage: "pending",
      view: "missed",
      cat: ALL,
      st: ALL,
      from: ALL,
      batch: ALL,
      focus: "",
      dept: ALL,
      unit: ALL,
      page: "1",
    });
  };
  const key = `${kind}-${year}-${month}`;

  return (
    <div className="space-y-5" data-testid="missed-payroll-page">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
            <CalendarX2 size={22} className="text-indigo-600" /> Missed Payroll
          </h2>
          <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground" data-testid="mp-about">
            {ABOUT[kind]}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodPicker month={month} year={year} onChange={changePeriod} disabled={jobs.busy} />
          <RefreshButton className="h-10 rounded-2xl" />
        </div>
      </div>

      <div className="max-w-full overflow-x-auto" data-testid="mp-kind-tabs">
        <PillTabs
          baseColor={ACCENT}
          items={KINDS.map((k) => ({
            value: k,
            label: <span data-testid={`mp-tab-${k}`}>{KIND_LABEL[k]}</span>,
          }))}
          value={kind}
          onChange={(v) => !jobs.busy && isKind(v) && selectKind(v)}
        />
      </div>

      {kind === "staff" ? (
        <StaffWorkspace key={key} url={url} setUrl={setUrl} month={month} year={year} period={period} jobs={jobs} />
      ) : (
        <ProductionWorkspace
          key={key}
          url={url}
          setUrl={setUrl}
          month={month}
          year={year}
          period={period}
          jobs={jobs}
          onPeriod={changePeriod}
        />
      )}
    </div>
  );
}
