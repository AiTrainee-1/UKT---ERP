import { useEffect, useMemo, useState } from "react";
import { Loader2, Pencil, Plus, Save, Trash2 } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import PhotoUpload from "@/components/PhotoUpload";
import SalarySplitFields from "@/components/SalarySplitFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { getListEmployeesQueryKey, useListEmployees } from "@/lib/api-client";
import { getListBranchesQueryKey, useListBranches } from "@/lib/api-client/custom-hooks";
import {
  categoryForEmploymentType,
  departmentOptions,
  designationOptions,
  useOrgDepartments,
  useOrgDesignations,
} from "@/lib/departments";
import { OrgNativeOptions } from "@/lib/org-select";
import {
  EMPTY_PRODUCTION_SPLIT,
  OTHERS_LABEL,
  OVERALL_LABEL,
  PRODUCTION_PAY_HINT,
  SHIFT_SALARY_LABEL,
  checkProductionSplit,
  productionSplitOrDefault,
  toProductionSplitBody,
  type ProductionSplitJson,
  type ProductionSplitValues,
} from "@/lib/production-split";
import {
  EMPTY_SPLIT,
  checkSplit,
  defaultSplit,
  splitFromBreakup,
  splitPayload,
  type SplitKey,
  type SplitValues,
} from "@/lib/salary-split";
import { cn } from "@/lib/utils";
import LockedSalary, { salaryIsSet } from "@/pages/hr/increment/LockedSalary";
import { FormRow, NativeSelect, ServerProblem } from "@/pages/hr/recruitment/onboarding/parts";
import { errorText, fieldErrorsOf, useSaveSection, type SaveResult } from "./api";
import {
  LIST_FIELDS,
  SALARY_TYPES,
  changedValues,
  formToRows,
  initialForm,
  isMasked,
  maskedIn,
  rawOf,
  rowsToForm,
  validateForm,
  validateRows,
  withOptions,
  writeKeyOf,
  type FieldDef,
  type FormValues,
  type ListRow,
  type ListSectionKey,
  type ServerOptions,
  type Values,
} from "./logic";

// The per-section Edit dialogs (owner 2026-12-01: "edit per section"): each saves only its own section through
// PATCH /api/employees/<id>/profile/<section>, sends only what changed, and shows the server's own refusal. The house form
// pieces (FormRow label over control, NativeSelect, ServerProblem) are the onboarding pages'.

const INPUT = "h-9 rounded-xl";
const CONTENT = "max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto";

const fieldId = (key: string) => `ep-${key}`;

/** The current value of a masked number, as the hint under its empty box ("Leave blank to keep XXXX1234"). */
const keepHint = (raw: unknown) => (isMasked(raw) ? `Leave blank to keep ${String(raw)}.` : undefined);

