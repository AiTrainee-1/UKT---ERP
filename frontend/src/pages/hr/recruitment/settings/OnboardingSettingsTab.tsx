import { useMemo, useState } from "react";
import { CalendarClock, FileCheck2, FileSignature, KeyRound, MapPin, Plus, Trash2 } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { formatWhen } from "@/components/hr-automation/shared";
import {
  onboardingErrorText,
  useOnboardingSettings,
  useUpdateOnboardingSettings,
  type DocumentRequirement,
  type OnboardingDocumentRule,
  type OnboardingSettings,
  type OnboardingSettingsInput,
  type PortalLanguage,
} from "@/lib/api-client/custom-hooks";
import { Field, ToggleField } from "@/pages/hr/settings/kit/Field";
import { SaveBar } from "@/pages/hr/settings/kit/SaveBar";
import { SettingBlock } from "@/pages/hr/settings/kit/SettingBlock";
import { useDraft } from "@/pages/hr/settings/identity/useDraft";
import { DEFAULT_DOCUMENT_KEYS, ONBOARDING_NUMBERS, onboardingSettingsProblems, slugKey } from "./logic";

const REQUIREMENTS: { value: DocumentRequirement; label: string }[] = [
  { value: "mandatory", label: "Mandatory" },
  { value: "optional", label: "Optional" },
  { value: "not_applicable", label: "Not applicable" },
];

const DEFAULTS: OnboardingSettingsInput = {
  enabled: true,
  submissionDays: 3,
  firstReminderHours: 24,
  finalReminderHoursBefore: 24,
  correctionDays: 2,
  correctionReminderHours: 24,
  ackReminderHours: 24,
  joiningReminderDaysBefore: 1,
  reportingTime: "09:00 AM",
  reportingLocation: "",
  hrContactName: "",
  hrContactPhone: "",
  hrContactEmail: "",
  documentRequirements: [],
  lettersAfterVerification: [],
  lettersAfterInsert: [],
  joiningReportOnJoin: true,
  requireOtp: true,
  languages: ["en", "ta"],
};

const inputOf = (s: OnboardingSettings | undefined): OnboardingSettingsInput => {
  if (!s) return DEFAULTS;
  const out = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof OnboardingSettingsInput)[]) {
    if (s[key] !== undefined && s[key] !== null) (out as Record<string, unknown>)[key] = s[key];
  }
  return out;
};

const SELECT =
  "h-8 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 outline-none focus:border-[#006496] disabled:opacity-60";

type TemplateChoice = NonNullable<OnboardingSettings["letterTemplates"]>[number];

/** Letter templates to pick (a checkbox per onboarding template the settings offer). */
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
      <p className="text-xs text-slate-500">There are no onboarding letter templates yet (Letter templates tab).</p>
    );
  return (
    <div className="grid gap-1.5 sm:grid-cols-2" data-testid={testId}>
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
              {[
                !t.isActive ? "Switched off" : null,
                t.salaryRelated ? "Salary letter: after the salary is confirmed" : null,
                t.requiresAck ? "Needs acceptance" : null,
              ]
                .filter(Boolean)
                .join(" · ") || "For information"}
            </span>
          </span>
        </label>
      ))}
      {unknown.length > 0 && (
        <p className="text-[11px] text-amber-700 sm:col-span-2">
          Not found among the templates: {unknown.join(", ")} (left out when letters are issued).
        </p>
      )}
    </div>
  );
}

/**
 * Recruitment settings -> Onboarding (Phase 2, 2026-11-28): everything Staff Onboarding does on its own is set here, one
 * Save for the whole form (company-wide): the timeline (days to submit, reminders, days to correct, joining reminder), the
 * reporting time and place with the HR contact (in the joining email), the documents asked of a fresher and of an
 * experienced candidate (and custom ones), the letters issued after verification and after the insert, the code check and
 * the portal's languages. The wording of each email is in Email templates.
 */
