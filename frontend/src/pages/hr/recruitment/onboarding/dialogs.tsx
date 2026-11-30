import { useEffect, useState } from "react";
import { Link } from "wouter";
import {
  BadgeCheck,
  CalendarCheck2,
  CheckCircle2,
  Circle,
  FilePlus2,
  FileSignature,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  UserPlus,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { canApprove, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  onboardingErrorReasons,
  onboardingErrorText,
  useCancelOnboarding,
  useConfirmOnboardingJoining,
  useInsertOnboardingCandidate,
  useIssueOnboardingLetters,
  useLetterTemplates,
  useOnboardingCandidate,
  useOnboardingSettings,
  useRequestOnboardingCorrections,
  useRequestOnboardingDocument,
  useResendOnboardingInvitation,
  useUpdateOnboardingCandidate,
  type OnboardingCandidateDetail,
  type OnboardingCheck,
} from "@/lib/api-client/custom-hooks";
import {
  REVIEWABLE,
  allChecksPass,
  candidateName,
  checkLabel,
  formatDate,
  isMobile,
  normalisePhone,
  pendingCorrections,
  rupees,
  todayIso,
} from "./logic";
import { FormRow, NativeSelect, ServerProblem } from "./parts";
import { ONBOARDING_TAB_KEY, candidatePath } from "./routes";
import { useLevel } from "@/lib/tab-access";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

type Base = { open: boolean; onClose: () => void };

// ── Resend the invitation ──

export function ResendInvitationDialog({
  open,
  onClose,
  candidateId,
  email,
}: Base & { candidateId: number; email: string }) {
  const { toast } = useToast();
  const resend = useResendOnboardingInvitation();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (open) setProblem(null);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !resend.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="resend-dialog">
        <DialogHeader>
          <DialogTitle>Send the invitation again?</DialogTitle>
          <DialogDescription>A new private link goes to {email}. The link sent before stops working.</DialogDescription>
        </DialogHeader>
        <ServerProblem text={problem} testId="resend-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={resend.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={resend.isPending}
            onClick={() =>
              resend.mutate(
                { id: candidateId },
                {
                  onSuccess: () => {
                    toast({ title: "Invitation sent again", description: `A new link went to ${email}.` });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The invitation could not be sent.")),
                },
              )
            }
            data-testid="resend-confirm"
          >
            {resend.isPending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            Send again
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Cancel / did not join ──

export function CancelDialog({ open, onClose, candidateId, name }: Base & { candidateId: number; name: string }) {
  const { toast } = useToast();
  const cancel = useCancelOnboarding();
  const [reason, setReason] = useState("");
  const [didNotJoin, setDidNotJoin] = useState(false);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setReason("");
    setDidNotJoin(false);
    setShow(false);
    setProblem(null);
  }, [open]);
  const missing = reason.trim().length < 3;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !cancel.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="cancel-dialog">
        <DialogHeader>
          <DialogTitle>Close {name}&apos;s onboarding?</DialogTitle>
          <DialogDescription>
            Every scheduled email stops and the portal link stops working. The record stays in History and can be
            reopened.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-start gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-sm">
          <input
            type="checkbox"
            checked={didNotJoin}
            onChange={(e) => setDidNotJoin(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#006496]"
            data-testid="cancel-did-not-join"
          />
          <span>
            <b className="text-slate-900">The candidate did not join</b>
            <span className="block text-xs text-slate-500">Recorded as "Did not join" instead of "Cancelled".</span>
          </span>
        </label>
        <FormRow
          label="Reason"
          htmlFor="cancel-reason"
          required
          error={show && missing ? "Write why the onboarding is closed." : null}
        >
          <Textarea
            id="cancel-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="cancel-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="cancel-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={cancel.isPending}>
            Keep it open
          </Button>
          <Button
            variant="destructive"
            className="gap-1.5"
            disabled={cancel.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              cancel.mutate(
                { id: candidateId, reason: reason.trim(), didNotJoin },
                {
                  onSuccess: () => {
                    toast({ title: didNotJoin ? "Marked as did not join" : "Onboarding cancelled" });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The onboarding could not be closed.")),
                },
              );
            }}
            data-testid="cancel-confirm"
          >
            {cancel.isPending ? <Loader2 size={14} className="animate-spin" /> : <XCircle size={14} />}
            {didNotJoin ? "Mark as did not join" : "Cancel onboarding"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Request corrections ──

export function RequestCorrectionsDialog({ open, onClose, detail }: Base & { detail: OnboardingCandidateDetail }) {
  const { toast } = useToast();
  const settings = useOnboardingSettings(open);
  const send = useRequestOnboardingCorrections();
  const items = pendingCorrections(detail);
  const [days, setDays] = useState("");
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setDays("");
    setMessage("");
    setProblem(null);
  }, [open]);
  const usual = settings.data?.correctionDays ?? 2;
  const daysValue = days.trim() ? Number(days) : null;
  const badDays = daysValue !== null && (!Number.isInteger(daysValue) || daysValue < 1 || daysValue > 30);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg" data-testid="corrections-dialog">
        <DialogHeader>
          <DialogTitle>Request corrections</DialogTitle>
          <DialogDescription>
            The candidate gets an email with these items and a link. Only these parts open again on the portal; what is
            verified stays locked.
          </DialogDescription>
        </DialogHeader>
        {items.length === 0 ? (
          <p className="rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900" data-testid="corrections-none">
            Mark a section or a document as &quot;Needs correction&quot; first, with the reason.
          </p>
        ) : (
          <ul className="space-y-1.5" data-testid="corrections-items">
            {items.map((item) => (
              <li
                key={`${item.kind}-${item.label}`}
                className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2"
              >
                <p className="text-sm font-semibold text-slate-900">{item.label}</p>
                <p className="text-xs text-amber-900">{item.reason || "No reason written"}</p>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
          <FormRow
            label="Days to correct"
            htmlFor="corr-days"
            error={badDays ? "1 to 30 days." : null}
            hint={`Usual: ${usual}`}
          >
            <Input
              id="corr-days"
              type="number"
              min={1}
              max={30}
              inputMode="numeric"
              value={days}
              placeholder={String(usual)}
              onChange={(e) => setDays(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="corr-days"
            />
          </FormRow>
          <FormRow label="Message to the candidate" htmlFor="corr-message" hint="Optional, added to the email.">
            <Textarea
              id="corr-message"
              rows={2}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="rounded-xl text-sm"
              data-testid="corr-message"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="corrections-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={send.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={send.isPending || items.length === 0 || badDays}
            onClick={() =>
              send.mutate(
                {
                  id: detail.candidate.id,
                  ...(daysValue ? { deadlineDays: daysValue } : {}),
                  ...(message.trim() ? { message: message.trim() } : {}),
                },
                {
                  onSuccess: () => {
                    toast({ title: "Corrections requested", description: `${items.length} item(s) went back.` });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The corrections could not be sent.")),
                },
              )
            }
            data-testid="corrections-send"
          >
            {send.isPending ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            Send to the candidate
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Request one more document ──

export function RequestDocumentDialog({ open, onClose, detail }: Base & { detail: OnboardingCandidateDetail }) {
  const { toast } = useToast();
  const settings = useOnboardingSettings(open);
  const request = useRequestOnboardingDocument();
  const have = new Set(detail.documents.filter((d) => d.requirement !== "not_applicable").map((d) => d.key));
  const choices = (settings.data?.documentRequirements ?? []).filter((r) => !have.has(r.key));
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [reason, setReason] = useState("");
  const [requirement, setRequirement] = useState<"mandatory" | "optional">("mandatory");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setKey("");
    setLabel("");
    setReason("");
    setRequirement("mandatory");
    setShow(false);
    setProblem(null);
  }, [open]);
  const custom = key === "";
  const finalLabel = custom ? label.trim() : (choices.find((c) => c.key === key)?.label ?? label);
  const problems = {
    label: !finalLabel ? "Name the document." : null,
    reason: reason.trim().length < 3 ? "Tell the candidate why it is needed." : null,
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !request.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="request-document-dialog">
        <DialogHeader>
          <DialogTitle>Ask for another document</DialogTitle>
          <DialogDescription>
            Only this document opens on the candidate&apos;s portal; nothing else is reopened.
            {REVIEWABLE.includes(detail.candidate.status)
              ? " The candidate is emailed at once (as a correction request)."
              : " It is added to the candidate's list of documents."}
          </DialogDescription>
        </DialogHeader>
        <FormRow label="Document" htmlFor="rd-key">
          <NativeSelect id="rd-key" value={key} onChange={setKey} label="Document" className="w-full" testId="rd-key">
            <option value="">Another document (write its name)</option>
            {choices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </NativeSelect>
        </FormRow>
        {custom && (
          <FormRow label="Document name" htmlFor="rd-label" required error={show ? problems.label : null}>
            <Input
              id="rd-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Typing certificate"
              className="h-9 rounded-xl"
              data-testid="rd-label"
            />
          </FormRow>
        )}
        <FormRow label="Why it is needed" htmlFor="rd-reason" required error={show ? problems.reason : null}>
          <Textarea
            id="rd-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="rd-reason"
          />
        </FormRow>
        <FormRow label="Requirement" htmlFor="rd-req">
          <NativeSelect
            id="rd-req"
            value={requirement}
            onChange={(v) => setRequirement(v as "mandatory" | "optional")}
            label="Requirement"
            className="w-full"
            testId="rd-req"
          >
            <option value="mandatory">Mandatory</option>
            <option value="optional">Optional</option>
          </NativeSelect>
        </FormRow>
        <ServerProblem text={problem} testId="rd-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={request.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={request.isPending}
            onClick={() => {
              setShow(true);
              if (problems.label || problems.reason) return;
              request.mutate(
                {
                  id: detail.candidate.id,
                  ...(custom ? {} : { key }),
                  label: finalLabel,
                  reason: reason.trim(),
                  requirement,
                },
                {
                  onSuccess: () => {
                    toast({ title: "Document requested", description: `${finalLabel}: the candidate was told.` });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The document could not be requested.")),
                },
              );
            }}
            data-testid="rd-send"
          >
            {request.isPending ? <Loader2 size={14} className="animate-spin" /> : <FilePlus2 size={14} />}
            Ask for it
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Issue company letters ──

export function IssueLettersDialog({ open, onClose, detail }: Base & { detail: OnboardingCandidateDetail }) {
  const { toast } = useToast();
  const templates = useLetterTemplates("onboarding");
  const settings = useOnboardingSettings(open);
  const issue = useIssueOnboardingLetters();
  const salaryConfirmed = !!detail.employment?.salaryConfirmed;
  const salaryHidden = !!detail.employment?.salaryHidden;
  const active = (templates.data ?? []).filter((t) => t.isActive);
  const issuedKeys = new Set(detail.letters.filter((l) => !l.revokedAt).map((l) => l.templateKey));
  const [picked, setPicked] = useState<string[]>([]);
  const [send, setSend] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const defaults = settings.data?.lettersAfterVerification;
  const activeKey = active.map((t) => t.key).join(",");

  useEffect(() => {
    if (!open) return;
    setProblem(null);
    setSend(true);
    // Settings' letters after verification, not yet issued, that may be issued now
    const usual = new Set(defaults ?? []);
    setPicked(
      active
        .filter(
          (t) => usual.has(t.key) && !issuedKeys.has(t.key) && (!t.salaryRelated || (salaryConfirmed && !salaryHidden)),
        )
        .map((t) => t.key),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeKey, (defaults ?? []).join(","), salaryConfirmed]);

  const toggle = (key: string) => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !issue.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto"
        data-testid="issue-letters-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSignature size={18} className="text-[#006496]" aria-hidden /> Issue company letters
          </DialogTitle>
          <DialogDescription>
            Each letter is made from its template with this candidate&apos;s details, numbered and kept. The candidate
            reads and accepts them on the portal.
          </DialogDescription>
        </DialogHeader>
        {!salaryConfirmed && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="letters-salary-note">
            Salary letters stay off until the salary is confirmed on the Employment tab.
          </p>
        )}
        {templates.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : active.length === 0 ? (
          <p className="text-sm text-slate-500">
            There are no onboarding letter templates. Add them in Recruitment settings.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200" data-testid="letters-choices">
            {active.map((t) => {
              const blocked = t.salaryRelated && (!salaryConfirmed || salaryHidden);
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
                      <span className="block font-semibold text-slate-900">{t.name}</span>
                      <span className="block text-xs text-slate-500">
                        {[
                          t.requiresAck ? "Needs acceptance" : "For information",
                          t.salaryRelated ? "Salary letter" : null,
                          issued ? "Issued already: a new version replaces it" : null,
                          blocked ? (salaryHidden ? "Hidden: needs salary access" : "Confirm the salary first") : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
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
          Email the letters to the candidate now (PDFs attached, with the portal link)
        </label>
        <ServerProblem text={problem} testId="letters-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={issue.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={issue.isPending || picked.length === 0}
            onClick={() =>
              issue.mutate(
                { id: detail.candidate.id, templateKeys: picked, send },
                {
                  onSuccess: () => {
                    toast({
                      title: `${picked.length} letter(s) issued`,
                      description: send ? "Emailed to the candidate." : undefined,
                    });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The letters could not be issued.")),
                },
              )
            }
            data-testid="letters-issue"
          >
            {issue.isPending ? <Loader2 size={14} className="animate-spin" /> : <FileSignature size={14} />}
            Issue {picked.length || ""} letter{picked.length === 1 ? "" : "s"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Confirm joining ──

export function ConfirmJoiningDialog({ open, onClose, detail }: Base & { detail: OnboardingCandidateDetail }) {
  const { toast } = useToast();
  const confirm = useConfirmOnboardingJoining();
  const [date, setDate] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setProblem(null);
    // joining is confirmed on or after the day: a joining date still ahead starts as today
    const planned = detail.employment?.actualJoiningDate || detail.candidate.expectedJoiningDate || todayIso();
    setDate(planned > todayIso() ? todayIso() : planned);
  }, [open, detail.employment?.actualJoiningDate, detail.candidate.expectedJoiningDate]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !confirm.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-sm" data-testid="joining-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarCheck2 size={18} className="text-[#006496]" aria-hidden /> Confirm joining
          </DialogTitle>
          <DialogDescription>
            The day {candidateName(detail.candidate)} actually reported for work. It becomes the employee&apos;s joining
            date.
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="Actual joining date"
          htmlFor="join-date"
          required
          error={
            !date ? "Choose the date." : date > todayIso() ? "Joining is confirmed on or after the joining day." : null
          }
        >
          <Input
            id="join-date"
            type="date"
            max={todayIso()}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="join-date"
          />
        </FormRow>
        <ServerProblem text={problem} testId="join-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={confirm.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={confirm.isPending || !date || date > todayIso()}
            onClick={() =>
              confirm.mutate(
                { id: detail.candidate.id, actualJoiningDate: date },
                {
                  onSuccess: () => {
                    toast({ title: "Joining confirmed", description: formatDate(date) });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The joining could not be confirmed.")),
                },
              )
            }
            data-testid="join-confirm"
          >
            {confirm.isPending ? <Loader2 size={14} className="animate-spin" /> : <BadgeCheck size={14} />}
            Confirm joining
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Edit the registration ──

/**
 * The registration facts HR may still change while the candidate is open: email, mobile, the expected joining date and the
 * submission deadline (both re-plan their reminders), the source and the notes. A new email sends the invitation again
 * with a new link (the server does it).
 */
export function EditRegistrationDialog({ open, onClose, detail }: Base & { detail: OnboardingCandidateDetail }) {
  const { toast } = useToast();
  const save = useUpdateOnboardingCandidate();
  const c = detail.candidate;
  const [email, setEmail] = useState(c.email);
  const [phone, setPhone] = useState(c.phone);
  const [joining, setJoining] = useState(c.expectedJoiningDate ?? "");
  const [deadline, setDeadline] = useState(c.submissionDeadline ?? "");
  const [notes, setNotes] = useState(c.notes ?? "");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setEmail(c.email);
    setPhone(c.phone);
    setJoining(c.expectedJoiningDate ?? "");
    setDeadline(c.submissionDeadline ?? "");
    setNotes(c.notes ?? "");
    setShow(false);
    setProblem(null);
  }, [open, c.email, c.phone, c.expectedJoiningDate, c.submissionDeadline, c.notes]);

  const problems = {
    email: /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/.test(email.trim()) ? null : "Write a valid email address.",
    phone: isMobile(phone) ? null : "Write a 10-digit mobile number.",
    deadline: deadline && deadline < todayIso() ? "The deadline has already passed." : null,
  };
  const changes: Record<string, string | null> = {};
  if (email.trim() !== c.email) changes.email = email.trim();
  if (normalisePhone(phone) !== normalisePhone(c.phone)) changes.phone = normalisePhone(phone);
  if ((joining || null) !== (c.expectedJoiningDate || null)) changes.expectedJoiningDate = joining || null;
  if ((deadline || null) !== (c.submissionDeadline || null) && deadline) changes.submissionDeadline = deadline;
  if (notes.trim() !== (c.notes ?? "").trim()) changes.notes = notes.trim();

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg" data-testid="edit-registration-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil size={17} className="text-[#006496]" aria-hidden /> Edit registration
          </DialogTitle>
          <DialogDescription>
            A new deadline or joining date re-plans its reminders. A new email address gets the invitation again with a
            new link.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormRow label="Email" htmlFor="er-email" required error={show ? problems.email : null}>
            <Input
              id="er-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="er-email"
            />
          </FormRow>
          <FormRow label="Mobile number" htmlFor="er-phone" required error={show ? problems.phone : null}>
            <Input
              id="er-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="er-phone"
            />
          </FormRow>
          <FormRow label="Expected joining date" htmlFor="er-joining">
            <Input
              id="er-joining"
              type="date"
              value={joining}
              onChange={(e) => setJoining(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="er-joining"
            />
          </FormRow>
          <FormRow
            label="Submission deadline"
            htmlFor="er-deadline"
            error={show ? problems.deadline : null}
            hint={c.overdue ? "A new deadline clears Overdue." : undefined}
          >
            <Input
              id="er-deadline"
              type="date"
              min={todayIso()}
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="er-deadline"
            />
          </FormRow>
          <FormRow label="Notes for HR" htmlFor="er-notes" className="sm:col-span-2">
            <Textarea
              id="er-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="rounded-xl text-sm"
              data-testid="er-notes"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="er-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={save.isPending || Object.keys(changes).length === 0}
            onClick={() => {
              setShow(true);
              if (problems.email || problems.phone || problems.deadline) return;
              save.mutate(
                { id: c.id, data: changes },
                {
                  onSuccess: () => {
                    toast({ title: "Registration saved" });
                    onClose();
                  },
                  onError: (err) => setProblem(onboardingErrorText(err, "The changes could not be saved.")),
                },
              );
            }}
            data-testid="er-save"
          >
            {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            Save changes
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Final employee approval ──

/** The owner's ten checks as a list (green tick / grey circle, the server's detail under a failed one). */
export function Checklist({ checks, testId = "checklist" }: { checks: OnboardingCheck[]; testId?: string }) {
  return (
    <ul className="space-y-1.5" data-testid={testId}>
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-2 text-sm" data-testid={`check-${c.key}`} data-ok={c.ok}>
          {c.ok ? (
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" aria-label="Done" />
          ) : (
            <Circle size={16} className="mt-0.5 shrink-0 text-slate-300" aria-label="Not done" />
          )}
          <span className="min-w-0">
            <span className={c.ok ? "text-slate-800" : "font-medium text-slate-900"}>{checkLabel(c)}</span>
            {!c.ok && c.detail && <span className="block text-xs text-amber-700">{c.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The owner's "Final Employee Approval": who will be created (name, code, department, designation, fixed salary, employee
 * type, joining date, unit), the ten final checks with how many pass, and "Approve & insert into HRMS", off until every
 * check passes and only for a login with the approval right "Insert candidate into HRMS". The server checks everything
 * again; its reasons are shown when it refuses. After the insert: the employee's link and the follow-up tasks.
 */
export function FinalApprovalDialog({ open, onClose, candidateId }: Base & { candidateId: number }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const detailQuery = useOnboardingCandidate(open ? candidateId : null);
  const insert = useInsertOnboardingCandidate();
  const [problem, setProblem] = useState<{ text: string; reasons: string[] } | null>(null);
  const [done, setDone] = useState<{ employeeId: number; employeeCode?: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    setProblem(null);
    setDone(null);
  }, [open]);

  const detail = detailQuery.data;
  const checks = detail?.validation ?? [];
  const passed = checks.filter((c) => c.ok).length;
  const level = useLevel();
  // the Final approval tab's Edit, and the approval right "Insert candidate into HRMS"
  const mayInsert = level(ONBOARDING_TAB_KEY.approval) === "edit" && canApprove(user, "onboarding_insert");
  const ready = allChecksPass(checks);
  const employment = detail?.employment;
  const unitName = employment?.branch?.name ?? detail?.candidate.branch?.name ?? "—";
  const departmentName = employment?.department?.name ?? detail?.candidate.department?.name ?? "—";
  const designationName = employment?.designation?.title ?? detail?.candidate.designation?.title ?? "—";
  const alreadyInserted = detail?.candidate.status === "inserted";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !insert.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-6"
        data-testid="final-approval-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-black">
            <ShieldCheck size={18} className="text-[#006496]" aria-hidden /> Final employee approval
          </DialogTitle>
          <DialogDescription>Review before inserting into HRMS.</DialogDescription>
        </DialogHeader>
        {detailQuery.isLoading || !detail ? (
          detailQuery.isError ? (
            <ServerProblem text={onboardingErrorText(detailQuery.error, "The candidate could not be loaded.")} />
          ) : (
            <Skeleton className="h-64 w-full" />
          )
        ) : done || alreadyInserted ? (
          <div className="space-y-3 rounded-2xl bg-emerald-50 p-5 text-center" data-testid="insert-done">
            <CheckCircle2 size={30} className="mx-auto text-emerald-600" aria-hidden />
            <p className="text-base font-bold text-slate-900">
              {candidateName(detail.candidate)} is now an employee
              {(done?.employeeCode ?? employment?.employeeCode)
                ? ` (${done?.employeeCode ?? employment?.employeeCode})`
                : ""}
              .
            </p>
            <p className="text-sm text-slate-600">
              The welcome email with the account activation steps is on its way. Finish the follow-up tasks: biometric
              enrolment, ID card and mobile app activation.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {(done?.employeeId ?? detail.candidate.employeeId) && (
                <Button asChild variant="outline" className="gap-1.5">
                  <Link href={`/hr/employees/${done?.employeeId ?? detail.candidate.employeeId}`}>
                    <UserPlus size={14} /> Open the employee
                  </Link>
                </Button>
              )}
              <Button asChild variant="outline">
                <Link href={candidatePath(candidateId, "timeline")}>Follow-up tasks</Link>
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <div
              className="space-y-3 rounded-2xl border border-slate-100 bg-slate-50 p-4"
              data-testid="approval-summary"
            >
              <div>
                <p className="text-base font-bold text-slate-900">{candidateName(detail.candidate)}</p>
                <p className="text-xs text-slate-500">
                  <span className="font-mono">{employment?.employeeCode || detail.candidate.proposedEmployeeCode}</span>{" "}
                  · {departmentName} · {designationName}
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-[11px] text-slate-500">Fixed salary</dt>
                  <dd className="font-semibold tabular-nums text-slate-900">{rupees(employment?.salaryAmount)}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-slate-500">Employee type</dt>
                  <dd className="font-semibold text-slate-900">Staff</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-slate-500">Joining date</dt>
                  <dd className="font-semibold text-slate-900">
                    {formatDate(employment?.actualJoiningDate || detail.candidate.expectedJoiningDate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] text-slate-500">Working unit</dt>
                  <dd className="font-semibold text-slate-900">{unitName}</dd>
                </div>
              </dl>
            </div>
            <div className="space-y-2.5">
              <p className="text-sm font-bold text-slate-900">
                Final validation{" "}
                <span className="font-semibold tabular-nums text-slate-500" data-testid="checks-count">
                  {passed}/{checks.length} completed
                </span>
              </p>
              {checks.length === 0 ? (
                <p className="text-sm text-slate-500">The checks could not be read. Refresh and try again.</p>
              ) : (
                <Checklist checks={checks} />
              )}
            </div>
            <div className="space-y-2 sm:col-span-2">
              {!ready && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="insert-blocked">
                  Complete every check before inserting the employee.
                </p>
              )}
              {!mayInsert && (
                <p className="rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700" data-testid="insert-no-right">
                  Your account may not insert candidates into HRMS (approval right &quot;Insert candidate into
                  HRMS&quot;).
                </p>
              )}
              <ServerProblem text={problem?.text ?? null} reasons={problem?.reasons} testId="insert-error" />
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" onClick={onClose} disabled={insert.isPending}>
                  Close
                </Button>
                <Button
                  className={PRIMARY}
                  disabled={!ready || !mayInsert || insert.isPending}
                  onClick={() => {
                    setProblem(null);
                    insert.mutate(
                      { id: candidateId },
                      {
                        onSuccess: (r) => {
                          setDone({ employeeId: r.employee.id, employeeCode: r.employee.employeeCode });
                          toast({
                            title: r.alreadyInserted ? "Already inserted" : "Employee created",
                            description: r.employee.employeeCode
                              ? `Employee code ${r.employee.employeeCode}`
                              : undefined,
                          });
                        },
                        onError: (err) =>
                          setProblem({
                            text: onboardingErrorText(err, "The candidate could not be inserted."),
                            reasons: onboardingErrorReasons(err),
                          }),
                      },
                    );
                  }}
                  data-testid="insert-confirm"
                >
                  {insert.isPending ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                  Approve &amp; insert into HRMS
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
