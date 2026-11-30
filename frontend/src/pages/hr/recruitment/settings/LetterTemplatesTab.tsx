import { Fragment, useMemo, useState } from "react";
import { Eye, FileSignature, FileText, History, Pencil, Plus, Power, PowerOff, Search, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { FIRST, LAST, Pill, RowAction } from "@/pages/hr/settlement/table-kit";
import {
  hrAutomationErrorText,
  useDeleteLetterTemplate,
  useLetterTemplatePreview,
  useLetterTemplates,
  useLetterTemplateVersions,
  useUpdateLetterTemplate,
  type LetterTemplateRow,
} from "@/lib/api-client/custom-hooks";
import { formatWhen, moduleLabel } from "@/components/hr-automation/shared";
import { LetterTemplateEditor } from "./LetterTemplateEditor";
import { LETTER_MODULES, groupTemplates } from "./logic";

/** A template's earlier wordings, newest first; one can be put back (saved again as a new version). */
function VersionsDialog({
  template,
  canEdit,
  onClose,
}: {
  template: LetterTemplateRow;
  canEdit: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useLetterTemplateVersions(template.id);
  const update = useUpdateLetterTemplate();
  const [open, setOpen] = useState<number | null>(null);
  const versions = Array.isArray(data) ? [...data].sort((a, b) => b.version - a.version) : [];

  const restore = (version: number) => {
    const v = versions.find((x) => x.version === version);
    if (!v) return;
    update.mutate(
      { id: template.id, data: { title: v.title, body: v.body } },
      {
        onSuccess: (saved) => {
          toast({
            title: `Version ${version} put back`,
            description: saved?.version ? `Saved as version ${saved.version}` : undefined,
          });
          onClose();
        },
        onError: (err) =>
          toast({
            title: "Couldn't put it back",
            description: hrAutomationErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[90vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto"
        data-testid="letter-versions"
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{template.name}: version history</DialogTitle>
          <DialogDescription>Every saved wording of this template. The newest is in use.</DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : isError ? (
          <p role="alert" className="text-sm text-red-700">
            {hrAutomationErrorText(error, "The history could not be loaded.")}
          </p>
        ) : versions.length === 0 ? (
          <p className="text-sm text-slate-500">No earlier versions yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border border-slate-200 bg-white">
            {versions.map((v) => (
              <li key={v.version} className="px-3 py-2.5" data-testid={`letter-version-${v.version}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="font-mono text-xs">
                    v{v.version}
                  </Badge>
                  <span className="min-w-0 flex-1 text-xs text-slate-600">
                    {v.savedBy || "—"} · {formatWhen(v.savedAt)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setOpen(open === v.version ? null : v.version)}
                  >
                    {open === v.version ? "Hide text" : "Show text"}
                  </Button>
                  {canEdit && v.version !== template.version && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => restore(v.version)}
                      disabled={update.isPending}
                    >
                      Put this back
                    </Button>
                  )}
                </div>
                {open === v.version && (
                  <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-mono text-[11px] text-slate-700">
                    {v.title ? `${v.title}\n\n` : ""}
                    {v.body}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The letters HR issues as PDFs (offer, appointment, relieving ...), grouped by module with a module filter: open one to
 * change its wording (a live PDF preview, every save a new version), see its history, switch it off, or delete one that
 * was never issued.
 */
export default function LetterTemplatesTab({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useLetterTemplates("all");
  const update = useUpdateLetterTemplate();
  const remove = useDeleteLetterTemplate();
  const preview = useLetterTemplatePreview();
  const [module, setModule] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [history, setHistory] = useState<LetterTemplateRow | null>(null);
  const [deleting, setDeleting] = useState<LetterTemplateRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const rows = useMemo(() => (Array.isArray(data) ? data : []), [data]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (module === "all" || r.module === module) &&
        (!q || `${r.name} ${r.title} ${r.key} ${r.refPrefix}`.toLowerCase().includes(q)),
    );
  }, [rows, module, query]);
  const groups = groupTemplates(shown);

  const toggleActive = (t: LetterTemplateRow) => {
    setBusy(t.id);
    update.mutate(
      { id: t.id, data: { isActive: !t.isActive } },
      {
        onSuccess: () => toast({ title: `${t.name} ${t.isActive ? "switched off" : "switched on"}` }),
        onError: (err) =>
          toast({
            title: "Couldn't change it",
            description: hrAutomationErrorText(err, "Please try again."),
            variant: "destructive",
          }),
        onSettled: () => setBusy(null),
      },
    );
  };

  const openPdf = (t: LetterTemplateRow) => {
    setBusy(t.id);
    preview.mutate(
      { id: t.id },
      {
        onSuccess: (blob) => {
          const url = URL.createObjectURL(blob);
          window.open(url, "_blank", "noopener");
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        },
        onError: (err) =>
          toast({
            title: "Couldn't make the PDF",
            description: hrAutomationErrorText(err, "Please try again."),
            variant: "destructive",
          }),
        onSettled: () => setBusy(null),
      },
    );
  };

  const confirmDelete = () => {
    if (!deleting) return;
    setDeleteError(null);
    remove.mutate(deleting.id, {
      onSuccess: () => {
        toast({ title: `${deleting.name} deleted` });
        setDeleting(null);
      },
      onError: (err) =>
        setDeleteError(
          hrAutomationErrorText(
            err,
            "It could not be deleted. A letter that was ever issued can only be switched off.",
          ),
        ),
    });
  };

  return (
    <section className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white" data-testid="letter-templates">
      <header className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">Letter templates</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            {isLoading ? "Loading" : `${shown.length} of ${rows.length} templates.`} Issued as PDFs with the letterhead,
            a reference number and the signature.
          </p>
        </div>
        {canEdit && (
          <Button size="sm" className="gap-1.5" onClick={() => setEditing("new")} data-testid="letter-new">
            <Plus size={14} /> New template
          </Button>
        )}
      </header>

      <div className="mt-3 flex flex-wrap items-center gap-2 px-4">
        <div className="relative w-full sm:w-64">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Name, heading or code"
            aria-label="Search the letter templates"
            className="h-9 rounded-xl pl-8 text-sm"
          />
        </div>
        <select
          value={module}
          onChange={(e) => setModule(e.target.value)}
          aria-label="Module"
          className="h-9 min-w-0 flex-1 basis-40 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 sm:flex-none sm:basis-auto"
          data-testid="letter-module-filter"
        >
          <option value="all">All modules</option>
          {LETTER_MODULES.map((m) => (
            <option key={m} value={m}>
              {moduleLabel(m)}
            </option>
          ))}
        </select>
      </div>

      <div className="mt-3">
        {isLoading ? (
          <div className="space-y-2 px-4 pb-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : isError ? (
          <p role="alert" className="mx-4 mb-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">
            {hrAutomationErrorText(error, "The letter templates could not be loaded.")}
          </p>
        ) : shown.length === 0 ? (
          <div className="mx-4 mb-4 flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-200 px-6 py-10 text-center">
            <FileSignature size={22} className="text-slate-400" aria-hidden />
            <p className="text-sm font-semibold text-slate-700">No letter templates here</p>
            <p className="text-xs text-slate-500">Pick another module or clear the search.</p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Template</TableHead>
                <TableHead className="hidden md:table-cell">Code</TableHead>
                <TableHead className="hidden xl:table-cell">Version</TableHead>
                <TableHead className="hidden lg:table-cell">Last saved</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className={cn(LAST, "text-right")}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <Fragment key={g.module}>
                  <TableRow className="border-b-0 hover:bg-transparent" data-testid={`letter-group-${g.module}`}>
                    <TableCell colSpan={6} className="bg-slate-50/80 py-1.5 pl-4 pr-4">
                      <span className="inline-flex items-center gap-2 text-[11.5px] font-semibold text-slate-600">
                        {moduleLabel(g.module)}
                        <span className="rounded-full bg-white px-1.5 py-px text-[10.5px] font-bold tabular-nums text-slate-500 ring-1 ring-slate-200">
                          {g.rows.length}
                        </span>
                      </span>
                    </TableCell>
                  </TableRow>
                  {g.rows.map((t) => (
                    <TableRow key={t.id} data-testid={`letter-row-${t.id}`}>
                      {/* a template that is switched off reads quieter (its actions stay as they are) */}
                      <TableCell className={cn(FIRST, "w-full max-w-0", !t.isActive && "opacity-70")}>
                        <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
                          <span className="truncate">{t.name}</span>
                          {t.requiresAck && (
                            <span className="shrink-0 rounded-md border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10.5px] font-medium text-violet-800">
                              Needs acceptance
                            </span>
                          )}
                          {t.salaryRelated && (
                            <span className="hidden shrink-0 rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 sm:inline">
                              Salary
                            </span>
                          )}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {t.title}
                          {t.description ? ` · ${t.description}` : ""}
                        </p>
                        <div className="mt-1 sm:hidden">
                          <Pill tone={t.isActive ? "success" : "neutral"}>{t.isActive ? "Active" : "Off"}</Pill>
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <Badge variant="outline" className="font-mono text-xs">
                          {t.refPrefix || "—"}
                        </Badge>
                      </TableCell>
                      <TableCell className="hidden text-sm tabular-nums text-slate-700 xl:table-cell">
                        v{t.version}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        <p className="whitespace-nowrap text-xs text-slate-700">{formatWhen(t.updatedAt)}</p>
                        <p className="text-xs text-muted-foreground">{t.updatedBy || ""}</p>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <Pill tone={t.isActive ? "success" : "neutral"} testId={`letter-status-${t.id}`}>
                          {t.isActive ? "Active" : "Off"}
                        </Pill>
                      </TableCell>
                      <TableCell className={LAST}>
                        {/* phones: the actions three a row, which leaves the name its room (as All Employees) */}
                        <div className="grid grid-cols-3 justify-items-end gap-0.5 sm:flex sm:items-center sm:justify-end sm:gap-0">
                          <RowAction
                            label={canEdit ? "Edit the wording" : "Open"}
                            icon={canEdit ? <Pencil size={15} /> : <Eye size={15} />}
                            color="blue"
                            onClick={() => setEditing(t.id)}
                            testId={`letter-edit-${t.id}`}
                            aria={canEdit ? `Edit ${t.name}` : `Open ${t.name}`}
                          />
                          <RowAction
                            label="Preview the PDF"
                            icon={<FileText size={15} />}
                            color="blue"
                            onClick={() => openPdf(t)}
                            busy={busy === t.id && preview.isPending}
                            testId={`letter-pdf-${t.id}`}
                            aria={`Preview ${t.name} as a PDF`}
                          />
                          <RowAction
                            label="Version history"
                            icon={<History size={15} />}
                            color="violet"
                            onClick={() => setHistory(t)}
                            testId={`letter-history-${t.id}`}
                            aria={`Version history of ${t.name}`}
                          />
                          {canEdit && (
                            <RowAction
                              label={t.isActive ? "Switch off" : "Switch on"}
                              icon={t.isActive ? <PowerOff size={15} /> : <Power size={15} />}
                              color={t.isActive ? "amber" : "emerald"}
                              onClick={() => toggleActive(t)}
                              busy={busy === t.id && update.isPending}
                              testId={`letter-toggle-${t.id}`}
                              aria={t.isActive ? `Switch off ${t.name}` : `Switch on ${t.name}`}
                            />
                          )}
                          {canEdit && (
                            <RowAction
                              label="Delete"
                              icon={<Trash2 size={15} />}
                              color="red"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleting(t);
                              }}
                              testId={`letter-delete-${t.id}`}
                              aria={`Delete ${t.name}`}
                            />
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <div className="h-2" />

      {editing !== null && (
        <LetterTemplateEditor
          templateId={editing === "new" ? null : editing}
          canEdit={canEdit}
          onClose={() => setEditing(null)}
        />
      )}
      {history && <VersionsDialog template={history} canEdit={canEdit} onClose={() => setHistory(null)} />}

      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this letter template?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting?.name} and its version history are removed. Only a template that was never issued can be
              deleted; switch it off instead to stop using it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <p
              role="alert"
              className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"
              data-testid="letter-delete-error"
            >
              {deleteError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                confirmDelete();
              }}
              className="bg-red-600 hover:bg-red-700"
              disabled={remove.isPending}
              data-testid="letter-delete-confirm"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
