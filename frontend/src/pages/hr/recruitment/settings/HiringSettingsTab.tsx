import { useMemo, useState } from "react";
import { BrainCircuit, CalendarClock, Copy, ExternalLink, Globe2, Lock, ShieldCheck, UsersRound } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  careersErrorText,
  useHiringSettings,
  useSaveHiringSettings,
  type HiringSettings,
  type HiringSettingsInput,
} from "@/lib/api-client/custom-hooks";
import { Field, ToggleField } from "@/pages/hr/settings/kit/Field";
import { SaveBar } from "@/pages/hr/settings/kit/SaveBar";
import { SettingBlock } from "@/pages/hr/settings/kit/SettingBlock";
import { useDraft } from "@/pages/hr/settings/identity/useDraft";
import {
  CAREERS_TEXT_MAX,
  HIRING_DEFAULTS,
  HIRING_FIELD_PART,
  HIRING_NUMBERS,
  HIRING_PARTS,
  asHiringPart,
  blendSentence,
  hiringSettingsProblems,
  partsWithProblems,
  type HiringNumberKey,
  type HiringPart,
} from "./logic";

const PART_DEFAULTS = { part: "requirements" };

const SELECT =
  "h-9 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700 outline-none focus:border-[#006496] disabled:opacity-60";

const inputOf = (s: HiringSettings | undefined): HiringSettingsInput => {
  if (!s) return HIRING_DEFAULTS;
  const out = { ...HIRING_DEFAULTS };
  for (const key of Object.keys(HIRING_DEFAULTS) as (keyof HiringSettingsInput)[]) {
    if (s[key] !== undefined && s[key] !== null) (out as Record<string, unknown>)[key] = s[key];
  }
  out.redactPii = true;
  return out;
};

const FALLBACK_LANGUAGES = [
  { value: "en", label: "English" },
  { value: "ta", label: "Tamil (தமிழ்)" },
];

/** The public careers address: the server's, else this site's /careers. */
const careersAddress = (s: HiringSettings | undefined) =>
  s?.careersUrl || `${typeof window !== "undefined" ? window.location.origin : ""}/careers`;

/**
 * Recruitment settings -> Recruitment (Phase 4, 2026-11-30): every setting of Recruitment & Workforce, one Save for the
 * whole form (company-wide). Four parts, one shown at a time and picked with a dropdown (never a second row of tabs):
 * hiring requirements (the MD's step, the replacement draft), the careers page (on / off, its texts, the acknowledgement
 * email, screening on arrival), AI screening (on / off, model, its share of the score, the daily limit, the summary
 * language; the redaction of personal details is always on) and interviews and applicants (length, reminders, the
 * duplicate window, how long rejected applicants' resumes are kept). The wording of the emails is in Email templates.
 */
