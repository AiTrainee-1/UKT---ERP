import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  Bold,
  ChevronRight,
  Eye,
  Heading,
  Link2,
  List,
  Loader2,
  PauseCircle,
  PenLine,
  Save,
  Send,
  Users,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { departmentOptions, designationOptions, useOrgDepartments, useOrgDesignations } from "@/lib/departments";
import { cn } from "@/lib/utils";
import {
  getListBranchesQueryKey,
  useCreateOpening,
  useListBranches,
  useListHiringRuleSets,
  useOpening,
  useOpeningAction,
  useOpenings,
  useRequisition,
  useRequisitions,
  useUpdateOpening,
  workforceErrorText,
  workforceFieldErrors,
  type OpeningChannel,
  type OpeningDetail,
  type RequisitionRow,
  type WorkforceEmploymentType,
} from "@/lib/api-client/custom-hooks";
import {
  CHANNELS,
  CHANNEL_LABEL,
  EMPTY_OPENING,
  openingBody,
  openingProblems,
  openingStatusOf,
  type OpeningForm,
} from "../logic";
import { FormRow, NativeSelect, OpeningStatusPill, RichText, SalaryHidden, ServerProblem } from "../parts";
import { APPLICANTS_BASE, openingEditPath, openingsTabPath } from "../routes";
import { CloseOpeningDialog, careersLinkOf, useOpeningActions, useOpeningRights } from "./actions";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";
const str = (v: number | string | null | undefined) => (v == null ? "" : String(v));

function formOfOpening(o: OpeningDetail): OpeningForm {
  return {
    title: o.title ?? "",
    requisitionId: str(o.requisition?.id),
    departmentId: str(o.department?.id),
    designationId: str(o.designation?.id),
    branchId: str(o.branch?.id),
    employmentType: o.employmentType ?? "staff",
    openings: str(o.openings ?? 1),
    location: o.location ?? "",
    experienceMin: str(o.experienceMin),
    experienceMax: str(o.experienceMax),
    salaryMin: str(o.salaryMin),
    salaryMax: str(o.salaryMax),
    showSalary: !!o.showSalary,
    skills: (o.skills ?? []).join(", "),
    qualification: o.qualification ?? "",
    employmentTerms: o.employmentTerms ?? "",
    closingDate: o.closingDate ?? "",
    channels: o.channels ?? [],
    ruleSetId: str(o.ruleSet?.id),
    description: o.description ?? "",
  };
}

/** A new opening from a hiring requirement: its department, designation, unit, numbers, skills and description. */
export function formFromRequisition(r: RequisitionRow, base: OpeningForm = EMPTY_OPENING): OpeningForm {
  return {
    ...base,
    title: r.title || r.designation?.title || base.title,
    requisitionId: String(r.id),
    departmentId: str(r.department?.id),
    designationId: str(r.designation?.id),
    branchId: str(r.branch?.id),
    employmentType: r.employmentType,
    openings: String(Math.max(1, r.remaining || r.count || 1)),
    location: base.location || r.branch?.name || "",
    experienceMin: str(r.experienceMin),
    experienceMax: str(r.experienceMax),
    salaryMin: str(r.salaryMin),
    salaryMax: str(r.salaryMax),
    skills: (r.skills ?? []).join(", "),
    qualification: r.qualification ?? "",
    description: r.jobDescription || base.description,
  };
}

/** The toolbar's snippets (the markdown-lite the letter templates use). */
const SNIPPETS = [
  [Heading, "Heading", "# Responsibilities", true],
  [List, "Bullet", "- ", true],
  [Bold, "Bold", "**bold text**", false],
] as const;

/**
 * The job opening editor (/hr/recruitment/openings/new, /openings/<id>/edit): from a hiring requirement or blank; title,
 * department, designation, unit, employment type, posts, location, experience, the salary range and "Show salary on the
 * careers page" (only for a login with salary access), skills, qualification, terms, closing date; the description in
 * markdown-lite with a preview; where it is published (tracking only) and the rule set that screens its applicants. Save as
 * a draft or publish; a saved opening also pauses, closes and copies its careers link.
 */
