import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Cloud,
  CloudOff,
  Languages,
  Loader2,
  Lock,
  LogOut,
  PartyPopper,
  Send,
} from "lucide-react";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "@/components/hr-automation/portal/PortalShell";
import type { PortalGateContext } from "@/components/hr-automation/portal/OtpGate";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  onboardingErrorReasons,
  onboardingErrorText,
  onboardingPortalKey,
  savePortalLanguage,
  savePortalSection,
  submitPortal,
  useOnboardingPortalState,
  type OnboardingPortalState,
  type PortalLanguage,
  type PortalSaveResult,
  type SectionKey,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import CompanyDocsStep from "./CompanyDocsStep";
import DocumentsStep from "./DocumentsStep";
import {
  BankStep,
  ContactStep,
  EducationStep,
  EmergencyStep,
  ExperienceStep,
  PersonalStep,
  StatutoryStep,
  type StepProps,
} from "./FormSteps";
import { portalDate, translator, type PortalStringKey, type Translate } from "./i18n";
import {
  COMPANY_STEP,
  correctionsFor,
  draftsOf,
  missingItems,
  sectionBody,
  sectionOf,
  stepEditable,
  stepProblems,
  visibleSteps,
  type Drafts,
  type StepKey,
} from "./logic";

type SaveState = "idle" | "saving" | "saved" | "partial" | "error" | "locked";

const AUTOSAVE_MS = 800;

const isExpired = (err: unknown) => err instanceof ApiError && err.status === 401;
const isLocked = (err: unknown) => err instanceof ApiError && err.status === 423;

const stepLabel = (t: Translate, key: StepKey) => t(`step_${key}` as PortalStringKey);

/** The "Saved" line next to the step: what the auto-save is doing. */
function SaveIndicator({ state, t }: { state: SaveState; t: Translate }) {
  if (state === "idle") return null;
  const map = {
    saving: { icon: <Loader2 size={13} className="animate-spin" />, text: t("saving"), tone: "text-slate-500" },
    saved: { icon: <Cloud size={13} />, text: t("saved"), tone: "text-emerald-700" },
    partial: { icon: <CircleAlert size={13} />, text: t("savePartial"), tone: "text-amber-700" },
    error: { icon: <CloudOff size={13} />, text: t("saveFailed"), tone: "text-red-600" },
    locked: { icon: <Lock size={13} />, text: t("locked"), tone: "text-amber-700" },
  } as const;
  const m = map[state];
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-xs font-semibold", m.tone)}
      role="status"
      data-testid="save-state"
      data-state={state}
    >
      {m.icon} {m.text}
    </span>
  );
}

