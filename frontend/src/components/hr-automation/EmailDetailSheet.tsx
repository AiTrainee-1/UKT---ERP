import { useState, type ReactNode } from "react";
import { AlertTriangle, Download, FileText, Loader2, RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  downloadHrEmailAttachment,
  hrAutomationErrorText,
  useHrEmail,
  useResendHrEmail,
  type HrEmailDetail,
} from "@/lib/api-client/custom-hooks";
import {
  AddressField,
  EmailStatusPill,
  REF_TYPE_LABEL,
  allAddresses,
  emptyAddress,
  formatBytes,
  formatWhen,
  isEmail,
  listOf,
  moduleLabel,
  textAsHtml,
  type AddressValue,
} from "./shared";

function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-1.5 text-[13px]">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 text-slate-800 [overflow-wrap:anywhere]" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

function ResendForm({ email, onDone }: { email: HrEmailDetail; onDone: () => void }) {
  const { toast } = useToast();
  const resend = useResendHrEmail();
  const [to, setTo] = useState<AddressValue>(() => emptyAddress(listOf(email.to)));
  const [cc, setCc] = useState<AddressValue>(() => emptyAddress(listOf(email.cc)));
  const [problem, setProblem] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const submit = () => {
    const toList = allAddresses(to);
    const ccList = allAddresses(cc);
    const bad = [...toList, ...ccList].filter((e) => !isEmail(e));
    if (toList.length === 0) return setProblem("Add at least one address to send to.");
    if (bad.length > 0) return setProblem(`Not a valid email address: ${bad.join(", ")}`);
    setProblem(null);
    setServerError(null);
    resend.mutate(
      { id: email.id, to: toList, cc: ccList },
      {
        onSuccess: () => {
          toast({ title: "Email sent again", description: `To ${toList.join(", ")}` });
          onDone();
        },
        onError: (err) => {
          const sentence = hrAutomationErrorText(err, "The email could not be sent again.");
          setServerError(sentence);
          toast({ title: "Email not sent", description: sentence, variant: "destructive" });
        },
      },
    );
  };

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3" data-testid="email-resend-form">
      <p className="text-xs font-semibold text-slate-700">Send this email again</p>
      <p className="text-[11px] text-slate-500">
        The same subject, text and attachments go out as a new email, linked to this one. Change the addresses if
        needed.
      </p>
      <AddressField label="To" testId="resend-to" value={to} onChange={setTo} error={problem} />
      <AddressField label="Cc" testId="resend-cc" value={cc} onChange={setCc} />
      {serverError && (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-xs font-medium text-red-700"
          data-testid="resend-error"
        >
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          {serverError}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onDone} disabled={resend.isPending}>
          Cancel
        </Button>
        <Button size="sm" className="gap-1.5" onClick={submit} disabled={resend.isPending} data-testid="resend-send">
          {resend.isPending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
          {resend.isPending ? "Sending…" : "Send again"}
        </Button>
      </div>
    </div>
  );
}

/**
 * One logged email in full: who it went to, when, by whom, the email exactly as it was sent (in a sandboxed frame), its
 * attachments to download, the resends, and Resend (the addresses can be changed first).
 */
export function EmailDetailSheet({
  emailId,
  onClose,
  canResend,
  startResending = false,
  onOpenEmail,
}: {
  emailId: number | null;
  onClose: () => void;
  canResend: boolean;
  /** Open with the Resend form showing (the row's own Resend action). */
  startResending?: boolean;
  /** Opens another email of the log (a resend, or the one this re-sends). */
  onOpenEmail?: (id: number) => void;
}) {
  const { toast } = useToast();
  const { data: email, isLoading, isError, error } = useHrEmail(emailId);
  const [resending, setResending] = useState(startResending);
  const [downloading, setDownloading] = useState<number | null>(null);

  const download = async (attachmentId: number) => {
    const a = email?.attachments.find((x) => x.id === attachmentId);
    if (!email || !a) return;
    setDownloading(a.id);
    try {
      await downloadHrEmailAttachment(email.id, a);
    } catch (err) {
      toast({
        title: "Couldn't download the file",
        description: hrAutomationErrorText(err, "Please try again."),
        variant: "destructive",
      });
    } finally {
      setDownloading(null);
    }
  };

  const cc = listOf(email?.cc);
  const bcc = listOf(email?.bcc);

  return (
    <Sheet
      open={emailId != null}
      onOpenChange={(open) => {
        if (!open) {
          setResending(false);
          onClose();
        }
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl" data-testid="email-detail">
        {isLoading || (!email && !isError) ? (
          <div className="space-y-3 pt-6">
            <SheetTitle className="sr-only">Email</SheetTitle>
            <SheetDescription className="sr-only">Loading the email</SheetDescription>
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-72 w-full" />
          </div>
        ) : isError || !email ? (
          <div className="space-y-2 pt-8 text-center">
            <SheetTitle className="text-base">Email</SheetTitle>
            <SheetDescription role="alert">
              {hrAutomationErrorText(error, "This email could not be loaded.")}
            </SheetDescription>
          </div>
        ) : (
          <div className="space-y-4">
            <SheetHeader className="space-y-1.5 pr-8 text-left">
              <div className="flex flex-wrap items-center gap-2">
                <EmailStatusPill status={email.status} testId="email-detail-status" />
                <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                  {email.isManual ? "Manual" : email.automatic ? "Automatic" : "System"}
                </span>
                <span className="text-xs text-slate-500">{email.emailTypeLabel || email.emailType}</span>
              </div>
              <SheetTitle
                className="text-base leading-snug [overflow-wrap:anywhere]"
                data-testid="email-detail-subject"
              >
                {email.subject || "(no subject)"}
              </SheetTitle>
              <SheetDescription className="text-xs">{formatWhen(email.createdAt)}</SheetDescription>
            </SheetHeader>

            <dl className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white px-3">
              <Fact label="To" testId="email-detail-to">
                {email.recipientName ? `${email.recipientName} · ` : ""}
                {listOf(email.to).join(", ") || "—"}
              </Fact>
              {cc.length > 0 && <Fact label="Cc">{cc.join(", ")}</Fact>}
              {bcc.length > 0 && <Fact label="Bcc">{bcc.join(", ")}</Fact>}
              <Fact label="Sent by">{email.sentBy || (email.automatic ? "Sent automatically" : "The system")}</Fact>
              <Fact label="Module">{moduleLabel(email.module)}</Fact>
              {email.refType && (
                <Fact label="Record">
                  {REF_TYPE_LABEL[email.refType] ?? email.refType}
                  {email.refId != null ? ` #${email.refId}` : ""}
                </Fact>
              )}
              {email.resendOf != null && (
                <Fact label="Resend of">
                  {onOpenEmail ? (
                    <button
                      type="button"
                      className="font-semibold text-[#006496] hover:underline"
                      onClick={() => onOpenEmail(email.resendOf!)}
                    >
                      Email #{email.resendOf}
                    </button>
                  ) : (
                    `Email #${email.resendOf}`
                  )}
                </Fact>
              )}
              {email.error && (
                <Fact
                  label={email.status === "blocked" ? "Why not sent" : "Failure reason"}
                  testId="email-detail-error"
                >
                  <span className={email.status === "blocked" ? "text-amber-800" : "text-red-700"}>{email.error}</span>
                </Fact>
              )}
            </dl>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <p className="border-b bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-500">The email as sent</p>
              <iframe
                title="The email as sent"
                srcDoc={email.html || textAsHtml(email.text || "The text of this email was not recorded.")}
                sandbox=""
                className="h-[26rem] w-full bg-white"
                data-testid="email-detail-frame"
              />
            </div>

            {email.attachments.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-700">Attachments</p>
                <ul
                  className="divide-y rounded-xl border border-slate-200 bg-white"
                  data-testid="email-detail-attachments"
                >
                  {email.attachments.map((a) => (
                    <li key={a.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                      <FileText size={13} className="shrink-0 text-slate-400" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-slate-700">{a.filename}</span>
                      <span className="shrink-0 tabular-nums text-slate-400">{formatBytes(a.size)}</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2 text-xs"
                        onClick={() => download(a.id)}
                        disabled={downloading === a.id}
                        aria-label={`Download ${a.filename}`}
                      >
                        {downloading === a.id ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                        Download
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {email.resends.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-700">Sent again</p>
                <ul className="divide-y rounded-xl border border-slate-200 bg-white" data-testid="email-detail-resends">
                  {email.resends.map((r) => (
                    <li key={r.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                      <EmailStatusPill status={r.status} />
                      <span className="flex-1 text-slate-600">{formatWhen(r.createdAt)}</span>
                      {onOpenEmail && (
                        <button
                          type="button"
                          className="font-semibold text-[#006496] hover:underline"
                          onClick={() => onOpenEmail(r.id)}
                        >
                          Open
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {canResend &&
              (resending ? (
                <ResendForm email={email} onDone={() => setResending(false)} />
              ) : (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => setResending(true)}
                    data-testid="email-detail-resend"
                  >
                    <RotateCcw size={13} /> Resend
                  </Button>
                </div>
              ))}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

export default EmailDetailSheet;
