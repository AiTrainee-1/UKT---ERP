import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  ClipboardList,
  Eye,
  FileText,
  ListChecks,
  Loader2,
  Save,
  Sparkles,
  Users,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { CircleLoader } from "@/components/ui/CircleLoader";
import { Input } from "@/components/ui/input";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useListBranches } from "@/lib/api-client/custom-hooks";
import {
  formsErrorText,
  useFieldCatalog,
  useForm,
  useSaveForm,
  type FieldCatalog,
  type FormMode,
} from "@/lib/api-client/custom-hooks/forms";
import { useOrgDepartments } from "@/lib/departments";
import { cn } from "@/lib/utils";
import { FieldCard, SectionBlock } from "@/pages/public-form/FormFields";
import { EMPTY_ANSWER, sectionsOf, type Answer } from "@/pages/public-form/logic";
import { AudienceEditor } from "./BuilderAudience";
import { FieldsEditor } from "./BuilderFields";
import {
  KIND_LABEL,
  MODE_HELP,
  MODE_LABEL,
  checkDraft,
  draftToInput,
  emptyDraft,
  fieldCount,
  formToDraft,
  masterSectionsFromCatalog,
  previewFields,
  type FormDraft,
} from "./logic";
import { FORMS_BASE, editFormPath } from "./routes";

type BuilderTab = "details" | "audience" | "fields";
const TAB_LABEL: Record<BuilderTab, string> = { details: "Details", audience: "Who fills it", fields: "Fields" };
const MODES: FormMode[] = ["missing_only", "verify_existing", "custom_fields"];

/** Which tab a problem of checkDraft belongs to (the summary's "go there"). */
const tabOfProblem = (key: string): BuilderTab =>
  key === "title" || key === "dates" ? "details" : key === "audience" ? "audience" : "fields";

/**
 * The form builder (/hr/Forms-creation/new and /<id>/edit): ONE row of tabs (Details | Who fills it | Fields) and, beside
 * it on a wide screen, the live preview drawn with the employee page's own parts (a "Preview" button opens it on a
 * smaller one). Nothing is saved until Save; the checks run first and say where each problem is.
 */
