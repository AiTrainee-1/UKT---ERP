import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, CircleSlash, History, UserRound } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import { Button } from "@/components/ui/button";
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
import { useListEmployeesLite } from "@/lib/api-client";
import {
  useCreateEmergencyLoan,
  useEmergencyEligibility,
  useUpdateEmergencyLoan,
  type EmergencyEligibility,
  type EmergencyLoan,
  type EmergencyLoanDetail,
  type EmergencyLoanRules,
} from "@/lib/api-client/custom-hooks/emergency-loans";
import { cn } from "@/lib/utils";
import { formatDate, formatMoney, monthLabel } from "../shared";
import {
  DEFAULT_RULES,
  NOTES_MAX,
  PURPOSE_MAX,
  STATUS_LABEL,
  describeSchedule,
  emptyLoanForm,
  errorFieldOf,
  formPreview,
  loanFormOf,
  loanPayload,
  loanProblems,
  monthsText,
  refusalOf,
  startChoices,
  startOfForm,
  ymOf,
  ymValue,
  type LoanErrors,
  type LoanForm,
} from "./logic";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The loan being edited (a waiting one); absent = a new loan. */
  loan?: EmergencyLoan | null;
  /** The rules in force (from the list) while the employee's own are not read. */
  rules?: EmergencyLoanRules | null;
  onSaved?: (saved: EmergencyLoanDetail) => void;
};

function FieldError({ id, text }: { id: string; text?: string }) {
  if (!text) return null;
  return (
    <p id={id} role="alert" className="text-xs font-medium text-red-600">
      {text}
    </p>
  );
}

