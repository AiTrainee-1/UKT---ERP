import { useMemo, useState } from "react";
import { BellRing, Building2, CalendarClock, FileSignature, Plus, ShieldCheck, Trash2, Wallet } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { formatWhen } from "@/components/hr-automation/shared";
import { designationOptions, useOrgDesignations } from "@/lib/departments";
import {
  offboardingErrorText,
  useOffboardingSettings,
  useUpdateOffboardingSettings,
  type ClearanceDepartment,
  type NoticeBasis,
  type OffboardingReminderOffsets,
  type OffboardingSettings,
  type OffboardingSettingsInput,
  type SettlementChainStep,
} from "@/lib/api-client/custom-hooks";
import { Field, ToggleField } from "@/pages/hr/settings/kit/Field";
import { SaveBar } from "@/pages/hr/settings/kit/SaveBar";
import { SettingBlock } from "@/pages/hr/settings/kit/SettingBlock";
import { useDraft } from "@/pages/hr/settings/identity/useDraft";
import {
  OFFBOARDING_DEFAULTS,
  OFFBOARDING_NUMBERS,
  REMINDER_FIELDS,
  offboardingSettingsProblems,
  slugKey,
  type OffboardingNumberKey,
} from "./logic";

const SELECT =
  "h-9 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 outline-none focus:border-[#006496] disabled:opacity-60";

const inputOf = (s: OffboardingSettings | undefined): OffboardingSettingsInput => {
  if (!s) return OFFBOARDING_DEFAULTS;
  const out = { ...OFFBOARDING_DEFAULTS };
  for (const key of Object.keys(OFFBOARDING_DEFAULTS) as (keyof OffboardingSettingsInput)[]) {
    if (s[key] !== undefined && s[key] !== null) (out as Record<string, unknown>)[key] = s[key];
  }
  // the server sends each designation row with its title, only the id and days are kept in the form
  out.noticeByDesignation = (s.noticeByDesignation ?? []).map((r) => ({
    designationId: r.designationId,
    days: r.days,
  }));
  return out;
};

type TemplateChoice = NonNullable<OffboardingSettings["letterTemplates"]>[number];

/** Letter templates to pick (a checkbox per offboarding template the settings offer). */
function LetterPicker({
  templates: rows,
  value,
  onChange,
  disabled,
  testId,
}: {
  templates: TemplateChoice[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled: boolean;
  testId: string;
}) {
  const known = new Set(rows.map((r) => r.key));
  const unknown = value.filter((k) => !known.has(k));
  if (rows.length === 0)
    return (
      <p className="text-xs text-slate-500">There are no offboarding letter templates yet (Letter templates tab).</p>
    );
  return (
    <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3" data-testid={testId}>
      {rows.map((t) => (
        <label
          key={t.key}
          className="flex items-start gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
        >
          <input
            type="checkbox"
            checked={value.includes(t.key)}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? [...value, t.key] : value.filter((k) => k !== t.key))}
            className="mt-0.5 h-4 w-4 accent-[#006496]"
            data-testid={`${testId}-${t.key}`}
          />
          <span className="min-w-0">
            <span className="block font-medium text-slate-900">{t.name}</span>
            <span className="block text-[11px] text-slate-500">
              {[!t.isActive ? "Switched off" : null, t.salaryRelated ? "Has salary figures" : null]
                .filter(Boolean)
                .join(" · ") || "Ready to issue"}
            </span>
          </span>
        </label>
      ))}
      {unknown.length > 0 && (
        <p className="text-[11px] text-amber-700 sm:col-span-2">
          Not found among the templates: {unknown.join(", ")} (left out when documents are issued).
        </p>
      )}
    </div>
  );
}

/**
 * Recruitment settings -> Offboarding (Phase 3, 2026-11-28; the owner's "Resignation settings"): everything Staff
 * Offboarding does on its own is set here, one Save for the whole form (company-wide): the module switch, the notice
 * period (the default, per designation, calendar or working days), management's approval, who may approve an early
 * release or a waiver, the departments of the exit clearance with their emails, the reminders before the last working
 * day and the exit interview, the settlement's approval chain, encashment and gratuity, the statutory deadlines, how
 * long the exit portal works, and the letters issued at each step. The wording of each email is in Email templates.
 */
