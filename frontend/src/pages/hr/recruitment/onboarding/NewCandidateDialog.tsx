import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useLocation } from "wouter";
import { CheckCircle2, FileCheck2, Loader2, Mail, Rocket, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import { departmentOptions, designationOptions, useOrgDepartments, useOrgDesignations } from "@/lib/departments";
import { cn } from "@/lib/utils";
import {
  getListBranchesQueryKey,
  onboardingErrorCode,
  onboardingErrorText,
  useCreateOnboardingCandidate,
  useListBranches,
  useOnboardingCodeCheck,
  useOnboardingSettings,
  type DocumentRequirement,
  type ExperienceType,
} from "@/lib/api-client/custom-hooks";
import {
  EMPTY_NEW_CANDIDATE,
  EXPERIENCE_LABEL,
  REQUIREMENTS,
  REQUIREMENT_LABEL,
  SOURCES,
  SOURCE_LABEL,
  documentPreview,
  isCode,
  newCandidateBody,
  newCandidateProblems,
  todayIso,
  type NewCandidateForm,
} from "./logic";
import { FormRow, NativeSelect, ServerProblem } from "./parts";
import { candidatePath } from "./routes";

const INPUT = "h-9 rounded-xl";

/** The live answer of "is this code free?" under the code box. */
function CodeAvailability({
  code,
  checking,
  available,
  reason,
}: {
  code: string;
  checking: boolean;
  available: boolean | null;
  reason: string | null;
}) {
  if (!code.trim() || !isCode(code)) return null;
  if (checking)
    return (
      <p className="flex items-center gap-1 text-xs text-slate-500" data-testid="code-checking">
        <Loader2 size={12} className="animate-spin" aria-hidden /> Checking the code…
      </p>
    );
  if (available === true)
    return (
      <p className="flex items-center gap-1 text-xs font-medium text-emerald-700" data-testid="code-available">
        <CheckCircle2 size={12} aria-hidden /> {code.trim()} is free: it will be reserved for this candidate.
      </p>
    );
  if (available === false)
    return (
      <p className="flex items-center gap-1 text-xs font-medium text-red-600" role="alert" data-testid="code-taken">
        <XCircle size={12} aria-hidden /> {reason || "This code is already in use."}
      </p>
    );
  return null;
}

/**
 * HR registers a selected staff candidate (the owner's "New Staff Candidate"): only the first facts (name, email, mobile,
 * the proposed employee code with a live availability check, unit, department, designation, source, fresher /
 * experienced, the expected joining date); everything else comes from the candidate through the portal. The documents the
 * candidate will be asked for are previewed (Settings' requirement for a fresher or an experienced candidate) and can be
 * changed for this one candidate. "Save & start onboarding" reserves the code, makes the portal link and sends the
 * invitation (the server does all of it).
 */
export default function NewCandidateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const branchScoped = !!user?.branchId;
  const [form, setForm] = useState<NewCandidateForm>(EMPTY_NEW_CANDIDATE);
  const [overrides, setOverrides] = useState<Record<string, DocumentRequirement>>({});
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [serverCodeProblem, setServerCodeProblem] = useState<string | null>(null);

  const settings = useOnboardingSettings(open);
  const branches = useListBranches({ enabled: open && !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments("staff", { enabled: open });
  const designations = useOrgDesignations("staff", { enabled: open });
  const create = useCreateOnboardingCandidate();

  const debouncedCode = useDebounced(form.code.trim(), 400);
  const codeCheck = useOnboardingCodeCheck(debouncedCode, open && isCode(debouncedCode));
  const checkingCode = isCode(form.code) && (form.code.trim() !== debouncedCode || codeCheck.isFetching);
  const codeAnswer = form.code.trim() === debouncedCode ? codeCheck.data : undefined;
  const codeTaken =
    serverCodeProblem ??
    (codeAnswer && !codeAnswer.available ? codeAnswer.reason || "This code is already in use." : null);

  // the head office is the usual unit: picked once the units arrive
  useEffect(() => {
    if (!open || branchScoped || form.branchId) return;
    const head = (branches.data ?? []).find((b) => b.isHeadOffice) ?? (branches.data ?? [])[0];
    if (head) setForm((f) => ({ ...f, branchId: String(head.id) }));
  }, [open, branchScoped, branches.data, form.branchId]);

  // a new start every time the dialog opens
  useEffect(() => {
    if (!open) return;
    setForm(EMPTY_NEW_CANDIDATE);
    setOverrides({});
    setShowProblems(false);
    setServerError(null);
    setServerCodeProblem(null);
  }, [open]);

  const branchId = branchScoped ? (user?.branchId ?? null) : form.branchId ? Number(form.branchId) : null;
  const deptOptions = useMemo(
    () => departmentOptions(departments.all, { category: "staff", branchId }),
    [departments.all, branchId],
  );
  const desigOptions = useMemo(
    () =>
      designationOptions(designations.all, {
        category: "staff",
        departmentId: form.departmentId ? Number(form.departmentId) : null,
      }),
    [designations.all, form.departmentId],
  );

  const rules = settings.data?.documentRequirements ?? [];
  const preview = documentPreview(rules, form.experienceType, overrides);
  const problems = newCandidateProblems(form, { codeTaken, needsBranch: !branchScoped, today: todayIso() });
  const problem = (key: keyof NewCandidateForm) => (showProblems ? problems[key] : undefined);

  const set = <K extends keyof NewCandidateForm>(key: K, value: NewCandidateForm[K]) =>
    setForm((f) => {
      const next = { ...f, [key]: value };
      // a department of another unit / a designation of another department is dropped
      if (key === "branchId") next.departmentId = "";
      if (key === "branchId" || key === "departmentId") next.designationId = "";
      return next;
    });

  const setExperience = (type: ExperienceType) => {
    set("experienceType", type);
    // the overrides were made for the other kind's list
    setOverrides({});
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    setShowProblems(true);
    setServerError(null);
    if (Object.keys(problems).length > 0) return;
    create.mutate(newCandidateBody(form, overrides), {
      onSuccess: (detail) => {
        toast({
          title: `Onboarding started: ${detail?.candidate?.refNo ?? "new candidate"}`,
          description: `The invitation goes to ${form.email.trim()}.`,
        });
        onClose();
        if (detail?.candidate?.id) navigate(candidatePath(detail.candidate.id));
      },
      onError: (err) => {
        const code = onboardingErrorCode(err);
        const text = onboardingErrorText(err, "The candidate could not be registered.");
        if (code === "code_taken") setServerCodeProblem(text);
        else setServerError(text);
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !create.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-4xl overflow-y-auto p-4 sm:p-6"
        data-testid="new-candidate-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-black">
            <Rocket size={18} className="text-[#006496]" aria-hidden /> New staff candidate
          </DialogTitle>
          <DialogDescription>
            Enter only the first details. The candidate fills in everything else on the onboarding portal.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]" noValidate>
          <div className="space-y-3.5">
            <div className="grid gap-3.5 sm:grid-cols-2">
              <FormRow
                label="Candidate name"
                htmlFor="nc-name"
                required
                error={problem("name")}
                className="sm:col-span-2"
              >
                <Input
                  id="nc-name"
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  placeholder="Arun Kumar"
                  autoComplete="off"
                  className={INPUT}
                  data-testid="nc-name"
                />
              </FormRow>
              <FormRow label="Personal Gmail / email" htmlFor="nc-email" required error={problem("email")}>
                <Input
                  id="nc-email"
                  type="email"
                  inputMode="email"
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                  placeholder="arun@example.com"
                  autoComplete="off"
                  className={INPUT}
                  data-testid="nc-email"
                />
              </FormRow>
              <FormRow label="Mobile number" htmlFor="nc-phone" required error={problem("phone")}>
                <Input
                  id="nc-phone"
                  type="tel"
                  inputMode="tel"
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                  placeholder="98765 43210"
                  autoComplete="off"
                  className={INPUT}
                  data-testid="nc-phone"
                />
              </FormRow>
              <FormRow
                label="Proposed employee code"
                htmlFor="nc-code"
                required
                error={showProblems && problems.code && problems.code !== codeTaken ? problems.code : undefined}
                className="sm:col-span-2"
              >
                <Input
                  id="nc-code"
                  value={form.code}
                  onChange={(e) => {
                    setServerCodeProblem(null);
                    set("code", e.target.value.toUpperCase());
                  }}
                  placeholder="30085"
                  autoComplete="off"
                  className={cn(INPUT, "font-mono")}
                  data-testid="nc-code"
                />
                <CodeAvailability
                  code={form.code}
                  checking={checkingCode && !serverCodeProblem}
                  available={serverCodeProblem ? false : (codeAnswer?.available ?? null)}
                  reason={codeTaken}
                />
              </FormRow>
              {!branchScoped && (
                <FormRow label="Working unit" htmlFor="nc-branch" required error={problem("branchId")}>
                  <NativeSelect
                    id="nc-branch"
                    value={form.branchId}
                    onChange={(v) => set("branchId", v)}
                    label="Working unit"
                    className="w-full"
                    testId="nc-branch"
                  >
                    <option value="">Choose…</option>
                    {(branches.data ?? []).map((b) => (
                      <option key={b.id} value={String(b.id)}>
                        {b.name}
                      </option>
                    ))}
                  </NativeSelect>
                </FormRow>
              )}
              <FormRow label="Department" htmlFor="nc-department" required error={problem("departmentId")}>
                <NativeSelect
                  id="nc-department"
                  value={form.departmentId}
                  onChange={(v) => set("departmentId", v)}
                  label="Department"
                  className="w-full"
                  testId="nc-department"
                >
                  <option value="">Choose…</option>
                  {deptOptions.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </NativeSelect>
              </FormRow>
              <FormRow label="Designation" htmlFor="nc-designation" required error={problem("designationId")}>
                <NativeSelect
                  id="nc-designation"
                  value={form.designationId}
                  onChange={(v) => set("designationId", v)}
                  label="Designation"
                  className="w-full"
                  disabled={!form.departmentId}
                  testId="nc-designation"
                >
                  <option value="">{form.departmentId ? "Choose…" : "Choose the department first"}</option>
                  {desigOptions.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </NativeSelect>
              </FormRow>
              <FormRow label="Recruitment source" htmlFor="nc-source">
                <NativeSelect
                  id="nc-source"
                  value={form.source}
                  onChange={(v) => set("source", v as NewCandidateForm["source"])}
                  label="Recruitment source"
                  className="w-full"
                  testId="nc-source"
                >
                  {SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {SOURCE_LABEL[s]}
                    </option>
                  ))}
                </NativeSelect>
              </FormRow>
              <FormRow
                label={form.source === "referral" ? "Referred by" : "Source detail"}
                htmlFor="nc-source-detail"
                hint="Optional"
              >
                <Input
                  id="nc-source-detail"
                  value={form.sourceDetail}
                  onChange={(e) => set("sourceDetail", e.target.value)}
                  placeholder={form.source === "referral" ? "Employee name or code" : "Job post, agency…"}
                  className={INPUT}
                  data-testid="nc-source-detail"
                />
              </FormRow>
              <FormRow label="Expected joining date" htmlFor="nc-joining" required error={problem("joiningDate")}>
                <Input
                  id="nc-joining"
                  type="date"
                  value={form.joiningDate}
                  min={todayIso()}
                  onChange={(e) => set("joiningDate", e.target.value)}
                  className={INPUT}
                  data-testid="nc-joining"
                />
              </FormRow>
              <FormRow
                label="Days to submit"
                htmlFor="nc-days"
                error={problem("submissionDays")}
                hint={`Leave empty for the usual ${settings.data?.submissionDays ?? 3} days.`}
              >
                <Input
                  id="nc-days"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={30}
                  value={form.submissionDays}
                  onChange={(e) => set("submissionDays", e.target.value)}
                  placeholder={String(settings.data?.submissionDays ?? 3)}
                  className={INPUT}
                  data-testid="nc-days"
                />
              </FormRow>
              <FormRow
                label="Notes for HR"
                htmlFor="nc-notes"
                hint="Not shown to the candidate."
                className="sm:col-span-2"
              >
                <Textarea
                  id="nc-notes"
                  rows={2}
                  value={form.notes}
                  onChange={(e) => set("notes", e.target.value)}
                  className="rounded-xl text-sm"
                  data-testid="nc-notes"
                />
              </FormRow>
            </div>
          </div>

          <div className="space-y-3">
            <div className="rounded-2xl border border-slate-100 bg-slate-50 p-3.5" data-testid="nc-documents">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <FileCheck2 size={15} className="text-[#006496]" aria-hidden /> Documents to collect
                </p>
                <div
                  className="inline-flex rounded-xl border border-slate-200 bg-white p-0.5"
                  role="radiogroup"
                  aria-label="Candidate experience"
                >
                  {(["fresher", "experienced"] as ExperienceType[]).map((type) => (
                    <button
                      key={type}
                      type="button"
                      role="radio"
                      aria-checked={form.experienceType === type}
                      onClick={() => setExperience(type)}
                      className={cn(
                        "rounded-lg px-3 py-1 text-xs font-semibold transition-colors",
                        form.experienceType === type
                          ? "bg-[#006496] text-white"
                          : "text-slate-600 hover:text-slate-900",
                      )}
                      data-testid={`nc-experience-${type}`}
                    >
                      {EXPERIENCE_LABEL[type]}
                    </button>
                  ))}
                </div>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                From Settings for {form.experienceType === "fresher" ? "a fresher" : "an experienced candidate"}. Change
                one for this candidate only.
              </p>
              {settings.isLoading ? (
                <p className="mt-3 text-xs text-slate-500">Loading the document list…</p>
              ) : settings.isError ? (
                <p className="mt-3 text-xs text-amber-700">
                  The document list could not be loaded. Settings&apos; requirements apply.
                </p>
              ) : (
                <ul className="mt-2.5 divide-y divide-slate-200/70">
                  {preview.map((doc) => (
                    <li
                      key={doc.key}
                      className="flex items-center justify-between gap-2 py-1.5"
                      data-testid={`nc-doc-${doc.key}`}
                      data-requirement={doc.requirement}
                    >
                      <span
                        className={cn(
                          "min-w-0 truncate text-[13px]",
                          doc.requirement === "not_applicable" ? "text-slate-400 line-through" : "text-slate-800",
                        )}
                        title={doc.helpText}
                      >
                        {doc.label}
                        {doc.changed && <span className="ml-1 text-[11px] font-semibold text-violet-700">changed</span>}
                      </span>
                      <NativeSelect
                        value={doc.requirement}
                        onChange={(v) => {
                          const base = rules.find((r) => r.key === doc.key)?.[form.experienceType];
                          setOverrides((o) => {
                            const next = { ...o };
                            if (v === base) delete next[doc.key];
                            else next[doc.key] = v as DocumentRequirement;
                            return next;
                          });
                        }}
                        label={`${doc.label}: requirement`}
                        className="h-8 w-36 shrink-0 text-xs"
                        testId={`nc-doc-req-${doc.key}`}
                      >
                        {REQUIREMENTS.map((r) => (
                          <option key={r} value={r}>
                            {REQUIREMENT_LABEL[r]}
                          </option>
                        ))}
                      </NativeSelect>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div
              className="flex items-start gap-2 rounded-2xl bg-[#006496]/5 px-3.5 py-3 text-xs text-slate-700 ring-1 ring-[#006496]/15"
              data-testid="nc-invitation-note"
            >
              <Mail size={15} className="mt-0.5 shrink-0 text-[#006496]" aria-hidden />
              <p>
                <b className="text-slate-900">Automatic onboarding invitation.</b>{" "}
                {form.email.trim()
                  ? `The welcome email with the private portal link goes to ${form.email.trim()} after saving.`
                  : "The welcome email with the private portal link goes to the candidate's email after saving."}{" "}
                Reminders follow on their own until the candidate submits.
              </p>
            </div>

            <ServerProblem text={serverError} testId="nc-error" />
            {showProblems && Object.keys(problems).length > 0 && (
              <p className="text-xs font-medium text-red-600" data-testid="nc-fix-first">
                Fix the highlighted fields first.
              </p>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={create.isPending}>
                Cancel
              </Button>
              <Button
                type="submit"
                className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                disabled={create.isPending}
                data-testid="nc-save"
              >
                {create.isPending ? <Loader2 size={14} className="animate-spin" /> : <Rocket size={14} />}
                Save &amp; start onboarding
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
