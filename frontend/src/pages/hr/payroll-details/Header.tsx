import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSearch,
  Loader2,
  Lock,
  PauseCircle,
  PlayCircle,
  ReceiptText,
  RefreshCw,
  Settings as SettingsIcon,
  Phone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, BusyIcon, Chip, PayStatusChip } from "@/components/payroll/kit/parts";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import { ago, dateShort, dateTime } from "@/components/payroll/kit/format";
import { canApprove, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  downloadDocumentPdf,
  previewDocumentPdf,
  type PayrollDetails,
  type PayrollKind,
} from "@/lib/api-client/custom-hooks";
import { Gate } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { coverageLines } from "../production-payroll/coverage";
import type { Accent } from "./accent";
import { CasualLeaveCard } from "./CasualLeaveCard";
import type { DetailsWorkflow } from "./use-workflow";

const titleCase = (text: string): string => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

/** Where the "Settings" button goes: the Settings tab that holds this kind of payroll's rules. */
export const settingsPathFor = (kind: PayrollKind): string =>
  kind === "production" ? "/hr/settings?tab=production_payroll" : "/hr/settings?tab=payroll";

/**
 * The top of the page: the way back, the way along (Previous / Next payroll of the same period), who this payroll is
 * for, what state it is in and when it was computed, and everything that can be done with it (mark paid, the payslip,
 * export, the Settings behind it).
 */