export default function OpeningEditor({ id }: { id: number | null }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const search = useSearch();
  const { canEdit } = useOpeningRights();
  const actions = useOpeningActions();
  const askedRequirement = id == null ? Number(new URLSearchParams(search).get("requirement")) || null : null;

  const existing = useOpening(id);
  const fromRequirement = useRequisition(askedRequirement);
  // the salary rule for a blank new opening: the list's own answer (one row is enough)
  const listProbe = useOpenings({ page: 1, pageSize: 1 }, id == null && !askedRequirement);
  const approved = useRequisitions({ status: "approved,open", page: 1, pageSize: 100 }, canEdit);
  const create = useCreateOpening();
  const update = useUpdateOpening();
  const publishAction = useOpeningAction();
  const busy = create.isPending || update.isPending || publishAction.isPending;

  const [form, setForm] = useState<OpeningForm>(EMPTY_OPENING);
  const [loaded, setLoaded] = useState(false);
  const [show, setShow] = useState<"save" | "publish" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState(false);
  const [closing, setClosing] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const set = <K extends keyof OpeningForm>(key: K, value: OpeningForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    if (loaded) return;
    if (id != null && existing.data) {
      setForm(formOfOpening(existing.data));
      setLoaded(true);
    } else if (id == null && askedRequirement && fromRequirement.data) {
      setForm(formFromRequisition(fromRequirement.data.requisition));
      setLoaded(true);
    } else if (id == null && !askedRequirement) {
      setLoaded(true);
    }
  }, [loaded, id, existing.data, askedRequirement, fromRequirement.data]);

  const salaryVisible =
    id != null
      ? existing.data?.salaryVisible !== false && !existing.data?.salaryHidden
      : askedRequirement
        ? fromRequirement.data?.salaryVisible !== false
        : listProbe.data?.salaryVisible !== false;

  const branchScoped = !!user?.branchId;
  const branches = useListBranches({ enabled: !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments(form.employmentType);
  const designations = useOrgDesignations(form.employmentType);
  const ruleSets = useListHiringRuleSets({ isActive: true });
  const deptChoices = useMemo(
    () =>
      departmentOptions(departments.all, {
        category: form.employmentType,
        branchId: form.branchId ? Number(form.branchId) : null,
      }),
    [departments.all, form.employmentType, form.branchId],
  );
  const desigChoices = useMemo(
    () =>
      designationOptions(designations.all, {
        category: form.employmentType,
        departmentId: form.departmentId ? Number(form.departmentId) : null,
      }),
    [designations.all, form.employmentType, form.departmentId],
  );
  const ruleChoices = useMemo(() => {
    const all = ruleSets.data ?? [];
    const dept = form.departmentId ? Number(form.departmentId) : null;
    const mine = dept ? all.filter((r) => r.departmentId === dept) : all;
    return mine.length > 0 ? mine : all;
  }, [ruleSets.data, form.departmentId]);
  const requirementChoices = useMemo(() => {
    const rows = approved.data?.items ?? [];
    const current = existing.data?.requisition ?? fromRequirement.data?.requisition;
    if (current && !rows.some((r) => r.id === current.id))
      return [{ id: current.id, ref: current.ref, title: "title" in current ? current.title : "" }, ...rows];
    return rows;
  }, [approved.data, existing.data, fromRequirement.data]);

  const status = existing.data ? openingStatusOf(existing.data.status) : "draft";
  const readOnly = !canEdit;
  const problems = {
    ...openingProblems(form, salaryVisible, { publish: show === "publish" }),
    ...serverFields,
  };
  const err = (key: string) => (show ? (problems[key] ?? null) : null);

  const insert = (snippet: string, lineStart: boolean) => {
    const el = bodyRef.current;
    const text = form.description;
    const at = el ? el.selectionStart : text.length;
    const before = text.slice(0, at);
    const prefix = lineStart && before && !before.endsWith("\n") ? "\n" : "";
    const next = `${before}${prefix}${snippet}${text.slice(at)}`;
    set("description", next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = before.length + prefix.length + snippet.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const pickRequirement = (value: string) => {
    if (!value) {
      set("requisitionId", "");
      return;
    }
    const row = (approved.data?.items ?? []).find((r) => String(r.id) === value);
    setForm((f) => (row ? formFromRequisition(row, f) : { ...f, requisitionId: value }));
  };

  const save = (publish: boolean) => {
    setShow(publish ? "publish" : "save");
    setProblem(null);
    if (Object.keys(openingProblems(form, salaryVisible, { publish })).length > 0) return;
    const body = openingBody(form, salaryVisible);
    const onError = (e: unknown) => {
      setServerFields(workforceFieldErrors(e));
      setProblem(workforceErrorText(e, "The opening could not be saved."));
    };
    if (id == null) {
      create.mutate(
        { ...body, publish },
        {
          onSuccess: (made) => {
            toast({ title: publish ? "Opening published" : "Opening saved as a draft", description: made?.ref });
            if (made?.id) navigate(openingEditPath(made.id), { replace: true });
          },
          onError,
        },
      );
      return;
    }
    update.mutate(
      { id, data: body },
      {
        onSuccess: () => {
          if (publish && status !== "published") {
            publishAction.mutate(
              { id, action: "publish" },
              {
                onSuccess: () => toast({ title: "Opening published" }),
                onError,
              },
            );
          } else toast({ title: "Opening saved" });
        },
        onError,
      },
    );
  };

  if ((id != null && existing.isLoading) || (askedRequirement && fromRequirement.isLoading)) {
    return (
      <HrLayout>
        <div className="space-y-4" data-testid="opening-loading">
          <Skeleton className="h-6 w-56 rounded-lg" />
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      </HrLayout>
    );
  }
  if (id != null && (existing.isError || !existing.data)) {
    return (
      <HrLayout>
        <div className="space-y-3" data-testid="opening-error">
          <Link href={openingsTabPath("published")} className="text-xs font-semibold text-slate-500 hover:underline">
            Job Openings
          </Link>
          <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
            {workforceErrorText(existing.error, "This opening could not be loaded.")}
          </p>
        </div>
      </HrLayout>
    );
  }

  const o = existing.data;
  const link = o ? careersLinkOf(o) : null;

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="opening-editor">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            <li>
              <Link
                href={openingsTabPath(
                  status === "draft"
                    ? "drafts"
                    : status === "published" || status === "paused"
                      ? "published"
                      : "closed",
                )}
                className="hover:text-slate-800 hover:underline"
              >
                Job Openings
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li aria-current="page" className="text-slate-700">
              {o ? o.ref : "New opening"}
            </li>
          </ol>
        </nav>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-black text-gray-900" data-testid="opening-heading">
                {o ? o.title : "New job opening"}
              </h2>
              {o && <OpeningStatusPill status={o.status} testId="opening-status" />}
            </div>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {o
                ? `${o.applicantsCount ?? 0} applicants · ${o.views ?? 0} views on the careers page`
                : fromRequirement.data
                  ? `From hiring requirement ${fromRequirement.data.requisition.ref}`
                  : "Write it once: it goes on the careers page when published."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {o && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => navigate(`${APPLICANTS_BASE}/board?opening=${o.id}`)}
                data-testid="opening-view-applicants"
              >
                <Users size={13} /> Applicants
              </Button>
            )}
            {o && status === "published" && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => void actions.copyLink(o)}
                data-testid="opening-copy-link"
              >
                <Link2 size={13} /> Copy careers link
              </Button>
            )}
            {o && canEdit && status === "published" && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => actions.run(o, "pause")}
                disabled={actions.pending}
                data-testid="opening-pause"
              >
                <PauseCircle size={13} /> Pause
              </Button>
            )}
            {o && canEdit && status !== "closed" && status !== "filled" && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-red-600 hover:text-red-700"
                onClick={() => setClosing(true)}
                data-testid="opening-close"
              >
                <XCircle size={13} /> Close
              </Button>
            )}
          </div>
        </div>

        <fieldset
          disabled={readOnly || busy}
          className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]"
        >
          <div className="min-w-0 space-y-4">
            <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5">
              <h3 className="mb-3 text-sm font-bold text-slate-900">The job</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <FormRow label="Job title" htmlFor="op-title" required error={err("title")} className="sm:col-span-2">
                  <Input
                    id="op-title"
                    value={form.title}
                    onChange={(e) => set("title", e.target.value)}
                    placeholder="For example: Accounts executive"
                    className="h-9 rounded-xl"
                    data-testid="op-title"
                  />
                </FormRow>
                <FormRow label="Hiring requirement" htmlFor="op-requirement" className="sm:col-span-2">
                  <NativeSelect
                    id="op-requirement"
                    value={form.requisitionId}
                    onChange={pickRequirement}
                    label="Hiring requirement"
                    className="w-full"
                    testId="op-requirement"
                  >
                    <option value="">None (a blank opening)</option>
                    {requirementChoices.map((r) => (
                      <option key={r.id} value={String(r.id)}>
                        {r.ref}
                        {r.title ? ` · ${r.title}` : ""}
                      </option>
                    ))}
                  </NativeSelect>
                </FormRow>
                <FormRow label="Employment type" htmlFor="op-type" required>
                  <NativeSelect
                    id="op-type"
                    value={form.employmentType}
                    onChange={(v) =>
                      setForm((f) => ({
                        ...f,
                        employmentType: v as WorkforceEmploymentType,
                        departmentId: "",
                        designationId: "",
                      }))
                    }
                    label="Employment type"
                    className="w-full"
                    testId="op-type"
                  >
                    <option value="staff">Staff</option>
                    <option value="production">Production</option>
                  </NativeSelect>
                </FormRow>
                {!branchScoped && (
                  <FormRow label="Working unit" htmlFor="op-branch">
                    <NativeSelect
                      id="op-branch"
                      value={form.branchId}
                      onChange={(v) => set("branchId", v)}
                      label="Working unit"
                      className="w-full"
                      testId="op-branch"
                    >
                      <option value="">Any unit</option>
                      {(branches.data ?? []).map((b) => (
                        <option key={b.id} value={String(b.id)}>
                          {b.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormRow>
                )}
                <FormRow label="Department" htmlFor="op-department" required error={err("departmentId")}>
                  <NativeSelect
                    id="op-department"
                    value={form.departmentId}
                    onChange={(v) => setForm((f) => ({ ...f, departmentId: v, designationId: "" }))}
                    label="Department"
                    className="w-full"
                    testId="op-department"
                  >
                    <option value="">Choose…</option>
                    {deptChoices.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </NativeSelect>
                </FormRow>
                <FormRow label="Designation" htmlFor="op-designation">
                  <NativeSelect
                    id="op-designation"
                    value={form.designationId}
                    onChange={(v) => set("designationId", v)}
                    label="Designation"
                    className="w-full"
                    testId="op-designation"
                  >
                    <option value="">Any designation</option>
                    {desigChoices.map((d) => (
                      <option key={d.value} value={d.value}>
                        {d.label}
                      </option>
                    ))}
                  </NativeSelect>
                </FormRow>
                <FormRow label="Posts" htmlFor="op-openings" required error={err("openings")}>
                  <Input
                    id="op-openings"
                    type="number"
                    min={1}
                    value={form.openings}
                    onChange={(e) => set("openings", e.target.value)}
                    className="h-9 rounded-xl"
                    data-testid="op-openings"
                  />
                </FormRow>
                <FormRow label="Location" htmlFor="op-location">
                  <Input
                    id="op-location"
                    value={form.location}
                    onChange={(e) => set("location", e.target.value)}
                    placeholder="For example: Tiruppur"
                    className="h-9 rounded-xl"
                    data-testid="op-location"
                  />
                </FormRow>
                <FormRow label="Experience from (years)" htmlFor="op-exp-min" error={err("experienceMin")}>
                  <Input
                    id="op-exp-min"
                    type="number"
                    min={0}
                    value={form.experienceMin}
                    onChange={(e) => set("experienceMin", e.target.value)}
                    className="h-9 rounded-xl"
                    data-testid="op-exp-min"
                  />
                </FormRow>
                <FormRow label="Experience to (years)" htmlFor="op-exp-max" error={err("experienceMax")}>
                  <Input
                    id="op-exp-max"
                    type="number"
                    min={0}
                    value={form.experienceMax}
                    onChange={(e) => set("experienceMax", e.target.value)}
                    className="h-9 rounded-xl"
                    data-testid="op-exp-max"
                  />
                </FormRow>
                {salaryVisible ? (
                  <>
                    <FormRow label="Salary from (monthly, ₹)" htmlFor="op-salary-min" error={err("salaryMin")}>
                      <Input
                        id="op-salary-min"
                        type="number"
                        min={0}
                        value={form.salaryMin}
                        onChange={(e) => set("salaryMin", e.target.value)}
                        className="h-9 rounded-xl"
                        data-testid="op-salary-min"
                      />
                    </FormRow>
                    <FormRow label="Salary to (monthly, ₹)" htmlFor="op-salary-max" error={err("salaryMax")}>
                      <Input
                        id="op-salary-max"
                        type="number"
                        min={0}
                        value={form.salaryMax}
                        onChange={(e) => set("salaryMax", e.target.value)}
                        className="h-9 rounded-xl"
                        data-testid="op-salary-max"
                      />
                    </FormRow>
                    <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 px-3 py-2 sm:col-span-2">
                      <Switch
                        checked={form.showSalary}
                        onCheckedChange={(on) => set("showSalary", on)}
                        aria-label="Show the salary on the careers page"
                        data-testid="op-show-salary"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-slate-800">
                          Show the salary on the careers page
                        </span>
                        <span className="block text-[11px] text-slate-500">
                          Off: applicants see the job without the range.
                        </span>
                      </span>
                    </label>
                  </>
                ) : (
                  <div className="rounded-xl bg-slate-50 px-3 py-2 sm:col-span-2" data-testid="op-salary-hidden">
                    <p className="text-xs font-semibold text-slate-600">Salary range</p>
                    <SalaryHidden />
                  </div>
                )}
                <FormRow label="Qualification" htmlFor="op-qualification">
                  <Input
                    id="op-qualification"
                    value={form.qualification}
                    onChange={(e) => set("qualification", e.target.value)}
                    className="h-9 rounded-xl"
                    data-testid="op-qualification"
                  />
                </FormRow>
                <FormRow label="Employment terms" htmlFor="op-terms">
                  <Input
                    id="op-terms"
                    value={form.employmentTerms}
                    onChange={(e) => set("employmentTerms", e.target.value)}
                    placeholder="Full time, general shift"
                    className="h-9 rounded-xl"
                    data-testid="op-terms"
                  />
                </FormRow>
                <FormRow label="Skills" htmlFor="op-skills" hint="Separate them with commas." className="sm:col-span-2">
                  <Input
                    id="op-skills"
                    value={form.skills}
                    onChange={(e) => set("skills", e.target.value)}
                    className="h-9 rounded-xl"
                    data-testid="op-skills"
                  />
                </FormRow>
              </div>
            </section>

            <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="op-description" className="text-sm font-bold text-slate-900">
                  Description
                </label>
                <div className="flex flex-wrap gap-1" role="toolbar" aria-label="Formatting">
                  {!preview &&
                    SNIPPETS.map(([Icon, label, snippet, lineStart]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => insert(snippet, lineStart)}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 hover:border-[#006496] hover:text-[#006496]"
                        title={`Insert: ${snippet}`}
                      >
                        <Icon size={12} aria-hidden /> {label}
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => setPreview((p) => !p)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold",
                      preview
                        ? "border-[#006496] bg-sky-50 text-[#006496]"
                        : "border-slate-200 bg-white text-slate-600 hover:text-[#006496]",
                    )}
                    data-testid="op-preview-toggle"
                  >
                    {preview ? <PenLine size={12} aria-hidden /> : <Eye size={12} aria-hidden />}
                    {preview ? "Write" : "Preview"}
                  </button>
                </div>
              </div>
              {preview ? (
                <div className="min-h-[14rem] rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
                  <RichText text={form.description} testId="op-preview" />
                </div>
              ) : (
                <Textarea
                  id="op-description"
                  ref={bodyRef}
                  rows={12}
                  value={form.description}
                  onChange={(e) => set("description", e.target.value)}
                  className="rounded-xl text-sm leading-relaxed"
                  placeholder={
                    "What the job is, what the person will do and what they need.\n\n# Responsibilities\n- ..."
                  }
                  data-testid="op-description"
                />
              )}
              {err("description") ? (
                <p role="alert" className="mt-1 text-xs font-medium text-red-600">
                  {err("description")}
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-slate-500">
                  A blank line starts a new paragraph; a line starting <code># </code> is a heading, <code>- </code> a
                  bullet; <code>**text**</code> is bold.
                </p>
              )}
            </section>
          </div>

          <div className="min-w-0 space-y-4">
            <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5">
              <h3 className="mb-3 text-sm font-bold text-slate-900">Publishing</h3>
              <FormRow
                label="Closing date"
                htmlFor="op-closing"
                error={err("closingDate")}
                hint="Empty: open until closed."
              >
                <Input
                  id="op-closing"
                  type="date"
                  value={form.closingDate}
                  onChange={(e) => set("closingDate", e.target.value)}
                  className="h-9 rounded-xl"
                  data-testid="op-closing"
                />
              </FormRow>
              <div className="mt-3 space-y-1.5">
                <p className="text-xs font-semibold text-slate-600">Published on</p>
                <div className="grid grid-cols-2 gap-1.5" data-testid="op-channels">
                  {CHANNELS.map((c) => (
                    <label
                      key={c}
                      className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={form.channels.includes(c)}
                        onChange={(e) =>
                          set(
                            "channels",
                            e.target.checked
                              ? [...form.channels, c]
                              : form.channels.filter((x: OpeningChannel) => x !== c),
                          )
                        }
                        className="h-3.5 w-3.5 accent-[#006496]"
                        data-testid={`op-channel-${c}`}
                      />
                      {CHANNEL_LABEL[c]}
                    </label>
                  ))}
                </div>
                {err("channels") ? (
                  <p role="alert" className="text-xs font-medium text-red-600">
                    {err("channels")}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Only the careers page is published by HRMS; the others are noted to track where applicants come
                    from.
                  </p>
                )}
              </div>
              <FormRow
                label="Screen applicants with"
                htmlFor="op-rules"
                className="mt-3"
                hint="A rule set from Resume Screening: each new applicant is scored on it."
              >
                <NativeSelect
                  id="op-rules"
                  value={form.ruleSetId}
                  onChange={(v) => set("ruleSetId", v)}
                  label="Rule set"
                  className="w-full"
                  testId="op-rules"
                >
                  <option value="">No automatic screening</option>
                  {ruleChoices.map((r) => (
                    <option key={r.id} value={String(r.id)}>
                      {r.name}
                      {r.departmentName ? ` · ${r.departmentName}` : ""}
                    </option>
                  ))}
                </NativeSelect>
              </FormRow>
              {link && (
                <p
                  className="mt-3 break-all rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600"
                  data-testid="op-link"
                >
                  {link}
                </p>
              )}
            </section>

            {!readOnly && (
              <section className="clay-card space-y-2 rounded-2xl border border-slate-100 bg-white p-4 sm:p-5">
                <ServerProblem text={problem} testId="opening-save-error" />
                {status !== "published" && (
                  <Button className={`w-full ${PRIMARY}`} onClick={() => save(true)} data-testid="op-publish">
                    {busy && show === "publish" ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                    {status === "paused" ? "Save and publish again" : "Publish"}
                  </Button>
                )}
                <Button
                  variant={status === "published" ? "default" : "outline"}
                  className={cn("w-full gap-1.5", status === "published" && PRIMARY)}
                  onClick={() => save(false)}
                  data-testid="op-save"
                >
                  {busy && show === "save" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  {status === "published" ? "Save changes" : "Save as draft"}
                </Button>
              </section>
            )}
          </div>
        </fieldset>
      </div>
      {closing && o && (
        <CloseOpeningDialog
          row={o}
          busy={actions.pending}
          onClose={() => setClosing(false)}
          onConfirm={() => {
            actions.run(o, "close");
            setClosing(false);
          }}
        />
      )}
    </HrLayout>
  );
}
