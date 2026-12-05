import { useEffect, useState } from "react";
import {
  CheckCheck,
  CheckCircle2,
  CircleDollarSign,
  Clock,
  FilePlus2,
  History,
  ListChecks,
  Loader2,
  MessageSquareText,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
  Undo2,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  useEmergencyLoan,
  useForwardEmergencyLoan,
  useRecordEmergencyPayment,
  type EmergencyForwardTarget,
  type EmergencyLoan,
  type EmergencyLoanEvent,
  type EmergencyLoanEventAction,
} from "@/lib/api-client/custom-hooks/emergency-loans";
import { cn } from "@/lib/utils";
import { Chip, InitialsAvatar, ProgressBar } from "../parts";
import { MONTH_FULL, formatDate, formatDateTime, formatMoney, monthLabel } from "../shared";
import { Pill } from "../table-kit";
import {
  DEDUCTION_LABEL,
  DEDUCTION_TONE,
  FORWARD_TARGETS,
  PAYMENT_METHODS,
  STATUS_LABEL,
  STATUS_TONE,
  canForward,
  canRecordPayment,
  canReopen,
  emptyPaymentForm,
  historyLine,
  isPending,
  monthsText,
  paymentPayload,
  paymentProblems,
  refusalOf,
  ymLabel,
  type PaymentForm,
} from "./logic";

type Props = {
  loanId: number | null;
  onClose: () => void;
  canDecide: boolean;
  /** May change loans (settlement.emergency at Edit): Edit, Delete, Record payment and the forwarding marks. */
  canWrite?: boolean;
  onApprove: (loan: EmergencyLoan) => void;
  onReject: (loan: EmergencyLoan) => void;
  onReopen: (loan: EmergencyLoan) => void;
  onEdit: (loan: EmergencyLoan) => void;
  onDelete: (loan: EmergencyLoan) => void;
};

function Figure({ label, value, tone, testId }: { label: string; value: string; tone: string; testId?: string }) {
  return (
    <div className="rounded-xl border bg-white p-3 text-center">
      <p className="mb-0.5 text-[11px] text-gray-400">{label}</p>
      <p className={cn("text-sm font-black", tone)} data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <div className="flex justify-between gap-4 text-xs">
      <dt className="text-gray-400">{label}</dt>
      <dd className="text-right font-medium text-gray-700">{value}</dd>
    </div>
  );
}

function SectionTitle({ icon: Icon, children, right }: { icon: typeof History; children: string; right?: string }) {
  return (
    <div className="flex items-center gap-2">
      <Icon size={14} className="text-gray-400" />
      <p className="text-xs font-bold uppercase tracking-wider text-gray-400">{children}</p>
      {right && <span className="ml-auto text-[11px] text-gray-400">{right}</span>}
    </div>
  );
}

const EVENT_TONE: Record<EmergencyLoanEventAction, { icon: typeof CheckCircle2; tone: string }> = {
  created: { icon: FilePlus2, tone: "bg-slate-100 text-slate-700" },
  edited: { icon: Pencil, tone: "bg-slate-100 text-slate-700" },
  forwarded: { icon: Send, tone: "bg-indigo-100 text-indigo-700" },
  unforwarded: { icon: Undo2, tone: "bg-slate-100 text-slate-600" },
  approved: { icon: CheckCircle2, tone: "bg-green-100 text-green-700" },
  rejected: { icon: XCircle, tone: "bg-red-100 text-red-600" },
  reopened: { icon: RotateCcw, tone: "bg-violet-100 text-violet-700" },
  payment: { icon: CircleDollarSign, tone: "bg-sky-100 text-sky-700" },
  completed: { icon: CheckCheck, tone: "bg-green-100 text-green-700" },
};

