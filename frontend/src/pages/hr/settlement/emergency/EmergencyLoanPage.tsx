import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CheckCheck,
  CheckCircle2,
  Download,
  Hourglass,
  Inbox,
  Landmark,
  Plus,
  Search,
  Send,
  Siren,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { canApprove, canEdit, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  useDecideEmergencyLoan,
  useDeleteEmergencyLoan,
  useEmergencyLoans,
  useForwardEmergencyLoan,
  useForwardEmergencyLoans,
  type EmergencyDecisionInput,
  type EmergencyForwardTarget,
  type EmergencyLoan,
} from "@/lib/api-client/custom-hooks/emergency-loans";
import { cn } from "@/lib/utils";
import { useCompany } from "../../report-log/useCompany";
import PageHeading from "../PageHeading";
import { EmptyState, StatCard } from "../parts";
import { MONTH_FULL, formatMoney } from "../shared";
import BankDialog from "./BankDialog";
import {
  DecisionDialog,
  DeleteDialog,
  ForwardDialog,
  type DecisionAsk,
  type DecisionSend,
  type ForwardAsk,
} from "./Dialogs";
import LoanDetailSheet from "./LoanDetailSheet";
import LoanDialog from "./LoanDialog";
import LoanTable from "./LoanTable";
import ReportDialog from "./ReportDialog";
import {
  ALL_MONTHS,
  BASIS_OPTIONS,
  DEFAULT_BASIS,
  DEFAULT_SORT,
  EMERGENCY_URL_DEFAULTS,
  FIRST_DIRECTION,
  bankRows as bankRowsOf,
  bulkForwardText,
  canForward,
  countText,
  currentPeriod,
  deductionHeading,
  deductionMonthOf,
  forwardLabel,
  inPeriod,
  matchesQuery,
  monthEmis,
  monthOfDay,
  pageStateOf,
  pageView,
  parseSort,
  periodLabel,
  periodToUrl,
  refusalOf,
  sortValue,
  yearOptions,
  type BulkForwardResult,
  type EmergencyUrl,
  type MonthBasis,
  type Period,
  type Sort,
  type SortKey,
  type StatusFilter,
} from "./logic";

const TRIGGER = "h-10";

const SORT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "issued:desc", label: "Newest issued first" },
  { value: "issued:asc", label: "Oldest issued first" },
  { value: "employee:asc", label: "Employee A to Z" },
  { value: "amount:desc", label: "Biggest amount first" },
  { value: "outstanding:desc", label: "Most outstanding first" },
  { value: "remaining:desc", label: "Most EMIs left first" },
  { value: "status:asc", label: "By status" },
];

const BASIS_WORD: Record<MonthBasis, string> = {
  issued: "issued in it",
  emi: "an EMI or payment in it",
  any: "issued, or an EMI or payment in it",
};

/** What the decision dialog sends for each kind: the first EMI month only when HR moved it, a remark when written. */
function decisionInput(d: DecisionSend): EmergencyDecisionInput {
  const remark = d.remark.trim();
  if (d.kind === "reject") return { id: d.loan.id, action: "reject", data: { remark } };
  if (d.kind === "reopen") return { id: d.loan.id, action: "reopen", data: remark ? { remark } : {} };
  return {
    id: d.loan.id,
    action: "approve",
    data: {
      ...(d.start ? { repaymentStartMonth: d.start.month, repaymentStartYear: d.start.year } : {}),
      ...(remark ? { remark } : {}),
    },
  };
}

/**
 * Loan & Advance -> Emergency Term Loan (owner 2026-12-05): loans HR records for staff employees, with no amount limit,
 * repaid in 1 to 12 monthly EMIs that the staff payroll deducts as their own line. Always the Normal Method's page,
 * whatever Settings' method is: HR approves or rejects each one, marks it as forwarded to the MD / Auditor / Accounts by
 * hand, records payments made outside payroll, exports the report (Excel / PDF with signatures) and the bank file. Like
 * the Term Loan page it opens on this month's loans (issued in it), and its month, status, search and sort live in the
 * address.
 */