export default function OffboardingSettingsTab({ canEdit: pageMayEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useOffboardingSettings();
  const save = useUpdateOffboardingSettings();
  const designations = useOrgDesignations("staff");
  const designationChoices = useMemo(
    () => designationOptions(designations.all, { category: "staff" }),
    [designations.all],
  );
  const saved = useMemo(() => inputOf(data), [data]);
  const { form, set, discard, dirty } = useDraft<OffboardingSettingsInput>(saved);
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [newDept, setNewDept] = useState("");
  const canEdit = pageMayEdit && data?.canChange !== false;
  const problems = offboardingSettingsProblems(form, data?.limits);
  const problem = (key: string) => (showProblems ? problems[key] : undefined);

  if (isLoading) return <Skeleton className="h-96 w-full rounded-2xl" />;
  if (isError)
    return (
      <p
        role="alert"
        className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
        data-testid="offboarding-settings-error"
      >
        {offboardingErrorText(error, "The offboarding settings could not be loaded.")}
      </p>
    );

  const number = (key: OffboardingNumberKey, label: string, unit: string, className = "max-w-[13rem]") => {
    const rule = OFFBOARDING_NUMBERS.find((r) => r[0] === key)!;
    const limits = data?.limits?.[key] ?? { min: rule[1], max: rule[2] };
    return (
      <Field label={label} htmlFor={`off-${key}`} unit={unit} error={problem(key)} className={className}>
        <Input
          id={`off-${key}`}
          type="number"
          inputMode="numeric"
          min={limits.min}
          max={limits.max}
          value={Number.isFinite(form[key]) ? String(form[key]) : ""}
          onChange={(e) => set(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
          disabled={!canEdit}
          className="h-9 rounded-xl"
          data-testid={`off-${key}`}
        />
      </Field>
    );
  };

  const kinds = data?.approvalKinds ?? [];
  const rightSelect = (key: "earlyReleaseRight" | "waiverRight", label: string) => (
    <Field label={label} htmlFor={`off-${key}`} className="max-w-[20rem]">
      <select
        id={`off-${key}`}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
        disabled={!canEdit}
        className={SELECT}
        data-testid={`off-${key}`}
      >
        <option value="">The resignation approval right</option>
        {kinds.map((k) => (
          <option key={k.key} value={k.key}>
            {k.label}
          </option>
        ))}
        {form[key] && !kinds.some((k) => k.key === form[key]) && <option value={form[key]}>{form[key]}</option>}
      </select>
    </Field>
  );

  // ── notice by designation ──
  const byDesignation = form.noticeByDesignation;
  const titleOf = (id: number) =>
    designationChoices.find((d) => d.id === id)?.label ??
    data?.noticeByDesignation?.find((r) => r.designationId === id)?.designationTitle ??
    `Designation ${id}`;
  const freeDesignations = designationChoices.filter((d) => !byDesignation.some((r) => r.designationId === d.id));

  // ── clearance departments ──
  const depts = form.clearanceDepartments;
  const setDept = (i: number, patch: Partial<ClearanceDepartment>) =>
    set(
      "clearanceDepartments",
      depts.map((d, j) => (j === i ? { ...d, ...patch } : d)),
    );
  const addDept = () => {
    const label = newDept.trim();
    if (!label) return;
    let key = `custom_${slugKey(label) || "department"}`.slice(0, 40);
    let n = 2;
    while (depts.some((d) => d.key === key)) key = `custom_${slugKey(label)}_${n++}`.slice(0, 40);
    set("clearanceDepartments", [
      ...depts,
      { key, label, email: "", auto: false, required: true, instructions: "", contactName: "" },
    ]);
    setNewDept("");
  };

  // ── the settlement chain ──
  const chain = form.settlementChain;
  const setStep = (i: number, patch: Partial<SettlementChainStep>) =>
    set(
      "settlementChain",
      chain.map((s, j) => (j === i ? { ...s, ...patch } : s)),
    );

  const setOffset = (key: keyof OffboardingReminderOffsets, value: number) =>
    set("reminderOffsets", { ...form.reminderOffsets, [key]: value });

  const onSave = () => {
    setShowProblems(true);
    setServerError(null);
    if (Object.keys(problems).length > 0) return;
    save.mutate(
      {
        ...form,
        clearanceDepartments: depts.map((d) => ({
          ...d,
          label: d.label.trim(),
          email: d.email.trim(),
          instructions: (d.instructions ?? "").trim(),
          contactName: (d.contactName ?? "").trim(),
        })),
        settlementChain: chain.map((s) => ({ ...s, label: s.label.trim(), email: s.email.trim() })),
      },
      {
        onSuccess: () => {
          discard();
          setShowProblems(false);
          toast({ title: "Offboarding settings saved" });
        },
        onError: (err: unknown) => setServerError(offboardingErrorText(err, "The settings could not be saved.")),
      },
    );
  };

  return (
    <div className="space-y-4" data-testid="offboarding-settings">
      <SectionCard
        title="Resignations and the notice period"
        description="Staff employees only. The employee stays active through the notice period, until HR confirms the separation."
        icon={CalendarClock}
      >
        <SettingBlock
          id="off-enabled"
          title="Automatic offboarding"
          purpose="Off: nothing is planned on its own (no acknowledgement, reminder or department request is scheduled); HR can still act by hand. Resignations keep their records."
          defaultText="On"
        >
          <ToggleField
            id="off-enabled-switch"
            checked={form.enabled}
            onChange={(on) => set("enabled", on)}
            onLabel="Offboarding emails and tasks are planned automatically"
            offLabel="Nothing is planned automatically"
            disabled={!canEdit}
          />
        </SettingBlock>
        <SettingBlock
          id="off-notice"
          title="Notice period"
          purpose="The notice a staff employee serves, counted in calendar days or in working days (Sundays and holidays skipped). The last working date is the resignation date plus the notice."
          defaultText="30 calendar days"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {number("defaultNoticeDays", "Notice period", "days")}
            <Field label="Counted in" htmlFor="off-noticeBasis" className="max-w-[13rem]">
              <select
                id="off-noticeBasis"
                value={form.noticeBasis}
                onChange={(e) => set("noticeBasis", e.target.value as NoticeBasis)}
                disabled={!canEdit}
                className={SELECT}
                data-testid="off-noticeBasis"
              >
                <option value="calendar">Calendar days</option>
                <option value="working">Working days</option>
              </select>
            </Field>
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-notice-designation"
          title="Notice by designation"
          purpose="A designation with a notice period of its own (the employment terms); every other designation uses the notice above."
          defaultText="None"
        >
          <div className="space-y-2" data-testid="off-notice-designations">
            {byDesignation.length === 0 && (
              <p className="text-xs text-slate-500">Every designation uses the notice above.</p>
            )}
            {byDesignation.map((row, i) => (
              <div
                key={row.designationId}
                className="flex flex-wrap items-center gap-2"
                data-testid={`off-nd-${row.designationId}`}
              >
                <span className="min-w-[12rem] flex-1 text-sm font-medium text-slate-800">
                  {titleOf(row.designationId)}
                </span>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={180}
                  value={Number.isFinite(row.days) ? String(row.days) : ""}
                  onChange={(e) =>
                    set(
                      "noticeByDesignation",
                      byDesignation.map((r, j) =>
                        j === i ? { ...r, days: e.target.value === "" ? Number.NaN : Number(e.target.value) } : r,
                      ),
                    )
                  }
                  disabled={!canEdit}
                  aria-label={`${titleOf(row.designationId)}: notice days`}
                  className="h-9 w-24 rounded-xl"
                  data-testid={`off-nd-days-${row.designationId}`}
                />
                <span className="text-xs text-slate-500">days</span>
                {canEdit && (
                  <button
                    type="button"
                    className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"
                    onClick={() =>
                      set(
                        "noticeByDesignation",
                        byDesignation.filter((_, j) => j !== i),
                      )
                    }
                    aria-label={`Remove ${titleOf(row.designationId)}`}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
            {problem("noticeByDesignation") && (
              <p className="text-xs font-medium text-red-600">{problem("noticeByDesignation")}</p>
            )}
            {canEdit && freeDesignations.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const id = Number(e.target.value);
                  if (id)
                    set("noticeByDesignation", [...byDesignation, { designationId: id, days: form.defaultNoticeDays }]);
                }}
                className={`${SELECT} max-w-[20rem]`}
                aria-label="Add a designation"
                data-testid="off-nd-add"
              >
                <option value="">Add a designation…</option>
                {freeDesignations.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-approval"
          title="Approval"
          purpose="After the Department Head and HR (User Management, Approval Workflow Control), management decides too when this is on. A reminder goes to whoever has to decide when a decision waits."
          defaultText="No management step, reminder after 24 hours"
        >
          <ToggleField
            id="off-requireMdApproval"
            checked={form.requireMdApproval}
            onChange={(on) => set("requireMdApproval", on)}
            onLabel="Management approves every resignation after HR"
            offLabel="HR's approval accepts the resignation"
            disabled={!canEdit}
          />
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {number("approvalReminderHours", "Reminder after", "hours")}
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-rights"
          title="Early release and notice waiver"
          purpose="The approval right an HR account needs to approve a shorter notice or waive it (Account Management, the role's Approvals)."
          defaultText="The resignation approval right"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {rightSelect("earlyReleaseRight", "Early release needs")}
            {rightSelect("waiverRight", "Notice waiver needs")}
          </div>
        </SettingBlock>
      </SectionCard>

      <SectionCard
        title="Department clearance"
        description="The departments asked for no-dues and asset clearance when a resignation is accepted. Each gets its own secure link by email (several addresses with commas); without an email HR records the answer."
        icon={ShieldCheck}
        testId="off-departments"
      >
        <div className="overflow-hidden rounded-xl border border-slate-100">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-3">Department</TableHead>
                <TableHead>Email</TableHead>
                <TableHead className="hidden lg:table-cell">What they check</TableHead>
                <TableHead className="w-24">Required</TableHead>
                <TableHead className="w-12 pr-3 text-right">
                  <span className="sr-only">Remove</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {depts.map((d, i) => (
                <TableRow key={d.key} data-testid={`off-dept-${d.key}`}>
                  <TableCell className="max-w-[14rem] pl-3">
                    <Input
                      value={d.label}
                      onChange={(e) => setDept(i, { label: e.target.value })}
                      disabled={!canEdit}
                      aria-label="Department name"
                      className="h-8 rounded-lg text-sm"
                      data-testid={`off-dept-label-${d.key}`}
                    />
                    {problem(`dept.${d.key}`) && (
                      <p className="mt-0.5 text-[11px] font-medium text-red-600">{problem(`dept.${d.key}`)}</p>
                    )}
                  </TableCell>
                  <TableCell className="max-w-[16rem]">
                    {d.auto ? (
                      <span className="text-xs text-slate-500">
                        The employee&apos;s own Department Head (User Management)
                      </span>
                    ) : (
                      <>
                        <Input
                          value={d.email}
                          onChange={(e) => setDept(i, { email: e.target.value })}
                          disabled={!canEdit}
                          placeholder="it@company.com"
                          aria-label={`${d.label}: email`}
                          className="h-8 rounded-lg text-sm"
                          data-testid={`off-dept-email-${d.key}`}
                        />
                        {problem(`deptEmail.${d.key}`) && (
                          <p className="mt-0.5 text-[11px] font-medium text-red-600">{problem(`deptEmail.${d.key}`)}</p>
                        )}
                      </>
                    )}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    <Input
                      value={d.instructions ?? ""}
                      onChange={(e) => setDept(i, { instructions: e.target.value })}
                      disabled={!canEdit}
                      aria-label={`${d.label}: what they check`}
                      className="h-8 rounded-lg text-xs"
                    />
                  </TableCell>
                  <TableCell>
                    <input
                      type="checkbox"
                      checked={d.required}
                      onChange={(e) => setDept(i, { required: e.target.checked })}
                      disabled={!canEdit}
                      className="h-4 w-4 accent-[#006496]"
                      aria-label={`${d.label}: required`}
                      data-testid={`off-dept-required-${d.key}`}
                    />
                  </TableCell>
                  <TableCell className="pr-3 text-right">
                    {canEdit && !d.auto && (
                      <button
                        type="button"
                        className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"
                        onClick={() =>
                          set(
                            "clearanceDepartments",
                            depts.filter((_, j) => j !== i),
                          )
                        }
                        aria-label={`Remove ${d.label}`}
                        data-testid={`off-dept-remove-${d.key}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {problem("clearanceDepartments") && (
          <p className="mt-2 text-xs font-medium text-red-600">{problem("clearanceDepartments")}</p>
        )}
        {canEdit && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Input
              value={newDept}
              onChange={(e) => setNewDept(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addDept();
                }
              }}
              placeholder="Another department, e.g. Canteen"
              aria-label="New department name"
              className="h-9 min-w-0 flex-1 basis-56 rounded-xl"
              data-testid="off-dept-new"
            />
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={addDept}
              disabled={!newDept.trim()}
              data-testid="off-dept-add"
            >
              <Plus size={13} /> Add department
            </Button>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Reminders and the exit interview"
        description="Days before the last working day. A short notice skips the reminders already past; a new last working date plans them again."
        icon={BellRing}
      >
        <SettingBlock
          id="off-reminders"
          title="Reminders before the last working day"
          purpose="The handover reminder (employee and Department Head), the departments' clearance request, the exit interview link, the pending clearance reminder and the final day reminder."
          defaultText="15, 7, 5, 3 and 1 days before"
        >
          <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-5" data-testid="off-reminder-offsets">
            {REMINDER_FIELDS.map(([key, label]) => (
              <Field
                key={key}
                label={label}
                htmlFor={`off-rem-${key}`}
                unit="days before"
                error={problem(`reminder.${key}`)}
              >
                <Input
                  id={`off-rem-${key}`}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={90}
                  value={Number.isFinite(form.reminderOffsets[key]) ? String(form.reminderOffsets[key]) : ""}
                  onChange={(e) => setOffset(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
                  disabled={!canEdit}
                  className="h-9 rounded-xl"
                  data-testid={`off-rem-${key}`}
                />
              </Field>
            ))}
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-interview"
          title="Exit interview"
          purpose="The confidential feedback form goes to the employee with the exit portal. It is never a condition for salary or documents."
          defaultText="On"
        >
          <ToggleField
            id="off-exitInterviewEnabled"
            checked={form.exitInterviewEnabled}
            onChange={(on) => set("exitInterviewEnabled", on)}
            onLabel="The exit interview is sent"
            offLabel="No exit interview"
            disabled={!canEdit}
          />
        </SettingBlock>
        <SettingBlock
          id="off-separation-reminder"
          title="Separation reminder"
          purpose="On the last working day HR is reminded to confirm the employee separation (the employee stays active until then)."
          defaultText="On"
        >
          <ToggleField
            id="off-separationReminder"
            checked={form.separationReminder}
            onChange={(on) => set("separationReminder", on)}
            onLabel="HR is reminded on the last working day"
            offLabel="No reminder"
            disabled={!canEdit}
          />
        </SettingBlock>
      </SectionCard>

      <SectionCard
        title="Full & final settlement"
        description="Prepared by HR from the existing payroll, leave, compensation and Loan & Advance records, then approved along this chain and paid."
        icon={Wallet}
      >
        <SettingBlock
          id="off-chain"
          title="Approval chain"
          purpose="After HR submits it: each step that is on approves in order. With an email the step is an outside reviewer reached by a secure link; without one, an HR account with the approval right 'Approve settlements'."
          defaultText="Accounts verifies, Management approves (Auditor off)"
        >
          <div className="space-y-2" data-testid="off-chain">
            {chain.map((step, i) => (
              <div
                key={step.key}
                className="grid items-center gap-2 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)]"
                data-testid={`off-chain-${step.key}`}
              >
                <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={step.enabled}
                    onChange={(e) => setStep(i, { enabled: e.target.checked })}
                    disabled={!canEdit}
                    className="h-4 w-4 accent-[#006496]"
                    data-testid={`off-chain-enabled-${step.key}`}
                  />
                  {step.enabled ? "On" : "Off"}
                </label>
                <Input
                  value={step.label}
                  onChange={(e) => setStep(i, { label: e.target.value })}
                  disabled={!canEdit}
                  aria-label="Step name"
                  className="h-8 rounded-lg text-sm"
                />
                <div>
                  <Input
                    value={step.email}
                    onChange={(e) => setStep(i, { email: e.target.value })}
                    disabled={!canEdit}
                    placeholder="Outside reviewer's email (optional)"
                    aria-label={`${step.label}: email`}
                    className="h-8 rounded-lg text-sm"
                    data-testid={`off-chain-email-${step.key}`}
                  />
                  {problem(`chain.${step.key}`) && (
                    <p className="mt-0.5 text-[11px] font-medium text-red-600">{problem(`chain.${step.key}`)}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-encashment"
          title="Encashment"
          purpose="Whether the settlement pays the casual leave balance and the compensation balance (days × the daily rate)."
          defaultText="Both off"
        >
          <div className="space-y-2">
            <ToggleField
              id="off-leaveEncashmentEnabled"
              checked={form.leaveEncashmentEnabled}
              onChange={(on) => set("leaveEncashmentEnabled", on)}
              onLabel="Leave balance is encashed"
              offLabel="Leave balance is not encashed"
              disabled={!canEdit}
            />
            <ToggleField
              id="off-compEncashmentEnabled"
              checked={form.compEncashmentEnabled}
              onChange={(on) => set("compEncashmentEnabled", on)}
              onLabel="Compensation balance is encashed"
              offLabel="Compensation balance is not encashed"
              disabled={!canEdit}
            />
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-gratuity"
          title="Gratuity"
          purpose="Eligible from this many years of service: 15/26 of the last Basic + DA for each year counted."
          defaultText="5 years, a part year of 6 months or more counts"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {number("gratuityMinYears", "Eligible after", "years")}
            <Field label="Years counted" htmlFor="off-gratuityRounding" className="max-w-[20rem]">
              <select
                id="off-gratuityRounding"
                value={form.gratuityRounding}
                onChange={(e) => set("gratuityRounding", e.target.value)}
                disabled={!canEdit}
                className={SELECT}
                data-testid="off-gratuityRounding"
              >
                <option value="six_months">A part year of 6 months or more counts as a year</option>
                <option value="completed">Completed years only</option>
              </select>
            </Field>
          </div>
        </SettingBlock>
        <SettingBlock
          id="off-deadlines"
          title="Statutory deadlines"
          purpose="Wages after a resignation are due within 2 working days (Code on Wages s.17(2)); gratuity within 30 days of becoming payable. Wages are never held back for a pending clearance."
          defaultText="2 working days, 30 days"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {number("wagesDueWorkingDays", "Wages within", "working days")}
            {number("gratuityDueDays", "Gratuity within", "days")}
          </div>
        </SettingBlock>
      </SectionCard>

      <SectionCard
        title="Exit portal and documents"
        description="The employee's private portal for the handover, the exit interview, the settlement and the documents. It keeps working after the separation; a new link can be sent at any time."
        icon={FileSignature}
      >
        <SettingBlock
          id="off-portal"
          title="Exit portal link"
          purpose="How long a link works. After that the employee asks HR for a new one (the email code is always asked)."
          defaultText="90 days"
        >
          <div className="grid gap-3 sm:grid-cols-2">{number("exitPortalDays", "A link works for", "days")}</div>
        </SettingBlock>
        <SettingBlock
          id="off-letters-submit"
          title="On submission"
          purpose="Issued and emailed as soon as a resignation is submitted."
          defaultText="Resignation acknowledgement"
        >
          <LetterPicker
            templates={data?.letterTemplates ?? []}
            value={form.lettersOnSubmit}
            onChange={(v) => set("lettersOnSubmit", v)}
            disabled={!canEdit}
            testId="off-letters-submit"
          />
        </SettingBlock>
        <SettingBlock
          id="off-letters-accept"
          title="On acceptance"
          purpose="Issued and emailed when the resignation is accepted."
          defaultText="Resignation acceptance letter"
        >
          <LetterPicker
            templates={data?.letterTemplates ?? []}
            value={form.lettersOnAccept}
            onChange={(v) => set("lettersOnAccept", v)}
            disabled={!canEdit}
            testId="off-letters-accept"
          />
        </SettingBlock>
        <SettingBlock
          id="off-letters-separation"
          title="On separation"
          purpose="Issued when HR confirms the separation, and put on the exit portal."
          defaultText="Relieving letter, experience certificate, service certificate"
        >
          <LetterPicker
            templates={data?.letterTemplates ?? []}
            value={form.lettersOnSeparation}
            onChange={(v) => set("lettersOnSeparation", v)}
            disabled={!canEdit}
            testId="off-letters-separation"
          />
        </SettingBlock>
      </SectionCard>

      {(data?.approvalRights ?? []).length > 0 && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500" data-testid="off-rights-note">
          <Building2 size={12} aria-hidden /> Approval rights of this module (Account Management, the role&apos;s
          Approvals): {(data?.approvalRights ?? []).map((r) => r.label).join(", ")}.
        </p>
      )}

      {serverError && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
          data-testid="offboarding-settings-save-error"
        >
          {serverError}
        </p>
      )}
      <div className="clay-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-100 bg-white px-2 py-1.5">
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={onSave}
          onDiscard={() => {
            discard();
            setShowProblems(false);
          }}
          saveLabel="Save offboarding settings"
          disabled={!canEdit}
          hint={
            !canEdit
              ? "Your role may look at these settings but not change them."
              : showProblems && Object.keys(problems).length > 0
                ? "Fix the highlighted fields first."
                : undefined
          }
        />
        {data?.updatedAt && (
          <p className="px-3 text-xs text-slate-400">
            Last saved {formatWhen(data.updatedAt)}
            {data.updatedBy ? ` by ${data.updatedBy}` : ""}
          </p>
        )}
      </div>
    </div>
  );
}