export default function HiringSettingsTab({ canEdit: pageMayEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const { data, isLoading, isError, error } = useHiringSettings();
  const save = useSaveHiringSettings();
  const saved = useMemo(() => inputOf(data), [data]);
  const { form, set, discard, dirty } = useDraft<HiringSettingsInput>(saved);
  const [params, setParams] = useUrlParams(PART_DEFAULTS);
  const part = asHiringPart(params.part);
  const [showProblems, setShowProblems] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const canEdit = pageMayEdit && data?.canChange !== false;
  const problems = hiringSettingsProblems(form, data?.limits);
  const problem = (key: keyof HiringSettingsInput) => (showProblems ? problems[key] : undefined);
  const badParts = showProblems ? partsWithProblems(problems) : new Set<HiringPart>();

  if (isLoading) return <Skeleton className="h-96 w-full rounded-2xl" />;
  if (isError)
    return (
      <p
        role="alert"
        className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
        data-testid="hiring-settings-error"
      >
        {careersErrorText(error, "The recruitment settings could not be loaded.")}
      </p>
    );

  const number = (key: HiringNumberKey, label: string, unit: string, hint?: string) => {
    const rule = HIRING_NUMBERS.find((r) => r[0] === key)!;
    const limits = data?.limits?.[key] ?? { min: rule[1], max: rule[2] };
    return (
      <Field
        label={label}
        htmlFor={`hiring-${key}`}
        unit={unit}
        hint={hint}
        error={problem(key)}
        className="max-w-[15rem]"
      >
        <Input
          id={`hiring-${key}`}
          type="number"
          inputMode="numeric"
          min={limits.min}
          max={limits.max}
          value={Number.isFinite(form[key]) ? String(form[key]) : ""}
          onChange={(e) => set(key, e.target.value === "" ? Number.NaN : Number(e.target.value))}
          disabled={!canEdit}
          className="h-9 rounded-xl"
          data-testid={`hiring-${key}`}
        />
      </Field>
    );
  };

  const toggle = (
    key:
      | "requireMdRequisition"
      | "autoReplacementDraft"
      | "careersEnabled"
      | "ackEmailEnabled"
      | "autoScreenOnApply"
      | "aiEnabled",
    onLabel: string,
    offLabel: string,
  ) => (
    <ToggleField
      id={`hiring-${key}`}
      checked={form[key]}
      onChange={(on) => set(key, on)}
      onLabel={onLabel}
      offLabel={offLabel}
      disabled={!canEdit}
    />
  );

  const onSave = () => {
    setShowProblems(true);
    setServerError(null);
    const keys = Object.keys(problems) as (keyof HiringSettingsInput)[];
    if (keys.length > 0) {
      const first = HIRING_PARTS.find((p) => keys.some((k) => HIRING_FIELD_PART[k] === p.value));
      if (first && first.value !== part) setParams({ part: first.value });
      return;
    }
    save.mutate(
      {
        ...form,
        careersIntro: form.careersIntro.trim(),
        companyBlurb: form.companyBlurb.trim(),
        aiModel: form.aiModel.trim(),
        redactPii: true,
      },
      {
        onSuccess: () => {
          discard();
          setShowProblems(false);
          toast({ title: "Recruitment settings saved" });
        },
        onError: (err) => setServerError(careersErrorText(err, "The settings could not be saved.")),
      },
    );
  };

  const copyCareersLink = async () => {
    try {
      await navigator.clipboard.writeText(careersAddress(data));
      toast({ title: "Careers link copied" });
    } catch {
      toast({ title: "The link could not be copied", description: careersAddress(data), variant: "destructive" });
    }
  };

  const models = data?.aiModels ?? [];
  const languages = data?.summaryLanguages?.length ? data.summaryLanguages : FALLBACK_LANGUAGES;
  const remindersOn = form.interviewReminderHours > 0;
  const aiPercent = Math.round((Number.isFinite(form.aiWeight) ? form.aiWeight : 0) * 100);

  return (
    <div className="space-y-4" data-testid="hiring-settings">
      <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <label className="flex min-w-0 flex-1 items-center gap-2 text-xs font-semibold text-slate-600 sm:max-w-sm">
          <span className="shrink-0">Settings for</span>
          <select
            value={part}
            onChange={(e) => setParams({ part: e.target.value })}
            className={SELECT}
            data-testid="hiring-part"
          >
            {HIRING_PARTS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
                {badParts.has(p.value) ? " (needs a fix)" : ""}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-slate-500" data-testid="hiring-summary">
          Careers page {form.careersEnabled ? "on" : "off"} · AI screening {form.aiEnabled ? "on" : "off"} · MD approval{" "}
          {form.requireMdRequisition ? "on" : "off"}
        </p>
      </div>

      {part === "requirements" && (
        <SectionCard
          title="Hiring requirements"
          description="Who approves a request for new hires, and what happens when an employee resigns."
          icon={UsersRound}
          testId="hiring-part-requirements"
        >
          <SettingBlock
            id="hiring-md-step"
            title="Management approves hiring requirements"
            purpose="After HR approves a hiring requirement, it goes to the MD portal (Approvals, then Hiring requirements) for the MD's decision. A job opening can be made from it only after that."
            defaultText="Off (HR's approval is enough)"
          >
            {toggle("requireMdRequisition", "The MD approves after HR", "HR's approval is enough")}
          </SettingBlock>
          <SettingBlock
            id="hiring-replacement-draft"
            title="Draft a replacement when a resignation is accepted"
            purpose="On: a draft hiring requirement for the same department and designation is raised on its own (HR checks and submits it). Off: the replacement is only suggested on the Hiring requirements page."
            defaultText="Off"
          >
            {toggle("autoReplacementDraft", "A draft is raised on its own", "Only suggested")}
          </SettingBlock>
        </SectionCard>
      )}

      {part === "careers" && (
        <SectionCard
          title="Careers page"
          description="The public page that lists the published job openings and takes applications, with no sign-in."
          icon={Globe2}
          testId="hiring-part-careers"
        >
          <SettingBlock
            id="hiring-careers"
            title="Careers page"
            purpose="On: every published job opening is listed there and candidates apply with their resume. Off: nothing is listed and nobody can apply online; the openings stay as they are."
            defaultText="On"
          >
            {toggle("careersEnabled", "The careers page is open", "The careers page is closed")}
            <div className="flex flex-wrap items-center gap-2">
              <code
                className="min-w-0 max-w-full truncate rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600"
                data-testid="hiring-careers-url"
              >
                {careersAddress(data)}
              </code>
              <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={copyCareersLink}>
                <Copy size={13} /> Copy link
              </Button>
              <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" asChild>
                <a href={careersAddress(data)} target="_blank" rel="noreferrer">
                  <ExternalLink size={13} /> Open
                </a>
              </Button>
            </div>
          </SettingBlock>
          <SettingBlock
            id="hiring-careers-intro"
            labelFor="hiring-careersIntro"
            title="Introduction"
            purpose="The first lines a candidate reads at the top of the careers page."
          >
            <Field label="" error={problem("careersIntro")}>
              <Textarea
                id="hiring-careersIntro"
                rows={3}
                value={form.careersIntro}
                onChange={(e) => set("careersIntro", e.target.value)}
                maxLength={CAREERS_TEXT_MAX + 100}
                placeholder="We are hiring for our stitching, cutting and finishing units in Tirupur."
                disabled={!canEdit}
                className="rounded-xl text-sm"
                data-testid="hiring-careersIntro"
              />
            </Field>
          </SettingBlock>
          <SettingBlock
            id="hiring-company-blurb"
            labelFor="hiring-companyBlurb"
            title="About the company"
            purpose="A short paragraph about the company, shown under the introduction."
          >
            <Field label="" error={problem("companyBlurb")}>
              <Textarea
                id="hiring-companyBlurb"
                rows={4}
                value={form.companyBlurb}
                onChange={(e) => set("companyBlurb", e.target.value)}
                maxLength={CAREERS_TEXT_MAX + 100}
                disabled={!canEdit}
                className="rounded-xl text-sm"
                data-testid="hiring-companyBlurb"
              />
            </Field>
          </SettingBlock>
          <SettingBlock
            id="hiring-ack-email"
            title="Application received email"
            purpose="The candidate gets an email with the reference number right after applying. Its wording is in Email templates."
            defaultText="On"
          >
            {toggle("ackEmailEnabled", "The email is sent", "No email is sent")}
          </SettingBlock>
          <SettingBlock
            id="hiring-auto-screen"
            title="Screen applications on arrival"
            purpose="An application to an opening that has a hiring rule set is screened at once, so it reaches the Applicants page with its score, summary, strengths and gaps."
            defaultText="On"
          >
            {toggle("autoScreenOnApply", "Screened on arrival", "Screened only when HR asks")}
          </SettingBlock>
        </SectionCard>
      )}

      {part === "ai" && (
        <SectionCard
          title="AI screening"
          description="Resume Screening and applications are scored by Google's Gemini together with the local scorer."
          icon={BrainCircuit}
          testId="hiring-part-ai"
        >
          {data?.aiConfigured === false && (
            <p
              role="status"
              className="mb-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-800 ring-1 ring-amber-200"
              data-testid="hiring-ai-not-configured"
            >
              The Gemini key is not set on the server, so every resume is scored by the local scorer only. Ask the
              administrator to set GEMINI_API_KEY.
            </p>
          )}
          <SettingBlock
            id="hiring-ai"
            title="AI screening"
            purpose="On: each resume also gets the AI's score, a short summary, strengths and gaps. Off, or when the AI does not answer in time, the local score is used alone and Resume Screening says so."
            defaultText="On"
          >
            {toggle("aiEnabled", "Resumes are screened with AI", "The local scorer only")}
          </SettingBlock>
          <SettingBlock
            id="hiring-ai-model"
            labelFor="hiring-aiModel"
            title="Model"
            purpose="The Gemini model that reads the resumes. The MD assistant's model is the default."
            defaultText="Same as the MD assistant"
          >
            <Field
              label=""
              error={problem("aiModel")}
              hint={data?.aiModelInUse ? `In use now: ${data.aiModelInUse}` : undefined}
            >
              {models.length > 0 ? (
                <select
                  id="hiring-aiModel"
                  value={form.aiModel}
                  onChange={(e) => set("aiModel", e.target.value)}
                  disabled={!canEdit || !form.aiEnabled}
                  className={SELECT}
                  data-testid="hiring-aiModel"
                >
                  {!models.some((m) => m.value === form.aiModel) && (
                    <option value={form.aiModel}>{form.aiModel || "Same as the MD assistant"}</option>
                  )}
                  {models.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id="hiring-aiModel"
                  value={form.aiModel}
                  onChange={(e) => set("aiModel", e.target.value)}
                  disabled={!canEdit || !form.aiEnabled}
                  placeholder="Same as the MD assistant"
                  className="h-9 rounded-xl"
                  data-testid="hiring-aiModel"
                />
              )}
            </Field>
          </SettingBlock>
          <SettingBlock
            id="hiring-ai-weight"
            labelFor="hiring-aiWeight"
            title="The AI's share of the score"
            purpose="The final score blends the two: this share from the AI, the rest from the local scorer (skills, experience, education, location). When the AI is not used, the local score is the final score."
            defaultText="60%"
          >
            <Field label="" unit="%" error={problem("aiWeight")} hint={blendSentence(form.aiWeight)}>
              <div className="flex items-center gap-3">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={aiPercent}
                  onChange={(e) => set("aiWeight", Number(e.target.value) / 100)}
                  disabled={!canEdit || !form.aiEnabled}
                  aria-label="The AI's share of the score"
                  className="h-2 min-w-0 flex-1 accent-[#006496]"
                />
                <Input
                  id="hiring-aiWeight"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={100}
                  value={Number.isFinite(form.aiWeight) ? String(aiPercent) : ""}
                  onChange={(e) => set("aiWeight", e.target.value === "" ? Number.NaN : Number(e.target.value) / 100)}
                  disabled={!canEdit || !form.aiEnabled}
                  className="h-9 w-20 rounded-xl"
                  data-testid="hiring-aiWeight"
                />
              </div>
            </Field>
          </SettingBlock>
          <SettingBlock
            id="hiring-ai-limit"
            title="Daily limit"
            purpose="The most resumes the AI screens in a day. Past it (or with 0), resumes are scored by the local scorer until midnight."
            defaultText="200 screenings"
          >
            {number(
              "dailyAiLimit",
              "AI screenings a day",
              "",
              data?.aiUsedToday != null ? `Used today: ${data.aiUsedToday}` : undefined,
            )}
          </SettingBlock>
          <SettingBlock
            id="hiring-ai-language"
            labelFor="hiring-summaryLanguage"
            title="Language of the summaries"
            purpose="The language the AI writes the summary, strengths and gaps in."
            defaultText="English"
          >
            <select
              id="hiring-summaryLanguage"
              value={form.summaryLanguage}
              onChange={(e) => set("summaryLanguage", e.target.value)}
              disabled={!canEdit || !form.aiEnabled}
              className={`${SELECT} max-w-[15rem]`}
              data-testid="hiring-summaryLanguage"
            >
              {languages.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </SettingBlock>
          <SettingBlock
            id="hiring-redaction"
            title="Personal details are removed before sending"
            purpose="Before a resume goes to Google, its phone numbers, email addresses, Aadhaar and PAN numbers and address lines (with the PIN code) are removed; skills and experience are kept. The candidate's name, email and phone are read by the local parser only."
            defaultText="Always on"
          >
            <div
              className="flex items-start gap-3 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800 ring-1 ring-emerald-200"
              data-testid="hiring-redact-note"
            >
              <ShieldCheck size={18} className="mt-0.5 shrink-0" />
              <div>
                <p className="flex items-center gap-1.5 font-semibold">
                  Always on <Lock size={12} aria-label="Cannot be switched off" />
                </p>
                <p className="text-xs leading-relaxed text-emerald-700">
                  This protection cannot be switched off: the resume text is cleaned on the server before every AI
                  screening.
                </p>
              </div>
            </div>
          </SettingBlock>
        </SectionCard>
      )}

      {part === "interviews" && (
        <SectionCard
          title="Interviews and applicants"
          description="The length of an interview, its reminders, and how applications are checked and kept."
          icon={CalendarClock}
          testId="hiring-part-interviews"
        >
          <SettingBlock
            id="hiring-interview-length"
            title="Interview length"
            purpose="The length a new interview starts with (HR can change it for each interview). It also sets the end time in the calendar invitation."
            defaultText="30 minutes"
          >
            {number("defaultInterviewMinutes", "Length", "minutes")}
          </SettingBlock>
          <SettingBlock
            id="hiring-interview-reminders"
            title="Interview reminders"
            purpose="A reminder email to the interviewers and the candidate before each interview."
            defaultText="Off"
          >
            <ToggleField
              id="hiring-reminders-switch"
              checked={remindersOn}
              onChange={(on) => set("interviewReminderHours", on ? saved.interviewReminderHours || 24 : 0)}
              onLabel="Reminders are sent"
              offLabel="No reminder is sent"
              disabled={!canEdit}
            />
            {remindersOn && number("interviewReminderHours", "Send it before the interview", "hours")}
          </SettingBlock>
          <SettingBlock
            id="hiring-duplicates"
            title="Duplicate applications"
            purpose="An application with the same email or phone as another one within these days is flagged as a duplicate on the Applicants page (it is still kept)."
            defaultText="90 days"
          >
            {number("duplicateWindowDays", "Look back", "days")}
          </SettingBlock>
          <SettingBlock
            id="hiring-retention"
            title="Keep rejected applicants' resumes"
            purpose="The resume file of a rejected applicant is deleted after these days; the applicant's record and history stay."
            defaultText="180 days"
            note="A deleted resume cannot be brought back."
          >
            {number("applicantRetentionDays", "Keep for", "days")}
          </SettingBlock>
        </SectionCard>
      )}

      {serverError && (
        <p
          role="alert"
          className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
          data-testid="hiring-settings-save-error"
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
          saveLabel="Save recruitment settings"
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
