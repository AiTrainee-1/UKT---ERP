import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useRoute } from "wouter";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Info,
  Loader2,
  Lock,
  MessageSquareWarning,
  SearchX,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "@/components/hr-automation/portal/PortalShell";
import { ApiError, getApiOrigin } from "@/lib/api-client/custom-fetch";
import {
  formsAttemptsLeft,
  formsErrorCode,
  formsErrorText,
  formsFieldErrors,
  formsServerText,
  identifyForForm,
  submitForm,
  usePublicForm,
  type IdentifyResult,
  type PublicFormInfo,
  type SubmitResult,
} from "@/lib/api-client/custom-hooks/forms";
import { cn } from "@/lib/utils";
import { NoticeCard, PRIMARY_BUTTON, SECONDARY_BUTTON, useDocumentTitle } from "@/pages/careers/parts";
import { FieldCard, SectionBlock } from "./FormFields";
import {
  EMPTY_ANSWER,
  answerable,
  MODE_INTRO,
  cleanIdentity,
  formProblems,
  identifyRefusal,
  identityProblems,
  markAllCorrect,
  onRecord,
  prefillAnswers,
  reviewLines,
  sectionsOf,
  submissionBody,
  visibleFields,
  type Answer,
  type IdentityInput,
  type Step,
} from "./logic";

// The employee's form (/f/<token>, owner brief 2026-12-01): no login and no HRMS frame, the public portals' brand band.
// Step 1 the identity check (employee code + date of birth), step 2 the fields by section (missing-only, verification
// with Correct / Change, or HR's own questions), step 3 a review of what is sent, then a thank-you. HR checks every
// value before anything reaches the employee's record.

const STEPS: { step: Step; label: string }[] = [
  { step: "identify", label: "You" },
  { step: "fields", label: "Details" },
  { step: "review", label: "Review" },
];

