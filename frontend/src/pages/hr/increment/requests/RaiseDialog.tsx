import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, Info, Loader2, Send, ShieldCheck, UserCheck } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import SalarySplitFields from "@/components/SalarySplitFields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useListDepartments, useListEmployeesLite } from "@/lib/api-client";
import { useListDesignations } from "@/lib/api-client/custom-hooks";
import { inCategory } from "@/lib/departments";
import {
  EMPTY_PRODUCTION_SPLIT,
  OTHERS_LABEL,
  SHIFT_SALARY_LABEL,
  productionSplitOrDefault,
  type ProductionSplitKey,
} from "@/lib/production-split";
import { EMPTY_SPLIT, defaultSplit, splitFromBreakup, type SplitKey, type SplitValues } from "@/lib/salary-split";
import { cn } from "@/lib/utils";
import { errorMessage } from "../../compensation/logic";
import { formatDate } from "../../career/dates";
import {
  useCreateRevision,
  useRevisionCheck,
  useSubmitRevision,
  useUpdateRevision,
  type Revision,
  type RevisionKind,
  type RevisionType,
} from "./api";
import {
  EMPTY_FORM,
  KIND_META,
  TYPE_OPTIONS,
  changeOf,
  changeText,
  formAmount,
  formFromRevision,
  laterDate,
  raisePayload,
  raiseProblems,
  rupees,
  unitSuffix,
  type RaiseForm,
} from "./logic";
import ProductionSplitFields from "./ProductionSplitFields";

const KEEP = "keep";

type OrgDepartment = { id: number; name: string; category?: string | null };
type OrgDesignation = { id: number; title: string; category?: string | null };

/**
 * Raise a salary change (or edit a draft): the employee, what changes, from when and why. The approver is shown before
 * anything is sent; when there is none (no Department Head / no Factory Manager) the request cannot be sent. "Send for
 * approval" e-mails / WhatsApps the approver a secure link; "Save as draft" keeps it here to finish later.
 */
