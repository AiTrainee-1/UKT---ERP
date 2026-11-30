import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { AlertTriangle, Eye, FileText, Loader2, Paperclip, Send, UploadCloud, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  hrAutomationErrorText,
  hrRefusedLog,
  useComposeHrEmail,
  useGmailControlTemplates,
  useHrEmailPreview,
  useHrVariables,
  type HrAutomationModule,
  type HrEmailPreview,
  type HrEmailRow,
  type IssuedLetter,
} from "@/lib/api-client/custom-hooks";
import {
  ALLOWED_EXTENSIONS,
  AddressField,
  LIMITS_TEXT,
  allAddresses,
  checkFiles,
  emptyAddress,
  formatBytes,
  isEmail,
  type AddressValue,
} from "./shared";

export type ComposeEmailDialogProps = {
  /** Defaults to true: a page usually mounts the dialog only while it is open. */
  open?: boolean;
  onClose: () => void;
  module: HrAutomationModule;
  refType: string;
  refId: number | null;
  employeeId?: number | null;
  defaultTo?: string[];
  defaultCc?: string[];
  defaultSubject?: string;
  defaultBody?: string;
  /** Issued letters HR may attach (their PDFs go with the email). */
  letters?: IssuedLetter[];
  onSent?: (log: HrEmailRow) => void;
  /** Who or what the email is about, under the title ("Meena Iyer · resignation"). */
  context?: string;
  /** Writing and previewing stay open; Send is off (a role that may only view emails). */
  readOnly?: boolean;
};

const ACCEPT = ALLOWED_EXTENSIONS.map((e) => `.${e}`).join(",");

type Problems = { to?: string; cc?: string; bcc?: string; subject?: string; body?: string };

function addressProblem(value: AddressValue, required: boolean): string | undefined {
  const list = allAddresses(value);
  if (required && list.length === 0) return "Add at least one address to send to.";
  const bad = list.filter((e) => !isEmail(e));
  return bad.length > 0 ? `Not a valid email address: ${bad.join(", ")}` : undefined;
}

/**
 * Writing an email by hand from a record's page (Phase 1 of the HR Automation Engine): To / Cc / Bcc as chips, a start from
 * one of the module's email types (or blank), the subject and the text with the record's values as {{variables}}, files
 * and issued letters attached, a preview from the server exactly as it will go out (in a sandboxed frame), then Send.
 * Every send is logged; one the server refuses (blocked / failed) keeps the dialog open with the server's sentence.
 */
