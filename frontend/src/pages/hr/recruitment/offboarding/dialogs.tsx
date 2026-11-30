import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  CalendarClock,
  CheckCircle2,
  Circle,
  ExternalLink,
  FileSignature,
  Flag,
  Loader2,
  RotateCcw,
  Send,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  TimerReset,
  UserX,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { canApprove, useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import { cleanRejectRemark, rejectRemarkProblem } from "@/lib/reject-remark";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import {
  offboardingErrorReasons,
  offboardingErrorText,
  useChangeResignationLwd,
  useCompleteOffboarding,
  useConfirmSeparation,
  useDecideClearanceTask,
  useDecideResignation,
  useEarlyRelease,
  useIssueOffboardingLetters,
  useLetterTemplates,
  useMdDecideResignation,
  useNoticeWaiver,
  useOffboardingSettings,
  useRecordSeparationCheck,
  useResignation,
  useSendExitPortalLink,
  useSeparationValidation,
  useWithdrawal,
  type ClearanceStatus,
  type OffboardingCheck,
  type OffboardingDecision,
  type ResignationDetail,
} from "@/lib/api-client/custom-hooks";
import { CLEARANCE_LABEL, CLEARANCE_STATUSES, checkLabel, employeeName, formatDate, pendingClearance } from "./logic";
import { FormRow, ServerProblem } from "./parts";
import { OFFBOARDING_TAB_KEY, requestPath } from "./routes";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

type Base = { open: boolean; onClose: () => void };

/** A dialog's frame: the title with its icon, the sentence under it, then the body. */
function Frame({
  open,
  onClose,
  busy,
  title,
  icon,
  description,
  testId,
  wide,
  children,
}: Base & {
  busy: boolean;
  title: ReactNode;
  icon: ReactNode;
  description?: ReactNode;
  testId: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className={cn(
          "max-h-[92vh] w-[calc(100vw-1.5rem)] overflow-y-auto p-4 sm:p-6",
          wide ? "max-w-2xl" : "max-w-md",
        )}
        data-testid={testId}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {icon} {title}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function Footer({ onClose, busy, children }: { onClose: () => void; busy: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" onClick={onClose} disabled={busy}>
        Cancel
      </Button>
      {children}
    </div>
  );
}

const currentLwd = (detail: ResignationDetail): string | null =>
  detail.request.lastWorkingDate ?? detail.notice?.effective ?? detail.notice?.computed ?? null;

// ── Approve / reject (HR's step, or management's recorded by HR) ──

/**
 * The resignation's decision at HR's step (through the existing resignation workflow) or management's step recorded by
 * HR. Approving needs no remark and may confirm the last working date; rejecting needs the reason (lib/reject-remark, the
 * HRMS-wide rule). The owner: management approval confirms the separation arrangements, it must not hold a lawful
 * resignation back for ever. Nothing is deactivated by an approval.
 */
export function DecisionDialog({
  open,
  onClose,
  detail,
  decision,
  md = false,
}: Base & { detail: ResignationDetail; decision: OffboardingDecision; md?: boolean }) {
  const { toast } = useToast();
  const hr = useDecideResignation();
  const management = useMdDecideResignation();
  const mutation = md ? management : hr;
  const [comment, setComment] = useState("");
  const [lwd, setLwd] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lwdNow = currentLwd(detail);
  useEffect(() => {
    if (!open) return;
    setComment("");
    setLwd(lwdNow ?? "");
    setTried(false);
    setProblem(null);
  }, [open, decision, lwdNow]);
  const rejecting = decision === "reject";
  const missing = rejecting ? rejectRemarkProblem(comment) : null;
  const submitted = detail.request.submittedOn;
  const lwdProblem =
    !rejecting && lwd && submitted && lwd < submitted ? "The date is before the resignation date." : null;
  const name = employeeName(detail.request);
  const finishes = detail.approval ? detail.approval.steps.filter((s) => s.state !== "approved").length <= 1 : true;

  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      testId="decision-dialog"
      icon={
        rejecting ? (
          <ThumbsDown size={18} className="text-red-600" aria-hidden />
        ) : (
          <ThumbsUp size={18} className="text-emerald-600" aria-hidden />
        )
      }
      title={`${rejecting ? "Reject" : "Approve"} ${name}'s resignation${md ? " (management)" : ""}?`}
      description={
        rejecting
          ? "The employee is told the reason. Nothing changes in attendance or payroll."
          : md
            ? "Recorded as management's decision: the resignation is accepted and the notice period, clearance and reminders start."
            : finishes
              ? "This is the last step: the resignation is accepted (or goes to management when Settings ask for it). The employee stays active through the notice period."
              : "The resignation moves to the next step of its approval."
      }
    >
      {!rejecting && (
        <FormRow
          label="Last working date"
          htmlFor="decision-lwd"
          hint="Confirm it now, or leave the date the notice period gives."
          error={tried ? lwdProblem : null}
        >
          <Input
            id="decision-lwd"
            type="date"
            value={lwd}
            onChange={(e) => setLwd(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="decision-lwd"
          />
        </FormRow>
      )}
      <FormRow
        label={rejecting ? "Reason for rejecting" : "Comment (optional)"}
        htmlFor="decision-comment"
        required={rejecting}
        error={tried ? missing : null}
      >
        <Textarea
          id="decision-comment"
          rows={3}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          className="rounded-xl text-sm"
          data-testid="decision-comment"
        />
      </FormRow>
      <ServerProblem text={problem} testId="decision-error" />
      <Footer onClose={onClose} busy={mutation.isPending}>
        <Button
          className={rejecting ? "gap-1.5 bg-red-600 text-white hover:bg-red-700" : PRIMARY}
          disabled={mutation.isPending}
          onClick={() => {
            setTried(true);
            if (missing || lwdProblem) return;
            setProblem(null);
            mutation.mutate(
              {
                id: detail.request.id,
                decision,
                comment: rejecting ? cleanRejectRemark(comment) : comment.trim(),
                ...(!rejecting && lwd && lwd !== lwdNow ? { lastWorkingDate: lwd } : {}),
              },
              {
                onSuccess: () => {
                  toast({ title: rejecting ? "Resignation rejected" : "Resignation approved", description: name });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The decision could not be saved.")),
              },
            );
          }}
          data-testid="decision-confirm"
        >
          {mutation.isPending ? (
            <Loader2 size={14} className="animate-spin" />
          ) : rejecting ? (
            <ThumbsDown size={14} />
          ) : (
            <ThumbsUp size={14} />
          )}
          {rejecting ? "Reject" : "Approve"}
        </Button>
      </Footer>
    </Frame>
  );
}

// ── Change the last working date / early release ──

/** A new last working date (with its reason), or an authorised early release (an earlier date, no notice recovery).
 *  Every scheduled email is planned again for the new date. */
export function LwdDialog({
  open,
  onClose,
  detail,
  early = false,
}: Base & { detail: ResignationDetail; early?: boolean }) {
  const { toast } = useToast();
  const change = useChangeResignationLwd();
  const release = useEarlyRelease();
  const mutation = early ? release : change;
  const current = currentLwd(detail);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setDate(current ?? "");
    setReason("");
    setTried(false);
    setProblem(null);
  }, [open, current]);
  const submitted = detail.request.submittedOn;
  const dateProblem = !date
    ? "Choose the date."
    : submitted && date < submitted
      ? "The date is before the resignation date."
      : early && current && date >= current
        ? "An early release ends before the current last working date."
        : !early && date === current
          ? "This is already the last working date."
          : null;
  const reasonProblem = reason.trim().length < 3 ? "Write the reason (it is kept in the history)." : null;

  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={mutation.isPending}
      testId={early ? "early-release-dialog" : "lwd-dialog"}
      icon={
        early ? (
          <TimerReset size={18} className="text-[#006496]" aria-hidden />
        ) : (
          <CalendarClock size={18} className="text-[#006496]" aria-hidden />
        )
      }
      title={early ? "Approve an early release" : "Change the last working date"}
      description={
        <>
          Now {formatDate(current)}.{" "}
          {early
            ? "The employee leaves earlier with authorisation: no notice period recovery is made."
            : "The employee, HR and the Department Head get the updated date; every reminder is planned again."}
        </>
      }
    >
      <div className="grid gap-3">
        <FormRow
          label={early ? "Released on (last working date)" : "New last working date"}
          htmlFor="lwd-date"
          required
          error={tried ? dateProblem : null}
        >
          <Input
            id="lwd-date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="lwd-date"
          />
        </FormRow>
        <FormRow label="Reason" htmlFor="lwd-reason" required error={tried ? reasonProblem : null}>
          <Textarea
            id="lwd-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="lwd-reason"
          />
        </FormRow>
      </div>
      <ServerProblem text={problem} testId="lwd-error" />
      <Footer onClose={onClose} busy={mutation.isPending}>
        <Button
          className={PRIMARY}
          disabled={mutation.isPending}
          onClick={() => {
            setTried(true);
            if (dateProblem || reasonProblem) return;
            setProblem(null);
            mutation.mutate(
              { id: detail.request.id, date, reason: reason.trim() },
              {
                onSuccess: () => {
                  toast({
                    title: early ? "Early release recorded" : "Last working date changed",
                    description: formatDate(date),
                  });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The date could not be saved.")),
              },
            );
          }}
          data-testid="lwd-confirm"
        >
          {mutation.isPending ? <Loader2 size={14} className="animate-spin" /> : <CalendarClock size={14} />}
          {early ? "Approve early release" : "Save the new date"}
        </Button>
      </Footer>
    </Frame>
  );
}

// ── Notice waiver ──

/** Records an authorised waiver of the notice (or withdraws one already recorded). */
export function WaiverDialog({ open, onClose, detail }: Base & { detail: ResignationDetail }) {
  const { toast } = useToast();
  const waive = useNoticeWaiver();
  const withdrawing = !!detail.request.noticeWaiver;
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setReason("");
    setTried(false);
    setProblem(null);
  }, [open]);
  const missing = !withdrawing && reason.trim().length < 3 ? "Write the reason for the waiver." : null;
  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={waive.isPending}
      testId="waiver-dialog"
      icon={<ShieldCheck size={18} className="text-[#006496]" aria-hidden />}
      title={withdrawing ? "Withdraw the notice waiver?" : "Record a notice waiver"}
      description={
        withdrawing
          ? "A short notice may then be recovered in the settlement again."
          : "An authorised waiver of the notice still to serve: the settlement makes no notice period recovery."
      }
    >
      <FormRow
        label={withdrawing ? "Why (optional)" : "Reason and who authorised it"}
        htmlFor="waiver-reason"
        required={!withdrawing}
        error={tried ? missing : null}
      >
        <Textarea
          id="waiver-reason"
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="rounded-xl text-sm"
          data-testid="waiver-reason"
        />
      </FormRow>
      <ServerProblem text={problem} testId="waiver-error" />
      <Footer onClose={onClose} busy={waive.isPending}>
        <Button
          className={PRIMARY}
          disabled={waive.isPending}
          onClick={() => {
            setTried(true);
            if (missing) return;
            setProblem(null);
            waive.mutate(
              { id: detail.request.id, reason: reason.trim(), waive: !withdrawing },
              {
                onSuccess: () => {
                  toast({ title: withdrawing ? "Notice waiver withdrawn" : "Notice waiver recorded" });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The waiver could not be saved.")),
              },
            );
          }}
          data-testid="waiver-confirm"
        >
          {waive.isPending ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
          {withdrawing ? "Withdraw the waiver" : "Record the waiver"}
        </Button>
      </Footer>
    </Frame>
  );
}

// ── Withdrawal ──

/**
 * The employee's withdrawal. When a request waits: accept it (every exit task and scheduled email is cancelled, the
 * employee stays) or keep the resignation (the reason is needed). Without one: HR records the employee's wish to
 * withdraw (the reason is needed), then decides it.
 */
export function WithdrawalDialog({ open, onClose, detail }: Base & { detail: ResignationDetail }) {
  const { toast } = useToast();
  const withdrawal = useWithdrawal();
  const waiting = detail.request.withdrawal?.requestedAt ?? null;
  const [decision, setDecision] = useState<OffboardingDecision>("approve");
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setDecision("approve");
    setReason("");
    setTried(false);
    setProblem(null);
  }, [open]);
  const action = !waiting ? "request" : decision;
  const missing =
    action === "reject"
      ? rejectRemarkProblem(reason)
      : action === "request" && reason.trim().length < 3
        ? "Write what the employee asked."
        : null;
  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={withdrawal.isPending}
      testId="withdrawal-dialog"
      icon={<RotateCcw size={18} className="text-[#006496]" aria-hidden />}
      title={waiting ? "Withdrawal request" : "Record a withdrawal request"}
      description={
        waiting ? (
          <>
            {employeeName(detail.request)} asked to withdraw the resignation
            {detail.request.withdrawal?.reason ? `: "${detail.request.withdrawal.reason}"` : "."}
          </>
        ) : (
          "The employee asked HR to withdraw the resignation. It is recorded first, then decided."
        )
      }
    >
      {waiting && (
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Decision">
          {(
            [
              ["approve", "Accept the withdrawal", "The employee stays; every exit task and email is cancelled."],
              ["reject", "Keep the resignation", "The exit goes on as planned."],
            ] as const
          ).map(([value, label, hint]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={decision === value}
              onClick={() => setDecision(value)}
              className={cn(
                "rounded-xl border px-3 py-2.5 text-left text-sm",
                decision === value
                  ? "border-[#006496] bg-sky-50 text-slate-900 ring-2 ring-[#006496]/15"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
              )}
              data-testid={`withdrawal-${value}`}
            >
              <span className="block font-semibold">{label}</span>
              <span className="block text-[11px] text-slate-500">{hint}</span>
            </button>
          ))}
        </div>
      )}
      <FormRow
        label={action === "approve" ? "Comment (optional)" : "Reason"}
        htmlFor="withdrawal-reason"
        required={action !== "approve"}
        error={tried ? missing : null}
      >
        <Textarea
          id="withdrawal-reason"
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="rounded-xl text-sm"
          data-testid="withdrawal-reason"
        />
      </FormRow>
      <ServerProblem text={problem} testId="withdrawal-error" />
      <Footer onClose={onClose} busy={withdrawal.isPending}>
        <Button
          className={PRIMARY}
          disabled={withdrawal.isPending}
          onClick={() => {
            setTried(true);
            if (missing) return;
            setProblem(null);
            withdrawal.mutate(
              {
                id: detail.request.id,
                action,
                reason: action === "reject" ? cleanRejectRemark(reason) : reason.trim(),
              },
              {
                onSuccess: () => {
                  toast({
                    title:
                      action === "request"
                        ? "Withdrawal request recorded"
                        : action === "approve"
                          ? "Withdrawal accepted"
                          : "Withdrawal declined",
                  });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The withdrawal could not be saved.")),
              },
            );
          }}
          data-testid="withdrawal-confirm"
        >
          {withdrawal.isPending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
          {action === "request" ? "Record the request" : "Save the decision"}
        </Button>
      </Footer>
    </Frame>
  );
}

// ── Exit documents ──

/** Issues exit letters from the offboarding templates (salary letters such as the F&F statement need salary access) and,
 *  with "Email them", sends them to the employee. */
export function IssueLettersDialog({ open, onClose, detail }: Base & { detail: ResignationDetail }) {
  const { toast } = useToast();
  const templates = useLetterTemplates("offboarding");
  const settings = useOffboardingSettings(open);
  const issue = useIssueOffboardingLetters();
  const salaryHidden = detail.allowedActions?.salaryVisible === false || !!detail.settlement?.salaryHidden;
  const active = (templates.data ?? []).filter((t) => t.isActive);
  const issuedKeys = new Set(detail.letters.filter((l) => !l.revokedAt).map((l) => l.templateKey));
  const separated = ["separated", "completed"].includes(detail.request.stage);
  const defaults = separated ? settings.data?.lettersOnSeparation : settings.data?.lettersOnAccept;
  const [picked, setPicked] = useState<string[]>([]);
  const [send, setSend] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const activeKey = active.map((t) => t.key).join(",");

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    setSend(true);
    const usual = new Set(defaults ?? []);
    setPicked(
      active
        .filter((t) => usual.has(t.key) && !issuedKeys.has(t.key) && !(t.salaryRelated && salaryHidden))
        .map((t) => t.key),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeKey, (defaults ?? []).join(","), salaryHidden]);

  const toggle = (key: string) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={issue.isPending}
      testId="issue-letters-dialog"
      icon={<FileSignature size={18} className="text-[#006496]" aria-hidden />}
      title="Issue exit documents"
      description="Each document is made from its template with this employee's details, numbered and kept. The employee downloads them from the exit portal, also after leaving."
    >
      {templates.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : active.length === 0 ? (
        <p className="text-sm text-slate-500">
          There are no offboarding letter templates. Add them in Recruitment settings.
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200" data-testid="letters-choices">
          {active.map((t) => {
            const blocked = t.salaryRelated && salaryHidden;
            const issued = issuedKeys.has(t.key);
            return (
              <li key={t.key}>
                <label
                  className={cn(
                    "flex items-start gap-2.5 px-3 py-2.5 text-sm",
                    blocked ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-slate-50",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={picked.includes(t.key)}
                    disabled={blocked}
                    onChange={() => toggle(t.key)}
                    className="mt-0.5 h-4 w-4 accent-[#006496]"
                    data-testid={`letter-pick-${t.key}`}
                  />
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900">{t.name}</span>
                    <span className="block text-[11px] text-slate-500">
                      {[
                        issued ? "Already issued: issuing again replaces it" : null,
                        blocked ? "Needs salary access" : t.salaryRelated ? "Has salary figures" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Ready to issue"}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={send}
          onChange={(e) => setSend(e.target.checked)}
          className="h-4 w-4 accent-[#006496]"
          data-testid="letters-send"
        />
        Email them to the employee now
      </label>
      <ServerProblem text={problem} testId="letters-error" />
      <Footer onClose={onClose} busy={issue.isPending}>
        <Button
          className={PRIMARY}
          disabled={issue.isPending || picked.length === 0}
          onClick={() => {
            setProblem(null);
            issue.mutate(
              { id: detail.request.id, templateKeys: picked, send },
              {
                onSuccess: () => {
                  toast({
                    title: `${picked.length} ${picked.length === 1 ? "document" : "documents"} issued`,
                    description: send ? "Emailed to the employee." : undefined,
                  });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The documents could not be issued.")),
              },
            );
          }}
          data-testid="letters-confirm"
        >
          {issue.isPending ? <Loader2 size={14} className="animate-spin" /> : <FileSignature size={14} />}
          Issue {picked.length > 0 ? picked.length : ""}
        </Button>
      </Footer>
    </Frame>
  );
}

// ── The exit portal link ──

export function RenewPortalDialog({ open, onClose, detail }: Base & { detail: ResignationDetail }) {
  const { toast } = useToast();
  const send = useSendExitPortalLink();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (open) setProblem(null);
  }, [open]);
  const to = detail.request.personalEmail || detail.employee.email || detail.portal?.email || "the employee";
  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={send.isPending}
      testId="renew-portal-dialog"
      icon={<Send size={18} className="text-[#006496]" aria-hidden />}
      title="Send a new exit portal link?"
      description={`A new private link goes to ${to}. The link sent before stops working.`}
    >
      <ServerProblem text={problem} testId="renew-error" />
      <Footer onClose={onClose} busy={send.isPending}>
        <Button
          className={PRIMARY}
          disabled={send.isPending}
          onClick={() =>
            send.mutate(
              { id: detail.request.id },
              {
                onSuccess: () => {
                  toast({ title: "Exit portal link sent", description: to });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The link could not be sent.")),
              },
            )
          }
          data-testid="renew-confirm"
        >
          {send.isPending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          Send the link
        </Button>
      </Footer>
    </Frame>
  );
}

// ── Complete ──

/** Closes the offboarding (the farewell letter and email); without a paid settlement it needs HR's reason. */
export function CompleteDialog({ open, onClose, detail }: Base & { detail: ResignationDetail }) {
  const { toast } = useToast();
  const complete = useCompleteOffboarding();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<{ text: string; reasons: string[] } | null>(null);
  useEffect(() => {
    if (!open) return;
    setReason("");
    setTried(false);
    setProblem(null);
  }, [open]);
  const paid = ["paid", "closed"].includes(detail.settlement?.status ?? "");
  const missing =
    !paid && reason.trim().length < 3 ? "The settlement is not paid: say why the offboarding closes." : null;
  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={complete.isPending}
      testId="complete-dialog"
      icon={<Flag size={18} className="text-emerald-600" aria-hidden />}
      title="Close the offboarding?"
      description="Use this once the exit documents are issued and the settlement is paid. The farewell email goes to the employee; the records and the exit portal stay."
    >
      {!paid && (
        <FormRow
          label="Reason (the settlement is not paid)"
          htmlFor="complete-reason"
          required
          error={tried ? missing : null}
        >
          <Textarea
            id="complete-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="complete-reason"
          />
        </FormRow>
      )}
      <ServerProblem text={problem?.text ?? null} reasons={problem?.reasons} testId="complete-error" />
      <Footer onClose={onClose} busy={complete.isPending}>
        <Button
          className={PRIMARY}
          disabled={complete.isPending}
          onClick={() => {
            setTried(true);
            if (missing) return;
            complete.mutate(
              { id: detail.request.id, ...(reason.trim() ? { reason: reason.trim() } : {}) },
              {
                onSuccess: () => {
                  toast({ title: "Offboarding completed", description: employeeName(detail.request) });
                  onClose();
                },
                onError: (err: unknown) =>
                  setProblem({
                    text: offboardingErrorText(err, "The offboarding could not be closed."),
                    reasons: offboardingErrorReasons(err),
                  }),
              },
            );
          }}
          data-testid="complete-confirm"
        >
          {complete.isPending ? <Loader2 size={14} className="animate-spin" /> : <Flag size={14} />}
          Complete offboarding
        </Button>
      </Footer>
    </Frame>
  );
}

// ── Final employee separation ──

/** The separation checks as a list (green tick / grey circle, the server's detail under each). */
export function Checklist({ checks, testId = "checklist" }: { checks: OffboardingCheck[]; testId?: string }) {
  return (
    <ul className="space-y-1.5" data-testid={testId}>
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-2 text-sm" data-testid={`check-${c.key}`} data-ok={c.ok}>
          {c.ok ? (
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" aria-label="Done" />
          ) : (
            <Circle
              size={16}
              className={cn("mt-0.5 shrink-0", c.needsNote || c.waivable ? "text-amber-400" : "text-slate-300")}
              aria-label="Not done"
            />
          )}
          <span className="min-w-0">
            <span className={c.ok ? "text-slate-800" : "font-medium text-slate-900"}>{checkLabel(c)}</span>
            {c.detail && (
              <span className={cn("block text-xs", c.ok ? "text-slate-500" : "text-amber-700")}>{c.detail}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The owner's "Final Employee Separation": who leaves (code, name, department), the checks with how many pass (read live
 * from the server as HR fills the reasons in), the current and the new employment status and the effective date, and
 * "Confirm Employee Separation" (approval right "Confirm employee separation"). Pending clearance needs a recorded reason
 * (a dispute must not block a lawful exit); the final attendance review is ticked here; an unverified personal email may
 * go ahead with a reason; an employee who still heads a department is reassigned first, or confirmed with "reassign
 * later". The server checks everything again and is safe to repeat; the employee is never deleted.
 */
export function SeparationDialog({ open, onClose, requestId }: Base & { requestId: number }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const level = useLevel();
  const detailQuery = useResignation(open ? requestId : null);
  const [clearanceNote, setClearanceNote] = useState("");
  const [reassignLater, setReassignLater] = useState(false);
  const [emailWaiver, setEmailWaiver] = useState("");
  // the checks are read again as the reason is written (a beat after typing stops)
  const note = useDebounced(clearanceNote, 400);
  const validation = useSeparationValidation(open ? requestId : null, { clearanceNote: note, reassignLater });
  const record = useRecordSeparationCheck();
  const confirm = useConfirmSeparation();
  const [problem, setProblem] = useState<{ text: string; reasons: string[] } | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!open) return;
    setClearanceNote("");
    setReassignLater(false);
    setEmailWaiver("");
    setProblem(null);
    setDone(false);
  }, [open]);

  const detail = detailQuery.data;
  const v = validation.data;
  const raw = v?.checks?.length ? v.checks : (detail?.validation ?? []);
  // the personal email waived with a reason counts as done here (the server checks it again on confirm)
  const checks = raw.map((c) =>
    c.key === "personal_email_verified" && !c.ok && emailWaiver.trim().length >= 3
      ? { ...c, ok: true, detail: `Waived: ${emailWaiver.trim()}` }
      : c,
  );
  const passed = checks.filter((c) => c.ok).length;
  const ready = checks.length > 0 && checks.every((c) => c.ok);
  const headOf = detail?.employee.headOf ?? [];
  const pending = detail ? pendingClearance(detail) : [];
  const attendance = checks.find((c) => c.key === "attendance_reviewed");
  const email = raw.find((c) => c.key === "personal_email_verified");
  const mayConfirm =
    level(OFFBOARDING_TAB_KEY.approvals) === "edit" &&
    canApprove(user, "separation_confirm") &&
    v?.canConfirm !== false &&
    detail?.allowedActions?.canConfirmSeparation !== false;
  const separated = done || v?.separated || (!!detail && !!detail.request.separatedAt);
  const effective = v?.effectiveDate ?? detail?.request.lastWorkingDate ?? null;

  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={confirm.isPending}
      wide
      testId="separation-dialog"
      icon={<UserX size={18} className="text-[#006496]" aria-hidden />}
      title="Final employee separation"
      description="Review before confirming. The employee becomes inactive; nothing is deleted."
    >
      {detailQuery.isLoading || !detail ? (
        detailQuery.isError ? (
          <ServerProblem text={offboardingErrorText(detailQuery.error, "The resignation could not be loaded.")} />
        ) : (
          <Skeleton className="h-64 w-full" />
        )
      ) : separated ? (
        <div className="space-y-3 rounded-2xl bg-emerald-50 p-5 text-center" data-testid="separation-done">
          <CheckCircle2 size={30} className="mx-auto text-emerald-600" aria-hidden />
          <p className="text-base font-bold text-slate-900">
            {employeeName(detail.request)} is separated with effect from {formatDate(effective)}.
          </p>
          <p className="text-sm text-slate-600">
            The relieving documents and the exit portal email are on their way. Finish the follow-up tasks: biometric
            removal, ID card and assets, PF and ESI exit, and the settlement payment.
          </p>
          <Button asChild variant="outline">
            <Link href={requestPath(requestId, "timeline")}>Follow-up tasks</Link>
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <div
            className="space-y-3 rounded-2xl border border-slate-100 bg-slate-50 p-4"
            data-testid="separation-summary"
          >
            <div>
              <p className="text-base font-bold text-slate-900">{employeeName(detail.request)}</p>
              <p className="text-xs text-slate-500">
                <span className="font-mono">{detail.employee.code}</span> · {detail.employee.department?.name || "—"} ·{" "}
                {detail.employee.designation?.title || "—"}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-[11px] text-slate-500">Current employment status</dt>
                <dd className="font-semibold capitalize text-slate-900" data-testid="separation-current">
                  {v?.employee?.status || detail.employee.status || "active"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500">New employment status</dt>
                <dd className="font-semibold text-slate-900">Resigned (inactive)</dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500">Effective date</dt>
                <dd className="font-semibold text-slate-900" data-testid="separation-effective">
                  {formatDate(effective)}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500">Resignation</dt>
                <dd className="font-mono text-slate-900">{detail.request.refNo}</dd>
              </div>
            </dl>
            {v?.attendanceLink && (
              <a
                href={v.attendanceLink}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#006496] hover:underline"
                data-testid="separation-attendance-link"
              >
                <ExternalLink size={12} aria-hidden /> Open the final attendance
              </a>
            )}
          </div>
          <div className="space-y-2.5">
            <p className="text-sm font-bold text-slate-900">
              Separation checks{" "}
              <span className="font-semibold tabular-nums text-slate-500" data-testid="separation-count">
                {passed}/{checks.length} completed
              </span>
            </p>
            {validation.isLoading && checks.length === 0 ? (
              <Skeleton className="h-40 w-full" />
            ) : checks.length === 0 ? (
              <p className="text-sm text-slate-500">The checks could not be read. Refresh and try again.</p>
            ) : (
              <Checklist checks={checks} />
            )}
          </div>
          <div className="space-y-3 sm:col-span-2">
            {attendance && (
              <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={attendance.ok}
                  disabled={record.isPending}
                  onChange={(e) =>
                    record.mutate(
                      { id: requestId, check: "attendance_reviewed", done: e.target.checked },
                      {
                        onError: (err: unknown) =>
                          toast({
                            title: "Couldn't record the review",
                            description: offboardingErrorText(err, "Please try again."),
                            variant: "destructive",
                          }),
                      },
                    )
                  }
                  className="h-4 w-4 accent-[#006496]"
                  data-testid="separation-attendance"
                />
                I have reviewed the final attendance up to the last working day
              </label>
            )}
            {pending.length > 0 && (
              <FormRow
                label={`Clearance still open (${pending.map((t) => t.label).join(", ")}): why go ahead?`}
                htmlFor="separation-reason"
                required
                hint="A dispute must not block a lawful exit; the reason is kept with the separation."
              >
                <Textarea
                  id="separation-reason"
                  rows={2}
                  value={clearanceNote}
                  onChange={(e) => setClearanceNote(e.target.value)}
                  className="rounded-xl text-sm"
                  data-testid="separation-reason"
                />
              </FormRow>
            )}
            {email && !email.ok && (
              <FormRow
                label="Personal email not verified: why go ahead without it?"
                htmlFor="separation-email-waiver"
                hint="The employee confirms it on the exit portal; or record why the separation goes ahead now."
              >
                <Input
                  id="separation-email-waiver"
                  value={emailWaiver}
                  onChange={(e) => setEmailWaiver(e.target.value)}
                  className="h-9 rounded-xl"
                  data-testid="separation-email-waiver"
                />
              </FormRow>
            )}
            {headOf.length > 0 && (
              <div className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900" data-testid="separation-head">
                <p>
                  {employeeName(detail.request)} is still a Department Head ({headOf.map((d) => d.name).join(", ")}).
                  Reassign it in User Management first, or go ahead and reassign later (a task is made).
                </p>
                <label className="mt-2 flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={reassignLater}
                    onChange={(e) => setReassignLater(e.target.checked)}
                    className="h-4 w-4 accent-[#006496]"
                    data-testid="separation-reassign-later"
                  />
                  Reassign later
                </label>
              </div>
            )}
            {!ready && (
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="separation-blocked">
                Complete every check before confirming the separation.
              </p>
            )}
            {!mayConfirm && (
              <p className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700" data-testid="separation-no-right">
                Your account may not confirm separations (approval right &quot;Confirm employee separation&quot;).
              </p>
            )}
            <ServerProblem text={problem?.text ?? null} reasons={problem?.reasons} testId="separation-error" />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={onClose} disabled={confirm.isPending}>
                Close
              </Button>
              <Button
                className={PRIMARY}
                disabled={!ready || !mayConfirm || confirm.isPending}
                onClick={() => {
                  setProblem(null);
                  confirm.mutate(
                    {
                      id: requestId,
                      ...(clearanceNote.trim() ? { clearanceNote: clearanceNote.trim() } : {}),
                      ...(reassignLater ? { reassignLater: true } : {}),
                      ...(attendance?.ok ? { attendanceReviewed: true } : {}),
                      ...(email && !email.ok && emailWaiver.trim()
                        ? { waivers: { personal_email_verified: emailWaiver.trim() } }
                        : {}),
                    },
                    {
                      onSuccess: (r) => {
                        setDone(true);
                        toast({
                          title: r?.alreadySeparated ? "Already separated" : "Employee separation confirmed",
                          description: employeeName(detail.request),
                        });
                      },
                      onError: (err: unknown) =>
                        setProblem({
                          text: offboardingErrorText(err, "The separation could not be confirmed."),
                          reasons: offboardingErrorReasons(err),
                        }),
                    },
                  );
                }}
                data-testid="separation-confirm"
              >
                {confirm.isPending ? <Loader2 size={14} className="animate-spin" /> : <UserX size={14} />}
                Confirm Employee Separation
              </Button>
            </div>
          </div>
        </div>
      )}
    </Frame>
  );
}

// ── A department's clearance, recorded by HR ──

/** HR records a department's answer on its behalf (Cleared / Pending / Issue found / Not applicable, with remarks; an
 *  issue needs them). The department's reminders stop once it is no longer pending. */
export function ClearanceAnswerDialog({
  open,
  onClose,
  requestId,
  employee,
  task,
}: Base & {
  requestId: number;
  employee: string;
  task: { id: number; label: string; status: ClearanceStatus; remarks?: string };
}) {
  const { toast } = useToast();
  const decide = useDecideClearanceTask();
  const [status, setStatus] = useState<ClearanceStatus>(task.status === "pending" ? "cleared" : task.status);
  const [remarks, setRemarks] = useState(task.remarks ?? "");
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setStatus(task.status === "pending" ? "cleared" : task.status);
    setRemarks(task.remarks ?? "");
    setTried(false);
    setProblem(null);
  }, [open, task.id, task.status, task.remarks]);
  const missing = status === "issue_found" && remarks.trim().length < 3 ? "Describe the issue found." : null;
  return (
    <Frame
      open={open}
      onClose={onClose}
      busy={decide.isPending}
      testId="clearance-answer-dialog"
      icon={<ShieldCheck size={18} className="text-[#006496]" aria-hidden />}
      title={`${task.label}: record the clearance`}
      description={`For ${employee}, on the department's behalf. The department's own link keeps working.`}
    >
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Clearance">
        {CLEARANCE_STATUSES.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={status === value}
            onClick={() => setStatus(value)}
            className={cn(
              "min-h-10 rounded-xl border px-3 text-sm font-semibold",
              status === value
                ? "border-[#006496] bg-sky-50 text-slate-900 ring-2 ring-[#006496]/15"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50",
            )}
            data-testid={`answer-${value}`}
          >
            {CLEARANCE_LABEL[value]}
          </button>
        ))}
      </div>
      <FormRow
        label="Remarks"
        htmlFor="answer-remarks"
        required={status === "issue_found"}
        error={tried ? missing : null}
      >
        <Textarea
          id="answer-remarks"
          rows={2}
          value={remarks}
          onChange={(e) => setRemarks(e.target.value)}
          className="rounded-xl text-sm"
          data-testid="answer-remarks"
        />
      </FormRow>
      <ServerProblem text={problem} testId="answer-error" />
      <Footer onClose={onClose} busy={decide.isPending}>
        <Button
          className={PRIMARY}
          disabled={decide.isPending}
          onClick={() => {
            setTried(true);
            if (missing) return;
            setProblem(null);
            decide.mutate(
              { id: requestId, taskId: task.id, status, remarks: remarks.trim() },
              {
                onSuccess: () => {
                  toast({ title: `${task.label}: ${CLEARANCE_LABEL[status].toLowerCase()}` });
                  onClose();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The clearance could not be saved.")),
              },
            );
          }}
          data-testid="answer-confirm"
        >
          {decide.isPending ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
          Save
        </Button>
      </Footer>
    </Frame>
  );
}
