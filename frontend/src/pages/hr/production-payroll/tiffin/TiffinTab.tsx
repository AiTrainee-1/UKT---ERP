import { Fragment, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  CalendarCheck,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  IndianRupee,
  Search,
  Settings as SettingsIcon,
  Soup,
  Users,
} from "lucide-react";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import { EmptyNote, KpiTile, PayrollLoader } from "@/components/payroll/kit/parts";
import { paginateRows } from "@/components/payroll/panels/issues/lists";
import { Button } from "@/components/ui/button";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  usePayrollSettings,
  useTiffinPeriod,
  type CyclePeriod,
  type PayCycle,
  type TiffinRow,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { FIRST, FROM, HEAD, LAST, Figure, PersonCell, Pill } from "@/pages/hr/settlement/table-kit";
import {
  CATEGORY_LABEL,
  STATE_META,
  STATE_ORDER,
  dayParts,
  distinct,
  filterTiffinRows,
  periodDays,
  periodText,
  rupees,
  shiftsText,
  shortDates,
  tiffinExportColumns,
  tiffinFileStem,
  unitKey,
  unitLabel,
} from "./logic";

const PAGE_SIZE = 25;
const SELECT =
  "h-9 min-w-0 max-w-full flex-1 basis-36 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 sm:flex-none sm:basis-auto";

/** One day of a worker: the date over the shifts it earned; a day that earns the allowance is tinted. */
function DayCell({
  date,
  shifts,
  eligible,
  paid,
}: {
  date: string;
  shifts: number | null;
  eligible: boolean;
  paid: boolean;
}) {
  const p = dayParts(date);
  return (
    <div
      className={cn(
        "flex w-11 flex-col items-center rounded-lg border px-1 py-1 text-center leading-tight",
        eligible ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-slate-200 bg-white text-slate-600",
        shifts === null && "border-dashed bg-slate-50 text-slate-400",
      )}
      title={
        shifts === null
          ? `${p.weekday} ${p.day} ${p.month}: not in this payroll`
          : `${p.weekday} ${p.day} ${p.month}: ${shiftsText(shifts)} shifts${eligible ? ", earns the allowance" : ""}${
              paid ? " (paid)" : ""
            }`
      }
    >
      <span className="text-[10px] font-medium opacity-70">
        {p.weekday} {p.day}
      </span>
      <span className="text-xs font-semibold tabular-nums">{shifts === null ? "-" : shiftsText(shifts)}</span>
    </div>
  );
}

function DayStrip({ row, days }: { row: TiffinRow; days: string[] }) {
  const byDate = new Map(row.days.map((d) => [d.date, d]));
  const eligible = new Set(row.eligibleDates);
  const paid = new Set(row.paidDates);
  return (
    <div className="flex flex-wrap gap-1">
      {days.map((iso) => (
        <DayCell
          key={iso}
          date={iso}
          shifts={byDate.get(iso)?.shifts ?? null}
          eligible={eligible.has(iso)}
          paid={paid.has(iso)}
        />
      ))}
    </div>
  );
}

/**
 * The Tiffin Allowance tab of the Weekly page and the BiWeekly / Monthly pages (owner 2026-12-05): every worker of the
 * period's payroll with the shifts each day earned, the days that earn the allowance under the rule saved now, the amount
 * per day, what the rule gives and what the payroll holds. A draft holding a different amount is marked "Generate again";
 * a finalized or paid week is "Locked" (it keeps what it paid). Filters live in the address; the exports are the list as
 * filtered (Excel / CSV with one column per day, PDF for printing).
 */