function LanguageSwitch({
  value,
  onChange,
  offered,
  t,
}: {
  value: PortalLanguage;
  onChange: (l: PortalLanguage) => void;
  offered: PortalLanguage[];
  t: Translate;
}) {
  const choices = (
    [
      ["en", "English"],
      ["ta", "தமிழ்"],
    ] as const
  ).filter(([code]) => offered.includes(code));
  if (choices.length < 2) return null;
  return (
    <div
      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-0.5"
      role="radiogroup"
      aria-label={t("language")}
    >
      <Languages size={14} className="ml-1.5 text-slate-400" aria-hidden />
      {choices.map(([code, label]) => (
        <button
          key={code}
          type="button"
          role="radio"
          aria-checked={value === code}
          onClick={() => onChange(code)}
          className={cn(
            "min-h-9 rounded-lg px-2.5 text-xs font-semibold transition-colors",
            value === code ? "bg-[#006496] text-white" : "text-slate-600 hover:text-slate-900",
          )}
          data-testid={`lang-${code}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** The confirmation after submitting (and the first screen of a later visit while HR checks). */
function Done({
  title,
  text,
  onBack,
  backLabel,
}: {
  title: string;
  text: string;
  onBack: () => void;
  backLabel: string;
}) {
  return (
    <div className="space-y-4 py-4 text-center" data-testid="portal-done">
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
        <PartyPopper size={26} aria-hidden />
      </div>
      <h2 className="text-xl font-bold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
        {title}
      </h2>
      <p className="mx-auto max-w-md text-sm text-slate-600">{text}</p>
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
        data-testid="done-back"
      >
        {backLabel}
      </button>
    </div>
  );
}

/** The first step to open: the first one to correct, the company documents once there are letters, else the start. */
function firstStep(state: OnboardingPortalState): StepKey {
  const steps = visibleSteps(state).map((s) => s.key);
  if ((state.corrections ?? []).length > 0) {
    const fix = steps.find((k) => correctionsFor(state, k).length > 0);
    if (fix) return fix;
  }
  if (state.submitted && steps.includes(COMPANY_STEP)) return COMPANY_STEP;
  if (state.submitted) return "review";
  return steps[0] ?? "personal";
}

/** The server's per-field errors of an auto-save, kept per section; a field the candidate edits again drops its error. */
type ServerErrors = Partial<Record<SectionKey, Record<string, string>>>;

/**
 * The candidate's portal behind the code gate (the owner's "Employee Onboarding", mobile first): the welcome with the
 * onboarding number, the language switch (English / Tamil, kept on the server), the step bar, one step at a time with
 * Previous / Save & continue, auto-save a moment after typing stops ("Saved"; a field the server could not take is marked
 * with its sentence), the documents with the camera, Review & submit, the confirmation, read-only after submitting with
 * only HR's correction items open (and their reasons), and the company documents to download and accept. Every change
 * answers the whole state, which replaces the page's copy.
 */
export default function PortalApp({ token, ctx }: { token: string; ctx: PortalGateContext }) {
  const queryClient = useQueryClient();
  const { session, expire, logout } = ctx;
  const query = useOnboardingPortalState(token, session);
  const state = query.data;
  const [language, setLanguage] = useState<PortalLanguage | null>(null);
  const lang: PortalLanguage = language ?? state?.candidate.language ?? "en";
  const t = useMemo(() => translator(lang), [lang]);

  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const draftsRef = useRef<Drafts | null>(null);
  const timers = useRef<Partial<Record<SectionKey, ReturnType<typeof setTimeout>>>>({});
  const pending = useRef<Set<SectionKey>>(new Set());
  const inflight = useRef(0);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [serverErrors, setServerErrors] = useState<ServerErrors>({});
  const [step, setStep] = useState<StepKey | null>(null);
  const [shown, setShown] = useState<Partial<Record<StepKey, boolean>>>({});
  const [view, setView] = useState<"form" | "done" | null>(null);
  const [justSubmitted, setJustSubmitted] = useState<"submitted" | "resubmitted" | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitProblem, setSubmitProblem] = useState<{ text: string; reasons: string[] } | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  // the session ended on the server: back to the code gate
  useEffect(() => {
    if (query.isError && isExpired(query.error)) expire();
  }, [query.isError, query.error, expire]);

  // the server's values fill the drafts, except a section with edits still waiting to be saved
  useEffect(() => {
    if (!state) return;
    const fresh = draftsOf(state);
    const current = draftsRef.current;
    const next = current
      ? (Object.fromEntries(
          (Object.keys(fresh) as SectionKey[]).map((k) => [k, pending.current.has(k) ? current[k] : fresh[k]]),
        ) as Drafts)
      : fresh;
    draftsRef.current = next;
    setDrafts(next);
    setStep((s) => s ?? firstStep(state));
    setView(
      (v) =>
        v ?? (state.submitted && !(state.corrections ?? []).length && !(state.letters ?? []).length ? "done" : "form"),
    );
  }, [state]);

  /** Every change answers the whole state: it replaces the page's copy (no second request). */
  const accept = useCallback(
    (next: OnboardingPortalState | null | undefined) => {
      if (next && typeof next === "object" && "candidate" in next) {
        queryClient.setQueryData(onboardingPortalKey(token, session), next);
      }
    },
    [queryClient, token, session],
  );

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: onboardingPortalKey(token, session) }),
    [queryClient, token, session],
  );

  const saveNow = useCallback(
    async (key: SectionKey) => {
      const timer = timers.current[key];
      if (timer) clearTimeout(timer);
      delete timers.current[key];
      pending.current.delete(key);
      if (!draftsRef.current) return;
      inflight.current += 1;
      setSaveState("saving");
      try {
        const result: PortalSaveResult = await savePortalSection(
          token,
          session,
          key,
          sectionBody(key, draftsRef.current),
        );
        inflight.current -= 1;
        const errors = result?.errors ?? {};
        setServerErrors((e) => ({ ...e, [key]: errors }));
        accept(result);
        if (inflight.current === 0 && pending.current.size === 0)
          setSaveState(Object.keys(errors).length ? "partial" : "saved");
      } catch (err) {
        inflight.current -= 1;
        if (isExpired(err)) return expire();
        if (isLocked(err)) {
          setSaveState("locked");
          void refresh();
          return;
        }
        // kept as waiting: the next change or step retries it
        pending.current.add(key);
        setSaveState("error");
      }
    },
    [token, session, expire, refresh, accept],
  );

  const flush = useCallback(async () => {
    const keys = [...pending.current];
    await Promise.all(keys.map((k) => saveNow(k)));
  }, [saveNow]);

  // leaving the tab (a phone locking, switching apps) saves what is waiting
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    document.addEventListener("visibilitychange", onHide);
    const pendingTimers = timers.current;
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      for (const timer of Object.values(pendingTimers)) if (timer) clearTimeout(timer);
    };
  }, [flush]);

  const update: StepProps["update"] = useCallback(
    (section, next) => {
      if (!draftsRef.current) return;
      const merged = { ...draftsRef.current, [section]: next } as Drafts;
      draftsRef.current = merged;
      setDrafts(merged);
      const key = section as SectionKey;
      pending.current.add(key);
      const timer = timers.current[key];
      if (timer) clearTimeout(timer);
      timers.current[key] = setTimeout(() => void saveNow(key), AUTOSAVE_MS);
      setSaveState("saving");
    },
    [saveNow],
  );

  const changeLanguage = (next: PortalLanguage) => {
    setLanguage(next);
    savePortalLanguage(token, session, next)
      .then(accept)
      .catch((err) => {
        if (isExpired(err)) expire();
      });
  };

  if (query.isLoading || (state && (!drafts || !step || !view))) {
    return (
      <PortalShell company={ctx.info.company} portalName={t("portalName")} wide>
        <div className={cn(PORTAL_CARD, "space-y-3 p-6")} data-testid="portal-state-loading">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </PortalShell>
    );
  }
  if (query.isError || !state || !drafts || !step || !view) {
    return (
      <PortalShell company={ctx.info.company} portalName={t("portalName")} wide>
        <div className={cn(PORTAL_CARD, "space-y-3 p-7 text-center")} role="alert" data-testid="portal-state-error">
          <AlertTriangle size={24} className="mx-auto text-rose-500" aria-hidden />
          <p className="text-sm text-slate-700">
            {isExpired(query.error) ? t("sessionExpired") : onboardingErrorText(query.error, t("loadFailed"))}
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="inline-flex min-h-11 items-center rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700"
          >
            {t("retry")}
          </button>
        </div>
      </PortalShell>
    );
  }

  const steps = visibleSteps(state);
  const index = Math.max(
    0,
    steps.findIndex((s) => s.key === step),
  );
  const current = steps[index]?.key ?? "personal";
  const editable = stepEditable(state, current);
  const problems = stepProblems(current, drafts);
  const showing = !!shown[current];
  const section = sectionOf(current);
  const fromServer = (section && serverErrors[section]) || {};
  // the page's own check first (in the candidate's language), else the server's sentence for a field it did not take
  const err = (field: string) =>
    showing && problems[field] ? t(problems[field]) : editable && fromServer[field] ? fromServer[field] : null;
  const corrections = state.corrections ?? [];
  const inCorrection = corrections.length > 0;
  const percent = Math.round(((index + 1) / steps.length) * 100);
  const name = state.candidate.name;

  const go = async (to: StepKey) => {
    await flush();
    setStep(to);
    setSubmitProblem(null);
    topRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  const next = async () => {
    if (editable && Object.keys(problems).length > 0) {
      setShown((s) => ({ ...s, [current]: true }));
      return;
    }
    const to = steps[index + 1]?.key;
    if (to) await go(to);
  };

  const missing = missingItems(state, drafts);
  const submit = async () => {
    setSubmitProblem(null);
    setSubmitting(true);
    try {
      await flush();
      const result = await submitPortal(token, session);
      setJustSubmitted(inCorrection ? "resubmitted" : "submitted");
      setConfirmed(false);
      setView("done");
      accept(result);
    } catch (err) {
      if (isExpired(err)) return expire();
      setSubmitProblem({ text: onboardingErrorText(err, t("submitFailed")), reasons: onboardingErrorReasons(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const stepProps: StepProps = { drafts, update, err, disabled: !editable, t };
  const body: Record<StepKey, ReactNode> = {
    personal: <PersonalStep {...stepProps} />,
    contact: <ContactStep {...stepProps} />,
    emergency: <EmergencyStep {...stepProps} />,
    education: <EducationStep {...stepProps} />,
    experience: <ExperienceStep {...stepProps} />,
    bank: <BankStep {...stepProps} />,
    statutory: <StatutoryStep {...stepProps} />,
    documents: (
      <DocumentsStep
        documents={state.documents ?? []}
        corrections={corrections}
        token={token}
        session={session}
        t={t}
        onChanged={accept}
        onExpired={expire}
        showMissing={showing}
      />
    ),
    review: (
      <div className="space-y-4" data-testid="review-step">
        <p className="text-sm text-slate-600">{t("reviewIntro")}</p>
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
          {steps
            .filter((s) => s.key !== "review" && s.key !== COMPANY_STEP)
            .map((s) => {
              const m = missing.find((x) => x.step === s.key);
              const locked = !stepEditable(state, s.key) && s.key !== "documents";
              return (
                <li key={s.key}>
                  <button
                    type="button"
                    onClick={() => void go(s.key)}
                    className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50"
                    data-testid={`review-${s.key}`}
                    data-missing={m ? "true" : "false"}
                  >
                    {m ? (
                      <CircleAlert size={18} className="shrink-0 text-amber-500" aria-hidden />
                    ) : (
                      <CheckCircle2 size={18} className="shrink-0 text-emerald-500" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-slate-900">{stepLabel(t, s.key)}</span>
                      {m && (
                        <span className="block text-xs text-amber-700">
                          {m.labels.length ? m.labels.join(", ") : t("fixFirst")}
                        </span>
                      )}
                    </span>
                    {locked && <Lock size={14} className="shrink-0 text-slate-400" aria-label={t("locked")} />}
                    <ChevronRight size={16} className="shrink-0 text-slate-400" aria-hidden />
                  </button>
                </li>
              );
            })}
        </ul>
        {missing.length === 0 ? (
          <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-700" data-testid="review-all-done">
            <Check size={15} aria-hidden /> {t("allDone")}
          </p>
        ) : (
          <p className="text-sm font-medium text-amber-700" data-testid="review-missing">
            {t("missingTitle")}: {missing.map((m) => stepLabel(t, m.step)).join(", ")}
          </p>
        )}
        {(!state.submitted || inCorrection) && (
          <>
            <label className="flex min-h-11 items-start gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 accent-[#006496]"
                data-testid="review-confirm"
              />
              <span>{t("confirmTrue")}</span>
            </label>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!confirmed || missing.length > 0 || submitting}
              className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-base font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              data-testid="review-submit"
            >
              {submitting ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} aria-hidden />}
              {submitting ? t("submitting") : inCorrection ? t("resubmit") : t("submit")}
            </button>
          </>
        )}
        {submitProblem && (
          <div
            role="alert"
            className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
            data-testid="submit-problem"
          >
            <p>{submitProblem.text}</p>
            {submitProblem.reasons.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                {submitProblem.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    ),
    [COMPANY_STEP]: (
      <CompanyDocsStep
        letters={state.letters ?? []}
        token={token}
        session={session}
        t={t}
        language={lang}
        candidateName={name}
        onChanged={accept}
        onExpired={expire}
      />
    ),
  };

  const hr = state.hrContact;
  const hrLine = hr ? [hr.name, hr.phone, hr.email].filter((v) => v && v.trim()).join(", ") : "";
  const stepCorrections = correctionsFor(state, current).filter((c) => c.kind === "section");

  return (
    <PortalShell
      company={ctx.info.company}
      portalName={t("portalName")}
      wide
      footer={hrLine ? t("contactHr", { who: hrLine }) : undefined}
    >
      <div ref={topRef} className={cn(PORTAL_CARD, "overflow-hidden")} data-testid="onboarding-portal" data-lang={lang}>
        <div className="space-y-3 border-b border-slate-100 p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1
                className="text-lg font-bold text-slate-900 sm:text-xl"
                style={{ fontFamily: PORTAL_HEADING_FONT }}
                data-testid="portal-welcome"
              >
                {t("welcome", { name })}
              </h1>
              <p className="text-xs text-slate-500">
                {t("refLine", { ref: state.candidate.refNo })} · {state.candidate.designation} ·{" "}
                {state.candidate.department}
              </p>
              <p className="text-xs text-slate-500">
                {t("joiningOn", { date: portalDate(state.candidate.expectedJoiningDate, lang) })}
                {state.candidate.deadline && !state.submitted
                  ? ` · ${t("submitBy", { date: portalDate(state.candidate.deadline, lang) })}`
                  : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LanguageSwitch value={lang} onChange={changeLanguage} offered={state.languages ?? ["en", "ta"]} t={t} />
              {session && (
                <button
                  type="button"
                  onClick={() => void flush().then(logout)}
                  className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  data-testid="portal-logout"
                >
                  <LogOut size={13} aria-hidden /> {t("signOut")}
                </button>
              )}
            </div>
          </div>

          {view === "form" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-700" data-testid="portal-step-of">
                  {t("stepOf", { n: index + 1, total: steps.length })} · {stepLabel(t, current)}
                </span>
                <span className="flex items-center gap-3">
                  <SaveIndicator state={saveState} t={t} />
                  <span className="text-slate-500">{t("through", { p: percent })}</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden>
                <div
                  className="h-full rounded-full bg-[#006496] transition-all"
                  style={{ width: `${percent}%` }}
                  data-testid="portal-progress"
                />
              </div>
              <ol className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" aria-label={stepLabel(t, current)}>
                {steps.map((s, i) => {
                  const fix = correctionsFor(state, s.key).length > 0;
                  const done = ["verified", "submitted", "complete"].includes(s.server?.status ?? "");
                  return (
                    <li key={s.key}>
                      <button
                        type="button"
                        onClick={() => void go(s.key)}
                        className={cn(
                          "flex h-9 min-w-9 items-center justify-center rounded-full px-2 text-xs font-bold transition-colors",
                          s.key === current
                            ? "bg-[#006496] text-white"
                            : fix
                              ? "bg-amber-100 text-amber-800 ring-1 ring-amber-300"
                              : done
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                        )}
                        aria-current={s.key === current ? "step" : undefined}
                        aria-label={stepLabel(t, s.key)}
                        title={stepLabel(t, s.key)}
                        data-testid={`dot-${s.key}`}
                      >
                        {s.key === COMPANY_STEP ? "✓" : i + 1}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </div>

        <div className="space-y-4 p-4 sm:p-6">
          {view === "done" ? (
            <Done
              title={justSubmitted === "resubmitted" ? t("resubmittedTitle") : t("submittedTitle")}
              text={t("submittedText")}
              onBack={() => {
                setView("form");
                setStep(firstStep(state));
              }}
              backLabel={t("backToForm")}
            />
          ) : (
            <>
              {inCorrection ? (
                <div
                  className="rounded-2xl bg-amber-50 p-3.5 text-sm text-amber-900 ring-1 ring-amber-200"
                  data-testid="portal-corrections"
                >
                  <p className="font-bold">{t("correctionTitle")}</p>
                  {state.correctionMessage && <p className="mt-1 whitespace-pre-line">{state.correctionMessage}</p>}
                  <ul className="mt-1.5 space-y-1">
                    {corrections.map((c) => (
                      <li key={`${c.kind}-${c.key}`}>
                        <b>{c.label}:</b> {c.reason}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-xs">
                    {state.correctionDeadline
                      ? `${t("correctionDeadline", { date: portalDate(state.correctionDeadline, lang) })} `
                      : ""}
                    {t("correctionOnly")}
                  </p>
                </div>
              ) : state.readOnly ? (
                <p
                  className="flex items-center gap-2 rounded-2xl bg-slate-50 p-3 text-sm text-slate-700"
                  data-testid="portal-readonly"
                >
                  <Lock size={15} className="shrink-0 text-slate-400" aria-hidden /> {t("readOnlyNote")}
                </p>
              ) : (
                index === 0 && <p className="text-sm text-slate-600">{t("intro")}</p>
              )}

              <h2
                className="text-base font-bold text-slate-900 sm:text-lg"
                style={{ fontFamily: PORTAL_HEADING_FONT }}
                data-testid="portal-step-title"
              >
                {stepLabel(t, current)}
              </h2>
              {stepCorrections.length > 0 && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900" data-testid="step-correction">
                  <b>{t("correctionHere")}:</b> {stepCorrections.map((c) => c.reason).join(" ")}
                </p>
              )}
              {!editable &&
                current !== "documents" &&
                current !== "review" &&
                current !== COMPANY_STEP &&
                !state.readOnly && (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700" data-testid="step-locked">
                    <Lock size={13} aria-hidden /> {t("locked")}
                  </p>
                )}
              <div data-testid={`step-${current}`}>{body[current]}</div>
              {showing && Object.keys(problems).length > 0 && (
                <p role="alert" className="text-sm font-medium text-red-600" data-testid="step-fix-first">
                  {t("fixFirst")}
                </p>
              )}

              <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4">
                <button
                  type="button"
                  onClick={() => void go(steps[index - 1].key)}
                  disabled={index === 0}
                  className="inline-flex min-h-11 items-center gap-1 rounded-xl px-3 text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:invisible"
                  data-testid="portal-prev"
                >
                  <ChevronLeft size={16} aria-hidden /> {t("previous")}
                </button>
                {index < steps.length - 1 && (
                  <button
                    type="button"
                    onClick={() => void next()}
                    className="inline-flex min-h-11 items-center gap-1 rounded-xl bg-[#006496] px-4 text-sm font-semibold text-white hover:bg-[#004f78]"
                    data-testid="portal-next"
                  >
                    {steps[index + 1]?.key === "review" ? t("goReview") : t("next")}{" "}
                    <ChevronRight size={16} aria-hidden />
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </PortalShell>
  );
}
