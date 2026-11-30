import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Bold, FileText, Heading, List, Loader2, PenLine, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useDebounced } from "@/hooks/use-debounced";
import {
  hrAutomationErrorText,
  useCreateLetterTemplate,
  useHrVariables,
  useLetterTemplate,
  useLetterTemplatePreview,
  useUpdateLetterTemplate,
  type HrAutomationModule,
  type LetterTemplateDetail,
  type LetterTemplateInput,
} from "@/lib/api-client/custom-hooks";
import { Field } from "@/pages/hr/settings/kit/Field";
import { moduleLabel } from "@/components/hr-automation/shared";
import { LETTER_MODULES, letterFormProblems, refNoExample, slugKey, type LetterForm } from "./logic";

const EMPTY: LetterForm = {
  module: "onboarding",
  key: "",
  name: "",
  title: "",
  body: "",
  refPrefix: "",
  requiresAck: false,
  salaryRelated: false,
  description: "",
  isActive: true,
};

/** The editor's PDF: the template's own preview, from the server, as the wording is typed (a pause, not every key). */
function PdfPreview({ id, title, body }: { id: number; title: string; body: string }) {
  const preview = useLetterTemplatePreview();
  const settledBody = useDebounced(body, 800);
  const settledTitle = useDebounced(title, 800);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    preview.mutate(
      { id, body: settledBody, title: settledTitle },
      {
        onSuccess: (blob) => {
          if (!alive) return;
          setError(null);
          if (shown.current) URL.revokeObjectURL(shown.current);
          shown.current =
            blob instanceof Blob && typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : null;
          setUrl(shown.current);
        },
        onError: (err) => alive && setError(hrAutomationErrorText(err, "The PDF preview could not be made.")),
      },
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, settledBody, settledTitle]);

  // the last PDF is let go when the editor closes
  useEffect(
    () => () => {
      if (shown.current) URL.revokeObjectURL(shown.current);
    },
    [],
  );

  return (
    <div className="relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
      {url ? (
        // a PDF the server made from this template (not email HTML): the browser's PDF viewer will not run in a sandbox
        <iframe
          title="Letter preview"
          src={url}
          className="h-[34rem] w-full bg-white"
          data-testid="letter-preview-frame"
        />
      ) : (
        <div className="flex h-[34rem] items-center justify-center">
          {error ? null : <Loader2 size={20} className="animate-spin text-slate-400" aria-label="Making the preview" />}
        </div>
      )}
      {preview.isPending && url && (
        <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-slate-600 shadow-sm">
          <Loader2 size={11} className="animate-spin" /> Updating
        </span>
      )}
      {error && (
        <p role="alert" className="absolute inset-x-3 top-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

function EditorForm({
  initial,
  templateId,
  canEdit,
  onClose,
}: {
  initial: LetterForm;
  templateId: number | null;
  canEdit: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const create = useCreateLetterTemplate();
  const update = useUpdateLetterTemplate();
  const [form, setForm] = useState<LetterForm>(initial);
  const [keyTouched, setKeyTouched] = useState(templateId !== null);
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const variables = useHrVariables(form.module as HrAutomationModule);
  const isNew = templateId === null;
  const problems = letterFormProblems(form, isNew);
  const saving = create.isPending || update.isPending;

  const set = <K extends keyof LetterForm>(key: K, value: LetterForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  /** Puts text at the cursor of the wording (a line-start snippet on its own line). */
  const insert = (snippet: string, lineStart = false) => {
    const el = bodyRef.current;
    const start = el?.selectionStart ?? form.body.length;
    const end = el?.selectionEnd ?? form.body.length;
    const before = form.body.slice(0, start);
    const glue = lineStart && before && !before.endsWith("\n") ? "\n" : "";
    const text = glue + snippet;
    set("body", before + text + form.body.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + text.length, start + text.length);
    });
  };

  const save = () => {
    setShowProblems(true);
    setServerError(null);
    if (Object.keys(problems).length > 0) return;
    const data: LetterTemplateInput = {
      module: form.module,
      key: form.key.trim(),
      name: form.name.trim(),
      title: form.title.trim(),
      body: form.body,
      refPrefix: form.refPrefix.trim().toUpperCase(),
      requiresAck: form.requiresAck,
      salaryRelated: form.salaryRelated,
      description: form.description.trim(),
      isActive: form.isActive,
    };
    const done = (saved: LetterTemplateDetail | undefined) => {
      toast({
        title: isNew ? "Letter template added" : "Letter template saved",
        description: saved?.version ? `${data.name}, version ${saved.version}` : data.name,
      });
      onClose();
    };
    const failed = (err: unknown) => setServerError(hrAutomationErrorText(err, "The template could not be saved."));
    if (isNew) create.mutate(data, { onSuccess: done, onError: failed });
    else update.mutate({ id: templateId, data }, { onSuccess: done, onError: failed });
  };

  const problem = (key: keyof LetterForm) => (showProblems ? problems[key] : undefined);

  return (
    <>
      <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            {isNew ? (
              <Field label="Module" htmlFor="letter-module">
                <select
                  id="letter-module"
                  value={form.module}
                  onChange={(e) => set("module", e.target.value)}
                  className="h-9 w-full rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700"
                  data-testid="letter-module"
                >
                  {LETTER_MODULES.map((m) => (
                    <option key={m} value={m}>
                      {moduleLabel(m)}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field label="Module">
                <p className="flex h-9 items-center text-sm text-slate-700">{moduleLabel(form.module)}</p>
              </Field>
            )}
            <Field
              label="Name"
              htmlFor="letter-name"
              error={problem("name")}
              hint="What HR sees in lists (“Offer letter”)."
            >
              <Input
                id="letter-name"
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value;
                  setForm((f) => ({ ...f, name, key: keyTouched ? f.key : slugKey(name) }));
                }}
                className="h-9 rounded-xl"
                data-testid="letter-name"
              />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Letter heading"
              htmlFor="letter-title"
              error={problem("title")}
              hint="Printed at the top of the letter."
            >
              <Input
                id="letter-title"
                value={form.title}
                onChange={(e) => set("title", e.target.value)}
                placeholder="OFFER LETTER"
                className="h-9 rounded-xl"
                data-testid="letter-title"
              />
            </Field>
            <Field
              label="Reference code"
              htmlFor="letter-prefix"
              error={problem("refPrefix")}
              hint={`Numbers run like ${refNoExample(form.refPrefix)}.`}
            >
              <Input
                id="letter-prefix"
                value={form.refPrefix}
                onChange={(e) =>
                  set(
                    "refPrefix",
                    e.target.value
                      .toUpperCase()
                      .replace(/[^A-Z0-9]/g, "")
                      .slice(0, 8),
                  )
                }
                placeholder="OFR"
                className="h-9 rounded-xl font-mono"
                data-testid="letter-prefix"
              />
            </Field>
          </div>
          {isNew && (
            <Field
              label="Key"
              htmlFor="letter-key"
              error={problem("key")}
              hint="How the system finds this letter (small letters, digits and _). It cannot be changed later."
            >
              <Input
                id="letter-key"
                value={form.key}
                onChange={(e) => {
                  setKeyTouched(true);
                  set("key", e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""));
                }}
                className="h-9 rounded-xl font-mono"
                data-testid="letter-key"
              />
            </Field>
          )}
          <Field label="Description" htmlFor="letter-description">
            <Input
              id="letter-description"
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder="When this letter is used"
              className="h-9 rounded-xl"
            />
          </Field>
          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ["requiresAck", "Needs acceptance", "The employee accepts or declines it"],
                ["salaryRelated", "Shows salary", "Only roles that see salaries issue it"],
                ["isActive", "Active", "Offered when letters are issued"],
              ] as const
            ).map(([key, label, help]) => (
              <label
                key={key}
                className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2"
                title={help}
              >
                <Switch
                  checked={form[key]}
                  onCheckedChange={(on) => set(key, on)}
                  aria-label={label}
                  data-testid={`letter-${key}`}
                />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-slate-800">{label}</span>
                  <span className="block text-[11px] leading-snug text-slate-500">{help}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="letter-body" className="text-xs font-semibold text-gray-700">
                Letter text
              </label>
              <div className="flex flex-wrap gap-1" role="toolbar" aria-label="Formatting">
                {(
                  [
                    [Heading, "Heading", "# Heading", true],
                    [List, "Bullet", "- ", true],
                    [Bold, "Bold", "**bold text**", false],
                    [Table2, "Details table", "[[table:Designation={{designation}};Department={{department}}]]", true],
                    [PenLine, "Signature", "[[signature]]", true],
                  ] as const
                ).map(([Icon, label, snippet, lineStart]) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => insert(snippet, lineStart)}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-[#006496]/40 hover:text-[#006496]"
                    title={`Insert: ${snippet}`}
                  >
                    <Icon size={12} aria-hidden /> {label}
                  </button>
                ))}
              </div>
            </div>
            <Textarea
              id="letter-body"
              ref={bodyRef}
              rows={16}
              value={form.body}
              onChange={(e) => set("body", e.target.value)}
              className="rounded-xl font-mono text-xs leading-relaxed"
              data-testid="letter-body"
            />
            {problem("body") ? (
              <p role="alert" className="text-xs font-medium text-red-600">
                {problem("body")}
              </p>
            ) : (
              <p className="text-[11px] leading-snug text-slate-500">
                A blank line starts a new paragraph. A line starting <code># </code> is a heading, <code>- </code> a
                bullet; <code>**text**</code> is bold. <code>[[signature]]</code> places the signature and{" "}
                <code>[[table:Label=value;Label 2=value]]</code> a two-column details table.
              </p>
            )}
          </div>

          {(variables.data ?? []).length > 0 && (
            <div className="space-y-1.5" data-testid="letter-variables">
              <p className="text-xs font-semibold text-slate-500">Insert a value</p>
              <div className="flex flex-wrap gap-1.5">
                {(variables.data ?? []).map((v) => (
                  <button
                    key={v.name}
                    type="button"
                    onClick={() => insert(`{{${v.name}}}`)}
                    title={`${v.label}, for example ${v.sample || "(empty)"}`}
                    className="rounded-md border bg-slate-50 px-2 py-1 font-mono text-[11px] text-gray-700 hover:border-emerald-300 hover:bg-emerald-50"
                  >
                    {`{{${v.name}}}`}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="min-w-0 space-y-2">
          <p className="text-xs font-semibold text-slate-500">PDF preview (sample values)</p>
          {templateId !== null ? (
            <PdfPreview id={templateId} title={form.title} body={form.body} />
          ) : (
            <div className="flex h-[34rem] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-200 px-6 text-center">
              <FileText size={22} className="text-slate-300" aria-hidden />
              <p className="text-xs text-slate-500">Save the template once to see its PDF here as you type.</p>
            </div>
          )}
        </div>
      </div>

      {serverError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-800 ring-1 ring-red-200"
          data-testid="letter-save-error"
        >
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          {serverError}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
        {!canEdit && (
          <p className="mr-auto text-xs font-medium text-amber-700">
            Your role may read the letters but not change them.
          </p>
        )}
        {!isNew && canEdit && (
          <p className="mr-auto text-xs text-slate-500">Saving keeps the old wording in the version history.</p>
        )}
        <Button variant="outline" size="sm" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={saving || !canEdit} data-testid="letter-save">
          {saving ? <Loader2 size={13} className="mr-1.5 animate-spin" /> : null}
          {isNew ? "Save template" : "Save changes"}
        </Button>
      </div>
    </>
  );
}

/** Adding or changing a letter template: its facts, the wording with formatting and values, a live PDF preview. */
export function LetterTemplateEditor({
  templateId,
  canEdit,
  onClose,
}: {
  /** null: a new template. */
  templateId: number | null;
  canEdit: boolean;
  onClose: () => void;
}) {
  const detail = useLetterTemplate(templateId);
  const initial: LetterForm | null =
    templateId === null
      ? EMPTY
      : detail.data
        ? {
            module: detail.data.module,
            key: detail.data.key,
            name: detail.data.name,
            title: detail.data.title,
            body: detail.data.body,
            refPrefix: detail.data.refPrefix,
            requiresAck: detail.data.requiresAck,
            salaryRelated: detail.data.salaryRelated,
            description: detail.data.description ?? "",
            isActive: detail.data.isActive,
          }
        : null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[94vh] w-[calc(100vw-1.5rem)] max-w-6xl overflow-y-auto p-4 sm:p-6"
        data-testid="letter-editor"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>
            {templateId === null ? "New letter template" : (detail.data?.name ?? "Letter template")}
          </DialogTitle>
          <DialogDescription>
            {templateId === null
              ? "The wording HR issues as a PDF with the company letterhead, a reference number and the signature."
              : detail.data
                ? `${moduleLabel(detail.data.module)} · version ${detail.data.version}`
                : "Loading"}
          </DialogDescription>
        </DialogHeader>
        {detail.isError ? (
          <p role="alert" className="text-sm text-red-700">
            {hrAutomationErrorText(detail.error, "This template could not be loaded.")}
          </p>
        ) : initial ? (
          <EditorForm initial={initial} templateId={templateId} canEdit={canEdit} onClose={onClose} />
        ) : (
          <div className="grid gap-5 lg:grid-cols-2">
            <Skeleton className="h-96 w-full" />
            <Skeleton className="h-96 w-full" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default LetterTemplateEditor;