export function TiffinTab({
  cycle,
  period,
  url,
  setUrl,
}: {
  cycle: PayCycle;
  period: CyclePeriod;
  url: Record<string, string>;
  setUrl: (patch: Record<string, string>) => void;
}) {
  const query = useTiffinPeriod(cycle, period.periodStart, period.periodEnd);
  const { data: settings } = usePayrollSettings();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null);
  const data = query.data;
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const filters = { query: url.tq ?? "", department: url.tdept ?? "", unit: url.tunit ?? "", state: url.tstate ?? "" };
  const shown = useMemo(
    () => filterTiffinRows(rows, filters),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, filters.query, filters.department, filters.unit, filters.state],
  );
  const filterKey = `${filters.query}|${filters.department}|${filters.unit}|${filters.state}|${period.periodStart}`;
  const [pagedKey, setPagedKey] = useState(filterKey);
  if (pagedKey !== filterKey) {
    setPagedKey(filterKey);
    setPage(1);
  }
  const paged = paginateRows(shown, page, PAGE_SIZE);
  const days = useMemo(() => periodDays(period.periodStart, period.periodEnd), [period]);
  const inlineDays = days.length <= 7;
  const departments = useMemo(
    () =>
      distinct(
        rows,
        (r) => r.department,
        (r) => r.department,
      ),
    [rows],
  );
  const units = useMemo(() => distinct(rows, unitKey, unitLabel), [rows]);

  if (query.isLoading) return <PayrollLoader label="Loading the Tiffin Allowance" />;
  if (query.isError || !data) {
    return (
      <EmptyNote
        icon={AlertTriangle}
        title="The Tiffin Allowance could not be loaded"
        hint="The server did not answer."
        testId="tiffin-error"
        action={
          <Button variant="outline" className="mt-2" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }

  const rule = data.rule;
  const periodLabel = `${data.period.fromLabel} to ${data.period.toLabel}`;
  const company = settings?.companyName || "UKTextiles";
  const fileStem = tiffinFileStem(cycle, period.periodStart, period.periodEnd);
  const numbered = shown.map((r, i) => ({ ...r, sno: i + 1 }));
  const columns = tiffinExportColumns(days);
  const scopeText = [
    filters.query && `Search: "${filters.query}"`,
    filters.department && `Department: ${filters.department}`,
    filters.unit && `Unit: ${units.find(([k]) => k === filters.unit)?.[1] ?? filters.unit}`,
    filters.state &&
      `Status: ${filters.state === "eligible" ? "Earned it" : STATE_META[filters.state as keyof typeof STATE_META]?.label}`,
  ]
    .filter(Boolean)
    .join(", ");
  const subtitle = `${CATEGORY_LABEL[cycle]} ${periodLabel}${scopeText ? ` - ${scopeText}` : ""}`;
  const exportItems: ExportItem[] = [
    {
      key: "tiffin-xlsx",
      label: "Excel",
      hint: `${shown.length} workers, one column per day`,
      icon: FileSpreadsheet,
      disabled: shown.length === 0,
      run: async () => {
        const { exportTableToExcel } = await import("@/components/payroll/kit/export-table");
        await exportTableToExcel({
          rows: numbered,
          columns,
          filename: fileStem,
          sheetName: "Tiffin Allowance",
          company,
          subtitle,
          title: `Tiffin Allowance - ${rule.summary}`,
        });
      },
    },
    {
      key: "tiffin-csv",
      label: "CSV",
      hint: `${shown.length} workers, plain text`,
      icon: FileText,
      disabled: shown.length === 0,
      run: async () => {
        const { exportTableToCsv } = await import("@/components/payroll/kit/export-table");
        exportTableToCsv({ rows: numbered, columns, filename: fileStem });
      },
    },
    {
      key: "tiffin-pdf",
      label: "PDF",
      hint: "A4 landscape, for printing",
      icon: FileText,
      disabled: shown.length === 0,
      run: async () => {
        const { downloadTiffinPdf } = await import("./export-pdf");
        await downloadTiffinPdf({ rows: numbered, company, subtitle, ruleText: rule.summary, fileStem });
      },
    },
  ];

  const counts = data.counts;
  const regenerate = counts.regenerate ?? 0;

  return (
    <div className="space-y-4" data-testid="tiffin-tab">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiTile
          label="Workers listed"
          value={data.totals.workers}
          sub={periodLabel}
          icon={Users}
          tone="bg-slate-50 text-slate-800"
          testId="tiffin-kpi-workers"
        />
        <KpiTile
          label="Earned it"
          value={data.totals.eligibleWorkers}
          sub={`workers with ${shiftsText(rule.minShifts)}+ shifts on a day`}
          icon={Soup}
          tone="bg-emerald-50 text-emerald-800"
          testId="tiffin-kpi-eligible"
          onClick={() => setUrl({ tstate: filters.state === "eligible" ? "" : "eligible" })}
          active={filters.state === "eligible"}
        />
        <KpiTile
          label="Eligible days"
          value={data.totals.eligibleDays}
          sub={`${rupees(rule.amountPerDay)} a day`}
          icon={CalendarCheck}
          tone="bg-sky-50 text-sky-800"
          testId="tiffin-kpi-days"
        />
        <KpiTile
          label="Included in payroll"
          value={rupees(data.totals.included)}
          sub={
            data.totals.earned !== data.totals.included
              ? `${rupees(data.totals.earned)} under the rule saved now`
              : "the same as the rule gives"
          }
          icon={IndianRupee}
          tone="bg-amber-50 text-amber-900"
          testId="tiffin-kpi-included"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-700">
        <span className="flex items-center gap-2">
          <Soup size={15} className="text-amber-600" />
          <span data-testid="tiffin-rule">{rule.summary}</span>
        </span>
        <Link
          href="/hr/settings?tab=production_payroll#tiffin-enabled"
          className="inline-flex items-center gap-1 text-xs font-semibold text-[#006496] hover:underline"
          data-view-safe
        >
          <SettingsIcon size={13} /> Tiffin Allowance settings
        </Link>
      </div>

      {regenerate > 0 && (
        <div
          className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          data-testid="tiffin-regenerate-note"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>
            {regenerate} worker{regenerate === 1 ? "'s draft holds" : "s' drafts hold"} a different Tiffin Allowance
            than the rule saved now gives. Generate the week again on the Weekly Payroll tab to bring it in line.
            <button
              type="button"
              className="ml-1 font-semibold underline"
              onClick={() => setUrl({ tstate: "regenerate" })}
              data-view-safe
            >
              Show them
            </button>
          </span>
        </div>
      )}

      <section className="clay-card rounded-2xl border border-slate-100 bg-white" data-testid="tiffin-list">
        <header className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-gray-900">Tiffin Allowance by worker</h3>
            <p className="mt-0.5 text-xs text-slate-500" data-testid="tiffin-count">
              {shown.length} of {rows.length} shown. Green days earned the allowance.
            </p>
          </div>
          <ExportMenu testId="tiffin-export" heading="The list as filtered" items={exportItems} />
        </header>

        <div className="mt-3 flex flex-wrap items-center gap-2 px-4 sm:px-5">
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <Input
              value={filters.query}
              onChange={(e) => setUrl({ tq: e.target.value })}
              placeholder="Name or code"
              aria-label="Search by name or code"
              className="h-9 rounded-xl pl-8 text-sm"
              data-testid="tiffin-search"
            />
          </div>
          <select
            value={filters.department}
            onChange={(e) => setUrl({ tdept: e.target.value })}
            aria-label="Department"
            className={SELECT}
            data-testid="tiffin-department"
          >
            <option value="">All departments</option>
            {departments.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={filters.unit}
            onChange={(e) => setUrl({ tunit: e.target.value })}
            aria-label="Unit"
            className={SELECT}
            data-testid="tiffin-unit"
          >
            <option value="">All units</option>
            {units.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={filters.state}
            onChange={(e) => setUrl({ tstate: e.target.value })}
            aria-label="Status"
            className={SELECT}
            data-testid="tiffin-state"
          >
            <option value="">Every status</option>
            <option value="eligible">Earned it</option>
            {STATE_ORDER.map((s) => (
              <option key={s} value={s}>
                {STATE_META[s].label} ({counts[s] ?? 0})
              </option>
            ))}
          </select>
        </div>

        <div className="mt-3">
          {shown.length === 0 ? (
            <div className="mx-4 mb-4 flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-200 px-6 py-10 text-center sm:mx-5">
              <Soup size={22} className="text-slate-400" aria-hidden="true" />
              <p className="text-sm font-semibold text-slate-700">
                {rows.length === 0 ? "No payroll generated for this period yet" : "Nobody matches these filters"}
              </p>
              <p className="text-xs text-slate-500">
                {rows.length === 0
                  ? "Generate the week on the Payroll tab: the allowance is worked out with it."
                  : "Clear a filter to see more workers."}
              </p>
            </div>
          ) : (
            <TooltipProvider delayDuration={150}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className={cn(FIRST, HEAD)}>Worker</TableHead>
                    <TableHead className={cn(HEAD, FROM.lg)}>Unit</TableHead>
                    <TableHead className={cn(HEAD, FROM["2xl"])}>Period</TableHead>
                    {inlineDays && <TableHead className={cn(HEAD, FROM.xl)}>Shifts by day</TableHead>}
                    <TableHead className={cn(HEAD, "text-right")}>Total shifts</TableHead>
                    <TableHead className={cn(HEAD, "text-right")}>Eligible days</TableHead>
                    <TableHead className={cn(HEAD, "text-right", FROM.lg)}>Per day</TableHead>
                    <TableHead className={cn(HEAD, "text-right")}>In payroll</TableHead>
                    <TableHead className={HEAD}>Status</TableHead>
                    <TableHead className={cn(LAST, "w-10")}>
                      <span className="sr-only">Details</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paged.rows.map((r) => {
                    const meta = STATE_META[r.state];
                    const expanded = open === r.employeeId;
                    return (
                      <Fragment key={r.employeeId}>
                        <TableRow data-testid={`tiffin-row-${r.code}`} className={cn(expanded && "bg-slate-50/70")}>
                          <TableCell className={FIRST}>
                            <PersonCell name={r.name} code={r.code} department={r.department} />
                          </TableCell>
                          <TableCell className={cn(FROM.lg, "text-sm text-slate-700")}>
                            <span className="block max-w-[10rem] truncate">{unitLabel(r)}</span>
                          </TableCell>
                          <TableCell className={cn(FROM["2xl"], "whitespace-nowrap text-sm text-slate-700")}>
                            {periodText(r)}
                            <span className="block text-[11px] text-muted-foreground">
                              {CATEGORY_LABEL[r.category ?? ""] ?? ""}
                            </span>
                          </TableCell>
                          {inlineDays && (
                            <TableCell className={FROM.xl}>
                              <DayStrip row={r} days={days} />
                            </TableCell>
                          )}
                          <TableCell className="text-right">
                            <Figure value={shiftsText(r.totalShifts)} />
                          </TableCell>
                          <TableCell className="text-right">
                            <Figure
                              value={r.eligibleDays}
                              sub={r.eligibleDays > 0 ? shortDates(r.eligibleDates) : undefined}
                              strong={r.eligibleDays > 0}
                            />
                          </TableCell>
                          <TableCell className={cn("text-right", FROM.lg)}>
                            <Figure value={rupees(r.amountPerDay ?? rule.amountPerDay)} tone="muted" />
                          </TableCell>
                          <TableCell className="text-right">
                            <Figure
                              value={rupees(r.included)}
                              strong={r.included > 0}
                              sub={r.earned !== r.included ? `rule now: ${rupees(r.earned)}` : undefined}
                              tone={r.state === "regenerate" ? "amber" : undefined}
                            />
                          </TableCell>
                          <TableCell>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span>
                                  <Pill tone={meta.tone} testId={`tiffin-state-${r.code}`}>
                                    {meta.label}
                                  </Pill>
                                </span>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-xs text-xs">{meta.hint}</TooltipContent>
                            </Tooltip>
                          </TableCell>
                          <TableCell className={LAST}>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              aria-expanded={expanded}
                              aria-label={expanded ? `Hide ${r.name}'s days` : `Show ${r.name}'s days`}
                              onClick={() => setOpen(expanded ? null : r.employeeId)}
                              data-view-safe
                              data-testid={`tiffin-expand-${r.code}`}
                            >
                              <ChevronDown size={15} className={cn("transition-transform", expanded && "rotate-180")} />
                            </Button>
                          </TableCell>
                        </TableRow>
                        {expanded && (
                          <TableRow className="bg-slate-50/70 hover:bg-slate-50/70">
                            <TableCell colSpan={inlineDays ? 10 : 9} className="px-4 pb-4 pt-1">
                              <div className="space-y-3">
                                <DayStrip row={r} days={days} />
                                <ul className="flex flex-wrap gap-2 text-xs text-slate-600">
                                  {r.weeks.map((w) => (
                                    <li
                                      key={w.payrollId}
                                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                                    >
                                      <span className="font-semibold text-slate-800">
                                        {w.periodStart && w.periodEnd
                                          ? `${dayParts(w.periodStart).day} ${dayParts(w.periodStart).month} - ${
                                              dayParts(w.periodEnd).day
                                            } ${dayParts(w.periodEnd).month}`
                                          : "Week"}
                                      </span>
                                      : {w.eligibleDays} day{w.eligibleDays === 1 ? "" : "s"}, in payroll{" "}
                                      {rupees(w.included)}
                                      {w.frozen ? " (locked)" : " (draft)"}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </TooltipProvider>
          )}
        </div>
        {shown.length > PAGE_SIZE && (
          <div className="px-3 pb-3">
            <DataPagination
              page={paged.page}
              totalPages={paged.totalPages}
              totalItems={paged.total}
              pageSize={PAGE_SIZE}
              onPageChange={setPage}
            />
          </div>
        )}
      </section>
    </div>
  );
}