/** Every step of the loan, newest first: recorded, edited, forwarded, decided, paid, completed. */
function Timeline({ items }: { items: EmergencyLoanEvent[] }) {
  const ordered = [...items].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || b.id - a.id);
  return (
    <section className="space-y-3" aria-label="History" data-testid="etl-history">
      <SectionTitle icon={ListChecks}>{`History (${items.length})`}</SectionTitle>
      {ordered.length === 0 ? (
        <p className="py-3 text-center text-xs text-muted-foreground">Nothing recorded yet.</p>
      ) : (
        <ol className="space-y-2">
          {ordered.map((e) => {
            const { title, detail } = historyLine(e);
            const { icon: Icon, tone } = EVENT_TONE[e.action] ?? EVENT_TONE.edited;
            return (
              <li
                key={e.id}
                className="flex gap-3 rounded-xl border border-gray-100 bg-white p-3"
                data-testid={`etl-history-${e.id}`}
              >
                <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", tone)}>
                  <Icon size={14} aria-hidden />
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-semibold text-gray-900">{title}</p>
                  {detail && <p className="text-xs text-gray-600">{detail}</p>}
                  {e.remark && <p className="break-words text-xs italic text-gray-700">&ldquo;{e.remark}&rdquo;</p>}
                  <p className="text-[11px] text-gray-400">
                    {[e.by && `by ${e.by}`, e.at && formatDateTime(e.at)].filter(Boolean).join(" · ")}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** The MD / Auditor / Accounts marks: Forward (with a note) or Undo, one target at a time. */
function Forwarding({ loan, canWrite }: { loan: EmergencyLoan; canWrite: boolean }) {
  const { toast } = useToast();
  const forward = useForwardEmergencyLoan();
  const [open, setOpen] = useState<EmergencyForwardTarget | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const allowed = canWrite && canForward(loan);

  const run = async (to: EmergencyForwardTarget, undo: boolean) => {
    setBusy(`${to}-${undo ? "undo" : "go"}`);
    setProblem(null);
    try {
      await forward.mutateAsync({ id: loan.id, to, note: undo ? "" : note.trim(), undo });
      const label = FORWARD_TARGETS.find((t) => t.key === to)!.label;
      toast({
        title: undo ? `Forward to ${label} undone` : `Marked as forwarded to ${label}`,
        description: loan.loanNumber,
      });
      setOpen(null);
      setNote("");
    } catch (err) {
      setProblem(refusalOf(err, "The forward could not be saved.").text);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-2" aria-label="Forwarding" data-testid="etl-forwarding">
      <SectionTitle icon={Send}>Forwarded to</SectionTitle>
      <ul className="space-y-1.5">
        {FORWARD_TARGETS.map((t) => {
          const mark = loan.forwarding?.[t.key];
          return (
            <li
              key={t.key}
              className="rounded-xl border border-gray-100 bg-white p-2.5"
              data-testid={`etl-forward-${t.key}`}
            >
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                    mark ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-400",
                  )}
                >
                  {mark ? <CheckCircle2 size={14} /> : <Clock size={14} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-slate-900">{t.label}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {mark
                      ? `${formatDateTime(mark.at)}${mark.by ? ` · ${mark.by}` : ""}${mark.note ? ` · ${mark.note}` : ""}`
                      : "Not forwarded yet"}
                  </p>
                </div>
                {mark && canWrite ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs text-slate-600"
                    disabled={busy !== null}
                    onClick={() => void run(t.key, true)}
                    data-testid={`etl-forward-undo-${t.key}`}
                  >
                    {busy === `${t.key}-undo` ? <Loader2 size={12} className="animate-spin" /> : <Undo2 size={12} />}{" "}
                    Undo
                  </Button>
                ) : (
                  !mark &&
                  allowed && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={busy !== null}
                      onClick={() => {
                        setOpen(open === t.key ? null : t.key);
                        setNote("");
                        setProblem(null);
                      }}
                      aria-expanded={open === t.key}
                      data-testid={`etl-forward-open-${t.key}`}
                    >
                      <Send size={12} /> Forward
                    </Button>
                  )
                )}
              </div>
              {open === t.key && !mark && (
                <div className="mt-2 space-y-1.5">
                  <Textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    rows={2}
                    maxLength={500}
                    placeholder="Note (optional), e.g. Report e-mailed"
                    aria-label={`Note for ${t.label}`}
                    data-testid={`etl-forward-note-${t.key}`}
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setOpen(null)}
                      disabled={busy !== null}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 gap-1 text-xs"
                      onClick={() => void run(t.key, false)}
                      disabled={busy !== null}
                      data-testid={`etl-forward-save-${t.key}`}
                    >
                      {busy === `${t.key}-go` && <Loader2 size={12} className="animate-spin" />} Mark as forwarded
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {canWrite && !canForward(loan) && (
        <p className="text-[11px] text-muted-foreground">A rejected loan is not forwarded.</p>
      )}
      {problem && (
        <p className="text-xs font-medium text-red-600" role="alert" data-testid="etl-forward-problem">
          {problem}
        </p>
      )}
    </section>
  );
}

/** A payment HR records on an active loan (cash, GPay or bank): the outstanding goes down, the EMIs left shorten. */
function PaymentForm({ loan }: { loan: EmergencyLoan }) {
  const { toast } = useToast();
  const record = useRecordEmergencyPayment();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<PaymentForm>(() => emptyPaymentForm());
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ text: string; field: string | null } | null>(null);
  const problems = paymentProblems(form, loan);
  const shown = (k: "amount" | "paidOn") =>
    (tried ? problems[k] : undefined) ?? (refused?.field === k ? refused.text : undefined);
  const set = (p: Partial<PaymentForm>) => {
    setForm((f) => ({ ...f, ...p }));
    setRefused(null);
  };

  const save = async () => {
    setTried(true);
    if (Object.keys(problems).length > 0) return;
    try {
      const saved = await record.mutateAsync({ id: loan.id, data: paymentPayload(form) });
      toast({
        title: "Payment recorded",
        description:
          saved.status === "closed"
            ? `${saved.loanNumber} is fully repaid: completed.`
            : `${formatMoney(saved.outstanding)} is still outstanding on ${saved.loanNumber}.`,
      });
      setOpen(false);
      setForm(emptyPaymentForm());
      setTried(false);
    } catch (err) {
      const said = refusalOf(err, "The payment could not be saved.");
      setRefused({ text: said.text, field: said.field });
    }
  };

  if (!open) {
    return (
      <Button
        size="sm"
        variant="outline"
        className="gap-1.5"
        onClick={() => setOpen(true)}
        data-testid="etl-payment-open"
      >
        <CircleDollarSign size={13} /> Record payment
      </Button>
    );
  }
  return (
    <section
      className="space-y-3 rounded-xl border border-sky-100 bg-sky-50/60 p-3"
      aria-label="Record payment"
      data-testid="etl-payment"
    >
      <p className="text-sm font-semibold text-slate-900">Record a payment</p>
      <p className="text-[11px] text-slate-600">
        Money the employee paid back outside payroll. Up to the {formatMoney(loan.outstanding)} outstanding; the EMI
        stays the same and the EMIs left shorten.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="etl-pay-amount" className="text-xs">
            Amount (₹)
          </Label>
          <Input
            id="etl-pay-amount"
            type="number"
            inputMode="decimal"
            min={1}
            max={loan.outstanding}
            step="any"
            value={form.amount}
            onChange={(e) => set({ amount: e.target.value })}
            className="h-9"
            aria-invalid={!!shown("amount")}
            data-testid="etl-pay-amount"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="etl-pay-method" className="text-xs">
            Paid by
          </Label>
          <Select value={form.method} onValueChange={(v) => set({ method: v as PaymentForm["method"] })}>
            <SelectTrigger id="etl-pay-method" className="h-9" data-testid="etl-pay-method">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAYMENT_METHODS.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="etl-pay-date" className="text-xs">
            Paid on
          </Label>
          <Input
            id="etl-pay-date"
            type="date"
            value={form.paidOn}
            onChange={(e) => set({ paidOn: e.target.value })}
            className="h-9"
            aria-invalid={!!shown("paidOn")}
            data-testid="etl-pay-date"
          />
        </div>
      </div>
      {(shown("amount") || shown("paidOn")) && (
        <p className="text-xs font-medium text-red-600" role="alert" data-testid="etl-pay-problem">
          {shown("amount") ?? shown("paidOn")}
        </p>
      )}
      <Textarea
        value={form.notes}
        onChange={(e) => set({ notes: e.target.value })}
        rows={2}
        maxLength={500}
        placeholder="Notes (optional), e.g. receipt number"
        aria-label="Payment notes"
        data-testid="etl-pay-notes"
      />
      {refused && !["amount", "paidOn"].includes(refused.field ?? "") && (
        <p className="text-xs font-medium text-red-600" role="alert" data-testid="etl-pay-error">
          {refused.text}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={record.isPending}>
          Cancel
        </Button>
        <Button
          size="sm"
          className="gap-1.5"
          onClick={() => void save()}
          disabled={record.isPending}
          data-testid="etl-pay-save"
        >
          {record.isPending && <Loader2 size={13} className="animate-spin" />} Save payment
        </Button>
      </div>
    </section>
  );
}

/**
 * One Emergency Term Loan in full: the figures (amount, repaid, outstanding, EMIs left), the loan's details, its MD /
 * Auditor / Accounts marks (Forward with a note, Undo), the EMI schedule and every payment, Record payment, the decision
 * buttons (Approve / Reject while it waits, Reopen until anything is repaid), Edit and Delete while it waits, and the
 * history of every step.
 */
export default function LoanDetailSheet({
  loanId,
  onClose,
  canDecide,
  canWrite = true,
  onApprove,
  onReject,
  onReopen,
  onEdit,
  onDelete,
}: Props) {
  const { data: loan, isLoading, isError, refetch } = useEmergencyLoan(loanId);
  const repayments = loan?.repayments ?? [];
  const emis = repayments.filter((r) => r.instalment != null);
  const pct = loan && loan.amount > 0 ? Math.min(100, Math.round((loan.totalRepaid / loan.amount) * 100)) : 0;

  // a different loan opens at its top, with no half-typed payment of the last one
  const [key, setKey] = useState(0);
  useEffect(() => setKey((k) => k + 1), [loanId]);

  return (
    <Sheet open={loanId !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg" data-testid="etl-detail">
        {isError ? (
          <div className="space-y-3 pt-8 text-center">
            <SheetTitle className="text-base">Emergency Term Loan</SheetTitle>
            <SheetDescription>This loan could not be loaded.</SheetDescription>
            <Button variant="outline" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        ) : isLoading || !loan ? (
          <div className="space-y-4 pt-6">
            <SheetTitle className="sr-only">Loading the loan</SheetTitle>
            <SheetDescription className="sr-only">Loading the Emergency Term Loan</SheetDescription>
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-10 w-full rounded-xl" />
            ))}
          </div>
        ) : (
          <div className="space-y-5 pb-8 pt-2" key={key}>
            <SheetHeader className="space-y-3 pb-0 text-left">
              <div className="flex items-center gap-3 pr-6">
                <InitialsAvatar name={loan.employeeName} size="lg" />
                <div className="min-w-0 flex-1">
                  <SheetTitle className="truncate text-base">{loan.employeeName}</SheetTitle>
                  <SheetDescription className="truncate text-xs">
                    <span className="font-mono">{loan.employeeCode}</span>
                    {[loan.employeeDesignation, loan.employeeDepartment, loan.employeeBranch]
                      .filter(Boolean)
                      .map((t) => ` · ${t}`)
                      .join("")}
                  </SheetDescription>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Chip tone="accent">
                  <span className="font-mono" data-testid="etl-detail-number">
                    {loan.loanNumber}
                  </span>
                </Chip>
                <Chip tone={STATUS_TONE[loan.status]}>
                  <span data-testid="etl-detail-status">{STATUS_LABEL[loan.status]}</span>
                </Chip>
                {loan.employeeStatus && loan.employeeStatus !== "active" && <Chip tone="caution">Has left</Chip>}
              </div>
            </SheetHeader>

            {loan.status !== "pending" && loan.decisionRemark.trim() && (
              <div
                className={cn(
                  "flex items-start gap-2 rounded-xl border p-3 text-xs",
                  loan.status === "rejected"
                    ? "border-red-200 bg-red-50 text-red-900"
                    : "border-slate-200 bg-slate-50 text-slate-800",
                )}
                data-testid="etl-decision-remark-note"
              >
                <MessageSquareText size={14} className="mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <p className="font-semibold">
                    {loan.status === "rejected" ? "Reason for rejecting" : "HR's remark"}
                    {loan.approvedBy ? ` (${loan.approvedBy})` : ""}
                  </p>
                  <p className="break-words">{loan.decisionRemark}</p>
                </div>
              </div>
            )}

            <section className="space-y-2" aria-label="Figures">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="etl-detail-figures">
                <Figure
                  label="Amount"
                  value={formatMoney(loan.amount)}
                  tone="text-gray-800"
                  testId="etl-detail-amount"
                />
                <Figure label="Repaid" value={formatMoney(loan.totalRepaid)} tone="text-green-600" />
                <Figure
                  label="Outstanding"
                  value={loan.status === "pending" || loan.status === "rejected" ? "-" : formatMoney(loan.outstanding)}
                  tone="text-red-500"
                  testId="etl-detail-outstanding"
                />
                <Figure
                  label="EMIs left"
                  value={loan.status === "pending" || loan.status === "rejected" ? "-" : String(loan.remainingEmis)}
                  tone="text-indigo-700"
                />
              </div>
              {(loan.status === "approved" || loan.status === "closed") && (
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-gray-400">
                    <span>Repaid</span>
                    <span>{pct}%</span>
                  </div>
                  <ProgressBar pct={pct} className="h-2" />
                </div>
              )}
            </section>

            <dl className="space-y-1.5 rounded-xl bg-gray-50 p-3" aria-label="Loan details">
              <Detail label="Issued on" value={formatDate(loan.issuedOn)} />
              <Detail label="EMI tenure" value={monthsText(loan.tenureMonths)} />
              <Detail label="Monthly EMI" value={formatMoney(loan.emiAmount)} />
              <Detail label="EMIs" value={`${ymLabel(loan.firstEmi)} to ${ymLabel(loan.lastEmi)}`} />
              <Detail
                label="Next EMI"
                value={
                  loan.nextDue
                    ? `${monthLabel(loan.nextDue.month, loan.nextDue.year)}: ${formatMoney(loan.nextDue.amount)}`
                    : null
                }
              />
              <Detail
                label={`${monthLabel(loan.monthDeduction.month, loan.monthDeduction.year)} deduction`}
                value={
                  loan.status === "approved" || loan.status === "closed"
                    ? `${DEDUCTION_LABEL[loan.monthDeduction.status]}${
                        loan.monthDeduction.amount > 0 ? `: ${formatMoney(loan.monthDeduction.amount)}` : ""
                      }`
                    : null
                }
              />
              <Detail
                label="Monthly salary"
                value={loan.monthlySalary != null ? formatMoney(loan.monthlySalary) : null}
              />
              <Detail label="Purpose" value={loan.purpose} />
              <Detail label="Notes" value={loan.notes} />
              <Detail
                label="Recorded"
                value={
                  loan.createdAt
                    ? `${formatDateTime(loan.createdAt)}${loan.createdBy ? ` by ${loan.createdBy}` : ""}`
                    : null
                }
              />
              <Detail
                label={loan.status === "rejected" ? "Rejected" : "Approved"}
                value={
                  loan.decidedAt && loan.status !== "pending"
                    ? `${formatDateTime(loan.decidedAt)}${loan.approvedBy ? ` by ${loan.approvedBy}` : ""}`
                    : null
                }
              />
              <Detail label="Completed" value={loan.closedAt ? formatDateTime(loan.closedAt) : null} />
              <Detail
                label="Bank"
                value={
                  loan.bankAccount || loan.bankIfsc
                    ? [loan.bankName, loan.bankAccount, loan.bankIfsc].filter(Boolean).join(" · ")
                    : "No bank account on file"
                }
              />
            </dl>

            {isPending(loan) && (
              <div className="flex flex-wrap gap-2">
                {canDecide && (
                  <>
                    <Button
                      size="sm"
                      className="h-9 flex-1 gap-1.5 bg-green-600 hover:bg-green-700"
                      onClick={() => onApprove(loan)}
                      data-testid="etl-detail-approve"
                    >
                      <CheckCircle2 size={13} /> Approve
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 flex-1 gap-1.5 border-red-200 text-red-500"
                      onClick={() => onReject(loan)}
                      data-testid="etl-detail-reject"
                    >
                      <XCircle size={13} /> Reject
                    </Button>
                  </>
                )}
              </div>
            )}
            {loan.status === "closed" && (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-green-200 bg-green-50 py-2">
                <CheckCheck size={15} className="text-green-600" />
                <p className="text-sm font-semibold text-green-700">Fully repaid: completed</p>
              </div>
            )}
            {loan.status === "approved" && (
              <div className="flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-700">
                <CheckCircle2 size={13} className="shrink-0" />
                The staff payroll deducts each EMI as its own line, &ldquo;Emergency Term Loan&rdquo;.
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {canWrite && canRecordPayment(loan) && <PaymentForm loan={loan} />}
              {canWrite && isPending(loan) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => onEdit(loan)}
                  data-testid="etl-detail-edit"
                >
                  <Pencil size={13} /> Edit
                </Button>
              )}
              {canDecide && canReopen(loan) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5 border-violet-200 text-violet-700 hover:bg-violet-50"
                  onClick={() => onReopen(loan)}
                  data-testid="etl-detail-reopen"
                >
                  <RotateCcw size={13} /> Reopen
                </Button>
              )}
              {canWrite && isPending(loan) && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto gap-1.5 text-red-500 hover:text-red-600"
                  onClick={() => onDelete(loan)}
                  data-testid="etl-detail-delete"
                >
                  <Trash2 size={13} /> Delete
                </Button>
              )}
            </div>

            <Separator />
            <Forwarding loan={loan} canWrite={canWrite} />
            <Separator />

            <section className="space-y-3" aria-label="EMI schedule and payments" data-testid="etl-schedule">
              <SectionTitle
                icon={History}
                right={
                  emis.length > 0
                    ? `${emis.filter((r) => r.isProcessed).length} of ${emis.length} EMIs repaid`
                    : undefined
                }
              >
                {`EMI schedule and payments (${repayments.length})`}
              </SectionTitle>
              {repayments.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {loan.status === "pending"
                    ? "The EMI schedule is created when the loan is approved."
                    : loan.status === "rejected"
                      ? "A rejected loan has no EMI schedule."
                      : "No EMI schedule found."}
                </p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-gray-100">
                  <table className="w-full text-xs" data-testid="etl-schedule-table">
                    <thead className="bg-slate-50 text-[11px] text-muted-foreground">
                      <tr>
                        <th className="px-2.5 py-2 text-left font-medium">EMI</th>
                        <th className="px-2.5 py-2 text-left font-medium">Month</th>
                        <th className="px-2.5 py-2 text-right font-medium">Amount</th>
                        <th className="px-2.5 py-2 text-left font-medium">Method</th>
                        <th className="px-2.5 py-2 text-left font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {repayments.map((r) => (
                        <tr key={r.id} className="border-t border-gray-100" data-testid={`etl-repayment-${r.id}`}>
                          <td className="px-2.5 py-2 font-semibold tabular-nums text-slate-700">
                            {r.instalment != null ? `${r.instalment}` : "Payment"}
                          </td>
                          <td className="px-2.5 py-2 text-slate-700">
                            {MONTH_FULL[r.month - 1]} {r.year}
                            {r.paidOn && (
                              <span className="block text-[10.5px] text-muted-foreground">{formatDate(r.paidOn)}</span>
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-right font-semibold tabular-nums">{formatMoney(r.amount)}</td>
                          <td className="px-2.5 py-2 text-slate-600">
                            {r.paymentMethod === "payroll" ? "Payroll" : r.paymentLabel || r.paymentMethod}
                            {r.notes && (
                              <span className="block truncate text-[10.5px] text-muted-foreground">{r.notes}</span>
                            )}
                          </td>
                          <td className="px-2.5 py-2">
                            <Pill
                              tone={
                                r.isProcessed
                                  ? r.paymentMethod === "payroll"
                                    ? DEDUCTION_TONE.deducted
                                    : DEDUCTION_TONE.paid_directly
                                  : DEDUCTION_TONE.due
                              }
                            >
                              {r.isProcessed ? (r.paymentMethod === "payroll" ? "Deducted" : "Paid") : "Scheduled"}
                            </Pill>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <Separator />
            <Timeline items={loan.history ?? []} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
