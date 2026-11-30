import { useId, useRef, useState } from "react";
import { FileText, Loader2, Paperclip, Send, Trash2 } from "lucide-react";
import {
  careersErrorCode,
  careersErrorText,
  careersFieldErrors,
  useCareersApply,
  type CareerOpeningDetail,
  type CareersApplyInput,
  type CareersApplyResult,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { CheckField, Field, TextField } from "@/pages/onboarding-portal/fields";
import {
  APPLY_FIELD_ORDER,
  COVER_LETTER_MAX,
  EMPTY_APPLICATION,
  RESUME_ACCEPT,
  applyProblems,
  fileSizeText,
  resumeProblem,
} from "./logic";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PRIMARY_BUTTON } from "./parts";

/** Why the server would not take it, in the candidate's words (the closed / throttled / switched-off cases). */
function refusalText(err: unknown): string {
  const code = careersErrorCode(err);
  if (code === "careers_disabled") return "We are not taking applications online right now.";
  if (code === "closed" || code === "not_published")
    return "This opening has just closed and takes no more applications.";
  return careersErrorText(err, "Your application could not be sent. Please check your connection and try again.");
}

/**
 * The apply form of an opening: name, email and mobile (required), city, experience, current company, expected salary,
 * notice period, the resume (PDF or Word .docx, at most 5 MB, required), a cover letter and the consent (required). A
 * hidden "website" box catches bots (a person never sees it). Problems show under each field once Send is pressed; the
 * server's own field problems are shown the same way. Nothing is kept in the browser.
 */
