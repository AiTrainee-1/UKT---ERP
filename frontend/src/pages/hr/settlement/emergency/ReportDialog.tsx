import { useMemo, useState } from "react";
import { FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import type { EmergencyLoan } from "@/lib/api-client/custom-hooks/emergency-loans";
import type { ExportCompany } from "../../attendance/export";
import { MONTH_FULL } from "../shared";
import {
  ALL_MONTHS,
  BASIS_OPTIONS,
  REPORT_COLUMNS,
  STATUS_FILTER_LABEL,
  buildReport,
  countText,
  currentPeriod,
  pageView,
  periodLabel,
  reportRows,
  reportStatusLabel,
  yearOptions,
  type MonthBasis,
  type PageState,
  type ReportState,
  type StatusFilter,
} from "./logic";

const TRIGGER = "h-9";
const STATUS_CHOICES: readonly StatusFilter[] = ["all", "pending", "approved_all", "approved", "closed", "rejected"];

/**
 * The Emergency Term Loan report: the month, the month's basis and the status start from the page and can be changed for
 * the file only (the page's search is kept). Excel or PDF in the Loan & Advance report's frame: the owner's columns, the
 * totals of the money columns, the Final Summary and the signatures (Prepared By, Checked By, HRM, Auditor, MD).
 */
export default function ReportDialog({
  open,
  onClose,
  all,
  page,
  company,
}: {
  /** The page draws the dialog only while it is open, so every opening starts from the page as it is then. */
  open: boolean;
  onClose: () => void;
  all: EmergencyLoan[];
  page: PageState;
  company: ExportCompany;
}) {
  const { toast } = useToast();
  const [r, setR] = useState<ReportState>(() => ({
    period: page.period,
    basis: page.basis,
    status: page.status,
    query: page.query,
  }));
  const [busy, setBusy] = useState<"xlsx" | "pdf" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const patch = (p: Partial<ReportState>) => {
    setR((prev) => ({ ...prev, ...p }));
    setSaved(null);
  };

  const rows = useMemo(() => reportRows(all, r, page.sort), [all, r, page.sort]);
  const monthTotal = useMemo(
    () => pageView(all, { ...r, status: "all", sort: page.sort }).searched.length,
    [all, r, page.sort],
  );
  const years = useMemo(() => yearOptions(all, r.period), [all, r.period]);
  const thisYear = currentPeriod().year;

  const run = async (kind: "xlsx" | "pdf") => {
    if (busy || rows.length === 0) return;
    setBusy(kind);
    try {
      const mod = await import("../export");
      const table = buildReport(rows, r, monthTotal);
      const input = { ...company, table, now: new Date() };
      if (kind === "xlsx") await mod.downloadSettlementExcel(input);
      else await mod.downloadSettlementPdf(input);
      setSaved(mod.exportFileName(table, kind));
    } catch (err) {
      toast({
        title: `Could not export the ${kind === "xlsx" ? "Excel file" : "PDF"}`,
        description: err instanceof Error ? err.message : "Something went wrong while building the file.",
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto" data-view-safe data-testid="etl-report-dialog">
        <DialogHeader>
          <DialogTitle>Export Emergency Term Loan report</DialogTitle>
          <DialogDescription>
            The filters start from the page; change them here for the file only. Excel or PDF, with the totals, the
            Final Summary and the signatures.
          </DialogDescription>
        </DialogHeader>

        <section className="space-y-2" aria-label="What to export">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Month</Label>
              <Select
                value={r.period ? String(r.period.month) : ALL_MONTHS}
                onValueChange={(v) =>
                  patch({ period: v === ALL_MONTHS ? null : { month: Number(v), year: r.period?.year ?? thisYear } })
                }
              >
                <SelectTrigger className={TRIGGER} aria-label="Report month" data-testid="etl-report-month">
                  <SelectValue />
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
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Year</Label>
              <Select
                value={String(r.period?.year ?? thisYear)}
                onValueChange={(v) => r.period && patch({ period: { month: r.period.month, year: Number(v) } })}
                disabled={!r.period}
              >
                <SelectTrigger className={TRIGGER} aria-label="Report year" data-testid="etl-report-year">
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
            </div>
            <div className="space-y-1">
              <Label className="text-xs">In the month</Label>
              <Select value={r.basis} onValueChange={(v) => patch({ basis: v as MonthBasis })} disabled={!r.period}>
                <SelectTrigger className={TRIGGER} aria-label="Which date counts" data-testid="etl-report-basis">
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
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select value={r.status} onValueChange={(v) => patch({ status: v as StatusFilter })}>
                <SelectTrigger className={TRIGGER} aria-label="Report status" data-testid="etl-report-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_CHOICES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s === "all"
                        ? "All statuses"
                        : s === "approved_all"
                          ? "Approved (active and completed)"
                          : STATUS_FILTER_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {r.query.trim() && (
            <p className="text-[11px] text-gray-500" data-testid="etl-report-from-page">
              Also from the page: Search &ldquo;{r.query.trim()}&rdquo;
            </p>
          )}
        </section>

        <p className="text-[11px] text-gray-500">Columns: {REPORT_COLUMNS.map((c) => c.header).join(", ")}.</p>
        <p className="text-xs text-gray-600" data-testid="etl-report-summary">
          <b>{countText(rows.length)}</b> · {reportStatusLabel(r.status)} · {periodLabel(r.period)}
        </p>
        {saved && (
          <p className="text-xs font-medium text-emerald-700" data-testid="etl-report-saved">
            Downloaded {saved}
          </p>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose} disabled={!!busy}>
            Close
          </Button>
          <Button
            variant="outline"
            className="gap-2 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
            onClick={() => run("xlsx")}
            disabled={!!busy || rows.length === 0}
            data-view-safe
            data-testid="etl-report-xlsx"
          >
            {busy === "xlsx" ? <Loader2 size={14} className="animate-spin" /> : <FileSpreadsheet size={14} />} Excel
          </Button>
          <Button
            className="gap-2"
            onClick={() => run("pdf")}
            disabled={!!busy || rows.length === 0}
            data-view-safe
            data-testid="etl-report-pdf"
          >
            {busy === "pdf" ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />} PDF
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