export default function RaiseDialog({
  kind,
  open,
  onClose,
  employeeId: presetEmployee,
  draft,
}: {
  kind: RevisionKind;
  open: boolean;
  onClose: () => void;
  /** An employee picked already (?employee= in the address, a "give an increment" jump). */
  employeeId?: number | null;
  /** A draft to edit (its employee cannot change). */
  draft?: Revision | null;
}) {
  const meta = KIND_META[kind];
  const { toast } = useToast();
  const [form, setForm] = useState<RaiseForm>(EMPTY_FORM);
  const [tried, setTried] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(draft ? formFromRevision(draft) : { ...EMPTY_FORM, employeeId: presetEmployee ?? null });
    setTried(false);
    setServerError(null);
  }, [open, draft, presetEmployee]);

  const employees = useListEmployeesLite({ status: "active", employmentType: kind }, { enabled: open && !draft });
  const check = useRevisionCheck(kind, open ? form.employeeId : null);
  const { data: departments } = useListDepartments();
  const { data: designations } = useListDesignations();
  const create = useCreateRevision(kind);
  const update = useUpdateRevision(kind);
  const submitDraft = useSubmitRevision(kind);
  const busy = create.isPending || update.isPending || submitDraft.isPending;

  const info = check.data;
  const current = info?.employee.currentAmount ?? null;
  const production = kind === "production";
  const currentSplit = useMemo(
    () => (production ? null : splitFromBreakup((info?.employee.currentSplit ?? null) as never)),
    [info, production],
  );
  // production (owner 2026-12-05): the current Per-Day Shift Salary + Others (nothing recorded = the whole rate)
  const currentProduction = useMemo(
    () => (production ? productionSplitOrDefault(info?.employee.currentSplit ?? null, current) : null),
    [info, production, current],
  );
  // the open request is this draft itself while editing: that is not a reason to refuse
  const blocked =
    info?.problem && !(draft && info.openRequest?.id === draft.id && info.problemCode === "open_request")
      ? info.problem
      : null;
  const minDate = laterDate(info?.earliestEffectiveDate, info?.lastEffectiveDate);
  const ctx = {
    kind,
    currentAmount: current,
    currentSplit,
    currentProduction,
    currentDepartmentId: info?.employee.departmentId ?? null,
    currentDesignationId: info?.employee.designationId ?? null,
    minDate,
    blocked,
  };
  const problems = raiseProblems(form, ctx);
  const shown = (k: keyof typeof problems) => (tried ? problems[k] : undefined);
  const amountText = formAmount(form, current, kind);
  const change = changeOf(current, amountText);

  // production: the new parts start from the current ones (a new raise, once the employee is checked)
  useEffect(() => {
    if (!production || draft || !currentProduction) return;
    setForm((f) =>
      f.employeeId === info?.employee.id && !f.production.shiftSalary.trim()
        ? { ...f, production: currentProduction }
        : f,
    );
  }, [production, draft, currentProduction, info]);

  const set = <K extends keyof RaiseForm>(k: K, v: RaiseForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setServerError(null);
  };
  const seedSplit = (amount: string): SplitValues => defaultSplit(amount) ?? EMPTY_SPLIT;
  const toggleSplit = (on: boolean) => set("split", on ? seedSplit(amountText) : null);
  const setSplitField = (key: SplitKey, value: string) =>
    setForm((f) => ({ ...f, split: { ...(f.split ?? EMPTY_SPLIT), [key]: value } }));
  const setProductionField = (key: ProductionSplitKey, value: string) => {
    setForm((f) => ({ ...f, production: { ...(f.production ?? EMPTY_PRODUCTION_SPLIT), [key]: value } }));
    setServerError(null);
  };

  const kindDepartments = useMemo(
    () => inCategory((departments ?? []) as OrgDepartment[], kind).sort((a, b) => a.name.localeCompare(b.name)),
    [departments, kind],
  );
  const kindDesignations = useMemo(
    () => inCategory((designations ?? []) as OrgDesignation[], kind).sort((a, b) => a.title.localeCompare(b.title)),
    [designations, kind],
  );

  const send = async (submit: boolean) => {
    setTried(true);
    setServerError(null);
    // a draft may be saved while the approver is still missing; sending needs everything
    const blocking = Object.entries(problems).find(([k, v]) => v && (submit || k !== "approver"))?.[1];
    if (blocking) return;
    try {
      let saved: Revision;
      if (draft) {
        saved = await update.mutateAsync({
          id: draft.id,
          body: raisePayload(form, ctx, { submit: false, withEmployee: false }),
        });
        if (submit) saved = await submitDraft.mutateAsync(draft.id);
      } else {
        saved = await create.mutateAsync(raisePayload(form, ctx, { submit, withEmployee: true }));
      }
      toast({
        title:
          saved.status === "pending"
            ? `Sent to ${saved.approver?.name ?? "the approver"} for approval`
            : "Saved as a draft",
        description:
          saved.status === "pending"
            ? "The salary changes only after the approver approves it through the secure link."
            : "Nothing changes and nobody is asked yet. Send it for approval when it is ready.",
      });
      onClose();
    } catch (e) {
      setServerError(errorMessage(e, "The request could not be saved. Check your connection and try again."));
    }
  };

  const employeeName = draft?.employee.name ?? info?.employee.name ?? "";
  const word = production ? "shift salary" : "salary";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto" data-testid="raise-dialog">
        <DialogHeader>
          <DialogTitle>{draft ? "Edit draft" : `Raise a ${meta.short.toLowerCase()} salary change`}</DialogTitle>
          <DialogDescription>
            {meta.approverRule} Nothing changes until it is approved through the secure link sent to the approver.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* the employee */}
          <div className="space-y-1.5">
            <Label className="text-xs">Employee</Label>
            {draft ? (
              <p className="text-sm font-semibold text-slate-900" data-testid="raise-employee-fixed">
                {draft.employee.name}{" "}
                <span className="font-mono text-xs text-muted-foreground">{draft.employee.code}</span>
              </p>
            ) : (
              <EmployeeSearchSelect
                employees={employees.data}
                value={form.employeeId ? String(form.employeeId) : ""}
                onChange={(v) => setForm({ ...EMPTY_FORM, employeeId: v ? Number(v) : null })}
                placeholder={employees.isLoading ? "Loading employees…" : "Search by employee code or name…"}
                dataTestId="raise-employee"
              />
            )}
            {shown("employeeId") && <p className="text-xs text-red-600">{problems.employeeId}</p>}
          </div>

          {form.employeeId == null && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="raise-pick-first">
              <ShieldCheck size={13} aria-hidden /> Pick the employee: their current {word}, who approves and the
              earliest date allowed are shown here.
            </p>
          )}
          {form.employeeId != null && check.isLoading && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="raise-checking">
              <Loader2 size={14} className="animate-spin" aria-hidden /> Checking the employee and who approves…
            </p>
          )}
          {form.employeeId != null && check.isError && (
            <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
              {errorMessage(check.error, "The employee could not be checked. Try again.")}
            </p>
          )}

          {info && (
            <>
              <div
                className="grid gap-3 rounded-xl border bg-slate-50/60 p-3 sm:grid-cols-2"
                data-testid="raise-current"
              >
                <div className="min-w-0">
                  <p className="text-[11px] text-muted-foreground">Now</p>
                  <p className="text-lg font-bold tabular-nums text-slate-900" data-testid="raise-current-amount">
                    {rupees(current)}
                    <span className="text-xs font-normal text-muted-foreground">
                      {unitSuffix(meta.unit) || " a month"}
                    </span>
                  </p>
                  {currentProduction && (
                    <p className="text-[11px] tabular-nums text-muted-foreground" data-testid="raise-current-split">
                      {SHIFT_SALARY_LABEL} {rupees(Number(currentProduction.shiftSalary))} + {OTHERS_LABEL}{" "}
                      {rupees(Number(currentProduction.others))}
                    </p>
                  )}
                  <p className="truncate text-xs text-muted-foreground">
                    {[info.employee.designation, info.employee.department].filter(Boolean).join(" · ") || "—"}
                  </p>
                </div>
                {info.approver ? (
                  <div className="flex min-w-0 items-start gap-2" data-testid="raise-approver">
                    <UserCheck size={16} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden />
                    <div className="min-w-0">
                      <p className="text-[11px] text-muted-foreground">Approves ({info.approver.roleLabel})</p>
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {info.approver.name} <span className="font-mono text-xs font-normal">{info.approver.code}</span>
                      </p>
                      {(!info.approver.hasEmail || !info.approver.hasPhone) && (
                        <p className="text-[11px] text-amber-700" data-testid="raise-approver-contact">
                          {!info.approver.hasEmail && !info.approver.hasPhone
                            ? "No email address or phone on their profile."
                            : !info.approver.hasEmail
                              ? "No email address on their profile: the link goes by WhatsApp only."
                              : "No phone on their profile: the link goes by email only."}
                        </p>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>

              {blocked && (
                <div
                  className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"
                  role="alert"
                  data-testid="raise-blocked"
                >
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
                  <span>{blocked}</span>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="raise-type" className="text-xs">
                    Type of change
                  </Label>
                  <Select value={form.type} onValueChange={(v) => set("type", v as RevisionType)}>
                    <SelectTrigger id="raise-type" className="h-10" data-testid="raise-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {TYPE_OPTIONS.map((t) => (
                        <SelectItem key={t.value} value={t.value}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground">
                    {TYPE_OPTIONS.find((t) => t.value === form.type)?.help}
                  </p>
                </div>
                {!production && (
                  <div className="space-y-1.5">
                    <Label htmlFor="raise-by" className="text-xs">
                      Enter the change as
                    </Label>
                    <Select value={form.by} onValueChange={(v) => set("by", v as RaiseForm["by"])}>
                      <SelectTrigger id="raise-by" className="h-10" data-testid="raise-by">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="amount">The new {word}</SelectItem>
                        <SelectItem value="percent">A percentage of the current {word}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              {form.type === "promotion" && (
                <div className="grid gap-3 sm:grid-cols-2" data-testid="raise-promotion">
                  <div className="space-y-1.5">
                    <Label htmlFor="raise-designation" className="text-xs">
                      New designation
                    </Label>
                    <Select
                      value={form.newDesignationId || KEEP}
                      onValueChange={(v) => set("newDesignationId", v === KEEP ? "" : v)}
                    >
                      <SelectTrigger id="raise-designation" className="h-10" data-testid="raise-designation">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={KEEP}>Keep current ({info.employee.designation ?? "none"})</SelectItem>
                        {kindDesignations.map((d) => (
                          <SelectItem key={d.id} value={String(d.id)}>
                            {d.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="raise-department" className="text-xs">
                      New department
                    </Label>
                    <Select
                      value={form.newDepartmentId || KEEP}
                      onValueChange={(v) => set("newDepartmentId", v === KEEP ? "" : v)}
                    >
                      <SelectTrigger id="raise-department" className="h-10" data-testid="raise-department">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={KEEP}>Keep current ({info.employee.department ?? "none"})</SelectItem>
                        {kindDepartments.map((d) => (
                          <SelectItem key={d.id} value={String(d.id)}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {shown("promotion") && <p className="text-xs text-red-600 sm:col-span-2">{problems.promotion}</p>}
                </div>
              )}

              {production ? (
                <div className="space-y-2" data-testid="raise-production">
                  <ProductionSplitFields
                    values={form.production}
                    onChange={setProductionField}
                    showErrors={tried}
                    labelPrefix="New "
                    idPrefix="raise-psplit"
                    testId="raise-psplit"
                  />
                  <div
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl border border-dashed px-3 py-2"
                    data-testid="raise-preview"
                  >
                    <p className="text-[11px] text-muted-foreground">
                      New Overall Shift Salary{" "}
                      <span className="text-sm font-semibold tabular-nums text-slate-900">
                        {amountText ? rupees(Number(amountText)) : "—"}
                        {amountText && unitSuffix(meta.unit)}
                      </span>
                    </p>
                    {change && (
                      <p
                        className={cn(
                          "text-[11px] font-semibold tabular-nums",
                          change.amount > 0
                            ? "text-emerald-700"
                            : change.amount < 0
                              ? "text-red-600"
                              : "text-muted-foreground",
                        )}
                        data-testid="raise-change"
                      >
                        {change.amount === 0
                          ? "No change in the Overall Shift Salary"
                          : `${changeText(change.amount, change.percent)} on ${rupees(current)}`}
                      </p>
                    )}
                  </div>
                  {shown("split") && (
                    <p className="text-xs text-red-600" data-testid="raise-split-error">
                      {problems.split}
                    </p>
                  )}
                  {shown("newAmount") && (
                    <p className="text-xs text-red-600" data-testid="raise-amount-error">
                      {problems.newAmount}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      {form.by === "percent" ? (
                        <>
                          <Label htmlFor="raise-percent" className="text-xs">
                            Percentage (%)
                          </Label>
                          <Input
                            id="raise-percent"
                            type="text"
                            inputMode="decimal"
                            value={form.percent}
                            onChange={(e) => set("percent", e.target.value)}
                            placeholder="10"
                            data-testid="raise-percent"
                          />
                        </>
                      ) : (
                        <>
                          <Label htmlFor="raise-amount" className="text-xs">
                            New {meta.amountLabel.toLowerCase()} (₹)
                          </Label>
                          <Input
                            id="raise-amount"
                            type="text"
                            inputMode="decimal"
                            value={form.newAmount}
                            onChange={(e) => set("newAmount", e.target.value)}
                            data-testid="raise-amount"
                          />
                        </>
                      )}
                      {shown("newAmount") && <p className="text-xs text-red-600">{problems.newAmount}</p>}
                    </div>
                    <div
                      className="flex flex-col justify-end rounded-xl border border-dashed px-3 py-2"
                      data-testid="raise-preview"
                    >
                      <p className="text-[11px] text-muted-foreground">New {word}</p>
                      <p className="text-sm font-semibold tabular-nums text-slate-900">
                        {amountText ? rupees(Number(amountText)) : "—"}
                        {amountText && unitSuffix(meta.unit)}
                      </p>
                      {change && (
                        <p
                          className={cn(
                            "text-[11px] font-semibold tabular-nums",
                            change.amount > 0
                              ? "text-emerald-700"
                              : change.amount < 0
                                ? "text-red-600"
                                : "text-muted-foreground",
                          )}
                          data-testid="raise-change"
                        >
                          {change.amount === 0 ? "No change in the amount" : changeText(change.amount, change.percent)}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={form.split !== null}
                        onCheckedChange={(c) => toggleSplit(c === true)}
                        data-testid="raise-split-toggle"
                      />
                      Set the split by hand
                    </label>
                    {form.split === null ? (
                      <p className="text-[11px] text-muted-foreground">
                        Not set: the current split is kept in proportion (each portion stays 50% of the new salary).
                      </p>
                    ) : (
                      <SalarySplitFields
                        total={amountText}
                        values={form.split}
                        onChange={setSplitField}
                        onReset={() => set("split", defaultSplit(amountText) ?? EMPTY_SPLIT)}
                      />
                    )}
                    {shown("split") && (
                      <p className="text-xs text-red-600" data-testid="raise-split-error">
                        {problems.split}
                      </p>
                    )}
                  </div>
                </>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="raise-date" className="text-xs">
                    Effective date
                  </Label>
                  <Input
                    id="raise-date"
                    type="date"
                    min={minDate ?? undefined}
                    value={form.effectiveDate}
                    onChange={(e) => set("effectiveDate", e.target.value)}
                    data-testid="raise-date"
                  />
                  {shown("effectiveDate") && <p className="text-xs text-red-600">{problems.effectiveDate}</p>}
                </div>
                <p className="flex items-start gap-1.5 self-end text-[11px] leading-snug text-muted-foreground">
                  <CalendarClock size={13} className="mt-px shrink-0" aria-hidden />
                  <span>
                    {kind === "production"
                      ? "Takes effect from the pay week holding this date and every later week."
                      : "Takes effect for the whole payroll month holding this date and every later month."}
                    {minDate ? ` The earliest date allowed is ${formatDate(minDate)}.` : ""} A finalized period never
                    changes.
                  </span>
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="raise-reason" className="text-xs">
                  Reason
                </Label>
                <Textarea
                  id="raise-reason"
                  rows={2}
                  maxLength={1000}
                  value={form.reason}
                  onChange={(e) => set("reason", e.target.value)}
                  placeholder="Why this change? The approver reads it."
                  data-testid="raise-reason"
                />
                {shown("reason") && <p className="text-xs text-red-600">{problems.reason}</p>}
              </div>
            </>
          )}

          {serverError && (
            <p
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
              role="alert"
              data-testid="raise-error"
            >
              {serverError}
            </p>
          )}
          {info && !blocked && (
            <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
              <Info size={13} className="mt-px shrink-0" aria-hidden />
              {employeeName ? `${employeeName}'s ` : "The "}
              {word} changes only once {info.approver?.name ?? "the approver"} approves; it is then shown on the profile
              and used by payroll from the effective date.
            </p>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Close
          </Button>
          <Button
            variant="outline"
            onClick={() => void send(false)}
            disabled={busy || !info}
            data-testid="raise-save-draft"
          >
            {draft ? "Save draft" : "Save as draft"}
          </Button>
          <Button
            onClick={() => void send(true)}
            disabled={busy || !info || !!blocked}
            className="gap-1.5"
            data-testid="raise-send"
          >
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Send size={14} aria-hidden />}
            Send for approval
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
