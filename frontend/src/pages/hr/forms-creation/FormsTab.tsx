import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  ClipboardList,
  Inbox,
  Link2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Power,
  QrCode,
  RefreshCcw,
  Search,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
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
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CircleLoader } from "@/components/ui/CircleLoader";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import {
  formsErrorText,
  useDeleteForm,
  useFormStatus,
  useRegenerateLink,
  type FormDefinition,
  type FormStatusChange,
} from "@/lib/api-client/custom-hooks/forms";
import { FROM, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { cn } from "@/lib/utils";
import { KIND_LABEL, MODE_LABEL, audienceText, dateTimeText, windowText } from "./logic";
import { FormStatusPill, LinkQrDialog, useCopyLink } from "./parts";
import { editFormPath, newFormPath, publicFormUrl, tabPath } from "./routes";

type Lookups = { branches: Map<number, string>; departments: Map<number, string> };

type Confirm = { kind: "regenerate" | "delete"; form: FormDefinition } | null;

/** The forms, in the All Employees table's look: one line per form, the status pill, icon actions with hover labels. */
export function FormsTab({
  forms,
  loading,
  canEdit,
  lookups,
}: {
  forms: FormDefinition[];
  loading: boolean;
  canEdit: boolean;
  lookups: Lookups;
}) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const copy = useCopyLink();
  const statusMutation = useFormStatus();
  const regenerate = useRegenerateLink();
  const remove = useDeleteForm();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [qrFor, setQrFor] = useState<FormDefinition | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return forms.filter(
      (f) =>
        (statusFilter === "all" || f.status === statusFilter) &&
        (!q || f.title.toLowerCase().includes(q) || f.description.toLowerCase().includes(q)),
    );
  }, [forms, search, statusFilter]);

  const change = (form: FormDefinition, next: FormStatusChange, done: string) =>
    statusMutation.mutate(
      { id: form.id, change: next },
      {
        onSuccess: () => toast({ title: done }),
        onError: (err) =>
          toast({
            title: "Not changed",
            description: formsErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );

  const runConfirm = () => {
    if (!confirm) return;
    const { kind, form } = confirm;
    if (kind === "regenerate") {
      regenerate.mutate(form.id, {
        onSuccess: (r) => {
          toast({ title: "New link made", description: "The old link no longer works." });
          if (r.token) void copy(publicFormUrl({ token: r.token, publicUrl: r.publicUrl }, origin));
        },
        onError: (err) =>
          toast({
            title: "No new link",
            description: formsErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      });
    } else {
      remove.mutate(form.id, {
        onSuccess: () => toast({ title: "Form deleted" }),
        onError: (err) =>
          toast({
            title: "Not deleted",
            description: formsErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      });
    }
    setConfirm(null);
  };

  return (
    <div className="space-y-4" data-testid="forms-tab">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:flex-nowrap sm:p-4">
          <div className="relative flex-1 max-sm:basis-full">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Search forms by title..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="forms-search"
            />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-40" data-testid="forms-status-filter" aria-label="Status">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="open">Open</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Form</TableHead>
                <TableHead className={FROM.lg}>Who fills it</TableHead>
                <TableHead className="hidden md:table-cell">Responses</TableHead>
                <TableHead className={FROM.xl}>Dates</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className="pr-4 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-16">
                    <CircleLoader />
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="p-4">
                    <EmptyNote
                      icon={ClipboardList}
                      title={forms.length ? "No form matches" : "No forms yet"}
                      hint={
                        forms.length
                          ? "Change the search or the status."
                          : "Make a form, share its link and check each employee's details before they reach the profile."
                      }
                      action={
                        !forms.length && canEdit ? (
                          <Button size="sm" className="mt-1 gap-1.5" onClick={() => navigate(newFormPath())}>
                            <Plus size={14} /> New form
                          </Button>
                        ) : undefined
                      }
                      testId="forms-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((f) => {
                  const url = publicFormUrl(f, origin);
                  const submitted = f.stats?.submitted;
                  const audience = f.stats?.audience;
                  const pending = f.stats?.pending ?? null;
                  return (
                    <TableRow key={f.id} data-testid={`form-row-${f.id}`}>
                      <TableCell className="pl-4">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={cn(
                              "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl",
                              f.kind === "master_data" ? "bg-indigo-50 text-indigo-700" : "bg-sky-50 text-sky-700",
                            )}
                            aria-hidden
                          >
                            <ClipboardList size={15} />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900">
                              {f.title || "Untitled form"}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">
                              {f.kind === "master_data" ? MODE_LABEL[f.mode] : KIND_LABEL.custom} · {f.fieldCount}{" "}
                              {f.fieldCount === 1 ? "field" : "fields"}
                            </p>
                            {/* phones: the Status column is hidden there */}
                            <div className="mt-1 sm:hidden">
                              <FormStatusPill form={f} />
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className={cn(FROM.lg, "max-w-[220px] text-sm text-muted-foreground")}>
                        <span className="line-clamp-1">{audienceText(f.audience, lookups)}</span>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <p className="text-sm tabular-nums text-slate-800" data-testid={`form-responses-${f.id}`}>
                          {submitted ?? "—"}
                          {audience !== null && audience !== undefined && (
                            <span className="text-muted-foreground"> / {audience}</span>
                          )}
                        </p>
                        {pending !== null && pending > 0 && (
                          <p className="text-[11px] font-semibold text-amber-700">{pending} to review</p>
                        )}
                      </TableCell>
                      <TableCell className={cn(FROM.xl, "text-sm text-muted-foreground")}>
                        <span className="whitespace-nowrap">{windowText(f)}</span>
                        {f.updatedAt && (
                          <p className="text-[11px] text-slate-400">Changed {dateTimeText(f.updatedAt)}</p>
                        )}
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <FormStatusPill form={f} testId={`form-status-${f.id}`} />
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <RowActions>
                          <RowAction
                            label="View submissions"
                            icon={<Inbox size={15} />}
                            color="blue"
                            aria="View the submissions"
                            onClick={() => navigate(tabPath("submissions", { form: f.id }))}
                            testId={`form-submissions-${f.id}`}
                          />
                          {canEdit && (
                            <RowAction
                              label="Edit form"
                              icon={<Pencil size={15} />}
                              color="blue"
                              aria="Edit the form"
                              onClick={() => navigate(editFormPath(f.id))}
                              testId={`form-edit-${f.id}`}
                            />
                          )}
                          <RowAction
                            label="Copy link"
                            icon={<Link2 size={15} />}
                            color="blue"
                            aria="Copy the employees' link"
                            onClick={() => copy(url)}
                            disabled={!url}
                            testId={`form-copy-${f.id}`}
                          />
                          {canEdit &&
                            (f.status === "open" ? (
                              <RowAction
                                label="Close form"
                                icon={<Square size={14} />}
                                color="amber"
                                aria="Close the form"
                                onClick={() => change(f, { status: "closed" }, "Form closed")}
                                busy={statusMutation.isPending && statusMutation.variables?.id === f.id}
                                testId={`form-close-${f.id}`}
                              />
                            ) : (
                              <RowAction
                                label="Open form"
                                icon={<Play size={15} />}
                                color="emerald"
                                aria="Open the form"
                                onClick={() =>
                                  change(f, { status: "open", enabled: true }, "Form open: the link works")
                                }
                                busy={statusMutation.isPending && statusMutation.variables?.id === f.id}
                                testId={`form-open-${f.id}`}
                              />
                            ))}
                          <MoreMenu
                            form={f}
                            canEdit={canEdit}
                            onQr={() => setQrFor(f)}
                            onRegenerate={() => setConfirm({ kind: "regenerate", form: f })}
                            onDelete={() => setConfirm({ kind: "delete", form: f })}
                            onToggleLink={() =>
                              change(f, { enabled: !f.enabled }, f.enabled ? "Link switched off" : "Link switched on")
                            }
                            onDraft={() => change(f, { status: "draft" }, "Back to draft")}
                          />
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <LinkQrDialog
        open={!!qrFor}
        onClose={() => setQrFor(null)}
        title={qrFor?.title ?? ""}
        url={qrFor ? publicFormUrl(qrFor, origin) : ""}
      />

      <AlertDialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent data-testid="forms-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.kind === "delete" ? "Delete this form?" : "Make a new link?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "delete"
                ? `"${confirm.form.title}" and its link go. A form that already has submissions cannot be deleted: close it instead.`
                : "The old link stops working at once. Anyone who has it needs the new one; submissions already sent stay."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={runConfirm}
              className={confirm?.kind === "delete" ? "bg-destructive text-destructive-foreground" : undefined}
              data-testid="forms-confirm-go"
            >
              {confirm?.kind === "delete" ? "Delete" : "Make new link"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** The row's less used actions, behind one "More" icon (the row keeps one line). */
function MoreMenu({
  form,
  canEdit,
  onQr,
  onRegenerate,
  onDelete,
  onToggleLink,
  onDraft,
}: {
  form: FormDefinition;
  canEdit: boolean;
  onQr: () => void;
  onRegenerate: () => void;
  onDelete: () => void;
  onToggleLink: () => void;
  onDraft: () => void;
}) {
  return (
    <DropdownMenu>
      <TooltipProvider delayDuration={120}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 rounded-lg text-slate-600 hover:bg-slate-100"
                aria-label="More actions"
                data-testid={`form-more-${form.id}`}
              >
                <MoreHorizontal size={15} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            sideOffset={6}
            className="rounded-md border-0 bg-slate-700 px-2.5 py-1 text-[11px] font-bold text-white"
          >
            More
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={onQr} data-testid={`form-qr-${form.id}`}>
          <QrCode size={14} className="mr-2" /> QR code
        </DropdownMenuItem>
        {canEdit && (
          <>
            <DropdownMenuItem onSelect={onRegenerate} data-testid={`form-regenerate-${form.id}`}>
              <RefreshCcw size={14} className="mr-2" /> New link
            </DropdownMenuItem>
            {form.status === "open" && (
              <DropdownMenuItem onSelect={onToggleLink} data-testid={`form-toggle-link-${form.id}`}>
                <Power size={14} className="mr-2" /> {form.enabled ? "Switch link off" : "Switch link on"}
              </DropdownMenuItem>
            )}
            {form.status !== "draft" && (
              <DropdownMenuItem onSelect={onDraft} data-testid={`form-draft-${form.id}`}>
                <Undo2 size={14} className="mr-2" /> Back to draft
              </DropdownMenuItem>
            )}
            {form.kind !== "master_data" && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={onDelete}
                  className="text-red-600 focus:text-red-700"
                  data-testid={`form-delete-${form.id}`}
                >
                  <Trash2 size={14} className="mr-2" /> Delete
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
