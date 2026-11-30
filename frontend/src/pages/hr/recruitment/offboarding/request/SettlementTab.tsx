import { useEffect, useMemo, useState } from "react";
import {
  Banknote,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Send,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wallet,
} from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { cleanRejectRemark, rejectRemarkProblem } from "@/lib/reject-remark";
import { cn } from "@/lib/utils";
import {
  fetchSettlementBankFile,
  offboardingErrorText,
  useAdvanceSettlement,
  useMarkSettlementPaid,
  usePrepareSettlement,
  useSaveSettlementItems,
  type FinalSettlement,
  type FinalSettlementItem,
  type PaymentMode,
  type ResignationDetail,
  type SettlementItemChange,
  type SettlementItemKind,
  type SettlementMove,
} from "@/lib/api-client/custom-hooks";
import { FIRST, LAST, Pill } from "@/pages/hr/settlement/table-kit";
import {
  DEDUCTION_CODES,
  EARNING_CODES,
  ITEM_LABEL,
  allowed,
  amountsHidden,
  formatDate,
  rupees,
  settlementProblems,
  todayIso,
  totalsOf,
  wagesOverdue,
} from "../logic";
import { FormRow, NativeSelect, SalaryHidden, ServerProblem, SettlementPill } from "../parts";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

const PAYMENT_MODES: { value: PaymentMode; label: string }[] = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cheque", label: "Cheque" },
  { value: "upi", label: "UPI" },
  { value: "cash", label: "Cash" },
  { value: "other", label: "Other" },
];

/** "₹30,000" or the hidden note. */
function Amount({
  value,
  hidden,
  strong,
  testId,
}: {
  value: number | null | undefined;
  hidden: boolean;
  strong?: boolean;
  testId?: string;
}) {
  if (hidden) return <SalaryHidden testId={testId} />;
  return (
    <span className={cn("tabular-nums", strong ? "font-black" : "")} data-testid={testId}>
      {rupees(value ?? 0)}
    </span>
  );
}