function Stepper({ step }: { step: Step }) {
  const at = STEPS.findIndex((s) => s.step === step);
  return (
    <ol className="flex items-center gap-2 text-[12.5px] font-semibold" data-testid="form-steps" aria-label="Steps">
      {STEPS.map((s, i) => {
        const done = step === "done" || i < at;
        const current = i === at;
        return (
          <li key={s.step} className="flex min-w-0 items-center gap-2" aria-current={current ? "step" : undefined}>
            <span
              className={cn(
                "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11.5px]",
                done && "bg-emerald-600 text-white",
                current && "bg-[#006496] text-white",
                !done && !current && "bg-slate-200 text-slate-600",
              )}
            >
              {done ? <CheckCircle2 size={14} aria-hidden /> : i + 1}
            </span>
            <span className={cn("truncate", current ? "text-slate-900" : "text-slate-500")}>{s.label}</span>
            {i < STEPS.length - 1 && <span className="h-px w-4 shrink-0 bg-slate-300 sm:w-8" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

const photoSrc = (url: string | null) => (url ? (url.startsWith("/") ? `${getApiOrigin()}${url}` : url) : null);

function EmployeeChip({ result, onRestart }: { result: IdentifyResult; onRestart: () => void }) {
  const e = result.employee;
  const photo = photoSrc(e.photoUrl);
  return (
    <div
      className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3"
      data-testid="form-employee"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sky-100 text-[#006496]">
        {photo ? (
          <img src={photo} alt="" className="h-full w-full object-cover" />
        ) : (
          <UserRound size={20} aria-hidden />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold text-slate-900">{e.name}</p>
        <p className="truncate text-[12.5px] text-slate-500">
          <span className="font-mono">{e.code}</span>
          {[e.designation, e.department].filter(Boolean).length > 0 && (
            <span> · {[e.designation, e.department].filter(Boolean).join(" · ")}</span>
          )}
        </p>
      </div>
      <button
        type="button"
        onClick={onRestart}
        className="shrink-0 rounded-lg px-2 py-1.5 text-[12.5px] font-semibold text-[#006496] hover:bg-sky-50"
        data-testid="form-not-me"
      >
        Not you?
      </button>
    </div>
  );
}

function Identify({
  info,
  value,
  onChange,
  problems,
  error,
  busy,
  onSubmit,
  notice,
}: {
  info: PublicFormInfo;
  value: IdentityInput;
  onChange: (v: IdentityInput) => void;
  problems: Partial<Record<keyof IdentityInput, string>>;
  error: string | null;
  busy: boolean;
  onSubmit: () => void;
  notice: string | null;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  const box =
    "h-11 w-full rounded-xl border bg-white px-3 text-base text-slate-900 outline-none placeholder:text-slate-400 focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20";
  return (
    <form onSubmit={submit} noValidate className="space-y-4" data-testid="form-identify">
      {notice && (
        <p className="flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2.5 text-[13px] text-sky-900" role="status">
          <Info size={15} className="mt-0.5 shrink-0" aria-hidden /> {notice}
        </p>
      )}
      <p className="text-[14px] leading-relaxed text-slate-600">
        To keep your details safe, first tell us who you are: your employee code and your date of birth as on your
        record.
      </p>
      <div className="space-y-1.5">
        <label htmlFor="form-code" className="block text-[14px] font-semibold text-slate-800">
          Employee code
        </label>
        <input
          id="form-code"
          value={value.employeeCode}
          onChange={(e) => onChange({ ...value, employeeCode: e.target.value })}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="e.g. 30020"
          aria-invalid={!!problems.employeeCode || undefined}
          className={cn(box, problems.employeeCode ? "border-red-300" : "border-slate-300")}
          data-testid="form-code"
        />
        {problems.employeeCode && (
          <p role="alert" className="text-[12.5px] font-medium text-red-600">
            {problems.employeeCode}
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <label htmlFor="form-dob" className="block text-[14px] font-semibold text-slate-800">
          Date of birth
        </label>
        <input
          id="form-dob"
          type="date"
          value={value.dateOfBirth}
          onChange={(e) => onChange({ ...value, dateOfBirth: e.target.value })}
          max={new Date().toISOString().slice(0, 10)}
          aria-invalid={!!problems.dateOfBirth || undefined}
          className={cn(box, problems.dateOfBirth ? "border-red-300" : "border-slate-300")}
          data-testid="form-dob"
        />
        {problems.dateOfBirth && (
          <p role="alert" className="text-[12.5px] font-medium text-red-600">
            {problems.dateOfBirth}
          </p>
        )}
      </div>
      {error && (
        <p
          className="rounded-xl bg-red-50 px-3 py-2.5 text-[13px] text-red-700"
          role="alert"
          data-testid="form-identify-error"
        >
          {error}
        </p>
      )}
      <button type="submit" className={cn(PRIMARY_BUTTON, "w-full")} disabled={busy} data-testid="form-identify-go">
        {busy ? <Loader2 size={17} className="animate-spin" aria-hidden /> : <ShieldCheck size={17} aria-hidden />}
        {busy ? "Checking…" : "Continue"}
      </button>
      <p className="flex items-start gap-1.5 text-[12px] leading-snug text-slate-500">
        <Lock size={12} className="mt-0.5 shrink-0" aria-hidden />
        After 5 wrong tries the form locks for 15 minutes.
        {info.closesAt ? ` Open until ${new Date(info.closesAt).toLocaleDateString()}.` : ""}
      </p>
    </form>
  );
}

function StatusNote({ result }: { result: IdentifyResult }) {
  const waiting = result.previous?.status === "pending";
  return (
    <NoticeCard
      icon={waiting ? Clock3 : ClipboardCheck}
      title={waiting ? "Your details are with HR" : "Nothing to send right now"}
      testId="form-cannot-submit"
      role="status"
    >
      {result.message ||
        (waiting
          ? "You sent your details already. HR is checking them; you can send again once they are done."
          : "This form has nothing for you to fill in at the moment.")}
    </NoticeCard>
  );
}

export default function PublicFormPage() {
  const [, params] = useRoute("/f/:token");
  const token = params?.token ?? "";
  const info = usePublicForm(token);
  const [step, setStep] = useState<Step>("identify");
  const [identity, setIdentity] = useState<IdentityInput>({ employeeCode: "", dateOfBirth: "" });
  const [identityTried, setIdentityTried] = useState(false);
  const [identifyError, setIdentifyError] = useState<string | null>(null);
  const [identifyBusy, setIdentifyBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<IdentifyResult | null>(null);
  const [answers, setAnswers] = useState<Record<number, Answer>>({});
  const [tried, setTried] = useState(false);
  const [serverProblems, setServerProblems] = useState<Record<string, string>>({});
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [sent, setSent] = useState<SubmitResult | null>(null);

  useDocumentTitle(info.data?.title ? `${info.data.title}` : "Employee details");

  const fields = useMemo(() => (result ? visibleFields(result) : []), [result]);
  const sections = useMemo(() => sectionsOf(fields), [fields]);
  const problems = useMemo(() => formProblems(fields, answers), [fields, answers]);
  const remaining = Object.keys(problems).length;
  const lines = useMemo(() => reviewLines(fields, answers), [fields, answers]);
  const sending = lines.filter((l) => l.kind !== "correct");
  const confirmed = lines.filter((l) => l.kind === "correct");
  const identityIssues = identityTried ? identityProblems(identity) : {};

  const runIdentify = async () => {
    setIdentityTried(true);
    if (Object.keys(identityProblems(identity)).length) return;
    setIdentifyBusy(true);
    setIdentifyError(null);
    try {
      const r = await identifyForForm(token, cleanIdentity(identity));
      setResult(r);
      // answers to fields that are still asked survive a second check (an expired session)
      // and a correction starts from what was sent last time
      setAnswers((prev) =>
        prefillAnswers(r.fields, Object.fromEntries(r.fields.filter((f) => prev[f.id]).map((f) => [f.id, prev[f.id]]))),
      );
      setTried(false);
      setServerProblems({});
      setSubmitError(null);
      setNotice(null);
      setStep("fields");
      window.scrollTo({ top: 0 });
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      const serverText = formsServerText(err);
      setIdentifyError(
        status === 0
          ? "We could not reach the server. Check your connection and try again."
          : identifyRefusal(status, formsErrorCode(err), serverText, formsAttemptsLeft(err)),
      );
    } finally {
      setIdentifyBusy(false);
    }
  };

  const restart = () => {
    setResult(null);
    setAnswers({});
    setIdentity({ employeeCode: "", dateOfBirth: "" });
    setIdentityTried(false);
    setIdentifyError(null);
    setStep("identify");
  };

  const toReview = () => {
    setTried(true);
    if (remaining > 0) {
      const first = fields.find((f) => problems[f.id]);
      if (first) document.querySelector(`[data-field-id="${first.id}"]`)?.scrollIntoView({ block: "center" });
      return;
    }
    setStep("review");
    window.scrollTo({ top: 0 });
  };

  const send = async () => {
    if (!result) return;
    setSubmitBusy(true);
    setSubmitError(null);
    try {
      const r = await submitForm(token, result.session, submissionBody(fields, answers));
      setSent(r);
      setStep("done");
      window.scrollTo({ top: 0 });
    } catch (err) {
      const code = formsErrorCode(err);
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 401 || code === "session_expired" || code === "invalid_session") {
        setNotice("For your safety, please confirm who you are again. Your answers are kept.");
        setIdentityTried(false);
        setStep("identify");
        return;
      }
      const perField = formsFieldErrors(err);
      if (Object.keys(perField).length) {
        setServerProblems(perField);
        setTried(true);
        setStep("fields");
      }
      setSubmitError(
        status === 0
          ? "We could not reach the server. Check your connection and try again."
          : formsErrorText(err, "Your details could not be sent. Please try again."),
      );
    } finally {
      setSubmitBusy(false);
    }
  };

  const setAnswer = (id: number, next: Answer) => {
    setAnswers((prev) => ({ ...prev, [id]: next }));
    if (serverProblems[String(id)]) setServerProblems((prev) => ({ ...prev, [String(id)]: "" }));
  };

  const company = info.data?.company ?? null;
  const frame = (children: ReactNode) => (
    <PortalShell
      company={company}
      portalName={info.data?.title || "Employee details"}
      wide
      testId="public-form"
      footer="A private form for employees. HR checks every detail before it is saved to your record."
    >
      {children}
    </PortalShell>
  );

  if (info.isLoading) {
    return frame(
      <div className={cn(PORTAL_CARD, "space-y-3 p-5")} data-testid="form-loading">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
      </div>,
    );
  }
  if (info.isError || !info.data) {
    const missing = info.error instanceof ApiError && (info.error.status === 404 || info.error.status === 410);
    return frame(
      <NoticeCard
        icon={SearchX}
        title={missing ? "This link does not work" : "The form could not be opened"}
        testId="form-missing"
        role="alert"
        action={
          missing ? undefined : (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => info.refetch()}>
              Try again
            </button>
          )
        }
      >
        {missing
          ? "The link may be old or mistyped. Please ask HR for the current link."
          : "Please check your connection and try again."}
      </NoticeCard>,
    );
  }
  const form = info.data;
  if (!form.open && step !== "done") {
    return frame(
      <NoticeCard icon={Lock} title="This form is closed" testId="form-closed" role="status">
        {form.closedMessage || "It is not taking answers now. Please contact HR if you need to update your details."}
      </NoticeCard>,
    );
  }

  const previous = result?.previous ?? null;
  const correction = previous?.status === "correction_requested";

  return frame(
    <div className={cn(PORTAL_CARD, "overflow-hidden")}>
      <div className="space-y-3 border-b border-slate-100 p-5 sm:p-6">
        <h1
          className="break-words text-[21px] font-semibold leading-tight text-slate-900 sm:text-[24px]"
          style={{ fontFamily: PORTAL_HEADING_FONT }}
          data-testid="form-title"
        >
          {form.title || "Employee details"}
        </h1>
        {form.description && (
          <p className="whitespace-pre-line text-[14px] leading-relaxed text-slate-600" data-testid="form-description">
            {form.description}
          </p>
        )}
        {step !== "done" && <Stepper step={step} />}
      </div>

      <div className="space-y-5 p-5 sm:p-6">
        {step === "identify" && (
          <Identify
            info={form}
            value={identity}
            onChange={setIdentity}
            problems={identityIssues}
            error={identifyError}
            busy={identifyBusy}
            onSubmit={runIdentify}
            notice={notice}
          />
        )}

        {step === "fields" && result && (
          <div className="space-y-6" data-testid="form-fields">
            <EmployeeChip result={result} onRestart={restart} />
            {correction && (
              <div
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[13.5px] text-amber-900"
                data-testid="form-correction"
              >
                <MessageSquareWarning size={16} className="mt-0.5 shrink-0" aria-hidden />
                <div>
                  <p className="font-semibold">HR asked you to correct some details.</p>
                  {previous?.remark && <p className="mt-0.5">{previous.remark}</p>}
                </div>
              </div>
            )}
            {result.complete || (result.canSubmit && fields.length === 0) ? (
              <NoticeCard
                icon={CheckCircle2}
                title="Your details are complete, thank you"
                testId="form-complete"
                role="status"
              >
                {result.complete
                  ? "Nothing is missing on your record. There is nothing to fill in."
                  : result.message || "There is nothing for you to fill in on this form."}
              </NoticeCard>
            ) : !result.canSubmit ? (
              <StatusNote result={result} />
            ) : (
              <>
                <p className="text-[14px] leading-relaxed text-slate-600" data-testid="form-intro">
                  {MODE_INTRO[result.mode]}
                </p>
                {sections.map((s, si) => {
                  const toConfirm = s.fields.filter((f) => onRecord(f) && !(answers[f.id]?.choice ?? ""));
                  return (
                    <SectionBlock
                      key={s.title}
                      title={s.title}
                      description={s.description}
                      testId={`form-section-${si}`}
                      action={
                        toConfirm.length > 1 ? (
                          <button
                            type="button"
                            onClick={() => setAnswers((prev) => markAllCorrect(s.fields, prev))}
                            className="rounded-lg px-2 py-1.5 text-[12.5px] font-semibold text-emerald-700 hover:bg-emerald-50"
                            data-testid={`form-section-${si}-all-correct`}
                          >
                            Mark all correct
                          </button>
                        ) : undefined
                      }
                    >
                      {s.fields.map((f) => (
                        <FieldCard
                          key={f.id}
                          field={f}
                          answer={answers[f.id] ?? EMPTY_ANSWER}
                          onChange={(next) => setAnswer(f.id, next)}
                          error={(tried ? problems[f.id] : null) || serverProblems[String(f.id)] || null}
                          remark={f.correctionRemark || previous?.fieldRemarks[String(f.id)] || undefined}
                          testId={`form-field-${f.id}`}
                        />
                      ))}
                    </SectionBlock>
                  );
                })}
                {submitError && (
                  <p className="rounded-xl bg-red-50 px-3 py-2.5 text-[13px] text-red-700" role="alert">
                    {submitError}
                  </p>
                )}
                <div className="sticky bottom-0 -mx-5 -mb-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-white/95 px-5 py-3 backdrop-blur sm:-mx-6 sm:-mb-6 sm:px-6">
                  <p className="text-[12.5px] text-slate-500" data-testid="form-remaining">
                    {tried && remaining > 0
                      ? `${remaining} ${remaining === 1 ? "detail needs" : "details need"} your attention`
                      : `${fields.filter(answerable).length} ${fields.filter(answerable).length === 1 ? "detail" : "details"}`}
                  </p>
                  <button
                    type="button"
                    className={cn(PRIMARY_BUTTON, "max-sm:w-full")}
                    onClick={toReview}
                    data-testid="form-to-review"
                  >
                    Review
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {step === "review" && result && (
          <div className="space-y-5" data-testid="form-review">
            <p className="text-[14px] leading-relaxed text-slate-600">
              Please check before you send. HR checks each detail before it is saved to your record.
            </p>
            <div>
              <h2 className="mb-2 text-[15px] font-semibold text-slate-900">
                {sending.length ? `You are sending ${sending.length}` : "No new details"}
              </h2>
              {sending.length > 0 ? (
                <ul
                  className="divide-y divide-slate-100 rounded-xl border border-slate-200"
                  data-testid="form-review-sending"
                >
                  {sending.map((l) => (
                    <li
                      key={l.field.id}
                      className="flex flex-col gap-0.5 px-3 py-2.5 sm:flex-row sm:items-baseline sm:gap-3"
                    >
                      <span className="shrink-0 text-[12.5px] font-medium text-slate-500 sm:w-44">{l.field.label}</span>
                      <span className="min-w-0 break-words text-[15px] font-semibold text-slate-900">{l.text}</span>
                      {l.kind === "change" && (
                        <span className="text-[11.5px] font-semibold text-amber-700 sm:ml-auto">Change</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13.5px] text-slate-500">
                  You confirmed every detail as correct. Sending tells HR that your record is right.
                </p>
              )}
            </div>
            {confirmed.length > 0 && (
              <p className="flex items-center gap-2 text-[13.5px] text-emerald-800" data-testid="form-review-confirmed">
                <CheckCircle2 size={16} aria-hidden /> {confirmed.length}{" "}
                {confirmed.length === 1 ? "detail" : "details"} confirmed as correct
              </p>
            )}
            {submitError && (
              <p
                className="rounded-xl bg-red-50 px-3 py-2.5 text-[13px] text-red-700"
                role="alert"
                data-testid="form-submit-error"
              >
                {submitError}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => setStep("fields")}
                disabled={submitBusy}
                data-testid="form-back"
              >
                <ArrowLeft size={16} aria-hidden /> Back to edit
              </button>
              <button
                type="button"
                className={PRIMARY_BUTTON}
                onClick={send}
                disabled={submitBusy}
                data-testid="form-submit"
              >
                {submitBusy ? (
                  <Loader2 size={17} className="animate-spin" aria-hidden />
                ) : (
                  <CheckCircle2 size={17} aria-hidden />
                )}
                {submitBusy ? "Sending…" : "Send to HR"}
              </button>
            </div>
          </div>
        )}

        {step === "done" && (
          <div className="py-6 text-center" data-testid="form-done" role="status">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <CheckCircle2 size={30} aria-hidden />
            </span>
            <p className="mt-3 text-[18px] font-semibold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
              Thank you{result?.employee.name ? `, ${result.employee.name.split(" ")[0]}` : ""}
            </p>
            <p className="mx-auto mt-1.5 max-w-sm text-[14px] leading-relaxed text-slate-600">
              {sent?.message ||
                "Your details were sent to HR. HR checks each detail before it is saved to your record."}
            </p>
            {sent?.submissionId != null && (
              <p className="mt-3 text-[12.5px] text-slate-500" data-testid="form-reference">
                Reference: <span className="font-mono">#{sent.submissionId}</span>
              </p>
            )}
          </div>
        )}
      </div>
    </div>,
  );
}
