import { useState } from "react";
import { FileSpreadsheet, FileText, Loader2, TableProperties } from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  downloadVehicleReport,
  useVehicleFetch,
  useVehicleLookups,
  useVehicleReport,
  vehicleErrorText,
  type ExportFormat,
  type ReportFilters,
  type ReportKind,
} from "@/lib/api-client/custom-hooks";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { cn } from "@/lib/utils";
import {
  CARD_STATUS_META,
  REPORTS,
  SERVICE_STATUS_LABEL,
  cellText,
  defaultReportFrom,
  fromLocalInput,
  isNumericColumn,
  reportMeta,
  todayIso,
} from "../logic";
import { NativeSelect } from "../parts";
import { PersonPicker } from "../PersonPicker";

const URL_DEFAULTS = {
  report: "availability",
  at: "",
  from: "",
  to: "",
  category: "",
  status: "",
  employee: "",
  type: "",
  service: "",
  branch: "",
  group: "vehicle",
};

/** The address's filters as the server's query (only the ones the report takes). */
export function reportFilters(kind: ReportKind, url: typeof URL_DEFAULTS): ReportFilters {
  const take = new Set(reportMeta(kind).filters);
  const out: ReportFilters = {};
  if (take.has("at")) out.at = url.at ? fromLocalInput(url.at) : undefined;
  if (take.has("range")) {
    out.from = url.from || defaultReportFrom(kind);
    out.to = url.to || todayIso();
  }
  if (take.has("category") && url.category) out.categoryId = Number(url.category);
  if (take.has("status") && url.status) out.status = url.status;
  if (take.has("employee") && url.employee) out.employeeId = Number(url.employee);
  if (take.has("assignmentType") && (url.type === "temporary" || url.type === "permanent"))
    out.assignmentType = url.type;
  if (take.has("maintenanceStatus") && url.service) out.maintenanceStatus = url.service;
  if (take.has("branch") && url.branch) out.branchId = Number(url.branch);
  if (take.has("groupBy")) out.groupBy = url.group === "category" || url.group === "month" ? url.group : "vehicle";
  return out;
}

const LABEL =
  "flex flex-1 basis-40 items-center gap-1.5 text-xs font-semibold text-slate-600 sm:flex-none sm:basis-auto";

/**
 * Company Vehicle -> Reports: one report at a time (picked from a dropdown), its filters, the preview with its totals,
 * and the Excel / PDF the server builds with the HRMS letterhead (the same filters).
 */