/** Who the loan is for, the rules' checks on them, and their earlier Emergency Term Loans. */
function EligibilityCard({ e }: { e: EmergencyEligibility }) {
  const emp = e.employee;
  const kind = emp.type === "production" ? "Production" : emp.type === "staff" ? "Staff" : null;
  return (
    <div className="space-y-2" data-testid="etl-eligibility">
      <div className="space-y-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5" data-testid="etl-eligibility-employee">
          <UserRound size={13} className="shrink-0 text-slate-400" aria-hidden />
          <b className="text-slate-900">
            {emp.code} · {emp.name}
          </b>
          {[emp.designation, emp.department, emp.branch, kind].filter(Boolean).map((part) => (
            <span key={part}>· {part}</span>
          ))}
        </p>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 sm:grid-cols-3">
          <div>
            <dt className="text-[11px] text-slate-400">Monthly salary</dt>
            <dd className="font-semibold text-slate-800">
              {emp.monthlySalary != null ? formatMoney(emp.monthlySalary) : "-"}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-slate-400">Joined</dt>
            <dd className="font-semibold text-slate-800">
              {emp.joinDate ? formatDate(emp.joinDate) : "-"}
              {emp.serviceMonths != null ? ` (${monthsText(emp.serviceMonths)})` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] text-slate-400">Bank account</dt>
            <dd className={cn("font-semibold", emp.bankAccount && emp.bankIfsc ? "text-slate-800" : "text-amber-700")}>
              {emp.bankAccount && emp.bankIfsc ? "On file" : "Missing"}
            </dd>
          </div>
        </dl>
      </div>
      {e.eligible ? (
        <p
          className="flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800"
          data-testid="etl-eligible"
        >
          <CheckCircle2 size={14} aria-hidden /> Meets the Emergency Term Loan rules.
        </p>
      ) : (
        <div
          className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
          role="status"
          data-testid="etl-problems"
        >
          <CircleSlash size={14} className="mt-0.5 shrink-0" aria-hidden />
          <div className="space-y-0.5">
            <p className="font-semibold">An Emergency Term Loan cannot be recorded for this employee now</p>
            <ul className="list-disc pl-4">
              {e.problems.map((p) => (
                <li key={p.code} data-code={p.code}>
                  {p.message}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {e.loans.length > 0 && (
        <details className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
          <summary className="flex cursor-pointer items-center gap-1.5 font-semibold text-slate-700">
            <History size={13} aria-hidden /> Earlier Emergency Term Loans ({e.loans.length})
          </summary>
          <ul className="mt-2 space-y-1" data-testid="etl-earlier-loans">
            {e.loans.map((l) => (
              <li key={l.id} className="flex flex-wrap justify-between gap-2">
                <span className="font-mono">{l.loanNumber}</span>
                <span>
                  {formatMoney(l.amount)} · {formatDate(l.issuedOn)} · {STATUS_LABEL[l.status]}
                  {l.status === "approved" ? ` · ${formatMoney(l.outstanding)} outstanding` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * New Emergency Term Loan (owner 2026-12-05), and Edit of one still waiting: HR records it for a staff employee. The
 * employee's card shows the rules' checks (staff, active, service, an open loan); the amount has no maximum, the tenure is
 * 1 to Settings' most months, the issue date is today unless HR changes it and the first EMI month is the rules' default
 * unless HR chooses another. The EMI and the whole schedule are previewed as typed (the server's own rounding). Saved, it
 * waits for approval.
 */
export default function LoanDialog({ open, onClose, loan, rules: listRules, onSaved }: Props) {
  const { toast } = useToast();
  const editing = !!loan;
  const baseRules = listRules ?? DEFAULT_RULES;
  const [form, setForm] = useState<LoanForm>(() => (loan ? loanFormOf(loan) : emptyLoanForm(baseRules)));
  const [submitted, setSubmitted] = useState(false);
  const [refusal, setRefusal] = useState<{ text: string; code: string | null; field: keyof LoanErrors | null } | null>(
    null,
  );
  const create = useCreateEmergencyLoan();
  const update = useUpdateEmergencyLoan();
  const busy = create.isPending || update.isPending;

  const { data: employees } = useListEmployeesLite(
    { status: "active", employmentType: "staff" },
    { enabled: open && !editing },
  );
  const employeeId = editing ? null : Number(form.employeeId) || null;
  const eligibility = useEmergencyEligibility(open ? employeeId : null);
  const e = employeeId ? eligibility.data : undefined;
  const rules = e?.rules ?? baseRules;

  useEffect(() => {
    if (open) {
      setForm(loan ? loanFormOf(loan) : emptyLoanForm(baseRules));
      setSubmitted(false);
      setRefusal(null);
    }
    // a new opening starts from the loan (or a blank form); the rules arriving later do not reset what HR typed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, loan]);

  const problems = useMemo(() => loanProblems(form, rules, { editing }), [form, rules, editing]);
  const shown: LoanErrors = submitted ? problems : {};
  const fieldError = (key: keyof LoanErrors) => shown[key] ?? (refusal?.field === key ? refusal.text : undefined);
  const preview = useMemo(() => formPreview(form, rules), [form, rules]);
  const start = startOfForm(form, rules);
  const choices = useMemo(() => startChoices(form.issuedOn, start), [form.issuedOn, start]);
  const tenureMax = Math.max(1, Math.min(rules.maxTenureMonths || 12, rules.absoluteMaxMonths || 12));

  const patch = (p: Partial<LoanForm>) => {
    setForm((f) => ({ ...f, ...p }));
    setRefusal(null);
  };

  const blocked = !editing && (!e || !e.eligible);
  const canSave = !busy && !blocked;

  const close = () => {
    if (!busy) onClose();
  };

  const submit = async () => {
    setSubmitted(true);
    setRefusal(null);
    if (blocked || Object.keys(problems).length > 0) return;
    try {
      const saved = editing
        ? await update.mutateAsync({ id: loan!.id, data: loanPayload(form, true) })
        : await create.mutateAsync(loanPayload(form));
      toast({
        title: editing ? "Emergency Term Loan saved" : "Emergency Term Loan recorded",
        description: `${saved.loanNumber}: ${formatMoney(saved.amount)} for ${saved.employeeName}, ${monthsText(
          saved.tenureMonths,
        )} of ${formatMoney(saved.emiAmount)}. ${editing ? "" : "It is waiting for approval."}`.trim(),
      });
      onSaved?.(saved);
      onClose();
    } catch (err) {
      const said = refusalOf(err, "The loan could not be saved.");
      setRefusal({ ...said, field: errorFieldOf(said.field) });
      // another loan, the day or the rules changed what the employee may have: read the card again
      if (!editing && said.code && ["open_loan", "not_staff", "inactive", "service"].includes(said.code))
        void eligibility.refetch();
    }
  };

  const disabled = blocked;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto" data-testid="etl-loan-dialog">
        <DialogHeader>
          <DialogTitle data-testid="etl-loan-title">
            {editing ? `Edit ${loan!.loanNumber}` : "New Emergency Term Loan"}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? `${loan!.employeeName} (${loan!.employeeCode}). Only a loan waiting for approval can be changed.`
              : "Recorded by HR for a staff employee. No amount limit; repaid in monthly EMIs deducted from the salary."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {!editing && (
            <div className="space-y-1.5">
              <Label>
                Employee <span className="text-red-500">*</span>
              </Label>
              <EmployeeSearchSelect
                employees={employees}
                value={form.employeeId}
                onChange={(v) => patch({ employeeId: v })}
                dataTestId="etl-employee-select"
              />
              <FieldError id="etl-employee-error" text={fieldError("employee")} />
            </div>
          )}

          {employeeId &&
            (eligibility.isLoading ? (
              <p
                className="rounded-xl border bg-slate-50 p-3 text-xs text-slate-500"
                data-testid="etl-eligibility-loading"
              >
                Checking the employee against the rules…
              </p>
            ) : eligibility.isError || !e ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                role="alert"
                data-testid="etl-eligibility-error"
              >
                <span>The employee&apos;s details could not be loaded, so nothing can be saved yet.</span>
                <Button size="sm" variant="outline" className="h-7" onClick={() => void eligibility.refetch()}>
                  Retry
                </Button>
              </div>
            ) : (
              <EligibilityCard e={e} />
            ))}

          <div className={cn("space-y-4", disabled && "opacity-60")}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="etl-amount">
                  Amount (₹) <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="etl-amount"
                  type="number"
                  inputMode="decimal"
                  min={rules.minAmount || 1}
                  step="any"
                  value={form.amount}
                  onChange={(ev) => patch({ amount: ev.target.value })}
                  placeholder={rules.minAmount ? `From ${formatMoney(rules.minAmount)}` : "Any amount"}
                  disabled={disabled}
                  aria-invalid={!!fieldError("amount")}
                  aria-describedby={fieldError("amount") ? "etl-amount-error" : undefined}
                  data-testid="etl-amount"
                />
                <FieldError id="etl-amount-error" text={fieldError("amount")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="etl-tenure">
                  EMI tenure <span className="text-red-500">*</span>
                </Label>
                <Select value={form.tenure} onValueChange={(v) => patch({ tenure: v })} disabled={disabled}>
                  <SelectTrigger
                    id="etl-tenure"
                    aria-invalid={!!fieldError("tenure")}
                    aria-label="EMI tenure"
                    data-testid="etl-tenure"
                  >
                    <SelectValue placeholder={`1 to ${tenureMax} months`} />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: tenureMax }, (_, i) => i + 1).map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {monthsText(n)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError id="etl-tenure-error" text={fieldError("tenure")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="etl-issued">
                  Issue date <span className="text-red-500">*</span>
                </Label>
                <Input
                  id="etl-issued"
                  type="date"
                  value={form.issuedOn}
                  onChange={(ev) => patch({ issuedOn: ev.target.value })}
                  disabled={disabled}
                  aria-invalid={!!fieldError("issuedOn")}
                  data-testid="etl-issued"
                />
                <FieldError id="etl-issued-error" text={fieldError("issuedOn")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="etl-start">First EMI month</Label>
                <Select
                  value={ymValue(start)}
                  onValueChange={(v) => {
                    const p = ymOf(v);
                    if (p) patch({ startTouched: true, startMonth: p.month, startYear: p.year });
                  }}
                  disabled={disabled}
                >
                  <SelectTrigger id="etl-start" aria-label="First EMI month" data-testid="etl-start">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map((p) => (
                      <SelectItem key={ymValue(p)} value={ymValue(p)}>
                        {monthLabel(p.month, p.year)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!fieldError("start") && (
                  <p className="text-[11px] text-slate-500">
                    {form.startTouched
                      ? "Chosen by you."
                      : `The rules' default: ${
                          rules.firstDeduction === "same" ? "the issue date's month" : "the month after the issue date"
                        }.`}
                  </p>
                )}
                <FieldError id="etl-start-error" text={fieldError("start")} />
              </div>
            </div>

            {preview && !fieldError("tenure") && (
              <div
                className="space-y-2 rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs text-indigo-900"
                data-testid="etl-preview"
              >
                <p className="flex items-start gap-2">
                  <CalendarClock size={14} className="mt-0.5 shrink-0" aria-hidden />
                  <span>
                    <b>Monthly EMI {formatMoney(preview.emi)}</b>: {describeSchedule(preview)}, deducted from the staff
                    salary once approved.
                  </span>
                </p>
                <ol className="grid grid-cols-2 gap-x-4 gap-y-0.5 pl-6 sm:grid-cols-3" data-testid="etl-preview-lines">
                  {preview.lines.map((line) => (
                    <li key={line.instalment} className="flex justify-between gap-2 tabular-nums">
                      <span className="text-indigo-700">
                        {line.instalment}. {monthLabel(line.month, line.year)}
                      </span>
                      <span className="font-semibold">{formatMoney(line.amount)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="etl-purpose">Purpose</Label>
              <Textarea
                id="etl-purpose"
                rows={2}
                maxLength={PURPOSE_MAX}
                value={form.purpose}
                onChange={(ev) => patch({ purpose: ev.target.value })}
                placeholder="What the money is for, e.g. Medical emergency"
                disabled={disabled}
                data-testid="etl-purpose"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="etl-notes">Notes</Label>
              <Textarea
                id="etl-notes"
                rows={2}
                maxLength={NOTES_MAX}
                value={form.notes}
                onChange={(ev) => patch({ notes: ev.target.value })}
                placeholder="Anything for the MD, the Auditor or Accounts"
                disabled={disabled}
                data-testid="etl-notes"
              />
            </div>
          </div>

          {refusal && !refusal.field && (
            <div
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"
              role="alert"
              data-testid="etl-loan-error"
              data-code={refusal.code ?? undefined}
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
              <p>{refusal.text}</p>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={!canSave} data-testid="etl-loan-submit">
            {busy ? "Saving…" : editing ? "Save changes" : "Record loan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
