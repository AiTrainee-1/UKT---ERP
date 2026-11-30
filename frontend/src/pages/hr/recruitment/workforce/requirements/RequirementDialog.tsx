import { useEffect, useMemo, useState } from "react";
import { Loader2, Save, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { departmentOptions, designationOptions, useOrgDepartments, useOrgDesignations } from "@/lib/departments";
import {
  getListBranchesQueryKey,
  useCreateRequisition,
  useListBranches,
  useRequisitionSuggestions,
  useUpdateRequisition,
  workforceErrorText,
  workforceFieldErrors,
  type RequisitionDetail,
  type RequisitionReason,
  type RequisitionPriority,
  type RequisitionRow,
  type WorkforceEmploymentType,
} from "@/lib/api-client/custom-hooks";
import {
  EMPTY_REQUIREMENT,
  PRIORITIES,
  PRIORITY_LABEL,
  REASONS,
  REASON_LABEL,
  formatDate,
  requirementBody,
  requirementProblems,
  type RequirementForm,
} from "../logic";
import { FormRow, NativeSelect, SalaryHidden, ServerProblem } from "../parts";
import type { RequirementPrefill } from "../routes";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

const str = (v: number | string | null | undefined) => (v == null ? "" : String(v));

/** The form filled from a saved requirement (edit). */
function formOf(r: RequisitionRow): RequirementForm {
  return {
    departmentId: str(r.department?.id),
    designationId: str(r.designation?.id),
    branchId: str(r.branch?.id),
    employmentType: r.employmentType,
    count: str(r.count),
    reason: r.reason,
    replacementForId: str(r.replacementFor?.id),
    priority: r.priority,
    requiredBy: r.requiredBy ?? "",
    salaryMin: str(r.salaryMin),
    salaryMax: str(r.salaryMax),
    experienceMin: str(r.experienceMin),
    experienceMax: str(r.experienceMax),
    qualification: r.qualification ?? "",
    skills: (r.skills ?? []).join(", "),
    jobDescription: r.jobDescription ?? "",
    notes: r.notes ?? "",
  };
}

/** The form filled from "Raise requirement" (a short headcount row, a suggestion, an accepted resignation). */
function formFromPrefill(p: RequirementPrefill): RequirementForm {
  const type: WorkforceEmploymentType = p.employmentType === "production" ? "production" : "staff";
  const reason = (REASONS as string[]).includes(p.reason ?? "") ? (p.reason as RequisitionReason) : "new_position";
  return {
    ...EMPTY_REQUIREMENT,
    employmentType: type,
    departmentId: str(p.departmentId),
    designationId: str(p.designationId),
    branchId: str(p.branchId),
    count: p.count && p.count > 0 ? String(p.count) : "1",
    reason,
    replacementForId: str(p.replacementForId),
    requiredBy: p.requiredBy ?? "",
  };
}

/**
 * New / Edit hiring requirement: where (employment type, department, designation, unit), how many and why (a
 * replacement names the resignation it replaces), how soon (priority, required by), the salary range (only for a login
 * with salary access: the others never see or send it), experience, qualification, skills, the job description and notes.
 * A new requirement is saved as a draft or sent for approval at once.
 */
export function RequirementDialog({
  onClose,
  existing,
  prefill,
  salaryVisible,
  onSaved,
}: {
  onClose: () => void;
  existing?: RequisitionRow | null;
  prefill?: RequirementPrefill | null;
  salaryVisible: boolean;
  onSaved?: (detail: RequisitionDetail) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const create = useCreateRequisition();
  const update = useUpdateRequisition();
  const busy = create.isPending || update.isPending;
  const [form, setForm] = useState<RequirementForm>(() =>
    existing ? formOf(existing) : prefill ? formFromPrefill(prefill) : EMPTY_REQUIREMENT,
  );
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  const set = <K extends keyof RequirementForm>(key: K, value: RequirementForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const branchScoped = !!user?.branchId;
  const branches = useListBranches({ enabled: !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments(form.employmentType);
  const designations = useOrgDesignations(form.employmentType);
  const suggestions = useRequisitionSuggestions(form.reason === "replacement");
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
  const resignations = useMemo(() => {
    const list = (suggestions.data?.items ?? []).filter((s) => s.kind === "resignation" && s.resignation);
    const mine = existing?.replacementFor;
    const out = list.map((s) => s.resignation!);
    if (mine && !out.some((r) => r.id === mine.id)) out.unshift(mine);
    return out;
  }, [suggestions.data, existing]);

  // a department picked under one unit / employment type that the new choice no longer offers is dropped
  useEffect(() => {
    if (form.departmentId && departments.all.length > 0 && !deptChoices.some((d) => d.value === form.departmentId))
      set("departmentId", "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deptChoices]);
  useEffect(() => {
    if (form.designationId && designations.all.length > 0 && !desigChoices.some((d) => d.value === form.designationId))
      set("designationId", "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desigChoices]);

  const problems = { ...requirementProblems(form, salaryVisible), ...serverFields };
  const err = (key: string) => (show ? (problems[key] ?? null) : null);

  const send = (submit: boolean) => {
    setShow(true);
    setProblem(null);
    if (Object.keys(requirementProblems(form, salaryVisible)).length > 0) return;
    const body = requirementBody(form, salaryVisible);
    const onError = (e: unknown) => {
      setServerFields(workforceFieldErrors(e));
      setProblem(workforceErrorText(e, "The requirement could not be saved."));
    };
    if (existing) {
      update.mutate(
        { id: existing.id, data: body },
        {
          onSuccess: (detail) => {
            toast({ title: "Requirement saved" });
            onSaved?.(detail);
            onClose();
          },
          onError,
        },
      );
    } else {
      create.mutate(
        { ...body, submit },
        {
          onSuccess: (detail) => {
            toast({
              title: submit ? "Requirement sent for approval" : "Requirement saved as a draft",
              description: detail?.requisition?.ref,
            });
            onSaved?.(detail);
            onClose();
          },
          onError,
        },
      );
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto"
        data-testid="requirement-dialog"
      >
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${existing.ref}` : "New hiring requirement"}</DialogTitle>
          <DialogDescription>
            {existing
              ? "Changes are kept in the requirement's activity."
              : "Ask for people for a department. HR approves it (and the MD when Settings ask for it); then it can be published as a job opening."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <FormRow label="Employment type" htmlFor="req-type" required>
            <NativeSelect
              id="req-type"
              value={form.employmentType}
              onChange={(v) => set("employmentType", v as WorkforceEmploymentType)}
              label="Employment type"
              className="w-full"
              testId="req-type"
            >
              <option value="staff">Staff</option>
              <option value="production">Production</option>
            </NativeSelect>
          </FormRow>
          {!branchScoped && (
            <FormRow label="Working unit" htmlFor="req-branch">
              <NativeSelect
                id="req-branch"
                value={form.branchId}
                onChange={(v) => set("branchId", v)}
                label="Working unit"
                className="w-full"
                testId="req-branch"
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
          <FormRow label="Department" htmlFor="req-department" required error={err("departmentId")}>
            <NativeSelect
              id="req-department"
              value={form.departmentId}
              onChange={(v) => setForm((f) => ({ ...f, departmentId: v, designationId: "" }))}
              label="Department"
              className="w-full"
              testId="req-department"
            >
              <option value="">Choose…</option>
              {deptChoices.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="Designation" htmlFor="req-designation" error={err("designationId")}>
            <NativeSelect
              id="req-designation"
              value={form.designationId}
              onChange={(v) => set("designationId", v)}
              label="Designation"
              className="w-full"
              testId="req-designation"
            >
              <option value="">Any designation</option>
              {desigChoices.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="How many people" htmlFor="req-count" required error={err("count")}>
            <Input
              id="req-count"
              type="number"
              min={1}
              value={form.count}
              onChange={(e) => set("count", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="req-count"
            />
          </FormRow>
          <FormRow label="Reason" htmlFor="req-reason" required>
            <NativeSelect
              id="req-reason"
              value={form.reason}
              onChange={(v) => set("reason", v as RequisitionReason)}
              label="Reason"
              className="w-full"
              testId="req-reason"
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASON_LABEL[r]}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          {form.reason === "replacement" && (
            <FormRow
              label="Replaces"
              htmlFor="req-replacement"
              required
              error={err("replacementForId")}
              hint={
                resignations.length === 0 && !suggestions.isLoading
                  ? "No accepted resignation is waiting for a replacement."
                  : "An accepted resignation without a replacement yet."
              }
              className="sm:col-span-2"
            >
              <NativeSelect
                id="req-replacement"
                value={form.replacementForId}
                onChange={(v) => set("replacementForId", v)}
                label="Replaces"
                className="w-full"
                testId="req-replacement"
              >
                <option value="">Choose…</option>
                {resignations.map((r) => (
                  <option key={r.id} value={String(r.id)}>
                    {r.employeeName} ({r.employeeCode})
                    {r.lastWorkingDate ? `, leaves ${formatDate(r.lastWorkingDate)}` : ""}
                  </option>
                ))}
              </NativeSelect>
            </FormRow>
          )}
          <FormRow label="Priority" htmlFor="req-priority">
            <NativeSelect
              id="req-priority"
              value={form.priority}
              onChange={(v) => set("priority", v as RequisitionPriority)}
              label="Priority"
              className="w-full"
              testId="req-priority"
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p]}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="Required by" htmlFor="req-by">
            <Input
              id="req-by"
              type="date"
              value={form.requiredBy}
              onChange={(e) => set("requiredBy", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="req-by"
            />
          </FormRow>

          {salaryVisible ? (
            <>
              <FormRow label="Salary from (monthly, ₹)" htmlFor="req-salary-min" error={err("salaryMin")}>
                <Input
                  id="req-salary-min"
                  type="number"
                  min={0}
                  value={form.salaryMin}
                  onChange={(e) => set("salaryMin", e.target.value)}
                  className="h-9 rounded-xl"
                  data-testid="req-salary-min"
                />
              </FormRow>
              <FormRow label="Salary to (monthly, ₹)" htmlFor="req-salary-max" error={err("salaryMax")}>
                <Input
                  id="req-salary-max"
                  type="number"
                  min={0}
                  value={form.salaryMax}
                  onChange={(e) => set("salaryMax", e.target.value)}
                  className="h-9 rounded-xl"
                  data-testid="req-salary-max"
                />
              </FormRow>
            </>
          ) : (
            <div className="rounded-xl bg-slate-50 px-3 py-2 sm:col-span-2" data-testid="req-salary-hidden">
              <p className="text-xs font-semibold text-slate-600">Salary range</p>
              <SalaryHidden />
            </div>
          )}

          <FormRow label="Experience from (years)" htmlFor="req-exp-min" error={err("experienceMin")}>
            <Input
              id="req-exp-min"
              type="number"
              min={0}
              value={form.experienceMin}
              onChange={(e) => set("experienceMin", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="req-exp-min"
            />
          </FormRow>
          <FormRow label="Experience to (years)" htmlFor="req-exp-max" error={err("experienceMax")}>
            <Input
              id="req-exp-max"
              type="number"
              min={0}
              value={form.experienceMax}
              onChange={(e) => set("experienceMax", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="req-exp-max"
            />
          </FormRow>
          <FormRow label="Qualification" htmlFor="req-qualification" className="sm:col-span-2">
            <Input
              id="req-qualification"
              value={form.qualification}
              onChange={(e) => set("qualification", e.target.value)}
              placeholder="For example: Diploma in textile technology"
              className="h-9 rounded-xl"
              data-testid="req-qualification"
            />
          </FormRow>
          <FormRow label="Skills" htmlFor="req-skills" hint="Separate them with commas." className="sm:col-span-2">
            <Input
              id="req-skills"
              value={form.skills}
              onChange={(e) => set("skills", e.target.value)}
              placeholder="For example: Tally, GST filing, Excel"
              className="h-9 rounded-xl"
              data-testid="req-skills"
            />
          </FormRow>
          <FormRow label="Job description" htmlFor="req-jd" className="sm:col-span-2">
            <Textarea
              id="req-jd"
              rows={4}
              value={form.jobDescription}
              onChange={(e) => set("jobDescription", e.target.value)}
              className="rounded-xl text-sm"
              data-testid="req-jd"
            />
          </FormRow>
          <FormRow label="Notes" htmlFor="req-notes" className="sm:col-span-2">
            <Textarea
              id="req-notes"
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              className="rounded-xl text-sm"
              data-testid="req-notes"
            />
          </FormRow>
        </div>

        <ServerProblem text={problem} testId="requirement-error" />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          {existing ? (
            <Button className={PRIMARY} onClick={() => send(false)} disabled={busy} data-testid="req-save">
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => send(false)}
                disabled={busy}
                data-testid="req-save-draft"
              >
                <Save size={14} /> Save as draft
              </Button>
              <Button className={PRIMARY} onClick={() => send(true)} disabled={busy} data-testid="req-submit">
                {busy ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Send for approval
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