export default function ReportsTab() {
  const { toast } = useToast();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const api = useVehicleFetch();
  const meta = reportMeta(url.report);
  const kind = meta.kind;
  const filters = reportFilters(kind, url);
  const report = useVehicleReport(kind, filters);
  const lookups = useVehicleLookups();
  const takesEmployee = meta.filters.includes("employee");
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  const has = (k: (typeof meta.filters)[number]) => meta.filters.includes(k);

  const data = report.data?.kind === kind ? report.data : undefined;
  const columns = data?.columns ?? [];
  const rows = data?.rows ?? [];
  const totals = data?.totals ?? {};
  const hasTotals = Object.keys(totals).length > 0;

  const exportAs = async (fmt: ExportFormat) => {
    setBusy(fmt);
    try {
      await downloadVehicleReport(kind, fmt, filters, api);
    } catch (e) {
      toast({
        title: `Could not export the ${fmt === "xlsx" ? "Excel file" : "PDF"}`,
        description: vehicleErrorText(e, "Something went wrong while building the file."),
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="reports-tab">
      <Card>
        <CardContent className="space-y-3 p-3.5 sm:p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="report-kind" className="text-xs font-semibold text-slate-600">
                Report
              </label>
              <NativeSelect
                id="report-kind"
                value={kind}
                onChange={(v) => setUrl({ report: v })}
                label="Report"
                className="mt-1 block w-full sm:w-72"
                testId="report-kind"
              >
                {REPORTS.map((r) => (
                  <option key={r.kind} value={r.kind}>
                    {r.label}
                  </option>
                ))}
              </NativeSelect>
              <p className="mt-1 text-xs text-slate-500" data-testid="report-hint">
                {meta.hint}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2" {...{ [VIEW_SAFE_ATTR]: "" }}>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => void exportAs("xlsx")}
                disabled={!!busy}
                data-testid="report-export-xlsx"
              >
                {busy === "xlsx" ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <FileSpreadsheet size={14} className="text-emerald-600" />
                )}
                Export Excel
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => void exportAs("pdf")}
                disabled={!!busy}
                data-testid="report-export-pdf"
              >
                {busy === "pdf" ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <FileText size={14} className="text-red-600" />
                )}
                Export PDF
              </Button>
            </div>
          </div>

          <div
            className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3"
            data-testid="report-filters"
          >
            {has("at") && (
              <label className={LABEL}>
                As of
                <Input
                  type="datetime-local"
                  value={url.at}
                  onChange={(e) => setUrl({ at: e.target.value })}
                  className="h-9 w-full rounded-xl text-sm sm:w-52"
                  aria-label="As of"
                  data-testid="report-at"
                />
              </label>
            )}
            {has("range") && (
              <>
                <label className={LABEL}>
                  From
                  <Input
                    type="date"
                    value={url.from || defaultReportFrom(kind)}
                    onChange={(e) => setUrl({ from: e.target.value })}
                    className="h-9 w-full rounded-xl text-sm sm:w-40"
                    data-testid="report-from"
                  />
                </label>
                <label className={LABEL}>
                  To
                  <Input
                    type="date"
                    value={url.to || todayIso()}
                    min={url.from || defaultReportFrom(kind)}
                    onChange={(e) => setUrl({ to: e.target.value })}
                    className="h-9 w-full rounded-xl text-sm sm:w-40"
                    data-testid="report-to"
                  />
                </label>
              </>
            )}
            {has("groupBy") && (
              <NativeSelect
                value={url.group || "vehicle"}
                onChange={(v) => setUrl({ group: v })}
                label="Group by"
                className="flex-1 basis-36 sm:flex-none"
                testId="report-group"
              >
                <option value="vehicle">By vehicle</option>
                <option value="category">By category</option>
                <option value="month">By month</option>
              </NativeSelect>
            )}
            {has("assignmentType") && (
              <NativeSelect
                value={url.type}
                onChange={(v) => setUrl({ type: v })}
                label="Assignment type"
                className="flex-1 basis-36 sm:flex-none"
                testId="report-type"
              >
                <option value="">Temporary and permanent</option>
                <option value="temporary">Temporary trips</option>
                <option value="permanent">Permanent assignments</option>
              </NativeSelect>
            )}
            {has("maintenanceStatus") && (
              <NativeSelect
                value={url.service}
                onChange={(v) => setUrl({ service: v })}
                label="Maintenance status"
                className="flex-1 basis-36 sm:flex-none"
                testId="report-service-status"
              >
                <option value="">Any status</option>
                {(["open", "completed", "cancelled"] as const).map((s) => (
                  <option key={s} value={s}>
                    {SERVICE_STATUS_LABEL[s]}
                  </option>
                ))}
              </NativeSelect>
            )}
            {has("status") && (
              <NativeSelect
                value={url.status}
                onChange={(v) => setUrl({ status: v })}
                label="Availability"
                className="flex-1 basis-36 sm:flex-none"
                testId="report-status"
              >
                <option value="">Any availability</option>
                {(["available", "in_use", "permanent", "service", "overdue", "retired"] as const).map((s) => (
                  <option key={s} value={s}>
                    {CARD_STATUS_META[s].label}
                  </option>
                ))}
              </NativeSelect>
            )}
            {has("category") && (
              <NativeSelect
                value={url.category}
                onChange={(v) => setUrl({ category: v })}
                label="Category"
                className="flex-1 basis-36 sm:flex-none"
                testId="report-category"
              >
                <option value="">All categories</option>
                {(lookups.data?.categories ?? []).map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </NativeSelect>
            )}
            {has("branch") && !lookups.data?.unitScoped && (
              <NativeSelect
                value={url.branch}
                onChange={(v) => setUrl({ branch: v })}
                label="Branch"
                className="flex-1 basis-36 sm:flex-none"
                testId="report-branch"
              >
                <option value="">All branches</option>
                {(lookups.data?.branches ?? []).map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            )}
            {takesEmployee && (
              <div className="min-w-0 flex-1 basis-48 sm:w-60 sm:flex-none">
                <PersonPicker
                  value={url.employee || "all"}
                  onChange={(id) => setUrl({ employee: id === "all" ? "" : id })}
                  allowAll
                  testId="report-employee"
                />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {data && (data.summary.length > 0 || data.filters.length > 0) && (
        <div className="flex flex-wrap items-center gap-2" data-testid="report-summary">
          {data.summary.map((f) => (
            <span
              key={f.label}
              className="inline-flex items-baseline gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs text-slate-600 shadow-sm ring-1 ring-slate-100"
            >
              {f.label}
              <b className="text-sm tabular-nums text-slate-900">
                {cellText({ key: f.label, label: f.label, type: f.format }, f.value)}
              </b>
            </span>
          ))}
          {data.filters.length > 0 && (
            <span className="text-xs text-slate-500" data-testid="report-scope">
              {data.filters.map((f) => `${f.label}: ${f.value}`).join(" · ")}
            </span>
          )}
        </div>
      )}

      <Card data-testid="report-preview">
        <CardContent className="p-0">
          {report.isLoading || (report.isFetching && !data) ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-2/3" />
            </div>
          ) : report.isError ? (
            <p role="alert" className="p-6 text-center text-sm text-red-700" data-testid="report-error">
              {vehicleErrorText(report.error, "The report could not be built.")}
            </p>
          ) : rows.length === 0 ? (
            <div className="p-4">
              <EmptyNote icon={TableProperties} title="Nothing to show for these filters" testId="report-empty" />
            </div>
          ) : (
            // a wide report scrolls inside its card, never the page
            <div className={cn("max-w-full overflow-x-auto", report.isFetching && "opacity-70")}>
              <Table>
                <TableHeader>
                  <TableRow>
                    {columns.map((c, i) => (
                      <TableHead
                        key={c.key}
                        className={cn(
                          "whitespace-nowrap",
                          i === 0 && "pl-4",
                          i === columns.length - 1 && "pr-4",
                          isNumericColumn(c, rows[0]?.[c.key]) && "text-right",
                        )}
                      >
                        {c.label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r, ri) => (
                    <TableRow key={ri} data-testid={`report-row-${ri}`}>
                      {columns.map((c, i) => (
                        <TableCell
                          key={c.key}
                          className={cn(
                            "max-w-[16rem] truncate text-sm",
                            i === 0 && "pl-4 font-medium text-slate-900",
                            i === columns.length - 1 && "pr-4",
                            isNumericColumn(c, r[c.key]) && "text-right tabular-nums",
                          )}
                          title={typeof r[c.key] === "string" ? (r[c.key] as string) : undefined}
                        >
                          {cellText(c, r[c.key])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
                {hasTotals && (
                  <TableFooter>
                    <TableRow data-testid="report-totals">
                      {columns.map((c, i) => (
                        <TableCell
                          key={c.key}
                          className={cn(
                            "text-sm font-bold",
                            i === 0 && "pl-4",
                            i === columns.length - 1 && "pr-4",
                            isNumericColumn(c, rows[0]?.[c.key]) && "text-right tabular-nums",
                          )}
                        >
                          {c.key in totals ? cellText(c, totals[c.key]) : i === 0 ? "Total" : ""}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableFooter>
                )}
              </Table>
            </div>
          )}
          {data && rows.length > 0 && (
            <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500" data-testid="report-count">
              {rows.length} row{rows.length === 1 ? "" : "s"}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