/** One field's control (text, date, choice, yes / no, department / designation / branch). */
function FieldControl({
  field,
  name,
  value,
  onChange,
  values,
  data,
  invalid,
}: {
  field: FieldDef;
  name: string;
  value: string;
  onChange: (value: string) => void;
  values: FormValues;
  data: Values | null;
  invalid: boolean;
}) {
  const common = { id: fieldId(name), "data-testid": `input-${name}`, "aria-invalid": invalid || undefined };
  const masked = isMasked(rawOf(field, data) ?? data?.[name]);
  switch (field.kind) {
    case "textarea":
      return (
        <Textarea
          {...common}
          rows={3}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="rounded-xl text-sm"
        />
      );
    case "select":
      return (
        <NativeSelect
          value={value}
          onChange={onChange}
          label={field.label}
          testId={`input-${name}`}
          id={fieldId(name)}
          className="w-full"
        >
          <option value="">Select…</option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          {value && !(field.options ?? []).some((o) => o.value === value) && <option value={value}>{value}</option>}
        </NativeSelect>
      );
    case "bool":
      return (
        <NativeSelect
          value={value}
          onChange={onChange}
          label={field.label}
          testId={`input-${name}`}
          id={fieldId(name)}
          className="w-full"
        >
          <option value="">Select…</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </NativeSelect>
      );
    case "department":
    case "designation":
    case "branch":
      return <OrgControl field={field} name={name} value={value} onChange={onChange} values={values} data={data} />;
    case "photo":
      return (
        <div data-testid={`input-${name}`}>
          <PhotoUpload value={value || null} onChange={(url) => onChange(url ?? "")} />
        </div>
      );
    case "employee":
      return <EmployeePicker name={name} value={value} onChange={onChange} current={rawOf(field, data)} />;
    default:
      return (
        <Input
          {...common}
          type={
            field.kind === "money" || field.kind === "number" ? "number" : field.kind === "text" ? "text" : field.kind
          }
          inputMode={field.kind === "money" ? "decimal" : undefined}
          step={field.kind === "money" ? "0.01" : undefined}
          value={value}
          placeholder={masked ? "Leave blank to keep the current number" : field.placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={cn(INPUT, field.mono && "font-mono")}
        />
      );
  }
}

/** The reporting manager: any employee, searched by code or name ("No reporting manager" clears it). */
function EmployeePicker({
  name,
  value,
  onChange,
  current,
}: {
  name: string;
  value: string;
  onChange: (value: string) => void;
  current: unknown;
}) {
  const params = { status: "active" };
  const list = useListEmployees(params, { query: { queryKey: getListEmployeesQueryKey(params) } });
  const employees = useMemo(() => {
    const rows = (list.data ?? []) as { id: number }[];
    // the one on record stays choosable while the list loads (or when they have left)
    const person =
      current && typeof current === "object"
        ? (current as { id?: unknown; name?: unknown; employeeCode?: unknown })
        : null;
    if (person && typeof person.id === "number" && !rows.some((r) => r.id === person.id))
      return [
        ...rows,
        {
          id: person.id,
          firstName: String(person.name ?? ""),
          lastName: "",
          employeeCode: String(person.employeeCode ?? ""),
        },
      ];
    return rows;
  }, [list.data, current]);
  return (
    <EmployeeSearchSelect
      employees={employees}
      value={value || "all"}
      onChange={(v) => onChange(v === "all" ? "" : v)}
      allowAll
      allPlaceholder="No reporting manager"
      dataTestId={`input-${name}`}
    />
  );
}

/** Department / designation / branch: the employee's own kind only (staff or production), as the Edit Employee page. */
function OrgControl({
  field,
  name,
  value,
  onChange,
  values,
  data,
}: {
  field: FieldDef;
  name: string;
  value: string;
  onChange: (value: string) => void;
  values: FormValues;
  data: Values | null;
}) {
  const { user } = useAuth();
  const type = values.employmentType || String(data?.employmentType ?? "staff");
  const category = categoryForEmploymentType(type) ?? "staff";
  const departments = useOrgDepartments(category, { enabled: field.kind === "department" });
  const designations = useOrgDesignations(category, { enabled: field.kind === "designation" });
  const branches = useListBranches({
    enabled: field.kind === "branch" && !user?.branchId,
    queryKey: getListBranchesQueryKey(),
  });
  const options = useMemo(() => {
    if (field.kind === "department") return departmentOptions(departments.all, { category });
    if (field.kind === "designation")
      return designationOptions(designations.all, {
        category,
        departmentId: values.departmentId ? Number(values.departmentId) : null,
      });
    return (branches.data ?? []).map((b) => ({
      value: String(b.id),
      label: `${b.name}${b.isHeadOffice ? " (Head Office)" : ""}`,
      category: "staff" as const,
    }));
  }, [field.kind, departments.all, designations.all, branches.data, category, values.departmentId]);
  // what the employee has now but the list does not offer: still shown, so the box never reads empty while it is set
  const current = value && !options.some((o) => o.value === value) ? (rawOf(field, data) as string | null) : null;
  return (
    <NativeSelect
      value={value}
      onChange={onChange}
      label={field.label}
      testId={`input-${name}`}
      id={fieldId(name)}
      className="w-full"
    >
      <option value="">Select…</option>
      {current !== null && value && (
        <option value={value}>{typeof current === "string" && current ? current : "Current"}</option>
      )}
      <OrgNativeOptions options={options} />
    </NativeSelect>
  );
}

/**
 * Edit one scalar section (Personal, Contact, Emergency, Employment, Bank, Government IDs, Statutory, the parents' names):
 * its editable fields in a two-column form, checked here first (required, email, mobile, IFSC, PAN, Aadhaar ...), then
 * by the server. A masked number starts empty and is kept when left blank.
 */
export function SectionEditDialog({
  employeeId,
  section,
  title,
  description,
  fields,
  data,
  onClose,
}: {
  employeeId: number;
  /** The PATCH path's section name. */
  section: string;
  title: string;
  description?: string;
  fields: FieldDef[];
  data: Values | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const { user } = useAuth();
  const save = useSaveSection(employeeId);
  // a branch-scoped login never moves an employee to another branch (as the Edit Employee page)
  const shown = fields.filter((f) => !f.readOnly && !(f.kind === "branch" && user?.branchId));
  const [initial] = useState(() => initialForm(shown, data));
  const [values, setValues] = useState<FormValues>(initial);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});

  const problems = validateForm(shown, values, data);
  const changes = changedValues(shown, initial, values, data);
  const changed = Object.keys(changes).length > 0;

  // a new employment type drops a department / designation of the other kind (the server refuses to keep one)
  const set = (key: string, value: string) =>
    setValues((v) => {
      const next = { ...v, [key]: value };
      if (key === "employmentType" && "departmentId" in next) {
        next.departmentId = "";
        if ("designationId" in next) next.designationId = "";
      }
      if (key === "departmentId" && "designationId" in next) next.designationId = "";
      return next;
    });

  useEffect(() => setServerFields({}), [values]);

  const submit = () => {
    setShow(true);
    setProblem(null);
    if (Object.keys(problems).length || !changed) return;
    save.mutate(
      { section, body: changes },
      {
        onSuccess: (r) => {
          toast(savedToast(title, r));
          onClose();
        },
        onError: (err) => {
          setServerFields(fieldErrorsOf(err));
          setProblem(errorText(err, "The changes could not be saved."));
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className={CONTENT} data-testid={`edit-dialog-${section}`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil size={16} className="text-indigo-600" aria-hidden /> Edit {title.toLowerCase()}
          </DialogTitle>
          <DialogDescription>
            {description ?? "Only this section is saved. Every change is recorded in the profile's History."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          {shown.map((f) => {
            const name = writeKeyOf(f, data);
            const error = (show ? problems[name] : null) ?? serverFields[name] ?? null;
            return (
              <FormRow
                key={name}
                label={f.label}
                htmlFor={fieldId(name)}
                required={f.required && !maskedIn(f, data)}
                error={error}
                hint={keepHint(data?.[name])}
                className={f.wide || f.kind === "textarea" || f.kind === "photo" ? "sm:col-span-2" : undefined}
              >
                <FieldControl
                  field={f}
                  name={name}
                  value={values[name] ?? ""}
                  onChange={(v) => set(name, v)}
                  values={values}
                  data={data}
                  invalid={!!error}
                />
              </FormRow>
            );
          })}
        </div>
        <ServerProblem text={problem} testId="edit-error" />
        <DialogActions
          onCancel={onClose}
          onSave={submit}
          busy={save.isPending}
          disabled={!changed}
          note={!changed ? "Nothing changed yet." : undefined}
        />
      </DialogContent>
    </Dialog>
  );
}

/** "Bank account saved" with the fields the server says changed ("IFSC, Bank"), or that nothing did. */
export function savedToast(title: string, r: SaveResult | undefined) {
  const labels = (r?.changes ?? []).map((c) => c.label).filter(Boolean);
  return labels.length
    ? { title: `${title} saved`, description: labels.join(", ") }
    : { title: `${title} saved`, description: "Nothing changed." };
}

/** The server's list refusals ("items.2.course": "...") by row, then by field. */
export function rowErrorsOf(errors: Record<string, string>): Record<number, Record<string, string>> {
  const out: Record<number, Record<string, string>> = {};
  for (const [k, msg] of Object.entries(errors)) {
    const m = /^items\.(\d+)\.(\w+)$/.exec(k);
    if (!m) continue;
    const row = Number(m[1]);
    out[row] = { ...(out[row] ?? {}), [m[2]]: msg };
  }
  return out;
}

function DialogActions({
  onCancel,
  onSave,
  busy,
  disabled,
  note,
}: {
  onCancel: () => void;
  onSave: () => void;
  busy: boolean;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {note && <p className="mr-auto text-xs text-muted-foreground">{note}</p>}
      <Button variant="outline" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button className="gap-1.5" onClick={onSave} disabled={busy || disabled} data-testid="edit-save">
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save changes
      </Button>
    </div>
  );
}

const LIST_NOUN: Record<ListSectionKey, string> = {
  education: "qualification",
  experience: "previous job",
  family: "family member",
};

/** Edit a list section (education, experience, family): add, change or remove rows; Save sends {items: [...]}. */
export function ListEditDialog({
  employeeId,
  section,
  title,
  rows,
  options,
  onClose,
}: {
  employeeId: number;
  section: ListSectionKey;
  title: string;
  rows: ListRow[];
  /** The server's choices (relations, education levels). */
  options?: ServerOptions | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const save = useSaveSection(employeeId);
  const fields = withOptions(LIST_FIELDS[section], options);
  const [serverRows, setServerRows] = useState<Record<number, Record<string, string>>>({});
  const [initial] = useState(() => JSON.stringify(formToRows(section, rowsToForm(section, rows))));
  const [form, setForm] = useState<FormValues[]>(() => {
    const start = rowsToForm(section, rows);
    return start.length ? start : [initialForm(fields, null)];
  });
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const problems = validateRows(section, form);
  const items = formToRows(section, form);
  const changed = JSON.stringify(items) !== initial;

  const setCell = (i: number, key: string, value: string) => {
    setServerRows({});
    setForm((all) => all.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  };

  const submit = () => {
    setShow(true);
    setProblem(null);
    if (Object.keys(problems).length || !changed) return;
    save.mutate(
      { section, body: { items } },
      {
        onSuccess: (r) => {
          toast(savedToast(title, r));
          onClose();
        },
        onError: (err) => {
          setServerRows(rowErrorsOf(fieldErrorsOf(err)));
          setProblem(errorText(err, "The changes could not be saved."));
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className={CONTENT} data-testid={`edit-dialog-${section}`}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil size={16} className="text-indigo-600" aria-hidden /> Edit {title.toLowerCase()}
          </DialogTitle>
          <DialogDescription>Add, change or remove rows. Only this section is saved.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {form.map((row, i) => (
            <fieldset
              key={i}
              className="rounded-2xl border border-slate-200 bg-slate-50/40 p-3.5"
              data-testid={`list-row-${i}`}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <legend className="text-xs font-semibold text-slate-600">
                  {LIST_NOUN[section][0].toUpperCase() + LIST_NOUN[section].slice(1)} {i + 1}
                </legend>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 rounded-lg px-2 text-red-600 hover:bg-red-50 hover:text-red-700"
                  onClick={() => setForm((all) => all.filter((_, j) => j !== i))}
                  aria-label={`Remove ${LIST_NOUN[section]} ${i + 1}`}
                  data-testid={`list-remove-${i}`}
                >
                  <Trash2 size={13} aria-hidden /> Remove
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {fields.map((f) => {
                  const error = (show ? problems[i]?.[f.key] : null) ?? serverRows[i]?.[f.key] ?? null;
                  return (
                    <FormRow
                      key={f.key}
                      label={f.label}
                      htmlFor={fieldId(`${f.key}-${i}`)}
                      required={f.required}
                      error={error}
                      className={f.wide ? "sm:col-span-2" : undefined}
                    >
                      <FieldControl
                        field={f}
                        name={`${f.key}-${i}`}
                        value={row[f.key] ?? ""}
                        onChange={(v) => setCell(i, f.key, v)}
                        values={row}
                        data={null}
                        invalid={!!error}
                      />
                    </FormRow>
                  );
                })}
              </div>
            </fieldset>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 rounded-lg"
            onClick={() => setForm((all) => [...all, initialForm(fields, null)])}
            data-testid="list-add"
          >
            <Plus size={13} aria-hidden /> Add {LIST_NOUN[section]}
          </Button>
        </div>
        <ServerProblem text={problem} testId="edit-error" />
        <DialogActions
          onCancel={onClose}
          onSave={submit}
          busy={save.isPending}
          disabled={!changed}
          note={!changed ? "Nothing changed yet." : undefined}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * Edit the salary: a staff salary with its mandatory 50% + 50% split (the Edit Employee page's own SalarySplitFields and
 * rules), or a production employee's shift salary in two parts, Per-Day Shift Salary + Others = the Overall Shift Salary
 * (owner 2026-12-05). Saves the Salary section only.
 *
 * A salary already on record is fixed (owner 2026-12-04): it is shown read-only with the way to Promotion & Increment,
 * where a change is raised and approved; only the salary type stays editable here. A salary still empty can be entered.
 */
export function SalaryEditDialog({
  employeeId,
  data,
  employmentType,
  onClose,
}: {
  employeeId: number;
  data: Values | null;
  employmentType: string | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const save = useSaveSection(employeeId);
  const production = (employmentType ?? String(data?.employmentType ?? "staff")) === "production";
  const startAmount = data?.salaryAmount != null && !isMasked(data.salaryAmount) ? String(data.salaryAmount) : "";
  const stored = splitFromBreakup((data?.salaryBreakup ?? null) as never);
  // the salary type is fixed when the employee is created (owner 2026-12-04): it is sent back as stored, never changed
  const salaryType = String(data?.salaryType ?? "monthly");
  const [amount, setAmount] = useState(startAmount);
  const storedProduction = (data?.productionSplit ?? null) as ProductionSplitJson | null;
  const [shiftParts, setShiftParts] = useState<ProductionSplitValues>(
    () =>
      productionSplitOrDefault(
        storedProduction,
        data?.salaryPerShift != null && !isMasked(data.salaryPerShift) ? (data.salaryPerShift as number) : null,
      ) ?? EMPTY_PRODUCTION_SPLIT,
  );
  const shiftCheck = checkProductionSplit(shiftParts);
  const setShiftPart = (key: keyof ProductionSplitValues, value: string) =>
    setShiftParts((v) => ({ ...v, [key]: value }));
  const [split, setSplit] = useState<SplitValues>(() => stored ?? defaultSplit(startAmount) ?? EMPTY_SPLIT);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const masked = production ? isMasked(data?.salaryPerShift) : isMasked(data?.salaryAmount);
  const locked = !masked && (production ? salaryIsSet(data?.salaryPerShift as never) : salaryIsSet(startAmount));

  const check = checkSplit(amount, split);
  const body: Record<string, unknown> = production
    ? locked
      ? {}
      : {
          salaryPerShift: shiftCheck.overallPaise !== null ? shiftCheck.overallPaise / 100 : null,
          productionSplit: toProductionSplitBody(shiftParts),
        }
    : locked
      ? { salaryType }
      : {
          salaryType,
          salaryAmount: amount ? Number(amount) : null,
          salaryBreakup: amount ? splitPayload(split) : null,
        };
  const errors: Record<string, string> = {};
  if (production) {
    if (!locked) {
      if (shiftCheck.fieldErrors.shiftSalary) errors.shiftSalary = shiftCheck.fieldErrors.shiftSalary;
      if (shiftCheck.fieldErrors.others) errors.others = shiftCheck.fieldErrors.others;
    }
  } else if (!locked) {
    if (!amount || !(Number(amount) > 0)) errors.salaryAmount = "Enter the salary.";
    else if (!check.ok) errors.split = check.message ?? "The salary split is not valid.";
  }
  // nothing to save: the salary (and its type) is fixed once set
  const nothing = locked;

  const submit = () => {
    setShow(true);
    setProblem(null);
    if (Object.keys(errors).length) return;
    save.mutate(
      { section: "salary", body },
      {
        onSuccess: (r) => {
          toast(savedToast("Salary", r));
          onClose();
        },
        onError: (err) => setProblem(errorText(err, "The salary could not be saved.")),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className={CONTENT} data-testid="edit-dialog-salary">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pencil size={16} className="text-indigo-600" aria-hidden /> Edit salary
          </DialogTitle>
          <DialogDescription>
            {production
              ? `${PRODUCTION_PAY_HINT}.`
              : "A salary is always split 50% + 50% (Basic, DA, Retaining | Other, Petrol, HRA, Special, CA)."}
          </DialogDescription>
        </DialogHeader>
        {production && locked ? (
          <LockedSalary
            kind="production"
            employeeId={employeeId}
            amount={data?.salaryPerShift as never}
            productionSplit={storedProduction}
          />
        ) : production ? (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3" data-testid="ep-production-split">
            <FormRow
              label={`${SHIFT_SALARY_LABEL} (₹)`}
              htmlFor="ep-shiftSalary"
              required
              error={show ? (errors.shiftSalary ?? null) : null}
            >
              <Input
                id="ep-shiftSalary"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="e.g. 350"
                value={shiftParts.shiftSalary}
                onChange={(e) => setShiftPart("shiftSalary", e.target.value)}
                className={INPUT}
                data-testid="input-shiftSalary"
              />
            </FormRow>
            <FormRow
              label={`${OTHERS_LABEL} (₹)`}
              htmlFor="ep-others"
              hint="0 if none"
              error={show ? (errors.others ?? null) : null}
            >
              <Input
                id="ep-others"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={shiftParts.others}
                onChange={(e) => setShiftPart("others", e.target.value)}
                className={INPUT}
                data-testid="input-others"
              />
            </FormRow>
            <FormRow label={`${OVERALL_LABEL} (₹)`} hint="What one shift pays">
              <p
                className="flex h-9 items-center rounded-xl border border-dashed bg-slate-50 px-3 text-sm font-semibold tabular-nums text-slate-900"
                aria-live="polite"
                data-testid="ep-overall"
              >
                {shiftCheck.overallPaise !== null
                  ? `₹${(shiftCheck.overallPaise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`
                  : "—"}
              </p>
            </FormRow>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {/* fixed when the employee is created (owner 2026-12-04): shown, never edited */}
            <div className="space-y-1" data-testid="salary-type-fixed">
              <p className="text-sm font-medium text-slate-700">Salary type</p>
              <p className="flex h-9 items-center rounded-md border bg-slate-50 px-3 text-sm font-medium text-slate-700">
                {SALARY_TYPES.find((o) => o.value === salaryType)?.label ?? salaryType}
              </p>
              <p className="text-xs text-muted-foreground">Fixed when the employee is created.</p>
            </div>
            {locked ? (
              <LockedSalary
                kind="staff"
                employeeId={employeeId}
                amount={startAmount}
                split={(data?.salaryBreakup ?? null) as never}
                className="sm:col-span-2"
              />
            ) : (
              <>
                <FormRow
                  label="Amount (₹)"
                  htmlFor="ep-salaryAmount"
                  required
                  error={show ? (errors.salaryAmount ?? null) : null}
                >
                  <Input
                    id="ep-salaryAmount"
                    type="number"
                    step="0.01"
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setSplit(defaultSplit(e.target.value) ?? EMPTY_SPLIT);
                    }}
                    className={INPUT}
                    data-testid="input-salaryAmount"
                  />
                </FormRow>
                <SalarySplitFields
                  total={amount}
                  values={split}
                  onChange={(key: SplitKey, value: string) => setSplit((s) => ({ ...s, [key]: value }))}
                  onReset={() => setSplit(defaultSplit(amount) ?? EMPTY_SPLIT)}
                  notRecorded={!stored && !!startAmount}
                />
                {show && errors.split && (
                  <p role="alert" className="text-xs font-medium text-red-600 sm:col-span-2" data-testid="split-error">
                    {errors.split}
                  </p>
                )}
              </>
            )}
          </div>
        )}
        <ServerProblem text={problem} testId="edit-error" />
        <DialogActions
          onCancel={onClose}
          onSave={submit}
          busy={save.isPending}
          disabled={nothing}
          note={nothing ? "The salary is changed through Promotion & Increment." : undefined}
        />
      </DialogContent>
    </Dialog>
  );
}