export function DetailsHeader({
  details,
  kind,
  accent,
  switching,
  backLabel,
  onBack,
  onNeighbour,
  onMarkPaid,
  markingPaid,
  onRefresh,
  refreshing,
  exportItems,
  workflow,
}: {
  details: PayrollDetails;
  kind: PayrollKind;
  accent: Accent;
  /** The next payroll is loading: the actions would act on the wrong one. */
  switching: boolean;
  backLabel: string;
  onBack: () => void;
  onNeighbour: (payrollId: number) => void;
  onMarkPaid: () => void;
  markingPaid: boolean;
  onRefresh: () => void;
  refreshing: boolean;
  exportItems: ExportItem[];
  /** Staff month workflow (2026-11-10): Hold / Unhold beside Mark as Cleared, and the month's lock. */
  workflow?: DetailsWorkflow;
}) {
  const { employee, period, neighbours } = details;
  const { user } = useAuth();
  const pending = details.status === "pending";
  const wf = workflow?.applies ? workflow : null;
  // production (2026-11-16): the pay period's lock, New Joiners and payment status (no Hold)
  const prod = workflow?.production ? workflow : null;
  const flags = wf ?? prod;
  // Mark as Cleared is an approval of its own (a View-only role still sees it disabled, a finalized month as before)
  const mayMarkCleared = prod?.markCleared ?? canApprove(user, "payroll_mark_cleared");
  const locked = !!flags?.locked;
  const lockedText = prod
    ? "This pay period is finalized (Payroll Done): nothing on it can change"
    : "This month is finalized (Payroll Done): nothing on it can change";
  const computed = details.generatedAt;
  const regenerated = !!details.firstGeneratedAt && details.firstGeneratedAt !== details.generatedAt;
  // production, after a pay-cycle change: the days this payroll pays, and the ones another payroll already paid
  const coverage = kind === "production" ? coverageLines(details.coverage) : null;

  // While the next payroll loads the page is inert, which drops the keyboard focus from the button that was pressed:
  // give it back once the new payroll is in, so a reviewer can keep pressing Next without reaching for the mouse.
  const prevButton = useRef<HTMLButtonElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const pressed = useRef<"prev" | "next" | null>(null);
  useEffect(() => {
    if (switching || !pressed.current) return;
    const which = pressed.current;
    pressed.current = null;
    const frame = requestAnimationFrame(() => (which === "next" ? nextButton : prevButton).current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [switching, details.payrollId]);

  return (
    <header
      className="clay-card relative overflow-hidden rounded-2xl border border-slate-100 p-4 pt-5 sm:p-5 sm:pt-6"
      data-testid="pd-header"
    >
      <span className={cn("absolute inset-x-0 top-0 h-1", accent.bar)} aria-hidden="true" data-testid="pd-header-bar" />
      {/* Top row (owner 2026-12-02): the navigation on the left (Back, where this payroll stands, Previous / Next as
          arrows) and every action on the right. The actions take the width that is left and only the buttons that
          really do not fit move down, inside it: the row never drops as a whole and leaves the top empty. */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start print:hidden" data-testid="pd-top-right">
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" className="h-9 shrink-0 gap-2" onClick={onBack} data-testid="pd-back">
            <ArrowLeft size={14} /> {backLabel}
          </Button>
          <div className="flex shrink-0 items-center gap-1.5" role="group" aria-label="Move between payrolls">
            <span className="text-xs font-medium tabular-nums text-muted-foreground" data-testid="pd-position">
              {neighbours.position} of {neighbours.total}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-9 w-9 px-0"
              aria-label="Previous payroll"
              title="Previous payroll"
              ref={prevButton}
              disabled={neighbours.previousId === null || switching}
              onClick={() => {
                if (neighbours.previousId === null) return;
                pressed.current = "prev";
                onNeighbour(neighbours.previousId);
              }}
              data-testid="pd-prev"
            >
              <ChevronLeft size={15} />
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 w-9 px-0"
              aria-label="Next payroll"
              title="Next payroll"
              ref={nextButton}
              disabled={neighbours.nextId === null || switching}
              onClick={() => {
                if (neighbours.nextId === null) return;
                pressed.current = "next";
                onNeighbour(neighbours.nextId);
              }}
              data-testid="pd-next"
            >
              <ChevronRight size={15} />
            </Button>
          </div>
        </div>
        <div
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2 lg:justify-end print:hidden"
          data-testid="pd-actions"
        >
          {employee.phone && <PhoneButton phone={employee.phone} name={employee.name} />}
          {pending && mayMarkCleared && (
            <span title={locked ? lockedText : undefined}>
              <Button
                size="sm"
                className="h-9 gap-2 bg-emerald-600 bg-none text-white hover:bg-emerald-700"
                disabled={switching || markingPaid || locked}
                onClick={onMarkPaid}
                title="Update this payroll's status to Cleared"
                data-testid="pd-mark-paid"
              >
                <BusyIcon busy={markingPaid} icon={CheckCircle2} /> Mark as Cleared
              </Button>
            </span>
          )}
          {wf && !wf.parked && !wf.releasedFrom && (
            <span title={wf.holdBlocked || undefined}>
              <Button
                size="sm"
                variant="outline"
                className={cn(
                  "h-9 gap-2 font-semibold",
                  wf.onHold
                    ? "border-sky-200 text-sky-700 hover:bg-sky-50"
                    : "border-amber-300 text-amber-800 hover:bg-amber-50",
                )}
                disabled={switching || wf.busy || !!wf.holdBlocked}
                onClick={() => void wf.toggleHold()}
                title={
                  wf.onHold
                    ? "Take the hold off: back on This Month and in the bank file, from this month on"
                    : "Hold this salary until you press Unhold: off This Month, the statement and the bank file"
                }
                data-testid="pd-hold"
                data-on-hold={wf.onHold ? "true" : "false"}
              >
                <BusyIcon busy={wf.busy} icon={wf.onHold ? PlayCircle : PauseCircle} />
                {wf.onHold ? "Unhold" : "Hold"}
              </Button>
            </span>
          )}
          <Gate k="salary_slip">
            <PayslipMenu details={details} disabled={switching} />
          </Gate>
          <ExportMenu items={exportItems} disabled={switching} />
          <Button asChild variant="outline" size="sm" className="h-9 gap-2">
            <Link href={settingsPathFor(kind)} data-testid="pd-settings-link">
              <SettingsIcon size={14} /> Settings
            </Link>
          </Button>
        </div>
      </div>

      {/* the employee on the left, (staff) the small Casual Leave card on the right edge */}
      <div className="mt-5 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-3 sm:gap-4">
          <Avatar name={employee.name} size={56} className="text-base" />
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-baseline gap-x-2 text-xl font-black text-gray-900 sm:text-2xl">
              <span data-testid="pd-employee-name">{employee.name}</span>
              <span className="font-mono text-sm font-semibold text-muted-foreground" data-testid="pd-employee-code">
                {employee.code}
              </span>
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="pd-chips">
              {employee.department && <Chip>{employee.department}</Chip>}
              {employee.designation && <Chip>{employee.designation}</Chip>}
              {employee.employmentType && <Chip tone="accent">{titleCase(employee.employmentType)}</Chip>}
              {employee.branch && <Chip>{employee.branch}</Chip>}
              {kind === "production" && (employee.payCycle || period.cycleLabel) && (
                <Chip tone="caution">{period.cycleLabel ?? titleCase(employee.payCycle ?? "")} cycle</Chip>
              )}
              {details.kind === "legacy_session" && <Chip tone="neutral">Legacy session payroll</Chip>}
              {employee.status && employee.status !== "active" && (
                <Chip tone="danger">{titleCase(employee.status)} employee</Chip>
              )}
              <Chip tone="info" title="The period this payroll pays for" className="font-bold">
                {period.label}
              </Chip>
              <span data-testid="pd-status">
                <PayStatusChip status={details.status} />
              </span>
              {wf?.onHold && (
                <Chip
                  tone="warning"
                  className="font-bold"
                  title="Held until Unhold: not on This Month or in the bank file"
                >
                  <span data-testid="pd-on-hold">On hold</span>
                </Chip>
              )}
              {flags?.parked && (
                <Chip
                  tone="info"
                  title={
                    prod
                      ? "Waiting in New Joiners on the cycle page: add them to the payroll there"
                      : "Add them to the payroll on Payroll > New Joiners"
                  }
                >
                  <span data-testid="pd-new-joiner">
                    {prod ? "In New Joiners: not in the payroll yet" : "New joiner: not in the payroll yet"}
                  </span>
                </Chip>
              )}
              {wf?.releasedFrom && <Chip tone="success">Paid separately</Chip>}
              {flags?.paidAt && (
                <Chip
                  tone="success"
                  title={prod ? "The pay period was marked as paid" : "Paid as the employee sees it"}
                >
                  <span data-testid="pd-paid">Paid {dateShort(flags.paidAt.slice(0, 10))}</span>
                </Chip>
              )}
              {locked && (
                <Chip
                  tone="accent"
                  icon={Lock}
                  title={
                    prod
                      ? "Payroll Done: this pay period is locked for good"
                      : "Payroll Done: this month is locked for good"
                  }
                >
                  <span data-testid="pd-locked">{prod ? "Period finalized" : "Month finalized"}</span>
                </Chip>
              )}
            </div>
            <p
              className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
              data-testid="pd-computed"
            >
              <span>
                Last computed <strong className="font-semibold text-slate-700">{dateTime(computed)}</strong>
                {computed ? ` (${ago(computed)})` : ""}
              </span>
              {regenerated && <span>· first generated {dateTime(details.firstGeneratedAt)}</span>}
              {details.slipNumber && <span>· payslip {details.slipNumber}</span>}
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                aria-label="Refresh this payroll's details"
                title="Load this payroll's details again"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-60 print:hidden"
                data-testid="pd-refresh"
              >
                <RefreshCw size={11} className={cn(refreshing && "animate-spin")} /> Refresh
              </button>
            </p>
            {coverage && (
              <div className="mt-2 space-y-0.5 text-xs" data-testid="pd-coverage">
                {coverage.paid && (
                  <p className="flex items-start gap-1.5 font-semibold text-sky-800">
                    <CalendarClock size={13} className="mt-px shrink-0" />
                    <span>{coverage.paid}</span>
                  </p>
                )}
                {coverage.catchUp.map((line) => (
                  <p key={line} className="pl-5 font-semibold text-violet-700">
                    {line}
                  </p>
                ))}
                <p className="pl-5 text-muted-foreground">
                  {coverage.paid
                    ? "The employee changed pay cycle: days another payroll paid are not paid again."
                    : "The employee changed pay cycle: days no payroll paid are added to this one."}
                </p>
              </div>
            )}
          </div>
        </div>
        {kind === "staff" && details.casualLeave && (
          <CasualLeaveCard cl={details.casualLeave} monthName={period.label.split(" ")[0] || "this month"} />
        )}
      </div>
    </header>
  );
}

/** The employee's phone number as a big button beside Mark as Cleared: a click copies it, so HR can paste it into a dialler. */
function PhoneButton({ phone, name }: { phone: string; name: string }) {
  const { toast } = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(phone);
      toast({ title: "Phone number copied", description: `${name}: ${phone}` });
    } catch {
      toast({ title: "Could not copy the number", description: phone, variant: "destructive" });
    }
  };
  return (
    <span data-view-safe>
      <Button
        type="button"
        variant="outline"
        className="h-9 gap-2 rounded-xl border-sky-200 bg-sky-50 px-3.5 text-sm font-bold text-sky-800 hover:bg-sky-100"
        onClick={() => void copy()}
        title={`${name}'s phone number: click to copy it`}
        data-testid="pd-phone"
      >
        <Phone size={16} />
        <span className="tabular-nums" data-testid="pd-employee-phone">
          {phone}
        </span>
      </Button>
    </span>
  );
}

/** View or download the payroll's stored payslip; switched off, with the reason on hover, when none was stored. */
function PayslipMenu({ details, disabled }: { details: PayrollDetails; disabled: boolean }) {
  const { token } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState<"view" | "download" | null>(null);
  const slipId = details.slipId;

  const run = async (mode: "view" | "download") => {
    if (!slipId) return;
    setBusy(mode);
    try {
      const url = `/api/salary-slips/${slipId}/pdf`;
      if (mode === "view") await previewDocumentPdf(url, () => token);
      else await downloadDocumentPdf(url, () => token);
    } catch (err) {
      toast({
        title: "Failed to generate PDF",
        description: err instanceof Error ? err.message : undefined,
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const trigger = (
    <Button
      variant="outline"
      size="sm"
      className="h-9 gap-2"
      disabled={disabled || !slipId || !!busy}
      aria-label={slipId ? "Payslip" : "Payslip (not available)"}
      data-testid="pd-payslip-menu"
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : <ReceiptText size={14} />}
      Payslip
      <ChevronDown size={13} className="opacity-60" />
    </Button>
  );

  if (!slipId) {
    return (
      <span title="No payslip was stored for this payroll yet" data-testid="pd-payslip-unavailable">
        {trigger}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onSelect={() => void run("view")} data-testid="pd-payslip-view">
          <FileSearch size={14} /> View PDF
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run("download")} data-testid="pd-payslip-download">
          <Download size={14} /> Download PDF
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