export default function OnboardingSettingsTab({ canEdit: pageMayEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useOnboardingSettings();
  const save = useUpdateOnboardingSettings();
  const saved = useMemo(() => inputOf(data), [data]);
  const { form, set, discard, dirty } = useDraft<OnboardingSettingsInput>(saved);
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [newDoc, setNewDoc] = useState("");
  const canEdit = pageMayEdit && data?.canChange !== false;
  const problems = onboardingSettingsProblems(form, data?.limits);
  const problem = (key: string) => (showProblems ? problems[key] : undefined);

  if (isLoading) return <Skeleton className="h-96 w-full rounded-2xl" />;
  if (isError)
    return (
      <p
        role="alert"
        className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
        data-testid="onboarding-settings-error"
      >
        {onboardingErrorText(error, "The onboarding settings could not be loaded.")}
      </p>
    );

  const number = (key: (typeof ONBOARDING_NUMBERS)[number][0], label: string, unit: string) => {
    const rule = ONBOARDING_NUMBERS.find((r) => r[0] === key)!;
    const limits = data?.limits?.[key] ?? { min: rule[1], max: rule[2] };
    return (
      <Field label={label} htmlFor={`onb-${key}`} unit={unit} error={problem(key)} className="max-w-[13rem]">
        <Input
          id={`onb-${key}`}
          type="number"
          inputMode="numeric"
          min={limits.min}
          max={limits.max}
          value={Number.isFinite(form[key]) ? String(form[key]) : ""}
          onChange={(e) => set(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
          disabled={!canEdit}
          className="h-9 rounded-xl"
          data-testid={`onb-${key}`}
        />
      </Field>
    );
  };

  const docs = form.documentRequirements;
  const setDoc = (i: number, patch: Partial<OnboardingDocumentRule>) =>
    set(
      "documentRequirements",
      docs.map((d, j) => (j === i ? { ...d, ...patch } : d)),
    );
  const addDoc = () => {
    const label = newDoc.trim();
    if (!label) return;
    let key = `custom_${slugKey(label) || "document"}`;
    let n = 2;
    while (docs.some((d) => d.key === key)) key = `custom_${slugKey(label)}_${n++}`;
    set("documentRequirements", [...docs, { key, label, fresher: "optional", experienced: "optional", helpText: "" }]);
    setNewDoc("");
  };

  const setLanguage = (lang: PortalLanguage, on: boolean) => {
    const next = on ? Array.from(new Set([...form.languages, lang])) : form.languages.filter((l) => l !== lang);
    set("languages", next.length ? next : ["en"]);
  };

  const onSave = () => {
    setShowProblems(true);
    setServerError(null);
    if (Object.keys(problems).length > 0) return;
    save.mutate(
      {
        ...form,
        reportingTime: form.reportingTime.trim(),
        reportingLocation: form.reportingLocation.trim(),
        hrContactName: form.hrContactName.trim(),
        hrContactPhone: form.hrContactPhone.trim(),
        hrContactEmail: form.hrContactEmail.trim(),
        documentRequirements: docs.map((d) => ({ ...d, label: d.label.trim(), helpText: (d.helpText ?? "").trim() })),
      },
      {
        onSuccess: () => {
          discard();
          setShowProblems(false);
          toast({ title: "Onboarding settings saved" });
        },
        onError: (err) => setServerError(onboardingErrorText(err, "The settings could not be saved.")),
      },
    );
  };

  return (
    <div className="space-y-4" data-testid="onboarding-settings">
      <SectionCard
        title="Timeline and reminders"
        description="When the automatic emails go out. A reminder stops on its own once its stage is done. The wording is edited in Email templates."
        icon={CalendarClock}
      >
        <SettingBlock
          id="onb-enabled"
          title="Automatic onboarding emails"
          purpose="Off: nothing is planned on its own (no invitation, reminder or notice is scheduled); HR can still send them by hand, for example with Resend invitation. Candidates keep their records."
          defaultText="On"
        >
          <ToggleField
            id="onb-enabled-switch"
            checked={form.enabled}
            onChange={(on) => set("enabled", on)}
            onLabel="Onboarding emails are planned automatically"
            offLabel="Nothing is planned automatically"
            disabled={!canEdit}
          />
        </SettingBlock>
        <SettingBlock
          id="onb-submission"
          title="Submitting the form"
          purpose="The candidate's deadline after registration, the first reminder, and the final reminder before the deadline. A candidate not done by the deadline is marked overdue and HR is told."
          defaultText="3 days, first reminder after 24 hours, final reminder 24 hours before"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {number("submissionDays", "Days to submit", "days")}
            {number("firstReminderHours", "First reminder after", "hours")}
            {number("finalReminderHoursBefore", "Final reminder before the deadline", "hours")}
          </div>
        </SettingBlock>
        <SettingBlock
          id="onb-corrections"
          title="Corrections"
          purpose="How long a candidate has to correct what HR sent back, and when the reminder goes."
          defaultText="2 days, reminder after 24 hours"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {number("correctionDays", "Days to correct", "days")}
            {number("correctionReminderHours", "Reminder after", "hours")}
          </div>
        </SettingBlock>
        <SettingBlock
          id="onb-letters-reminders"
          title="Letters and joining"
          purpose="A reminder when company letters wait for acceptance, and the joining reminder (at 9 in the morning) before the joining date."
          defaultText="Acceptance reminder after 24 hours, joining reminder 1 day before"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            {number("ackReminderHours", "Acceptance reminder after", "hours")}
            {number("joiningReminderDaysBefore", "Joining reminder before", "days")}
          </div>
        </SettingBlock>
      </SectionCard>

      <SectionCard
        title="Reporting details and HR contact"
        description="Printed in the joining reminder and shown on the candidate's portal. An empty HR contact uses Settings, HR Contact (shown greyed)."
        icon={MapPin}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Reporting time" htmlFor="onb-reportingTime">
            <Input
              id="onb-reportingTime"
              value={form.reportingTime}
              onChange={(e) => set("reportingTime", e.target.value)}
              placeholder="09:00 AM"
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="onb-reportingTime"
            />
          </Field>
          <Field label="HR contact name" htmlFor="onb-hrContactName">
            <Input
              id="onb-hrContactName"
              value={form.hrContactName}
              onChange={(e) => set("hrContactName", e.target.value)}
              placeholder={data?.hrContactDefault?.name || undefined}
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="onb-hrContactName"
            />
          </Field>
          <Field label="Reporting location" htmlFor="onb-reportingLocation" className="sm:row-span-2">
            <Textarea
              id="onb-reportingLocation"
              rows={4}
              value={form.reportingLocation}
              onChange={(e) => set("reportingLocation", e.target.value)}
              placeholder="UK Textiles, Head Office reception, ..."
              disabled={!canEdit}
              className="rounded-xl text-sm"
              data-testid="onb-reportingLocation"
            />
          </Field>
          <Field label="HR contact phone" htmlFor="onb-hrContactPhone" error={problem("hrContactPhone")}>
            <Input
              id="onb-hrContactPhone"
              type="tel"
              value={form.hrContactPhone}
              onChange={(e) => set("hrContactPhone", e.target.value)}
              placeholder={data?.hrContactDefault?.phone || undefined}
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="onb-hrContactPhone"
            />
          </Field>
          <Field label="HR contact email" htmlFor="onb-hrContactEmail" error={problem("hrContactEmail")}>
            <Input
              id="onb-hrContactEmail"
              type="email"
              value={form.hrContactEmail}
              onChange={(e) => set("hrContactEmail", e.target.value)}
              placeholder={data?.hrContactDefault?.email || undefined}
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="onb-hrContactEmail"
            />
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="Documents to collect"
        description="What a fresher and an experienced candidate are asked for. HR can still change it for one candidate when registering, or ask for one more document during verification."
        icon={FileCheck2}
        testId="onb-documents"
      >
        <div className="overflow-hidden rounded-xl border border-slate-100">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-3">Document</TableHead>
                <TableHead className="w-36">Fresher</TableHead>
                <TableHead className="w-36">Experienced</TableHead>
                <TableHead className="hidden lg:table-cell">Help for the candidate</TableHead>
                <TableHead className="w-12 pr-3 text-right">
                  <span className="sr-only">Remove</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {docs.map((d, i) => {
                const custom = !DEFAULT_DOCUMENT_KEYS.includes(d.key);
                return (
                  <TableRow key={d.key} data-testid={`onb-doc-${d.key}`}>
                    <TableCell className="pl-3">
                      {custom ? (
                        <Input
                          value={d.label}
                          onChange={(e) => setDoc(i, { label: e.target.value })}
                          disabled={!canEdit}
                          aria-label="Document name"
                          className="h-8 rounded-lg text-sm"
                          data-testid={`onb-doc-label-${d.key}`}
                        />
                      ) : (
                        <span className="text-sm font-medium text-slate-800">{d.label}</span>
                      )}
                      {problem(`doc.${d.key}`) && (
                        <p className="mt-0.5 text-[11px] font-medium text-red-600">{problem(`doc.${d.key}`)}</p>
                      )}
                    </TableCell>
                    {(["fresher", "experienced"] as const).map((kind) => (
                      <TableCell key={kind}>
                        <select
                          value={d[kind]}
                          onChange={(e) => setDoc(i, { [kind]: e.target.value as DocumentRequirement })}
                          disabled={!canEdit}
                          aria-label={`${d.label}: ${kind === "fresher" ? "fresher" : "experienced"}`}
                          className={SELECT}
                          data-testid={`onb-doc-${kind}-${d.key}`}
                        >
                          {REQUIREMENTS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </TableCell>
                    ))}
                    <TableCell className="hidden lg:table-cell">
                      <Input
                        value={d.helpText ?? ""}
                        onChange={(e) => setDoc(i, { helpText: e.target.value })}
                        disabled={!canEdit}
                        aria-label={`${d.label}: help`}
                        className="h-8 rounded-lg text-xs"
                      />
                    </TableCell>
                    <TableCell className="pr-3 text-right">
                      {custom && canEdit && (
                        <button
                          type="button"
                          className="rounded-lg p-1.5 text-red-500 hover:bg-red-50"
                          onClick={() =>
                            set(
                              "documentRequirements",
                              docs.filter((_, j) => j !== i),
                            )
                          }
                          aria-label={`Remove ${d.label}`}
                          data-testid={`onb-doc-remove-${d.key}`}
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {canEdit && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Input
              value={newDoc}
              onChange={(e) => setNewDoc(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addDoc();
                }
              }}
              placeholder="Another document, e.g. Typing certificate"
              aria-label="New document name"
              className="h-9 min-w-0 flex-1 basis-56 rounded-xl"
              data-testid="onb-doc-new"
            />
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={addDoc}
              disabled={!newDoc.trim()}
              data-testid="onb-doc-add"
            >
              <Plus size={13} /> Add document
            </Button>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="Company letters"
        description="Offered (ticked) when HR issues letters after verification, and sent on their own after the insert. Salary letters wait for the confirmed salary."
        icon={FileSignature}
      >
        <SettingBlock
          id="onb-letters-verification"
          title="After verification"
          purpose="The letters ticked in the Issue letters window once every section and document is verified."
          defaultText="Offer letter, salary structure, appointment letter, policy handbook, confidentiality agreement"
        >
          <LetterPicker
            templates={data?.letterTemplates ?? []}
            value={form.lettersAfterVerification}
            onChange={(v) => set("lettersAfterVerification", v)}
            disabled={!canEdit}
            testId="onb-letters-after-verification"
          />
        </SettingBlock>
        <SettingBlock
          id="onb-letters-insert"
          title="After the insert into HRMS"
          purpose="Issued and emailed automatically with the welcome email."
          defaultText="Welcome letter"
        >
          <LetterPicker
            templates={data?.letterTemplates ?? []}
            value={form.lettersAfterInsert}
            onChange={(v) => set("lettersAfterInsert", v)}
            disabled={!canEdit}
            testId="onb-letters-after-insert"
          />
        </SettingBlock>
        <SettingBlock
          id="onb-joining-report"
          title="Joining report"
          purpose="Issue the joining report when HR confirms the joining date."
          defaultText="On"
        >
          <ToggleField
            id="onb-joiningReportOnJoin"
            checked={form.joiningReportOnJoin}
            onChange={(on) => set("joiningReportOnJoin", on)}
            onLabel="Issued on the joining date"
            offLabel="Not issued automatically"
            disabled={!canEdit}
          />
        </SettingBlock>
      </SectionCard>

      <SectionCard
        title="Candidate portal"
        description="How the candidate opens the portal and reads it."
        icon={KeyRound}
      >
        <SettingBlock
          id="onb-otp"
          title="Email code"
          purpose="Ask for the 6-digit code emailed to the candidate before the portal opens (the code's own timings are on the Automation tab)."
          defaultText="On"
        >
          <ToggleField
            id="onb-requireOtp"
            checked={form.requireOtp}
            onChange={(on) => set("requireOtp", on)}
            onLabel="The code is asked for"
            offLabel="The link alone opens the portal"
            disabled={!canEdit}
          />
          {!form.requireOtp && (
            <p className="text-xs text-amber-700">
              Anyone with the link could then read the candidate&apos;s details. Keep the code on unless there is a
              reason.
            </p>
          )}
        </SettingBlock>
        <SettingBlock
          id="onb-languages"
          title="Languages"
          purpose="The languages the candidate can switch between on the portal."
          defaultText="English and Tamil"
        >
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["en", "English"],
                ["ta", "Tamil (தமிழ்)"],
              ] as const
            ).map(([code, label]) => (
              <label
                key={code}
                className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700"
              >
                <input
                  type="checkbox"
                  checked={form.languages.includes(code)}
                  disabled={!canEdit || code === "en"}
                  onChange={(e) => setLanguage(code, e.target.checked)}
                  className="h-4 w-4 accent-[#006496]"
                  data-testid={`onb-lang-${code}`}
                />
                {label}
              </label>
            ))}
          </div>
        </SettingBlock>
      </SectionCard>

      {serverError && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
          data-testid="onboarding-settings-save-error"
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
          saveLabel="Save onboarding settings"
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