export default function ApplyForm({
  opening,
  onSent,
}: {
  opening: CareerOpeningDetail;
  onSent: (result: CareersApplyResult, form: CareersApplyInput) => void;
}) {
  const apply = useCareersApply(opening.slug);
  const [form, setForm] = useState<CareersApplyInput>(EMPTY_APPLICATION);
  const [tried, setTried] = useState(false);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  const [refusal, setRefusal] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const resumeId = useId();
  const letterId = useId();
  const honeypotId = useId();

  const problems = applyProblems(form);
  const problem = (key: keyof CareersApplyInput) =>
    (tried ? problems[key] : undefined) ?? serverFields[key] ?? undefined;
  const set = <K extends keyof CareersApplyInput>(key: K, value: CareersApplyInput[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (serverFields[key])
      setServerFields((s) => {
        const next = { ...s };
        delete next[key];
        return next;
      });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    setRefusal(null);
    const first = APPLY_FIELD_ORDER.find((k) => problems[k]);
    if (first) {
      const el = formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"]`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.querySelector<HTMLElement>("input, textarea, button")?.focus({ preventScroll: true });
      return;
    }
    apply.mutate(form, {
      onSuccess: (result) => onSent(result, form),
      onError: (err) => {
        const fields = careersFieldErrors(err);
        setServerFields(fields);
        setRefusal(Object.keys(fields).length > 0 ? "Please check the highlighted fields." : refusalText(err));
      },
    });
  };

  const file = form.resume;
  const fileError = problem("resume");

  return (
    <section className={cn(PORTAL_CARD, "p-5 sm:p-6")} aria-labelledby="career-apply-title" data-testid="career-apply">
      <h2
        id="career-apply-title"
        className="text-lg font-semibold text-slate-900"
        style={{ fontFamily: PORTAL_HEADING_FONT }}
      >
        Apply for this job
      </h2>
      <p className="mt-0.5 text-sm text-slate-500">Fields marked * are required. It takes about two minutes.</p>

      <form ref={formRef} onSubmit={submit} noValidate className="mt-4 space-y-4" data-testid="career-apply-form">
        <div data-field="name">
          <TextField
            label="Full name *"
            value={form.name}
            onChange={(v) => set("name", v)}
            error={problem("name")}
            autoComplete="name"
            maxLength={120}
            testId="apply-name"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div data-field="email">
            <TextField
              label="Email *"
              type="email"
              inputMode="email"
              value={form.email}
              onChange={(v) => set("email", v)}
              error={problem("email")}
              autoComplete="email"
              maxLength={160}
              testId="apply-email"
            />
          </div>
          <div data-field="phone">
            <TextField
              label="Mobile number *"
              type="tel"
              inputMode="tel"
              value={form.phone}
              onChange={(v) => set("phone", v)}
              error={problem("phone")}
              autoComplete="tel"
              maxLength={20}
              placeholder="98765 43210"
              testId="apply-phone"
            />
          </div>
          <div data-field="city">
            <TextField
              label="City"
              value={form.city}
              onChange={(v) => set("city", v)}
              error={problem("city")}
              autoComplete="address-level2"
              maxLength={80}
              testId="apply-city"
            />
          </div>
          <div data-field="experienceYears">
            <TextField
              label="Experience (years)"
              type="number"
              inputMode="decimal"
              min="0"
              max="50"
              value={form.experienceYears}
              onChange={(v) => set("experienceYears", v)}
              error={problem("experienceYears")}
              placeholder="0 for a fresher"
              testId="apply-experience"
            />
          </div>
          <div data-field="currentCompany">
            <TextField
              label="Current company"
              value={form.currentCompany}
              onChange={(v) => set("currentCompany", v)}
              error={problem("currentCompany")}
              autoComplete="organization"
              maxLength={120}
              testId="apply-company"
            />
          </div>
          <div data-field="expectedCtc">
            <TextField
              label="Expected salary (₹ a month)"
              type="number"
              inputMode="numeric"
              min="0"
              value={form.expectedCtc}
              onChange={(v) => set("expectedCtc", v)}
              error={problem("expectedCtc")}
              testId="apply-ctc"
            />
          </div>
          <div data-field="noticeDays">
            <TextField
              label="Notice period (days)"
              type="number"
              inputMode="numeric"
              min="0"
              max="365"
              value={form.noticeDays}
              onChange={(v) => set("noticeDays", v)}
              error={problem("noticeDays")}
              placeholder="0 if you can join now"
              testId="apply-notice"
            />
          </div>
        </div>

        <div data-field="resume">
          <Field label="Resume *" htmlFor={resumeId} error={fileError}>
            <input
              ref={fileInput}
              id={resumeId}
              type="file"
              accept={RESUME_ACCEPT}
              className="sr-only"
              onChange={(e) => {
                set("resume", e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
              data-testid="apply-resume"
            />
            {file ? (
              <div
                className={cn(
                  "flex min-h-11 items-center gap-3 rounded-xl border bg-white px-3 py-2",
                  fileError ? "border-red-300" : "border-slate-300",
                )}
                data-testid="apply-resume-file"
              >
                <FileText size={18} aria-hidden className="shrink-0 text-[#006496]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-800">{file.name}</span>
                  <span className="block text-xs text-slate-500">{fileSizeText(file.size)}</span>
                </span>
                <button
                  type="button"
                  className="rounded-lg px-2 py-1.5 text-xs font-semibold text-[#006496] hover:bg-sky-50"
                  onClick={() => fileInput.current?.click()}
                >
                  Change
                </button>
                <button
                  type="button"
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
                  onClick={() => set("resume", null)}
                  aria-label="Remove the resume"
                >
                  <Trash2 size={15} aria-hidden />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                className={cn(
                  "flex min-h-[5.5rem] w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed bg-slate-50 px-3 py-3 text-center transition-colors hover:border-[#006496] hover:bg-sky-50",
                  fileError ? "border-red-300" : "border-slate-300",
                )}
                data-testid="apply-resume-pick"
              >
                <Paperclip size={18} aria-hidden className="text-[#006496]" />
                <span className="text-sm font-semibold text-slate-800">Choose your resume</span>
                <span className="text-xs text-slate-500">PDF or Word (.docx), up to 5 MB</span>
              </button>
            )}
          </Field>
          {file && !fileError && resumeProblem(file) === null && (
            <p className="mt-1 text-xs text-slate-500">Ready to send.</p>
          )}
        </div>

        <div data-field="coverLetter">
          <Field
            label="Cover letter"
            htmlFor={letterId}
            error={problem("coverLetter")}
            optional
            optionalText="Optional"
          >
            <textarea
              id={letterId}
              rows={4}
              value={form.coverLetter}
              onChange={(e) => set("coverLetter", e.target.value)}
              maxLength={COVER_LETTER_MAX + 200}
              placeholder="A few lines about you and why this job suits you"
              className={cn(
                "w-full resize-y rounded-xl border bg-white px-3 py-2.5 text-base text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20 sm:text-[15px]",
                problem("coverLetter") ? "border-red-300" : "border-slate-300",
              )}
              data-testid="apply-cover"
            />
          </Field>
        </div>

        {/* The honeypot: off screen and hidden from screen readers; only a bot fills it. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-[10000px] top-auto h-px w-px overflow-hidden"
        >
          <label htmlFor={honeypotId}>Website</label>
          <input
            id={honeypotId}
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={form.website}
            onChange={(e) => set("website", e.target.value)}
            data-testid="apply-website"
          />
        </div>

        <div data-field="consent" className="space-y-1.5">
          <CheckField
            label="I agree that my details and resume may be kept and used to consider me for this and similar jobs, and that HR may contact me about them."
            checked={form.consent}
            onChange={(v) => set("consent", v)}
            testId="apply-consent"
          />
          {problem("consent") && (
            <p role="alert" className="text-xs font-medium text-red-600">
              {problem("consent")}
            </p>
          )}
        </div>

        {refusal && (
          <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid="apply-refusal">
            {refusal}
          </p>
        )}

        <button
          type="submit"
          className={cn(PRIMARY_BUTTON, "w-full")}
          disabled={apply.isPending}
          data-testid="apply-send"
        >
          {apply.isPending ? (
            <>
              <Loader2 size={16} aria-hidden className="animate-spin" /> Sending…
            </>
          ) : (
            <>
              <Send size={16} aria-hidden /> Send application
            </>
          )}
        </button>
      </form>
    </section>
  );
}
