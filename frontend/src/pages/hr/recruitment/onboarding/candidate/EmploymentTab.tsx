import { useEffect, useMemo, useState } from "react";
import { BadgeCheck, Briefcase, CalendarCheck2, Loader2, Save, Wallet } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatWhen } from "@/components/hr-automation/shared";
import { useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import { departmentOptions, designationOptions, useOrgDepartments, useOrgDesignations } from "@/lib/departments";
import { SPLIT_FIELDS, defaultSplit } from "@/lib/salary-split";
import { cn } from "@/lib/utils";
import {
  getListBranchesQueryKey,
  onboardingErrorText,
  useConfirmOnboardingSalary,
  useListBranches,
  useOnboardingCodeCheck,
  useOnboardingDepartmentHeads,
  useSaveOnboardingEmployment,
  useShiftTemplates,
  type OnboardingCandidateDetail,
  type OnboardingEmploymentInput,
} from "@/lib/api-client/custom-hooks";
import { allowed, formatDate, isCode, rupees } from "../logic";
import { FormRow, NativeSelect, ServerProblem } from "../parts";

type Form = {
  employeeCode: string;
  branchId: string;
  departmentId: string;
  designationId: string;
  reportingManagerId: string;
  reportingManagerName: string;
  salaryAmount: string;
  shiftId: string;
  saturdayOff: boolean;
  actualJoiningDate: string;
  probationMonths: string;
  pfApplicable: boolean;
  esiApplicable: boolean;
  notes: string;
};

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

function formOf(detail: OnboardingCandidateDetail): Form {
  const e = detail.employment;
  const c = detail.candidate;
  return {
    employeeCode: e?.employeeCode || c.proposedEmployeeCode || "",
    branchId: str(e?.branch?.id ?? c.branch?.id),
    departmentId: str(e?.department?.id ?? c.department?.id),
    designationId: str(e?.designation?.id ?? c.designation?.id),
    // empty: the department's own Department Head
    reportingManagerId: e?.reportingManager && !e.reportingManagerIsDefault ? str(e.reportingManager.id) : "",
    reportingManagerName: e?.reportingManager && !e.reportingManagerIsDefault ? e.reportingManager.name : "",
    salaryAmount: str(e?.salaryAmount),
    shiftId: str(e?.shift?.id),
    saturdayOff: !!e?.saturdayOff,
    actualJoiningDate: e?.actualJoiningDate ?? "",
    probationMonths: str(e?.probationMonths),
    pfApplicable: !!e?.pfApplicable,
    esiApplicable: !!e?.esiApplicable,
    notes: e?.notes ?? "",
  };
}

function problemsOf(form: Form, codeTaken: string | null): Partial<Record<keyof Form, string>> {
  const out: Partial<Record<keyof Form, string>> = {};
  if (!isCode(form.employeeCode)) out.employeeCode = "2 to 20 letters, digits or dashes.";
  else if (codeTaken) out.employeeCode = codeTaken;
  if (form.salaryAmount.trim()) {
    const n = Number(form.salaryAmount);
    if (!Number.isFinite(n) || n <= 0) out.salaryAmount = "A monthly amount above 0.";
  }
  if (form.probationMonths.trim()) {
    const n = Number(form.probationMonths);
    if (!Number.isInteger(n) || n < 0 || n > 24) out.probationMonths = "0 to 24 months.";
  }
  return out;
}

/**
 * The reporting manager: the department's own Department Head (the default, empty value), or another active Department
 * Head (the server takes only those). The list is User Management's; a login that may not read it keeps the default.
 */
function ManagerPicker({
  value,
  name,
  departmentHead,
  onChange,
  disabled,
}: {
  value: string;
  name: string;
  departmentHead: { id: number; name: string; code?: string | null } | null | undefined;
  onChange: (id: string, name: string) => void;
  disabled?: boolean;
}) {
  const heads = useOnboardingDepartmentHeads();
  const options = (heads.data ?? []).filter((m) => m.employeeId !== departmentHead?.id);
  const known = !value || options.some((m) => String(m.employeeId) === value);
  return (
    <div className="space-y-1">
      <NativeSelect
        value={value}
        onChange={(v) => {
          const m = options.find((o) => String(o.employeeId) === v);
          onChange(v, m?.name ?? "");
        }}
        label="Reporting manager"
        className="w-full"
        disabled={disabled}
        testId="emp-manager"
      >
        <option value="">
          {departmentHead
            ? `${departmentHead.name}${departmentHead.code ? ` (${departmentHead.code})` : ""}: the department's Department Head`
            : "The department's Department Head (none yet)"}
        </option>
        {!known && <option value={value}>{name || `Employee ${value}`}</option>}
        {options.map((m) => (
          <option key={m.employeeId} value={String(m.employeeId)}>
            {m.name} ({m.employeeCode}){m.department ? ` · ${m.department}` : ""}
          </option>
        ))}
      </NativeSelect>
      {heads.isError && (
        <p className="text-[11px] text-slate-500">
          The other Department Heads could not be listed just now; the department&apos;s own is used.
        </p>
      )}
      {!departmentHead && !value && (
        <p className="text-[11px] font-medium text-amber-700">
          This department has no Department Head yet: choose one, or assign one in User Management.
        </p>
      )}
    </div>
  );
}

/**
 * HR's employment configuration (never the candidate's): the employee code, unit, department, designation and reporting
 * manager (the department's Department Head by default), the staff shift and Saturday off, the monthly salary with its
 * 50 / 50 split and Confirm salary (salary letters wait for it; a new salary clears it), the joining date, probation and PF /
 * ESI. Every list comes from the HRMS masters. Read-only once the candidate is inserted.
 */
export default function EmploymentTab({
  detail,
  canEdit,
  onConfirmJoining,
}: {
  detail: OnboardingCandidateDetail;
  canEdit: boolean;
  /** Left out for a role that may not confirm joining (the Final approval tab's right). */
  onConfirmJoining?: () => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const branchScoped = !!user?.branchId;
  const id = detail.candidate.id;
  const employment = detail.employment;
  const saved = useMemo(() => formOf(detail), [detail]);
  const [form, setForm] = useState<Form>(saved);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSaveOnboardingEmployment();
  const confirm = useConfirmOnboardingSalary();
  const editable = canEdit && allowed(detail, "editEmployment");

  // the saved values come back (another tab, a refresh): the form follows when nothing is being edited
  const savedKey = JSON.stringify(saved);
  useEffect(() => setForm(saved), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(form) !== savedKey;

  const branches = useListBranches({ enabled: !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments("staff");
  const designations = useOrgDesignations("staff");
  const shifts = useShiftTemplates();
  const deptOptions = useMemo(
    () =>
      departmentOptions(departments.all, { category: "staff", branchId: form.branchId ? Number(form.branchId) : null }),
    [departments.all, form.branchId],
  );
  const desigOptions = useMemo(
    () =>
      designationOptions(designations.all, {
        category: "staff",
        departmentId: form.departmentId ? Number(form.departmentId) : null,
      }),
    [designations.all, form.departmentId],
  );
  const unitId = form.branchId ? Number(form.branchId) : (user?.branchId ?? null);
  // an active staff shift of the candidate's unit, or of no unit (the server's rule)
  const staffShifts = (shifts.data ?? []).filter(
    (s) => s.shiftType === "staff" && s.isActive !== false && (s.branchId == null || s.branchId === unitId),
  );

  const codeChanged = form.employeeCode.trim() !== saved.employeeCode.trim();
  const debouncedCode = useDebounced(form.employeeCode.trim(), 400);
  const codeCheck = useOnboardingCodeCheck(debouncedCode, editable && codeChanged && isCode(debouncedCode), id);
  const codeTaken =
    codeChanged && codeCheck.data && !codeCheck.data.available
      ? codeCheck.data.reason || "This code is already in use."
      : null;
  const problems = problemsOf(form, codeTaken);
  const p = (k: keyof Form) => (show ? problems[k] : undefined);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => {
      const next = { ...f, [key]: value };
      if (key === "branchId") next.departmentId = "";
      if (key === "branchId" || key === "departmentId") next.designationId = "";
      return next;
    });

  const salaryHidden = !!employment?.salaryHidden;
  const salaryConfirmed = !!employment?.salaryConfirmed;
  const salaryChanged = form.salaryAmount.trim() !== saved.salaryAmount.trim();
  const breakup = useMemo(() => {
    if (!salaryChanged && employment?.salaryBreakup) return employment.salaryBreakup;
    return defaultSplit(form.salaryAmount) ?? null;
  }, [salaryChanged, employment?.salaryBreakup, form.salaryAmount]);

  const onSave = () => {
    setShow(true);
    setProblem(null);
    if (Object.keys(problems).length > 0) return;
    const body: Partial<OnboardingEmploymentInput> = {
      employeeCode: form.employeeCode.trim(),
      ...(branchScoped ? {} : { branchId: form.branchId ? Number(form.branchId) : null }),
      departmentId: form.departmentId ? Number(form.departmentId) : null,
      designationId: form.designationId ? Number(form.designationId) : null,
      reportingManagerId: form.reportingManagerId ? Number(form.reportingManagerId) : null,
      // only a changed salary is sent (a login without salary access may not send it at all)
      ...(!salaryHidden && salaryChanged
        ? { salaryAmount: form.salaryAmount.trim() ? Number(form.salaryAmount) : null }
        : {}),
      shiftId: form.shiftId ? Number(form.shiftId) : null,
      saturdayOff: form.saturdayOff,
      actualJoiningDate: form.actualJoiningDate || null,
      probationMonths: form.probationMonths.trim() ? Number(form.probationMonths) : null,
      pfApplicable: form.pfApplicable,
      esiApplicable: form.esiApplicable,
      notes: form.notes.trim(),
    };
    save.mutate(
      { id, data: body },
      {
        onSuccess: () => {
          setShow(false);
          toast({
            title: "Employment details saved",
            description: salaryChanged && salaryConfirmed ? "The salary changed: confirm it again." : undefined,
          });
        },
        onError: (err) => setProblem(onboardingErrorText(err, "The employment details could not be saved.")),
      },
    );
  };

  const INPUT = "h-9 rounded-xl";
  return (
    <div className="space-y-4" data-testid="employment-tab">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <SectionCard
          title="Position"
          description="From the HRMS masters: the same departments, designations, units and shifts as every employee."
          icon={Briefcase}
          testId="employment-position"
        >
          <div className="grid gap-3.5 sm:grid-cols-2">
            <FormRow label="Employee code" htmlFor="emp-code" required error={p("employeeCode")}>
              <Input
                id="emp-code"
                value={form.employeeCode}
                onChange={(e) => set("employeeCode", e.target.value.toUpperCase())}
                disabled={!editable}
                className={cn(INPUT, "font-mono")}
                data-testid="emp-code"
              />
              {codeChanged && codeCheck.data?.available && (
                <p className="text-xs font-medium text-emerald-700" data-testid="emp-code-free">
                  {form.employeeCode.trim()} is free.
                </p>
              )}
              {codeTaken && !show && (
                <p className="text-xs font-medium text-red-600" role="alert">
                  {codeTaken}
                </p>
              )}
            </FormRow>
            {!branchScoped && (
              <FormRow label="Working unit" htmlFor="emp-branch">
                <NativeSelect
                  id="emp-branch"
                  value={form.branchId}
                  onChange={(v) => set("branchId", v)}
                  label="Working unit"
                  className="w-full"
                  disabled={!editable}
                  testId="emp-branch"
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
            <FormRow label="Department" htmlFor="emp-department">
              <NativeSelect
                id="emp-department"
                value={form.departmentId}
                onChange={(v) => set("departmentId", v)}
                label="Department"
                className="w-full"
                disabled={!editable}
                testId="emp-department"
              >
                <option value="">Choose…</option>
                {deptOptions.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </NativeSelect>
            </FormRow>
            <FormRow label="Designation" htmlFor="emp-designation">
              <NativeSelect
                id="emp-designation"
                value={form.designationId}
                onChange={(v) => set("designationId", v)}
                label="Designation"
                className="w-full"
                disabled={!editable || !form.departmentId}
                testId="emp-designation"
              >
                <option value="">Choose…</option>
                {desigOptions.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </NativeSelect>
            </FormRow>
            <FormRow label="Reporting manager" className="sm:col-span-2">
              <ManagerPicker
                value={form.reportingManagerId}
                name={form.reportingManagerName}
                departmentHead={
                  String(employment?.department?.id ?? "") === form.departmentId
                    ? employment?.defaultReportingManager
                    : null
                }
                onChange={(mid, name) =>
                  setForm((f) => ({ ...f, reportingManagerId: mid, reportingManagerName: name }))
                }
                disabled={!editable}
              />
            </FormRow>
            <FormRow label="Shift" htmlFor="emp-shift">
              <NativeSelect
                id="emp-shift"
                value={form.shiftId}
                onChange={(v) => set("shiftId", v)}
                label="Shift"
                className="w-full"
                disabled={!editable}
                testId="emp-shift"
              >
                <option value="">Choose…</option>
                {staffShifts.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name}
                    {s.startTime && s.endTime
                      ? ` (${String(s.startTime).slice(0, 5)}–${String(s.endTime).slice(0, 5)})`
                      : ""}
                  </option>
                ))}
              </NativeSelect>
            </FormRow>
            <label className="flex items-center gap-2 self-end rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={form.saturdayOff}
                onChange={(e) => set("saturdayOff", e.target.checked)}
                disabled={!editable}
                className="h-4 w-4 accent-[#006496]"
                data-testid="emp-saturday-off"
              />
              Saturday off (weekly off with Sunday)
            </label>
            <FormRow
              label="Joining date"
              htmlFor="emp-joining"
              hint={`Expected: ${formatDate(detail.candidate.expectedJoiningDate)}`}
            >
              <Input
                id="emp-joining"
                type="date"
                value={form.actualJoiningDate}
                onChange={(e) => set("actualJoiningDate", e.target.value)}
                disabled={!editable}
                className={INPUT}
                data-testid="emp-joining"
              />
            </FormRow>
            <FormRow label="Probation" htmlFor="emp-probation" error={p("probationMonths")} hint="Months">
              <Input
                id="emp-probation"
                type="number"
                min={0}
                max={24}
                inputMode="numeric"
                value={form.probationMonths}
                onChange={(e) => set("probationMonths", e.target.value)}
                disabled={!editable}
                className={INPUT}
                data-testid="emp-probation"
              />
            </FormRow>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              {(
                [
                  ["pfApplicable", "PF applicable"],
                  ["esiApplicable", "ESI applicable"],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"
                >
                  <input
                    type="checkbox"
                    checked={form[key]}
                    onChange={(e) => set(key, e.target.checked)}
                    disabled={!editable}
                    className="h-4 w-4 accent-[#006496]"
                    data-testid={`emp-${key}`}
                  />
                  {label}
                </label>
              ))}
            </div>
            <FormRow label="Notes" htmlFor="emp-notes" className="sm:col-span-2">
              <Textarea
                id="emp-notes"
                rows={2}
                value={form.notes}
                onChange={(e) => set("notes", e.target.value)}
                disabled={!editable}
                className="rounded-xl text-sm"
                data-testid="emp-notes"
              />
            </FormRow>
          </div>
        </SectionCard>

        <SectionCard
          title="Salary"
          description="The approved monthly salary. Salary letters are issued only after it is confirmed."
          icon={Wallet}
          testId="employment-salary"
        >
          <div className="space-y-3">
            {salaryHidden ? (
              <p className="rounded-xl bg-slate-100 px-3 py-2.5 text-sm text-slate-700" data-testid="salary-hidden">
                Hidden: needs salary access. Someone with salary access enters and confirms the salary.
              </p>
            ) : (
              <FormRow label="Monthly salary (₹)" htmlFor="emp-salary" error={p("salaryAmount")}>
                <Input
                  id="emp-salary"
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  value={form.salaryAmount}
                  onChange={(e) => set("salaryAmount", e.target.value)}
                  disabled={!editable}
                  className={cn(INPUT, "tabular-nums")}
                  data-testid="emp-salary"
                />
              </FormRow>
            )}
            {breakup && !salaryHidden && (
              <dl
                className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl bg-slate-50 p-3 text-xs"
                data-testid="salary-breakup"
              >
                {SPLIT_FIELDS.map((f) => (
                  <div key={f.key} className="flex justify-between gap-2">
                    <dt className="text-slate-500">{f.label}</dt>
                    <dd className="tabular-nums text-slate-800">
                      {rupees((breakup as Record<string, string | number>)[f.key])}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
            {salaryConfirmed && !salaryChanged && !salaryHidden ? (
              <p
                className="flex items-start gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
                data-testid="salary-confirmed"
              >
                <BadgeCheck size={14} className="mt-0.5 shrink-0" aria-hidden />
                Confirmed {formatWhen(employment?.salaryConfirmedAt)}
                {employment?.salaryConfirmedBy ? ` by ${employment.salaryConfirmedBy}` : ""}.
              </p>
            ) : salaryChanged && salaryConfirmed ? (
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Saving a different salary clears its confirmation.
              </p>
            ) : null}
            {canEdit && (
              <Button
                variant="outline"
                size="sm"
                className="w-full gap-1.5 border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                disabled={
                  salaryHidden ||
                  !allowed(detail, "confirmSalary") ||
                  !employment?.salaryAmount ||
                  dirty ||
                  (salaryConfirmed && !salaryChanged) ||
                  confirm.isPending
                }
                onClick={() =>
                  confirm.mutate(
                    { id },
                    {
                      onSuccess: () =>
                        toast({ title: "Salary confirmed", description: rupees(employment?.salaryAmount) }),
                      onError: (err) =>
                        toast({
                          title: "Couldn't confirm the salary",
                          description: onboardingErrorText(err, "Please try again."),
                          variant: "destructive",
                        }),
                    },
                  )
                }
                data-testid="confirm-salary"
              >
                {confirm.isPending ? <Loader2 size={13} className="animate-spin" /> : <BadgeCheck size={13} />}
                Confirm salary
              </Button>
            )}
            {canEdit && dirty && employment?.salaryAmount && (
              <p className="text-[11px] text-slate-500">Save the changes before confirming the salary.</p>
            )}
            {onConfirmJoining && allowed(detail, "confirmJoining") && (
              <div className="border-t border-slate-100 pt-3">
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full gap-1.5"
                  onClick={onConfirmJoining}
                  data-testid="employment-confirm-joining"
                >
                  <CalendarCheck2 size={13} /> Confirm joining
                </Button>
              </div>
            )}
          </div>
        </SectionCard>
      </div>

      {canEdit && (
        <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-2.5">
          <p className="text-xs text-slate-500">
            {!editable
              ? "The employment details can no longer be changed."
              : employment?.updatedAt
                ? `Last saved ${formatWhen(employment.updatedAt)}${employment.updatedBy ? ` by ${employment.updatedBy}` : ""}`
                : "Not saved yet."}
          </p>
          <div className="flex items-center gap-2">
            {dirty && (
              <Button variant="ghost" size="sm" onClick={() => setForm(saved)} disabled={save.isPending}>
                Discard
              </Button>
            )}
            <Button
              size="sm"
              className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
              disabled={!editable || !dirty || save.isPending}
              onClick={onSave}
              data-testid="employment-save"
            >
              {save.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              Save employment details
            </Button>
          </div>
        </div>
      )}
      <ServerProblem text={problem} testId="employment-error" />
    </div>
  );
}