export default function EmergencyLoanPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const canDecide = canApprove(user, "advance_emergency");
  const canWrite = canEdit(user, "settlement.emergency");
  const company = useCompany();

  const [url, setUrl] = useUrlParams<EmergencyUrl>(EMERGENCY_URL_DEFAULTS);
  const state = useMemo(() => pageStateOf(url), [url]);
  const { period, basis, status, query, sort } = state;
  // the list's deductions are for the month shown (this month for All months); this month needs no parameter
  const askMonth = period && periodToUrl(period).month !== "" ? period : null;
  const { data, isLoading, isError, refetch, isPlaceholderData } = useEmergencyLoans(askMonth);
  const all = useMemo(() => data?.items ?? [], [data]);
  const rules = data?.rules ?? null;
  const view = useMemo(() => pageView(all, state), [all, state]);
  const { shown, counts, figures } = view;
  const years = useMemo(() => yearOptions(all, period), [all, period]);
  // the EMI card: every loan's EMIs in the deduction month (whatever month it was issued in), with the search
  const emis = useMemo(() => monthEmis(all.filter((l) => matchesQuery(l, query))), [all, query]);
  const dueMonth = deductionMonthOf(period);
  const dueHeading = deductionHeading(period);
  const bankRows = useMemo(() => bankRowsOf(all, period, query), [all, period, query]);

  const decideMutation = useDecideEmergencyLoan();
  const deleteMutation = useDeleteEmergencyLoan();
  const forwardOne = useForwardEmergencyLoan();
  const forwardMany = useForwardEmergencyLoans();

  const [loanDialog, setLoanDialog] = useState<{ loan: EmergencyLoan | null } | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [decision, setDecision] = useState<DecisionAsk | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EmergencyLoan | null>(null);
  const [forwardAsk, setForwardAsk] = useState<(ForwardAsk & { bulk: boolean }) | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkForwardResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [showReport, setShowReport] = useState(false);
  const [showBank, setShowBank] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  // an action started from the detail sheet goes back to it afterwards (unless the loan was deleted)
  const [returnTo, setReturnTo] = useState<number | null>(null);

  const fromSheet = (loan: EmergencyLoan) => {
    setReturnTo(loan.id);
    setSelectedId(null);
  };
  const backToSheet = () => {
    if (returnTo !== null) setSelectedId(returnTo);
    setReturnTo(null);
  };

  // ── the address: month ("" = this month, "all" = All months), basis, status, search, sort ──
  const setPeriod = (next: Period) => setUrl(periodToUrl(next));
  const setBasis = (next: MonthBasis) => setUrl({ basis: next });
  const setStatus = (next: StatusFilter) => setUrl({ status: next });
  const setSort = (next: Sort) => setUrl({ sort: sortValue(next) });
  const onHeadSort = (key: SortKey) =>
    setSort(sort.key === key ? { key, dir: sort.dir === "asc" ? "desc" : "asc" } : { key, dir: FIRST_DIRECTION[key] });
  const clearAll = () =>
    setUrl({ month: "", year: "", basis: DEFAULT_BASIS, status: "all", q: "", sort: sortValue(DEFAULT_SORT) });
  const defaultMonth = !!period && periodToUrl(period).month === "" && basis === DEFAULT_BASIS;
  const filtersOn =
    !defaultMonth || status !== "all" || query.trim() !== "" || sortValue(sort) !== sortValue(DEFAULT_SORT);
  const thisYear = currentPeriod().year;

  // ── several loans at once: tick the ones to forward ──
  const tickable = (l: EmergencyLoan) => canWrite && canForward(l);
  const tickableShown = shown.filter(tickable);
  const tickedRows = tickableShown.filter((l) => selected.has(l.id));
  const toggle = (id: number, on: boolean) =>
    setSelected((old) => {
      const next = new Set(old);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const toggleAll = (on: boolean) => setSelected(on ? new Set(tickableShown.map((l) => l.id)) : new Set());

  // ── a saved loan: shown in the list (its month, every status) with its details open ──
  const showSaved = (saved: EmergencyLoan, created: boolean) => {
    if (created) {
      const month = monthOfDay(saved.issuedOn);
      const keepMonth = !period || inPeriod(saved, period, basis);
      setUrl({ status: "all", q: "", ...(keepMonth || !month ? {} : { ...periodToUrl(month), basis: DEFAULT_BASIS }) });
    }
    setReturnTo(null);
    setSelectedId(saved.id);
  };

  // The dialog stays open while this saves; a refusal is thrown back to it, so HR reads the server's own words there.
  const decide = async (d: DecisionSend) => {
    setBusyId(d.loan.id);
    try {
      const saved = await decideMutation.mutateAsync(decisionInput(d));
      setDecision(null);
      toast({
        title:
          d.kind === "approve"
            ? `${saved.loanNumber} approved`
            : d.kind === "reject"
              ? `${saved.loanNumber} rejected`
              : `${saved.loanNumber} is waiting for approval again`,
        description:
          saved.notice ??
          (d.kind === "approve"
            ? `${saved.tenureMonths === 1 ? "1 EMI" : `${saved.tenureMonths} EMIs`} of ${formatMoney(saved.emiAmount)} from ${
                MONTH_FULL[saved.repaymentStartMonth - 1]
              } ${saved.repaymentStartYear}, deducted by the staff payroll.`
            : undefined),
      });
      backToSheet();
    } finally {
      setBusyId(null);
    }
  };

  // only a waiting loan can be deleted: 409 not_pending once it is decided (the list is read again to show it as it is)
  const removeLoan = async (loan: EmergencyLoan) => {
    try {
      await deleteMutation.mutateAsync(loan.id);
      toast({ title: `${loan.loanNumber} deleted` });
      setReturnTo(null);
    } catch (err) {
      const said = refusalOf(err, "The loan could not be deleted.");
      toast({
        title: said.code === "not_pending" ? "This loan can no longer be deleted" : "The loan could not be deleted",
        description: said.text,
        variant: "destructive",
      });
      if (said.code === "not_pending") void refetch();
      backToSheet();
    } finally {
      setDeleteTarget(null);
    }
  };

  // one loan (the row's menu) or the ticked ones (the bar, one call); a refusal of a single one stays in the dialog
  const forward = async (ask: ForwardAsk, note: string) => {
    const bulk = forwardAsk?.bulk ?? false;
    if (!bulk) {
      const loan = ask.loans[0];
      await forwardOne.mutateAsync({ id: loan.id, to: ask.to, note });
      setForwardAsk(null);
      toast({ title: `Marked as forwarded to ${forwardLabel(ask.to)}`, description: loan.loanNumber });
      return;
    }
    const answer = await forwardMany.mutateAsync({ ids: ask.loans.map((l) => l.id), to: ask.to, note });
    const result: BulkForwardResult = { to: ask.to, done: answer.done.length, refused: answer.refused };
    setForwardAsk(null);
    setSelected(new Set());
    setBulkResult(result);
    toast({
      title: `${result.done} of ${ask.loans.length} forwarded to ${forwardLabel(ask.to)}`,
      description: result.refused.length > 0 ? bulkForwardText(result) : undefined,
      variant: result.done === 0 && result.refused.length > 0 ? "destructive" : undefined,
    });
  };

  const loading = isLoading || isError;
  const noneAtAll = !isLoading && !isError && all.length === 0;
  const inMonth = period ? `in ${periodLabel(period)}` : "in all months";
  const bankBlocked = loading
    ? "The loans are still loading."
    : bankRows.length === 0
      ? `No approved Emergency Term Loan issued ${inMonth}${query.trim() ? " matches the search" : ""} to pay.`
      : null;
  const summary = rules?.summary ?? null;

  const ticked = tickedRows.length;
  const anyTicked = ticked > 0;

  return (
    <HrLayout>
      <div className="min-w-0 space-y-5" data-ui-area="payroll" data-testid="emergency-loan-page">
        <PageHeading
          page="emergency"
          actions={
            <>
              <span data-view-safe className="contents">
                <Button
                  variant="outline"
                  className="h-10 gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                  onClick={() => setShowReport(true)}
                  disabled={isLoading || all.length === 0}
                  data-testid="etl-export"
                >
                  <Download size={14} /> Export
                </Button>
                <span title={bankBlocked ?? undefined} className="inline-flex">
                  <Button
                    variant="outline"
                    className="h-10 gap-2 border-sky-200 text-sky-800 hover:bg-sky-50"
                    onClick={() => setShowBank(true)}
                    disabled={!!bankBlocked}
                    aria-describedby={bankBlocked ? "etl-bank-file-why" : undefined}
                    data-testid="etl-bank-file"
                  >
                    <Landmark size={14} /> Export Bank File
                  </Button>
                </span>
                {bankBlocked && (
                  <span id="etl-bank-file-why" className="sr-only" data-testid="etl-bank-file-why">
                    {bankBlocked}
                  </span>
                )}
              </span>
              {canWrite && (
                <Button className="h-10 gap-2" onClick={() => setLoanDialog({ loan: null })} data-testid="etl-new">
                  <Plus size={15} /> New loan
                </Button>
              )}
            </>
          }
        >
          <span data-testid="etl-description">
            Recorded by HR for staff employees and repaid in monthly EMIs from the staff payroll
            {summary ? (
              <>
                : <span data-testid="etl-rules-summary">{summary}</span>.
              </>
            ) : (
              "."
            )}
          </span>
        </PageHeading>

        <div className="space-y-3">
          {/* the month's loans (with the search), every status: they always add up */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5" data-testid="etl-counts">
            <StatCard
              testId="etl-count-received"
              label="Loans received"
              value={loading ? "-" : counts.all}
              sub={loading ? undefined : `${countText(counts.all)} ${inMonth}`}
              icon={Inbox}
              tone="bg-slate-100 text-slate-800"
              onClick={() => setStatus("all")}
              active={status === "all"}
              title="Show them all"
            />
            <StatCard
              testId="etl-count-active"
              label="Active"
              value={loading ? "-" : counts.approved}
              sub={loading ? undefined : "approved, EMIs running"}
              icon={CheckCircle2}
              tone="bg-green-50 text-green-800"
              onClick={() => setStatus("approved")}
              active={status === "approved"}
              title="Show the active ones"
            />
            <StatCard
              testId="etl-count-completed"
              label="Completed"
              value={loading ? "-" : counts.closed}
              sub={loading ? undefined : "fully repaid"}
              icon={CheckCheck}
              tone="bg-sky-50 text-sky-800"
              onClick={() => setStatus("closed")}
              active={status === "closed"}
              title="Show the completed ones"
            />
            <StatCard
              testId="etl-count-rejected"
              label="Rejected"
              value={loading ? "-" : counts.rejected}
              icon={XCircle}
              tone="bg-red-50 text-red-800"
              onClick={() => setStatus("rejected")}
              active={status === "rejected"}
              title="Show the rejected ones"
            />
            <StatCard
              testId="etl-count-pending"
              label="Pending"
              value={loading ? "-" : counts.pending}
              sub={loading ? undefined : "waiting for approval"}
              icon={Hourglass}
              tone="bg-amber-50 text-amber-800"
              onClick={() => setStatus("pending")}
              active={status === "pending"}
              title="Show the ones waiting for approval"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <StatCard
              testId="etl-stat-issued"
              label="Total issued"
              value={loading ? "-" : formatMoney(figures.issued)}
              sub={
                loading
                  ? undefined
                  : `${countText(figures.issuedCount)} approved${
                      figures.pendingAmount > 0 ? ` · ${formatMoney(figures.pendingAmount)} waiting` : ""
                    }`
              }
              icon={Siren}
              tone="bg-indigo-50 text-indigo-900"
            />
            <StatCard
              testId="etl-stat-outstanding"
              label="Outstanding"
              value={loading ? "-" : formatMoney(figures.outstanding)}
              sub={
                loading
                  ? undefined
                  : `still to recover on ${countText(figures.activeCount)} · ${formatMoney(figures.repaid)} repaid`
              }
              icon={Wallet}
              tone="bg-blue-50 text-blue-800"
            />
            <StatCard
              testId="etl-stat-emi"
              label={dueHeading === "This month" ? "This month's EMI due" : `EMI due in ${periodLabel(dueMonth)}`}
              value={loading ? "-" : formatMoney(emis.total)}
              sub={
                loading
                  ? undefined
                  : emis.dueCount + emis.deductedCount === 0
                    ? "no EMI in the month"
                    : `${emis.dueCount + emis.deductedCount} ${emis.dueCount + emis.deductedCount === 1 ? "EMI" : "EMIs"}${
                        emis.deducted > 0
                          ? ` · ${formatMoney(emis.deducted)} already deducted`
                          : ", deducted by the staff payroll"
                      }`
              }
              icon={CalendarClock}
              tone="bg-amber-50/60 text-amber-900"
            />
          </div>
          {!loading && (period !== null || query.trim() !== "") && (
            <p className="text-xs text-gray-500" data-testid="etl-figures-scope">
              {period ? `Counts and amounts for ${periodLabel(period)} (${BASIS_WORD[basis]})` : "Counts and amounts"}
              {query.trim() ? ", with the search" : ""}, every status. The EMI card counts every loan&apos;s EMI in{" "}
              {periodLabel(dueMonth)}.
            </p>
          )}
        </div>

        {!noneAtAll && !isError && (
          <div className="space-y-3 rounded-2xl border bg-white p-3" data-testid="etl-toolbar">
            <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
              <div className="relative flex-1">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                />
                <Input
                  value={url.q}
                  onChange={(e) => setUrl({ q: e.target.value })}
                  placeholder="Search by loan number, employee name or code, department, purpose or remark"
                  aria-label="Search Emergency Term Loans"
                  className="h-10 pl-9 pr-9"
                  data-testid="etl-search"
                />
                {url.q && (
                  <button
                    type="button"
                    onClick={() => setUrl({ q: "" })}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <Select value={sortValue(sort)} onValueChange={(v) => setSort(parseSort(v))}>
                <SelectTrigger className={`${TRIGGER} lg:w-52`} aria-label="Sort loans" data-testid="etl-sort">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* the month (this month by default): the loans issued in it (the default), with an EMI or payment in it, or either */}
            <div className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_minmax(0,1.4fr)] xl:max-w-3xl">
              <Select
                value={period ? String(period.month) : ALL_MONTHS}
                onValueChange={(v) =>
                  setPeriod(v === ALL_MONTHS ? null : { month: Number(v), year: period?.year ?? thisYear })
                }
              >
                <SelectTrigger className={TRIGGER} aria-label="Month" data-testid="etl-month">
                  <span className="flex min-w-0 items-center gap-2">
                    <CalendarDays size={14} className="shrink-0 text-gray-400" />
                    <SelectValue />
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_MONTHS}>All months</SelectItem>
                  {MONTH_FULL.map((m, i) => (
                    <SelectItem key={m} value={String(i + 1)}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={String(period?.year ?? thisYear)}
                onValueChange={(v) => period && setPeriod({ month: period.month, year: Number(v) })}
                disabled={!period}
              >
                <SelectTrigger className={TRIGGER} aria-label="Year" data-testid="etl-year">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {years.map((y) => (
                    <SelectItem key={y} value={String(y)}>
                      {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={basis} onValueChange={(v) => setBasis(v as MonthBasis)} disabled={!period}>
                <SelectTrigger
                  className={`${TRIGGER} col-span-2 md:col-span-1`}
                  aria-label="Which date counts for the month"
                  title={period ? undefined : "Choose a month first"}
                  data-testid="etl-basis"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BASIS_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="max-w-full overflow-x-auto">
                <PillTabs
                  size="sm"
                  items={[
                    { value: "all", label: "All", count: counts.all },
                    { value: "pending", label: "Pending approval", count: counts.pending },
                    { value: "approved_all", label: "Approved", count: counts.approved_all, color: "#16a34a" },
                    { value: "approved", label: "Active", count: counts.approved },
                    { value: "closed", label: "Completed", count: counts.closed },
                    { value: "rejected", label: "Rejected", count: counts.rejected, color: "#dc2626" },
                  ]}
                  value={status}
                  onChange={(v) => setStatus(v as StatusFilter)}
                />
              </div>
              <p className="text-xs text-gray-500" data-testid="etl-count">
                Showing <b>{shown.length}</b> of {view.periodRows.length}
                {isPlaceholderData && <span className="ml-1 text-gray-400">(updating…)</span>}
                {filtersOn && (
                  <button
                    type="button"
                    onClick={clearAll}
                    className="ml-2 font-semibold text-blue-600 hover:underline"
                    data-testid="etl-clear-filters"
                  >
                    Clear filters
                  </button>
                )}
              </p>
            </div>
          </div>
        )}

        {bulkResult && (
          <div
            className={cn(
              "flex items-start justify-between gap-3 rounded-xl border p-3 text-[13px]",
              bulkResult.refused.length > 0
                ? "border-amber-200 bg-amber-50 text-amber-900"
                : "border-green-200 bg-green-50 text-green-900",
            )}
            role="status"
            data-testid="etl-bulk-result"
          >
            <p>{bulkForwardText(bulkResult)}</p>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={() => setBulkResult(null)}
              aria-label="Dismiss"
              data-testid="etl-bulk-result-close"
            >
              <X size={13} />
            </Button>
          </div>
        )}

        <Card className="overflow-hidden rounded-2xl">
          <CardContent className="p-0">
            {!isLoading && !isError && tickableShown.length > 0 && (
              <div
                className={cn(
                  "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 transition-colors",
                  anyTicked ? "bg-sky-50/80" : "bg-slate-50/40",
                )}
                role="region"
                aria-label="Forward several loans"
                data-testid="etl-bulk"
              >
                <span className="flex min-w-0 items-center gap-1 text-sm">
                  <span
                    className={cn("font-semibold", anyTicked ? "text-[#006496]" : "text-slate-600")}
                    data-testid="etl-bulk-count"
                  >
                    {anyTicked
                      ? `${ticked} of ${tickableShown.length} selected`
                      : `${tickableShown.length} can be selected`}
                  </span>
                  {ticked < tickableShown.length && (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-8 px-2 text-xs"
                      onClick={() => toggleAll(true)}
                      data-testid="etl-bulk-all"
                    >
                      Select all ({tickableShown.length})
                    </Button>
                  )}
                  {anyTicked && (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-8 px-2 text-xs text-slate-500"
                      onClick={() => toggleAll(false)}
                      data-testid="etl-bulk-clear"
                    >
                      Clear
                    </Button>
                  )}
                </span>
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  {(["md", "auditor", "accounts"] as EmergencyForwardTarget[]).map((to) => (
                    <Button
                      key={to}
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => setForwardAsk({ to, loans: tickedRows, bulk: true })}
                      disabled={!anyTicked}
                      data-testid={`etl-bulk-forward-${to}`}
                    >
                      <Send size={13} /> Forward to {forwardLabel(to)}
                    </Button>
                  ))}
                </span>
              </div>
            )}
            {isLoading ? (
              <div className="space-y-3 p-4" data-testid="etl-loading">
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} className="h-16 w-full rounded-xl" />
                ))}
              </div>
            ) : isError ? (
              <EmptyState
                icon={AlertTriangle}
                tone="bg-red-50 text-red-600"
                title="The Emergency Term Loans could not be loaded"
                text="Check your connection and try again."
                testId="etl-error"
              >
                <Button variant="outline" onClick={() => refetch()}>
                  Retry
                </Button>
              </EmptyState>
            ) : noneAtAll ? (
              <EmptyState
                icon={Siren}
                title="No Emergency Term Loans yet"
                text="Record one for a staff employee: any amount, repaid in monthly EMIs that the staff payroll deducts once it is approved."
                testId="etl-empty"
              >
                {canWrite && (
                  <Button onClick={() => setLoanDialog({ loan: null })} className="gap-1.5">
                    <Plus size={15} /> New loan
                  </Button>
                )}
              </EmptyState>
            ) : shown.length === 0 ? (
              <EmptyState
                icon={Search}
                tone="bg-gray-100 text-gray-500"
                title="No Emergency Term Loan matches"
                text={`Try fewer words, another status${period ? " or month" : ""}, or clear the filters.`}
                testId="etl-no-match"
              >
                <Button variant="outline" onClick={clearAll}>
                  Clear filters
                </Button>
              </EmptyState>
            ) : (
              <LoanTable
                rows={shown}
                sort={sort}
                onSort={onHeadSort}
                deductionHeading={dueHeading}
                onOpen={(l) => setSelectedId(l.id)}
                onApprove={(l) => setDecision({ loan: l, kind: "approve" })}
                onReject={(l) => setDecision({ loan: l, kind: "reject" })}
                onReopen={(l) => setDecision({ loan: l, kind: "reopen" })}
                onEdit={(l) => setLoanDialog({ loan: l })}
                onDelete={setDeleteTarget}
                onForward={(l, to) => setForwardAsk({ to, loans: [l], bulk: false })}
                canDecide={canDecide}
                canWrite={canWrite}
                busyId={busyId}
                selected={selected}
                selectable={tickable}
                onToggle={toggle}
                onToggleAll={toggleAll}
              />
            )}
          </CardContent>
        </Card>

        <LoanDialog
          open={loanDialog !== null}
          loan={loanDialog?.loan ?? null}
          rules={rules}
          onClose={() => {
            setLoanDialog(null);
            if (returnTo !== null) backToSheet();
          }}
          onSaved={(saved) => showSaved(saved, !loanDialog?.loan)}
        />

        <DecisionDialog
          ask={decision}
          onConfirm={decide}
          onCancel={() => {
            setDecision(null);
            backToSheet();
          }}
        />

        <DeleteDialog
          loan={deleteTarget}
          busy={deleteMutation.isPending}
          onConfirm={removeLoan}
          onCancel={() => {
            setDeleteTarget(null);
            backToSheet();
          }}
        />

        <ForwardDialog ask={forwardAsk} onConfirm={forward} onCancel={() => setForwardAsk(null)} />

        {showReport && (
          <ReportDialog
            open={showReport}
            onClose={() => setShowReport(false)}
            all={all}
            page={state}
            company={company.excel}
          />
        )}

        <BankDialog rows={bankRows} period={period} open={showBank} onClose={() => setShowBank(false)} />

        <LoanDetailSheet
          loanId={selectedId}
          onClose={() => setSelectedId(null)}
          canDecide={canDecide}
          canWrite={canWrite}
          onApprove={(l) => {
            fromSheet(l);
            setDecision({ loan: l, kind: "approve" });
          }}
          onReject={(l) => {
            fromSheet(l);
            setDecision({ loan: l, kind: "reject" });
          }}
          onReopen={(l) => {
            fromSheet(l);
            setDecision({ loan: l, kind: "reopen" });
          }}
          onEdit={(l) => {
            fromSheet(l);
            setLoanDialog({ loan: l });
          }}
          onDelete={(l) => {
            fromSheet(l);
            setDeleteTarget(l);
          }}
        />
      </div>
    </HrLayout>
  );
}