/** The chain from Settings as a row of steps (its statuses in order): done, the current one, still to come. */
function Chain({ settlement }: { settlement: FinalSettlement }) {
  const steps = (settlement.pipeline ?? []).filter((p) => p.status !== "closed");
  if (steps.length === 0) return null;
  const at = steps.findIndex((p) => p.status === settlement.status);
  return (
    <ol
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5"
      aria-label="Approval chain"
      data-testid="settlement-chain"
    >
      {steps.map((p, i) => {
        const state = i <= at ? "done" : i === at + 1 ? "current" : "pending";
        return (
          <li key={p.status} className="flex items-center gap-1.5" data-testid={`chain-${p.status}`} data-state={state}>
            {i > 0 && <span className="h-px w-4 bg-slate-300" aria-hidden />}
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
                state === "done" && "bg-emerald-50 text-emerald-700",
                state === "current" && "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
                state === "pending" && "bg-slate-100 text-slate-500",
              )}
            >
              {state === "done" ? <Check size={11} aria-hidden /> : <Clock size={11} aria-hidden />}
              {p.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function MoveDialog({
  detail,
  move,
  onClose,
}: {
  detail: ResignationDetail;
  move: SettlementMove;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const advance = useAdvanceSettlement();
  const [comment, setComment] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const back = move === "reject";
  const missing = back ? rejectRemarkProblem(comment) : null;
  const step = detail.settlement?.nextStep;
  const title =
    move === "submit"
      ? "Submit the settlement for approval?"
      : move === "close"
        ? "Close the settlement?"
        : back
          ? "Send the settlement back?"
          : `Approve: ${step?.label ?? "this step"}`;
  const description =
    move === "submit"
      ? "It is locked for editing and goes along the approval chain from Settings."
      : move === "close"
        ? "The payment is done; the settlement is closed for good."
        : back
          ? "It goes back to HR as a draft, with your reason. The wages' deadline does not move."
          : "The settlement moves to the next step of the chain.";
  return (
    <Dialog open onOpenChange={(o) => !o && !advance.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="move-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <FormRow
          label={back ? "Reason" : "Comment (optional)"}
          htmlFor="move-comment"
          required={back}
          error={tried ? missing : null}
        >
          <Textarea
            id="move-comment"
            rows={2}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="move-comment"
          />
        </FormRow>
        <ServerProblem text={problem} testId="move-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={advance.isPending}>
            Cancel
          </Button>
          <Button
            className={back ? "gap-1.5 bg-red-600 text-white hover:bg-red-700" : PRIMARY}
            disabled={advance.isPending}
            onClick={() => {
              setTried(true);
              if (missing) return;
              advance.mutate(
                { id: detail.request.id, decision: move, comment: back ? cleanRejectRemark(comment) : comment.trim() },
                {
                  onSuccess: () => {
                    toast({
                      title:
                        move === "submit"
                          ? "Settlement submitted"
                          : move === "close"
                            ? "Settlement closed"
                            : back
                              ? "Settlement sent back"
                              : "Settlement approved at this step",
                    });
                    onClose();
                  },
                  onError: (err: unknown) => setProblem(offboardingErrorText(err, "The step could not be saved.")),
                },
              );
            }}
            data-testid="move-confirm"
          >
            {advance.isPending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : back ? (
              <ThumbsDown size={14} />
            ) : (
              <ThumbsUp size={14} />
            )}
            {move === "submit" ? "Submit" : move === "close" ? "Close" : back ? "Send back" : "Approve"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PaidDialog({ detail, onClose }: { detail: ResignationDetail; onClose: () => void }) {
  const { toast } = useToast();
  const paid = useMarkSettlementPaid();
  const [mode, setMode] = useState<PaymentMode>("bank_transfer");
  const [ref, setRef] = useState("");
  const [date, setDate] = useState(todayIso());
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refProblem = mode !== "cash" && ref.trim().length < 2 ? "Write the transaction reference." : null;
  const dateProblem = !date
    ? "Choose the payment date."
    : date > todayIso()
      ? "The date cannot be in the future."
      : null;
  return (
    <Dialog open onOpenChange={(o) => !o && !paid.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="paid-dialog">
        <DialogHeader>
          <DialogTitle>Record the settlement payment</DialogTitle>
          <DialogDescription>
            Only once the money has actually gone. The employee gets the payment confirmation.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <FormRow label="Paid by" htmlFor="paid-mode" required>
            <NativeSelect
              id="paid-mode"
              value={mode}
              onChange={(v) => setMode(v as PaymentMode)}
              label="Paid by"
              className="w-full"
              testId="paid-mode"
            >
              {PAYMENT_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow
            label="Reference (UTR / cheque number)"
            htmlFor="paid-ref"
            required={mode !== "cash"}
            error={tried ? refProblem : null}
          >
            <Input
              id="paid-ref"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="paid-ref"
            />
          </FormRow>
          <FormRow label="Payment date" htmlFor="paid-date" required error={tried ? dateProblem : null}>
            <Input
              id="paid-date"
              type="date"
              max={todayIso()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="paid-date"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="paid-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={paid.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={paid.isPending}
            onClick={() => {
              setTried(true);
              if (refProblem || dateProblem) return;
              paid.mutate(
                { id: detail.request.id, mode, ref: ref.trim(), date },
                {
                  onSuccess: () => {
                    toast({ title: "Settlement payment recorded" });
                    onClose();
                  },
                  onError: (err: unknown) =>
                    setProblem(offboardingErrorText(err, "The payment could not be recorded.")),
                },
              );
            }}
            data-testid="paid-confirm"
          >
            {paid.isPending ? <Loader2 size={14} className="animate-spin" /> : <Banknote size={14} />}
            Record payment
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A row of the editor: the item as the server has it, or a new one, and whether it is to be removed. */
type DraftItem = FinalSettlementItem & { removed?: boolean };

const blankItem = (kind: SettlementItemKind): DraftItem => ({
  kind,
  code: "other",
  label: "",
  amount: 0,
  source: "manual",
  basis: "",
  editable: true,
  confirmed: true,
  note: "",
  sort: 0,
});

/** The edits as the server takes them: every item with its id (removed ones flagged), new ones without. */
export function itemChanges(draft: readonly DraftItem[]): SettlementItemChange[] {
  return draft
    .filter((it) => !(it.removed && it.id == null))
    .map((it) =>
      it.removed
        ? { id: it.id, kind: it.kind, code: String(it.code), label: it.label, amount: it.amount, remove: true }
        : {
            ...(it.id != null ? { id: it.id } : {}),
            kind: it.kind,
            code: String(it.code),
            label: it.label.trim(),
            amount: it.amount,
            confirmed: it.confirmed,
            ...(it.id == null ? { basis: (it.basis ?? "").trim() } : {}),
          },
    );
}

/** The items of one kind as table rows (view or edit). */
function ItemRows({
  kind,
  items,
  editing,
  hidden,
  problems,
  onChange,
  onConfirm,
  confirming,
}: {
  kind: SettlementItemKind;
  items: { item: DraftItem; index: number }[];
  editing: boolean;
  hidden: boolean;
  problems: Record<string, string>;
  onChange: (index: number, patch: Partial<DraftItem>) => void;
  /** Outside the editor: confirm one suggested recovery as it is (the draft's items, a note in its history). */
  onConfirm?: (item: DraftItem) => void;
  confirming?: number | null;
}) {
  const codes = kind === "earning" ? EARNING_CODES : DEDUCTION_CODES;
  const shown = items.filter(({ item }) => !item.removed);
  const span = editing ? 4 : 3;
  return (
    <>
      <TableRow className="border-b-0 hover:bg-transparent">
        <TableCell colSpan={span} className="bg-slate-50/80 py-1.5 pl-4 pr-4">
          <span className="text-[11.5px] font-semibold text-slate-600">
            {kind === "earning" ? "Earnings" : "Deductions"}
          </span>
        </TableCell>
      </TableRow>
      {shown.length === 0 ? (
        <TableRow className="hover:bg-transparent">
          <TableCell colSpan={span} className="pl-4 text-xs text-muted-foreground">
            None
          </TableCell>
        </TableRow>
      ) : (
        shown.map(({ item, index }) => {
          const manual = item.source === "manual";
          const canChange = editing && (manual || item.editable);
          return (
            <TableRow key={`${kind}-${index}`} data-testid={`item-${item.code}-${index}`}>
              <TableCell className={`${FIRST} max-w-[22rem]`}>
                {canChange ? (
                  <div className="space-y-1">
                    {item.id == null && (
                      <NativeSelect
                        value={String(item.code)}
                        onChange={(v) =>
                          onChange(index, {
                            code: v,
                            label: item.label.trim() ? item.label : (ITEM_LABEL[v as keyof typeof ITEM_LABEL] ?? ""),
                          })
                        }
                        label="Kind of item"
                        className="h-8 w-full text-xs"
                      >
                        {codes.map((c) => (
                          <option key={c} value={c}>
                            {ITEM_LABEL[c]}
                          </option>
                        ))}
                      </NativeSelect>
                    )}
                    <Input
                      value={item.label}
                      onChange={(e) => onChange(index, { label: e.target.value })}
                      aria-label="Item name"
                      className="h-8 rounded-lg text-sm"
                      data-testid={`item-label-${index}`}
                    />
                    {problems[`label.${index}`] && (
                      <p className="text-[11px] font-medium text-red-600">{problems[`label.${index}`]}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-sm font-medium text-slate-900">{item.label}</p>
                )}
                <div className="mt-0.5 flex flex-wrap items-center gap-1">
                  <Pill tone={manual ? "accent" : "info"}>{manual ? "Set by HR" : "Worked out"}</Pill>
                  {!item.confirmed && (
                    <Pill tone="caution" testId={`item-suggested-${index}`}>
                      Suggested: HR confirms
                    </Pill>
                  )}
                </div>
                {!editing && !item.confirmed && onConfirm && item.id != null && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1 h-7 gap-1 rounded-lg px-2 text-xs"
                    disabled={confirming === item.id}
                    onClick={() => onConfirm(item)}
                    data-testid={`item-confirm-now-${index}`}
                  >
                    {confirming === item.id ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <CheckCircle2 size={12} />
                    )}
                    Confirm
                  </Button>
                )}
                {editing && !item.confirmed && (
                  <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={item.confirmed}
                      onChange={(e) => onChange(index, { confirmed: e.target.checked })}
                      className="h-3.5 w-3.5 accent-[#006496]"
                      data-testid={`item-confirm-${index}`}
                    />
                    Confirmed against the recovery rules
                  </label>
                )}
              </TableCell>
              <TableCell className="hidden max-w-[24rem] md:table-cell">
                {editing && item.id == null ? (
                  <Input
                    value={item.basis ?? ""}
                    onChange={(e) => onChange(index, { basis: e.target.value })}
                    placeholder="How it was worked out"
                    aria-label="How it was worked out"
                    className="h-8 rounded-lg text-xs"
                  />
                ) : hidden ? (
                  <SalaryHidden />
                ) : (
                  <p className="text-xs text-slate-600">{item.basis || "—"}</p>
                )}
                {item.note && !editing && <p className="mt-0.5 text-[11px] text-muted-foreground">Note: {item.note}</p>}
              </TableCell>
              <TableCell className={cn(editing ? "" : LAST, "whitespace-nowrap text-right text-sm")}>
                {canChange && !hidden ? (
                  <div className="ml-auto w-32 space-y-1">
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      value={item.amount == null || !Number.isFinite(item.amount) ? "" : String(item.amount)}
                      onChange={(e) =>
                        onChange(index, { amount: e.target.value === "" ? null : Number(e.target.value) })
                      }
                      aria-label={`${item.label || "Item"}: amount`}
                      className="h-8 rounded-lg text-right text-sm tabular-nums"
                      data-testid={`item-amount-${index}`}
                    />
                    {problems[`amount.${index}`] && (
                      <p className="text-left text-[11px] font-medium text-red-600">{problems[`amount.${index}`]}</p>
                    )}
                  </div>
                ) : (
                  <Amount value={item.amount} hidden={hidden} testId={`item-value-${index}`} />
                )}
              </TableCell>
              {editing && (
                <TableCell className={`${LAST} w-10 text-right`}>
                  {(manual || item.editable) && (
                    <button
                      type="button"
                      className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"
                      onClick={() => onChange(index, { removed: true })}
                      aria-label={`Remove ${item.label || "the item"}`}
                      data-testid={`item-remove-${index}`}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </TableCell>
              )}
            </TableRow>
          );
        })
      )}
    </>
  );
}

/**
 * The full and final settlement (the owner's calculator, wired to the existing modules): Prepare works it out from the
 * last working date without writing payroll (earned salary through the Missed Payroll preview, leave and compensation
 * encashment when Settings allow, bonus, approved overtime, outstanding advances and loans as suggestions HR confirms,
 * gratuity when eligible, a notice recovery only for a short notice not waived), each item with how it was worked out.
 * HR edits the draft with a note, confirms the suggested recoveries and submits it; the chain from Settings approves it
 * (Accounts, the auditor if required, management); the payment is recorded and the bank file downloaded; a paid one is
 * closed. The wages' date (2 working days after the last working day) and the gratuity's (30 days) are kept apart, and
 * amounts are shown only to a login that may see salaries.
 */
export default function SettlementTab({
  detail,
  canEdit,
  today = todayIso(),
}: {
  detail: ResignationDetail;
  canEdit: boolean;
  today?: string;
}) {
  const { toast } = useToast();
  const s = detail.settlement;
  const prepare = usePrepareSettlement();
  const save = useSaveSettlementItems();
  const hidden = amountsHidden(s);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DraftItem[]>(s?.items ?? []);
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [move, setMove] = useState<SettlementMove | null>(null);
  const [paying, setPaying] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(s?.items ?? []);
  }, [s, editing]);

  const items: DraftItem[] = editing ? draft : (s?.items ?? []);
  const indexed = items.map((item, index) => ({ item, index }));
  const kept = items.filter((i) => !i.removed);
  const totals = useMemo(() => totalsOf(kept), [kept]);
  const changed = editing && JSON.stringify(draft) !== JSON.stringify(s?.items ?? []);
  // checked on the draft's own positions (the rows' keys); a removed row is never a problem
  const problems = settlementProblems(
    draft.map((it) => (it.removed ? { label: "removed", amount: 0 } : it)),
    { changed, note },
  );
  const shownProblems = tried ? problems : {};
  const may = (a: Parameters<typeof allowed>[1]) => canEdit && allowed(detail, a);
  const overdue = wagesOverdue(s, today);
  const step = s?.nextStep;

  /** A suggested recovery confirmed as it is (HR checked it against the recovery rules). */
  const confirmOne = (item: DraftItem) =>
    save.mutate(
      {
        id: detail.request.id,
        items: [
          {
            id: item.id,
            kind: item.kind,
            code: String(item.code),
            label: item.label,
            amount: item.amount,
            confirmed: true,
          },
        ],
        note: `${item.label}: confirmed against the recovery rules`,
      },
      {
        onSuccess: () => toast({ title: `${item.label}: confirmed` }),
        onError: (err: unknown) =>
          toast({
            title: "Couldn't confirm it",
            description: offboardingErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );

  const runPrepare = () =>
    prepare.mutate(
      { id: detail.request.id },
      {
        onSuccess: () => toast({ title: "Settlement prepared", description: "Check each item before submitting it." }),
        onError: (err: unknown) =>
          toast({
            title: "Couldn't prepare the settlement",
            description: offboardingErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );

  const download = async () => {
    setDownloading(true);
    try {
      const blob = await fetchSettlementBankFile(detail.request.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `FnF_bank_file_${detail.employee.code || detail.request.refNo}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({
        title: "Couldn't download the bank file",
        description: offboardingErrorText(err, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setDownloading(false);
    }
  };

  const dueDates = (
    <>
      <div
        className={cn("rounded-2xl px-3.5 py-2.5", overdue ? "bg-red-50 text-red-800" : "bg-slate-50 text-slate-800")}
        data-testid="wages-due"
      >
        <dt className="text-[11px] font-medium opacity-70">Wages due by</dt>
        <dd className="text-lg font-black leading-tight">{formatDate(s?.wagesDueDate)}</dd>
        <dd className="text-[11px] opacity-70">
          {overdue ? "Overdue: wages are never held for clearance" : "2 working days after the last working day"}
        </dd>
      </div>
      <div className="rounded-2xl bg-slate-50 px-3.5 py-2.5 text-slate-800" data-testid="gratuity-due">
        <dt className="text-[11px] font-medium opacity-70">Gratuity due by</dt>
        <dd className="text-lg font-black leading-tight">
          {s?.gratuityEligible === false ? "Not eligible" : formatDate(s?.gratuityDueDate)}
        </dd>
        <dd className="text-[11px] opacity-70">30 days from when it is payable</dd>
      </div>
    </>
  );

  if (!s?.exists) {
    return (
      <div className="space-y-4" data-testid="settlement-tab">
        <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5">
          <EmptyNote
            icon={Wallet}
            title="The settlement is not prepared yet"
            hint="Prepare works it out from the existing payroll, leave, compensation and Loan & Advance records for the last working date. Nothing is written to payroll; HR checks every item."
            testId="settlement-empty"
          />
          {hidden ? (
            <p className="mt-2 text-center text-xs text-slate-500" data-testid="settlement-hidden-note">
              Preparing it shows salary figures: it needs salary access.
            </p>
          ) : (
            may("prepareSettlement") && (
              <div className="mt-3 flex justify-center">
                <Button
                  className={PRIMARY}
                  disabled={prepare.isPending}
                  onClick={runPrepare}
                  data-testid="settlement-prepare"
                >
                  {prepare.isPending ? <Loader2 size={14} className="animate-spin" /> : <Wallet size={14} />}
                  Prepare settlement
                </Button>
              </div>
            )
          )}
        </section>
        {(s?.wagesDueDate || s?.gratuityDueDate) && <dl className="grid gap-3 sm:grid-cols-2">{dueDates}</dl>}
      </div>
    );
  }

  const shownTotals = editing ? totals : (s.totals ?? null);
  const unconfirmed = s.unconfirmedCount ?? (s.items ?? []).filter((i) => !i.confirmed).length;

  return (
    <div className="space-y-4" data-testid="settlement-tab">
      <section
        className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
        data-testid="settlement-head"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">Full &amp; final settlement</h3>
              <SettlementPill status={s.status} testId="settlement-status" />
            </div>
            <Chain settlement={s} />
            {step && (
              <p className="text-xs text-slate-600" data-testid="settlement-next-step">
                Waiting for: <b className="font-semibold">{step.label}</b>
                {step.external ? " (an outside reviewer, by a secure email link)" : ""}
              </p>
            )}
          </div>
          {canEdit && !editing && (
            <div className="flex flex-wrap gap-2">
              {may("prepareSettlement") && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  disabled={prepare.isPending}
                  onClick={runPrepare}
                  data-testid="settlement-reprepare"
                >
                  {prepare.isPending ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                  Prepare again
                </Button>
              )}
              {may("editSettlement") && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => {
                    setDraft(s.items ?? []);
                    setEditing(true);
                  }}
                  data-testid="settlement-edit"
                >
                  <Pencil size={13} /> Edit items
                </Button>
              )}
              {may("submitSettlement") && (
                <Button
                  size="sm"
                  className={PRIMARY}
                  disabled={unconfirmed > 0}
                  title={unconfirmed > 0 ? "Confirm or remove the suggested recoveries first" : undefined}
                  onClick={() => setMove("submit")}
                  data-testid="settlement-submit"
                >
                  <Send size={13} /> Submit for approval
                </Button>
              )}
              {may("advanceSettlement") && (
                <>
                  <Button
                    size="sm"
                    className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
                    onClick={() => setMove("approve")}
                    data-testid="settlement-approve"
                  >
                    <ThumbsUp size={13} /> Approve{step ? `: ${step.label}` : ""}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 border-red-200 text-red-700 hover:bg-red-50"
                    onClick={() => setMove("reject")}
                    data-testid="settlement-back"
                  >
                    <ThumbsDown size={13} /> Send back
                  </Button>
                </>
              )}
              {may("markPaid") && (
                <Button size="sm" className={PRIMARY} onClick={() => setPaying(true)} data-testid="settlement-paid">
                  <Banknote size={13} /> Record payment
                </Button>
              )}
              {may("closeSettlement") && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => setMove("close")}
                  data-testid="settlement-close"
                >
                  <Lock size={13} /> Close
                </Button>
              )}
              {!hidden && (s.approved || ["paid", "closed"].includes(s.status ?? "")) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  disabled={downloading}
                  onClick={download}
                  data-testid="settlement-bank-file"
                >
                  {downloading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                  Bank file
                </Button>
              )}
            </div>
          )}
        </div>

        <dl className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <div className="rounded-2xl bg-emerald-50 px-3.5 py-2.5 text-emerald-800" data-testid="total-earnings">
            <dt className="text-[11px] font-medium opacity-70">Total earnings</dt>
            <dd className="text-lg font-black leading-tight">
              <Amount value={shownTotals?.earnings} hidden={hidden} />
            </dd>
          </div>
          <div className="rounded-2xl bg-amber-50 px-3.5 py-2.5 text-amber-800" data-testid="total-deductions">
            <dt className="text-[11px] font-medium opacity-70">Total deductions</dt>
            <dd className="text-lg font-black leading-tight">
              <Amount value={shownTotals?.deductions} hidden={hidden} />
            </dd>
          </div>
          <div className="rounded-2xl bg-blue-50 px-3.5 py-2.5 text-blue-800" data-testid="total-net">
            <dt className="text-[11px] font-medium opacity-70">Net payable</dt>
            <dd className="text-lg font-black leading-tight">
              <Amount value={shownTotals?.net} hidden={hidden} strong testId="net-value" />
            </dd>
          </div>
          {dueDates}
        </dl>
        {hidden && (
          <p
            className="mt-3 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700"
            data-testid="settlement-hidden-note"
          >
            The amounts are hidden from your role (salary access). You can follow the status and the dates; the items
            cannot be edited here.
          </p>
        )}
        {unconfirmed > 0 && !hidden && s.status === "draft" && (
          <p
            className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900"
            data-testid="settlement-unconfirmed"
          >
            {unconfirmed} suggested {unconfirmed === 1 ? "recovery waits" : "recoveries wait"} for HR: confirm each
            against the recovery rules (an outstanding loan is never deducted in full on its own), or remove it.
          </p>
        )}
        {s.paidAt && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-emerald-700" data-testid="settlement-paid-line">
            <CheckCircle2 size={13} aria-hidden /> Paid {formatDate(s.paidAt)}
            {s.paymentMode ? ` by ${s.paymentMode.replace(/_/g, " ")}` : ""}
            {s.paymentRef ? ` · ${s.paymentRef}` : ""}
          </p>
        )}
        {s.notes && <p className="mt-2 text-xs text-slate-600">Notes: {s.notes}</p>}
      </section>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Item</TableHead>
                <TableHead className="hidden md:table-cell">How it was worked out</TableHead>
                <TableHead className={cn(editing ? "" : LAST, "text-right")}>Amount</TableHead>
                {editing && (
                  <TableHead className={`${LAST} w-10`}>
                    <span className="sr-only">Remove</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody data-testid="settlement-items">
              {(["earning", "deduction"] as const).map((kind) => (
                <ItemRows
                  key={kind}
                  kind={kind}
                  items={indexed.filter((x) => x.item.kind === kind)}
                  editing={editing}
                  hidden={hidden}
                  problems={shownProblems}
                  onChange={(i, patch) => setDraft((list) => list.map((it, j) => (j === i ? { ...it, ...patch } : it)))}
                  onConfirm={may("editSettlement") && !hidden ? confirmOne : undefined}
                  confirming={save.isPending ? (save.variables?.items?.[0]?.id ?? null) : null}
                />
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {editing && (
        <section
          className="clay-card space-y-3 rounded-2xl border border-slate-100 bg-white p-4"
          data-testid="settlement-editor"
        >
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => setDraft((l) => [...l, blankItem("earning")])}
              data-testid="add-earning"
            >
              <Plus size={13} /> Add an earning
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => setDraft((l) => [...l, blankItem("deduction")])}
              data-testid="add-deduction"
            >
              <Plus size={13} /> Add a deduction
            </Button>
          </div>
          <FormRow
            label="Why it changed (kept in the history)"
            htmlFor="set-note"
            required={changed}
            error={shownProblems.note}
          >
            <Textarea
              id="set-note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="rounded-xl text-sm"
              data-testid="settlement-note"
            />
          </FormRow>
          <ServerProblem text={problem} testId="settlement-error" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-700" data-testid="draft-net">
              Net payable now <b className="tabular-nums">{rupees(totals.net)}</b>
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(false);
                  setTried(false);
                  setNote("");
                  setProblem(null);
                }}
                disabled={save.isPending}
              >
                Cancel
              </Button>
              <Button
                className={PRIMARY}
                disabled={save.isPending || !changed}
                onClick={() => {
                  setTried(true);
                  if (Object.keys(problems).length > 0) return;
                  setProblem(null);
                  save.mutate(
                    { id: detail.request.id, items: itemChanges(draft), note: note.trim() },
                    {
                      onSuccess: () => {
                        toast({ title: "Settlement saved" });
                        setEditing(false);
                        setTried(false);
                        setNote("");
                      },
                      onError: (err: unknown) =>
                        setProblem(offboardingErrorText(err, "The settlement could not be saved.")),
                    },
                  );
                }}
                data-testid="settlement-save"
              >
                {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save items
              </Button>
            </div>
          </div>
        </section>
      )}

      {(s.history ?? []).length > 0 && (
        <section
          className="clay-card rounded-2xl border border-slate-100 bg-white p-4"
          data-testid="settlement-history"
        >
          <h4 className="mb-2 text-xs font-semibold text-slate-600">History</h4>
          <ul className="space-y-1.5">
            {(s.history ?? []).map((h, i) => (
              <li key={i} className="text-xs text-slate-600">
                <span className="font-medium text-slate-800">{h.stage.replace(/_/g, " ")}</span>
                {h.by ? ` · ${h.by}` : ""}
                {h.at ? `, ${formatWhen(h.at)}` : ""}
                {h.comment ? ` · “${h.comment}”` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}

      {move && <MoveDialog detail={detail} move={move} onClose={() => setMove(null)} />}
      {paying && <PaidDialog detail={detail} onClose={() => setPaying(false)} />}
    </div>
  );
}