export function FormBuilder({ id, canEdit }: { id: number | null; canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const formQuery = useForm(id);
  const catalogQuery = useFieldCatalog();
  const catalog = catalogQuery.data;
  const { data: branches } = useListBranches();
  const { all: departments } = useOrgDepartments();
  const save = useSaveForm();
  const [draft, setDraft] = useState<FormDraft | null>(id ? null : emptyDraft("custom"));
  const [baseline, setBaseline] = useState<string>(() =>
    id ? "" : JSON.stringify(draftToInput(emptyDraft("custom"))),
  );
  const [tab, setTab] = useState<BuilderTab>("details");
  const [tried, setTried] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const loadedFor = useRef<number | null>(null);

  // a saved form becomes the draft once (a refetch while editing must never replace what HR is typing)
  useEffect(() => {
    if (!id || !formQuery.data || loadedFor.current === id) return;
    loadedFor.current = id;
    const d = formToDraft(formQuery.data);
    setDraft(d);
    setBaseline(JSON.stringify(draftToInput(d)));
  }, [id, formQuery.data]);

  const dirty = !!draft && JSON.stringify(draftToInput(draft)) !== baseline;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const problems = useMemo(
    () => (draft ? checkDraft(draft, catalog?.fields) : { byKey: {}, list: [] }),
    [draft, catalog],
  );
  const shownProblems = tried ? problems.byKey : {};
  const tabProblems = (t: BuilderTab) =>
    tried ? Object.keys(problems.byKey).filter((k) => tabOfProblem(k) === t).length : 0;

  const branchOptions = useMemo(
    () => (branches ?? []).map((b) => ({ value: String(b.id), label: b.code ? `${b.name} (${b.code})` : b.name })),
    [branches],
  );
  const departmentOptions = useMemo(
    () =>
      departments.map((d) => ({
        value: String(d.id),
        label: d.name,
        group: d.category === "production" ? "Production" : d.category === "staff" ? "Staff" : undefined,
      })),
    [departments],
  );

  if (id && formQuery.isLoading) {
    return (
      <HrLayout>
        <div className="py-24">
          <CircleLoader />
        </div>
      </HrLayout>
    );
  }
  if (id && (formQuery.isError || !formQuery.data)) {
    return (
      <HrLayout>
        <div className="space-y-4">
          <BackLink />
          <EmptyNote
            icon={AlertTriangle}
            title="This form could not be opened"
            hint={formsErrorText(formQuery.error, "It may have been deleted.")}
            testId="builder-missing"
          />
        </div>
      </HrLayout>
    );
  }
  if (!draft) return null;

  const set = (patch: Partial<FormDraft>) => setDraft({ ...draft, ...patch });
  const locked = !canEdit;

  const submit = () => {
    setTried(true);
    if (problems.list.length) {
      setTab(tabOfProblem(Object.keys(problems.byKey)[0]));
      return;
    }
    save.mutate(
      { id: draft.id, input: draftToInput(draft) },
      {
        onSuccess: (form) => {
          toast({
            title: draft.id ? "Form saved" : "Form created",
            description: "Open it from the list when it is ready.",
          });
          const d = formToDraft(form);
          loadedFor.current = form.id || null;
          setDraft(d.id ? d : draft);
          setBaseline(JSON.stringify(draftToInput(d.id ? d : draft)));
          setTried(false);
          if (!draft.id && form.id) navigate(editFormPath(form.id), { replace: true });
        },
        onError: (err) =>
          toast({ title: "Not saved", description: formsErrorText(err, "Please try again."), variant: "destructive" }),
      },
    );
  };

  const startFromProfile = () => {
    if (!catalog) return;
    const sections = masterSectionsFromCatalog(catalog);
    if (sections.length) set({ sections });
  };

  return (
    <HrLayout>
      <div className="min-w-0 space-y-5" data-testid="form-builder">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <BackLink />
            <h2 className="mt-1 flex items-center gap-2 text-2xl font-black text-gray-900">
              <ClipboardList size={22} className="text-[#006496]" aria-hidden />
              {draft.id ? "Edit form" : "New form"}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {draft.title.trim() || "Untitled form"} · {fieldCount(draft)}{" "}
              {fieldCount(draft) === 1 ? "field" : "fields"}
              {dirty ? " · unsaved changes" : ""}
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button
              variant="outline"
              className="h-9 gap-1.5 xl:hidden"
              onClick={() => setPreviewOpen(true)}
              data-testid="builder-preview-open"
            >
              <Eye size={15} /> Preview
            </Button>
            {canEdit && (
              <Button className="h-9 gap-1.5" onClick={submit} disabled={save.isPending} data-testid="builder-save">
                {save.isPending ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
                {draft.id ? "Save" : "Create form"}
              </Button>
            )}
          </div>
        </div>

        {tried && problems.list.length > 0 && (
          <div
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            role="alert"
            data-testid="builder-problems"
          >
            <p className="flex items-center gap-2 font-semibold">
              <AlertTriangle size={15} /> {problems.list.length === 1 ? "One thing" : `${problems.list.length} things`}{" "}
              to fix before saving
            </p>
            <ul className="mt-1.5 list-disc space-y-0.5 pl-6 text-[13px]">
              {problems.list.slice(0, 6).map((p, i) => (
                <li key={i}>{p}</li>
              ))}
              {problems.list.length > 6 && <li>and {problems.list.length - 6} more</li>}
            </ul>
          </div>
        )}

        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-4">
            <div className="max-w-full overflow-x-auto" data-testid="builder-tabs">
              <PillTabs
                items={(Object.keys(TAB_LABEL) as BuilderTab[]).map((t) => ({
                  value: t,
                  label: TAB_LABEL[t],
                  icon:
                    t === "details" ? (
                      <FileText size={13} />
                    ) : t === "audience" ? (
                      <Users size={13} />
                    ) : (
                      <ListChecks size={13} />
                    ),
                  ...(tabProblems(t) ? { count: tabProblems(t) } : t === "fields" ? { count: fieldCount(draft) } : {}),
                }))}
                value={tab}
                onChange={(v) => setTab(v as BuilderTab)}
                baseColor="#4f46e5"
                size="sm"
              />
            </div>

            <section className="clay-card rounded-2xl border border-slate-100 p-4 sm:p-5">
              {tab === "details" && (
                <div className="space-y-4" data-testid="builder-details">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700">Title</span>
                    <Input
                      value={draft.title}
                      onChange={(e) => set({ title: e.target.value })}
                      placeholder="e.g. Update your bank and address details"
                      className={cn("h-10", shownProblems.title && "border-red-300")}
                      disabled={locked}
                      data-testid="builder-title"
                    />
                    {shownProblems.title && <span className="text-xs text-red-600">{shownProblems.title}</span>}
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-semibold text-slate-700">
                      Description (the employee reads it first)
                    </span>
                    <Textarea
                      value={draft.description}
                      onChange={(e) => set({ description: e.target.value })}
                      rows={3}
                      placeholder="Why HR needs these details and by when."
                      disabled={locked}
                      data-testid="builder-description"
                    />
                  </label>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <span className="text-xs font-semibold text-slate-700">Kind</span>
                      {/* one Employee Master Data form exists (the server seeds it and refuses a second one): a new
                          form is always a custom form */}
                      <p
                        className="flex h-9 items-center rounded-md border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700"
                        data-testid="builder-kind"
                      >
                        {KIND_LABEL[draft.kind]}
                      </p>
                    </div>
                    {draft.kind === "master_data" && (
                      <div className="space-y-1.5">
                        <span className="text-xs font-semibold text-slate-700">Mode</span>
                        <Select
                          value={draft.mode}
                          onValueChange={(m) => set({ mode: m as FormMode })}
                          disabled={locked}
                        >
                          <SelectTrigger className="h-9" aria-label="Mode" data-testid="builder-mode">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {MODES.map((m) => (
                              <SelectItem key={m} value={m}>
                                {MODE_LABEL[m]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                  {draft.kind === "master_data" && (
                    <p
                      className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600"
                      data-testid="builder-mode-help"
                    >
                      <b>{MODE_LABEL[draft.mode]}:</b> {MODE_HELP[draft.mode]}
                    </p>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-slate-700">Opens (optional)</span>
                      <Input
                        type="datetime-local"
                        value={draft.opensAt}
                        onChange={(e) => set({ opensAt: e.target.value })}
                        className="h-9"
                        disabled={locked}
                        data-testid="builder-opens"
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-slate-700">Closes (optional)</span>
                      <Input
                        type="datetime-local"
                        value={draft.closesAt}
                        onChange={(e) => set({ closesAt: e.target.value })}
                        className={cn("h-9", shownProblems.dates && "border-red-300")}
                        disabled={locked}
                        data-testid="builder-closes"
                      />
                    </label>
                  </div>
                  {shownProblems.dates && <p className="text-xs text-red-600">{shownProblems.dates}</p>}
                  <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3">
                    <Switch
                      checked={draft.allowResubmitWhilePending}
                      onCheckedChange={(v) => set({ allowResubmitWhilePending: v })}
                      disabled={locked}
                      data-testid="builder-resubmit"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-800">
                        Let an employee send again while HR is still checking
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Off: one submission at a time; the employee can send again after HR&apos;s decision or a
                        correction request.
                      </span>
                    </span>
                  </label>
                </div>
              )}

              {tab === "audience" && (
                <AudienceEditor
                  value={draft.audience}
                  onChange={(audience) => set({ audience })}
                  branches={branchOptions}
                  departments={departmentOptions}
                  error={shownProblems.audience}
                  disabled={locked}
                />
              )}

              {tab === "fields" && (
                <div className="space-y-4">
                  {draft.kind === "master_data" && fieldCount(draft) === 0 && canEdit && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2.5">
                      <p className="text-xs text-indigo-900">
                        Start from the employee profile: every field an employee may fill, one section per part of the
                        profile.
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-xs"
                        onClick={startFromProfile}
                        disabled={!catalog}
                        data-testid="builder-from-profile"
                      >
                        <Sparkles size={13} /> Fill from the profile
                      </Button>
                    </div>
                  )}
                  {shownProblems.fields && <p className="text-xs text-red-600">{shownProblems.fields}</p>}
                  <FieldsEditor
                    draft={draft}
                    onChange={setDraft}
                    catalog={catalog}
                    problems={shownProblems}
                    disabled={locked}
                  />
                </div>
              )}
            </section>
          </div>

          <aside className="hidden min-w-0 xl:block">
            <div className="sticky top-4">
              <PreviewPane draft={draft} catalog={catalog} />
            </div>
          </aside>
        </div>
      </div>

      <Sheet open={previewOpen} onOpenChange={setPreviewOpen}>
        <SheetContent className="w-full overflow-y-auto bg-[#f3f5f9] sm:max-w-md" data-testid="builder-preview-sheet">
          <SheetHeader>
            <SheetTitle>Preview</SheetTitle>
            <SheetDescription>What an employee sees after the identity check.</SheetDescription>
          </SheetHeader>
          <div className="mt-4">
            <PreviewPane draft={draft} catalog={catalog} bare />
          </div>
        </SheetContent>
      </Sheet>
    </HrLayout>
  );
}

function BackLink() {
  return (
    <Link
      href={FORMS_BASE}
      className="inline-flex items-center gap-1.5 rounded-lg py-1 text-sm font-semibold text-slate-600 hover:text-slate-900"
      data-testid="builder-back"
    >
      <ArrowLeft size={15} /> Forms
    </Link>
  );
}

/** The live preview: the employee page's own field parts, in a phone-width frame with the brand band. */
function PreviewPane({
  draft,
  catalog,
  bare,
}: {
  draft: FormDraft;
  catalog: FieldCatalog | undefined;
  bare?: boolean;
}) {
  const fields = useMemo(() => previewFields(draft, catalog?.fields), [draft, catalog]);
  const sections = useMemo(() => sectionsOf(fields), [fields]);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  return (
    <div data-testid="builder-preview">
      {!bare && <p className="mb-2 text-xs font-semibold text-muted-foreground">Live preview</p>}
      <div className="overflow-hidden rounded-[22px] border border-slate-200 bg-[#f3f5f9] shadow-sm">
        <div
          className="px-4 pb-8 pt-4 text-white"
          style={{ background: "linear-gradient(118deg, #00263d 0%, #004b72 42%, #006496 64%, #3640b0 100%)" }}
        >
          <p className="text-[13px] font-semibold">UK Textiles</p>
          <p className="text-[11px] text-white/80">{draft.title.trim() || "Employee details"}</p>
        </div>
        <div className="-mt-5 px-3 pb-4">
          <div className="max-h-[70vh] space-y-5 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white p-4">
            <div>
              <p className="text-[17px] font-semibold leading-tight text-slate-900">
                {draft.title.trim() || "Untitled form"}
              </p>
              {draft.description.trim() && (
                <p className="mt-1 whitespace-pre-line text-[13px] text-slate-600">{draft.description}</p>
              )}
            </div>
            {fields.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-500">
                The fields you add appear here.
              </p>
            ) : (
              sections.map((s, si) => (
                <SectionBlock key={`${s.title}-${si}`} title={s.title} description={s.description}>
                  {s.fields.map((f) => (
                    <FieldCard
                      key={f.id}
                      field={f}
                      answer={answers[f.id] ?? EMPTY_ANSWER}
                      onChange={(next) => setAnswers((prev) => ({ ...prev, [f.id]: next }))}
                      testId={`preview-field-${f.id}`}
                    />
                  ))}
                </SectionBlock>
              ))
            )}
            {draft.kind === "master_data" && draft.mode === "missing_only" && fields.length > 0 && (
              <p className="text-[11.5px] text-slate-500">
                Each employee sees only the fields that are empty on their own record.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