export function ComposeEmailDialog({
  open = true,
  onClose,
  module,
  refType,
  refId,
  employeeId,
  defaultTo,
  defaultCc,
  defaultSubject = "",
  defaultBody = "",
  letters,
  onSent,
  context,
  readOnly = false,
}: ComposeEmailDialogProps) {
  const { toast } = useToast();
  const compose = useComposeHrEmail();
  const previewer = useHrEmailPreview();
  const templates = useGmailControlTemplates();
  const variables = useHrVariables(module, refType, open);

  const [to, setTo] = useState<AddressValue>(() => emptyAddress(defaultTo ?? []));
  const [cc, setCc] = useState<AddressValue>(() => emptyAddress(defaultCc ?? []));
  const [bcc, setBcc] = useState<AddressValue>(() => emptyAddress());
  const [showCc, setShowCc] = useState((defaultCc ?? []).length > 0);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);
  const [templateKey, setTemplateKey] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [fileProblems, setFileProblems] = useState<string[]>([]);
  const [letterIds, setLetterIds] = useState<number[]>([]);
  const [problems, setProblems] = useState<Problems>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [preview, setPreview] = useState<(HrEmailPreview & { forSubject: string; forBody: string }) | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [focus, setFocus] = useState<"subject" | "body">("body");
  const subjectInput = useRef<HTMLInputElement>(null);
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const toTouched = useRef(false);

  // A page that looks the address up after opening (a resignation's employee) fills To when it arrives, unless HR has
  // already typed one.
  const defaultToKey = (defaultTo ?? []).join(",");
  useEffect(() => {
    if (toTouched.current || !defaultToKey) return;
    setTo(emptyAddress(defaultToKey.split(",")));
  }, [defaultToKey]);

  const moduleTemplates = useMemo(
    () => (templates.data ?? []).filter((t) => t.category === module),
    [templates.data, module],
  );

  const applyTemplate = (key: string) => {
    setTemplateKey(key);
    if (!key) return;
    const t = moduleTemplates.find((x) => x.emailType === key);
    if (!t) return;
    setSubject(t.subject || t.defaultSubject);
    setBody(t.messageBody || t.defaultMessage);
    setProblems((p) => ({ ...p, subject: undefined, body: undefined }));
  };

  const insert = (name: string) => {
    const token = `{{${name}}}`;
    if (focus === "subject") {
      const el = subjectInput.current;
      const start = el?.selectionStart ?? subject.length;
      const end = el?.selectionEnd ?? subject.length;
      setSubject(subject.slice(0, start) + token + subject.slice(end));
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(start + token.length, start + token.length);
      });
      return;
    }
    const el = bodyInput.current;
    const start = el?.selectionStart ?? body.length;
    const end = el?.selectionEnd ?? body.length;
    setBody(body.slice(0, start) + token + body.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const addFiles = (incoming: File[]) => {
    const { accepted, problems: found } = checkFiles(files, incoming);
    setFiles([...files, ...accepted]);
    setFileProblems(found);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (readOnly) return;
    addFiles(Array.from(e.dataTransfer?.files ?? []));
  };

  const runPreview = () => {
    setPreviewError(null);
    previewer.mutate(
      { module, refType, refId, subject, body },
      {
        onSuccess: (r) => setPreview({ ...r, forSubject: subject, forBody: body }),
        onError: (err) => setPreviewError(hrAutomationErrorText(err, "The preview could not be made.")),
      },
    );
  };

  const send = () => {
    const found: Problems = {
      to: addressProblem(to, true),
      cc: addressProblem(cc, false),
      bcc: addressProblem(bcc, false),
      subject: subject.trim() ? undefined : "Write a subject.",
      body: body.trim() ? undefined : "Write the email.",
    };
    setProblems(found);
    setServerError(null);
    if (Object.values(found).some(Boolean)) return;
    const toList = allAddresses(to);
    // the half-typed addresses become chips, so what is shown is what was sent
    setTo(emptyAddress(toList));
    setCc(emptyAddress(allAddresses(cc)));
    setBcc(emptyAddress(allAddresses(bcc)));
    compose.mutate(
      {
        to: toList,
        cc: allAddresses(cc),
        bcc: allAddresses(bcc),
        subject: subject.trim(),
        body,
        module,
        refType,
        refId,
        employeeId: employeeId ?? null,
        letterIds,
        files,
      },
      {
        onSuccess: (res) => {
          toast({ title: "Email sent", description: `To ${toList.join(", ")}` });
          if (res?.log) onSent?.(res.log);
          onClose();
        },
        onError: (err) => {
          const sentence = hrAutomationErrorText(err, "The email could not be sent. Please try again.");
          const blocked = hrRefusedLog(err)?.status === "blocked";
          setServerError(sentence);
          toast({
            title: blocked ? "Email not sent" : "Email failed",
            description: sentence,
            variant: "destructive",
          });
        },
      },
    );
  };

  const stale = preview !== null && (preview.forSubject !== subject || preview.forBody !== body);
  const varList = variables.data ?? [];

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !compose.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-5xl overflow-y-auto p-4 sm:p-6"
        data-testid="compose-email-dialog"
      >
        <DialogHeader>
          <DialogTitle>Write an email</DialogTitle>
          <DialogDescription>
            {context ? `${context}. ` : ""}It is logged with its recipients, text and attachments.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-3.5">
            <div className="space-y-1.5">
              <Label htmlFor="compose-template" className="text-xs font-semibold text-gray-700">
                Start from
              </Label>
              <select
                id="compose-template"
                value={templateKey}
                onChange={(e) => applyTemplate(e.target.value)}
                className="h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700"
                data-testid="compose-template"
              >
                <option value="">Blank email</option>
                {moduleTemplates.map((t) => (
                  <option key={t.emailType} value={t.emailType}>
                    {t.label}
                  </option>
                ))}
              </select>
              {templateKey && (
                <p className="text-[11px] text-slate-500">
                  The wording of this email type is copied in: change it as you like, the saved wording stays as it is.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <AddressField
                label="To"
                testId="compose-to"
                value={to}
                onChange={(v) => {
                  toTouched.current = true;
                  setTo(v);
                }}
                placeholder="name@example.com"
                error={problems.to}
              />
              {showCc && (
                <AddressField label="Cc" testId="compose-cc" value={cc} onChange={setCc} error={problems.cc} />
              )}
              {showBcc && (
                <AddressField label="Bcc" testId="compose-bcc" value={bcc} onChange={setBcc} error={problems.bcc} />
              )}
              {(!showCc || !showBcc) && (
                <div className="flex gap-3 text-xs font-semibold">
                  {!showCc && (
                    <button type="button" className="text-[#006496] hover:underline" onClick={() => setShowCc(true)}>
                      Add Cc
                    </button>
                  )}
                  {!showBcc && (
                    <button type="button" className="text-[#006496] hover:underline" onClick={() => setShowBcc(true)}>
                      Add Bcc
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="compose-subject" className="text-xs font-semibold text-gray-700">
                Subject
              </Label>
              <Input
                id="compose-subject"
                ref={subjectInput}
                value={subject}
                onFocus={() => setFocus("subject")}
                onChange={(e) => setSubject(e.target.value)}
                className="h-9 rounded-xl"
                data-testid="compose-subject"
              />
              {problems.subject && (
                <p role="alert" className="text-xs font-medium text-red-600" data-testid="compose-subject-error">
                  {problems.subject}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="compose-body" className="text-xs font-semibold text-gray-700">
                Email text
              </Label>
              <Textarea
                id="compose-body"
                ref={bodyInput}
                rows={10}
                value={body}
                onFocus={() => setFocus("body")}
                onChange={(e) => setBody(e.target.value)}
                className="rounded-xl text-sm"
                data-testid="compose-body"
              />
              {problems.body ? (
                <p role="alert" className="text-xs font-medium text-red-600" data-testid="compose-body-error">
                  {problems.body}
                </p>
              ) : (
                <p className="text-[11px] leading-snug text-slate-500">
                  A blank line starts a new paragraph and **double asterisks** make text bold. The company&apos;s
                  heading and footer are added around it.
                </p>
              )}
            </div>

            {varList.length > 0 && (
              <div className="space-y-1.5" data-testid="compose-variables">
                <p className="text-xs font-semibold text-slate-500">
                  Insert a value into the {focus === "subject" ? "subject" : "email text"}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {varList.map((v) => (
                    <button
                      key={v.name}
                      type="button"
                      onClick={() => insert(v.name)}
                      title={`${v.label}, for example ${v.sample || "(empty)"}`}
                      className="rounded-md border bg-slate-50 px-2 py-1 font-mono text-[11px] text-gray-700 hover:border-emerald-300 hover:bg-emerald-50"
                      data-testid={`compose-variable-${v.name}`}
                    >
                      {`{{${v.name}}}`}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-gray-700">Attachments</p>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!readOnly) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
                className={cn(
                  "flex flex-wrap items-center gap-3 rounded-xl border-2 border-dashed px-3 py-3 transition-colors",
                  dragging ? "border-[#006496]/50 bg-sky-50" : "border-slate-200 bg-slate-50/60",
                )}
                data-testid="compose-dropzone"
              >
                <UploadCloud size={18} className="shrink-0 text-slate-400" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-slate-600">Drop files here, or</p>
                  <p className="text-[11px] text-slate-500">{LIMITS_TEXT}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                  onClick={() => fileInput.current?.click()}
                  disabled={readOnly}
                >
                  <Paperclip size={12} /> Choose files
                </Button>
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  accept={ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    addFiles(Array.from(e.target.files ?? []));
                    e.target.value = "";
                  }}
                  data-testid="compose-file-input"
                />
              </div>
              {fileProblems.length > 0 && (
                <ul
                  role="alert"
                  className="space-y-0.5 text-xs font-medium text-red-600"
                  data-testid="compose-file-problems"
                >
                  {fileProblems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
              {files.length > 0 && (
                <ul className="divide-y rounded-xl border border-slate-200 bg-white" data-testid="compose-files">
                  {files.map((f) => (
                    <li key={`${f.name}:${f.size}`} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                      <FileText size={13} className="shrink-0 text-slate-400" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-slate-700">{f.name}</span>
                      <span className="shrink-0 tabular-nums text-slate-400">{formatBytes(f.size)}</span>
                      <button
                        type="button"
                        aria-label={`Take off ${f.name}`}
                        className="rounded text-slate-400 hover:text-red-600"
                        onClick={() => setFiles(files.filter((x) => x !== f))}
                      >
                        <X size={13} aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {letters && letters.length > 0 && (
              <fieldset className="space-y-1.5" data-testid="compose-letters">
                <legend className="text-xs font-semibold text-gray-700">Attach issued letters</legend>
                {letters.map((l) => {
                  const revoked = !!l.revokedAt;
                  return (
                    <label
                      key={l.id}
                      className={cn("flex items-center gap-2 text-xs text-slate-700", revoked && "opacity-50")}
                      title={revoked ? "This letter was revoked" : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={letterIds.includes(l.id)}
                        disabled={revoked}
                        onChange={(e) =>
                          setLetterIds(e.target.checked ? [...letterIds, l.id] : letterIds.filter((x) => x !== l.id))
                        }
                      />
                      <span className="font-medium">{l.title}</span>
                      <span className="font-mono text-slate-400">{l.refNo}</span>
                    </label>
                  );
                })}
              </fieldset>
            )}
          </div>

          <div className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-500">Preview with this record&apos;s values</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={runPreview}
                disabled={previewer.isPending || (!subject.trim() && !body.trim())}
                data-testid="compose-preview"
              >
                {previewer.isPending ? <Loader2 size={12} className="animate-spin" /> : <Eye size={12} />}
                {preview ? "Preview again" : "Preview"}
              </Button>
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              {preview ? (
                <>
                  <p className="border-b bg-slate-50 px-3 py-2 text-xs" data-testid="compose-preview-subject">
                    <span className="text-slate-400">Subject: </span>
                    <span className="font-semibold text-slate-800">{preview.subject}</span>
                  </p>
                  <iframe
                    title="Email preview"
                    srcDoc={preview.html}
                    sandbox=""
                    className="h-80 w-full bg-white lg:h-[30rem]"
                    data-testid="compose-preview-frame"
                  />
                </>
              ) : (
                <div className="flex h-48 flex-col items-center justify-center gap-1.5 px-6 text-center lg:h-[32rem]">
                  <Eye size={20} className="text-slate-300" aria-hidden />
                  <p className="text-xs text-slate-500">
                    Press Preview to see the email exactly as it will be sent, with the values filled in.
                  </p>
                </div>
              )}
            </div>
            {stale && (
              <p className="text-[11px] font-medium text-amber-700" data-testid="compose-preview-stale">
                Changed since the preview: press Preview again to see the latest.
              </p>
            )}
            {preview && preview.unknownVariables.length > 0 && (
              <p
                className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-[12px] leading-snug text-amber-800 ring-1 ring-amber-200"
                data-testid="compose-unknown-variables"
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
                <span>
                  No value here for {preview.unknownVariables.map((v) => `{{${v}}}`).join(", ")}: it is sent empty.
                </span>
              </p>
            )}
            {previewError && (
              <p role="alert" className="text-xs font-medium text-red-600" data-testid="compose-preview-error">
                {previewError}
              </p>
            )}
          </div>
        </div>

        {serverError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-800 ring-1 ring-red-200"
            data-testid="compose-error"
          >
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
            <span>{serverError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          {readOnly && (
            <p className="mr-auto text-xs font-medium text-amber-700">
              Your role may read emails here but not send them.
            </p>
          )}
          <Button variant="outline" size="sm" onClick={onClose} disabled={compose.isPending}>
            Cancel
          </Button>
          <Button
            size="sm"
            className="gap-1.5"
            onClick={send}
            disabled={compose.isPending || readOnly}
            data-testid="compose-send"
          >
            {compose.isPending ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
            {compose.isPending ? "Sending…" : "Send email"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default ComposeEmailDialog;
