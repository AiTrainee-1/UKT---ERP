import { useEffect, useState } from "react";
import { CheckCircle2, Download, Loader2, Lock, Plus, Send, Trash2 } from "lucide-react";
import {
  fetchExitDocumentPdf,
  raiseExitQuery,
  requestExitWithdrawal,
  saveExitContact,
  saveExitHandover,
  submitExitInterview,
  type ExitPortalState,
  type ExitRatingKey,
  type HandoverItemStatus,
  type OffboardingHandoverItem,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { exitDate, type ExitLanguage, type ExitStringKey, type ExitTranslate } from "./i18n";
import {
  CLEARANCE_TONE,
  INPUT,
  PRIMARY_BUTTON,
  PortalField,
  PortalPill,
  SECONDARY_BUTTON,
  inr,
  isExpired,
  portalErrorText,
  saveBlob,
} from "./parts";

/** What every section gets: the state, the words, and the way to hand a new state (or an ended session) back. */
export type SectionProps = {
  state: ExitPortalState;
  token: string;
  session: string;
  t: ExitTranslate;
  lang: ExitLanguage;
  onState: (next: ExitPortalState) => void;
  onExpired: () => void;
};

/** Runs a portal call: the new state on success, the ended session back to the gate, the server's sentence otherwise. */
async function run(
  props: Pick<SectionProps, "onState" | "onExpired">,
  call: () => Promise<ExitPortalState>,
  setProblem: (p: string | null) => void,
  fallback: string,
): Promise<ExitPortalState | null> {
  setProblem(null);
  try {
    const next = await call();
    props.onState(next);
    return next;
  } catch (err) {
    if (isExpired(err)) props.onExpired();
    else setProblem(portalErrorText(err, fallback));
    return null;
  }
}

function Problem({ text, testId }: { text: string | null; testId?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid={testId}>
      {text}
    </p>
  );
}

function Done({ text, testId }: { text: string; testId?: string }) {
  return (
    <p
      className="flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800"
      data-testid={testId}
    >
      <CheckCircle2 size={15} aria-hidden /> {text}
    </p>
  );
}

const daysUntil = (iso: string | null, today = new Date()): number | null => {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const end = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((end - now) / 86_400_000);
};

// ── Resignation status ──

export function StatusSection(props: SectionProps) {
  const { state, t, lang, token, session } = props;
  const r = state.resignation;
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const stateWord = (s: string | null) =>
    t(`state_${s && ["approved", "rejected", "pending", "skipped"].includes(s) ? s : "waiting"}` as ExitStringKey);
  const stateTone = (s: string | null) =>
    s === "approved" ? "green" : s === "rejected" ? "red" : s === "pending" ? "amber" : "grey";
  return (
    <div className="space-y-4" data-testid="section-status">
      <div className="rounded-2xl bg-slate-50 p-4">
        <p className="text-xs text-slate-500">{t("stageNow")}</p>
        <p className="text-lg font-bold text-slate-900" data-testid="status-stage">
          {r.stageLabel}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          {t("refLine", { ref: r.refNo })} · {t("submittedOn", { date: exitDate(r.submittedOn, lang) })}
        </p>
        {r.reason && (
          <p className="mt-2 text-sm text-slate-700">
            <span className="font-semibold">{t("reason")}:</span> {r.reason}
          </p>
        )}
      </div>
      {r.approvals.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold text-slate-600">{t("approvals")}</p>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200" data-testid="status-approvals">
            {r.approvals.map((a, i) => (
              <li key={`${a.label}-${i}`} className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-900">
                    {a.label.replace(/\bHODs?\b/g, "Department Head")}
                  </span>
                  {a.at && <span className="block text-xs text-slate-500">{exitDate(a.at.slice(0, 10), lang)}</span>}
                </span>
                <PortalPill tone={stateTone(a.state)}>{stateWord(a.state)}</PortalPill>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.acceptedAt && (
        <p className="text-sm text-slate-700">{t("acceptedOn", { date: exitDate(r.acceptedAt.slice(0, 10), lang) })}</p>
      )}
      {r.separatedAt && (
        <p className="text-sm text-slate-700">
          {t("separatedOn", { date: exitDate(r.separatedAt.slice(0, 10), lang) })}
        </p>
      )}
      {r.withdrawalRequested ? (
        <Done text={t("withdrawSent")} testId="withdraw-sent" />
      ) : (
        r.canRequestWithdrawal && (
          <details className="rounded-2xl border border-slate-200 p-4" data-testid="withdraw-box">
            <summary className="cursor-pointer text-sm font-semibold text-slate-800">{t("withdrawTitle")}</summary>
            <div className="mt-3 space-y-3">
              <p className="text-xs text-slate-500">{t("withdrawHint")}</p>
              <PortalField label={t("withdrawReason")} htmlFor="withdraw-reason">
                <textarea
                  id="withdraw-reason"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={cn(INPUT, "py-2")}
                  data-testid="withdraw-reason"
                />
              </PortalField>
              <Problem text={problem} testId="withdraw-error" />
              <button
                type="button"
                className={SECONDARY_BUTTON}
                disabled={busy || reason.trim().length < 3}
                onClick={async () => {
                  setBusy(true);
                  await run(
                    props,
                    () => requestExitWithdrawal(token, session, reason.trim()),
                    setProblem,
                    t("saveFailed"),
                  );
                  setBusy(false);
                }}
                data-testid="withdraw-send"
              >
                {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {t("withdrawSend")}
              </button>
            </div>
          </details>
        )
      )}
    </div>
  );
}

// ── Notice period ──

export function NoticeSection({ state, t, lang }: SectionProps) {
  const r = state.resignation;
  const left = daysUntil(r.lastWorkingDate);
  const total = r.noticeDays ?? null;
  const served = total != null && left != null ? Math.max(0, total - Math.max(0, left)) : null;
  const percent =
    total && served != null ? Math.min(100, Math.round((served / total) * 100)) : left != null && left <= 0 ? 100 : 0;
  return (
    <div className="space-y-4" data-testid="section-notice">
      <div className="rounded-2xl bg-slate-50 p-4">
        <p className="text-xs text-slate-500">{t("lwd")}</p>
        <p className="text-2xl font-black text-slate-900" data-testid="notice-lwd">
          {exitDate(r.lastWorkingDate, lang)}
        </p>
        <div className="mt-1">
          <PortalPill tone={r.lwdConfirmed ? "green" : "amber"}>
            {r.lwdConfirmed ? t("lwdConfirmed") : t("lwdNotConfirmed")}
          </PortalPill>
        </div>
      </div>
      {total != null && <p className="text-sm text-slate-700">{t("noticeDays", { n: total })}</p>}
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden>
        <div className="h-full rounded-full bg-[#006496]" style={{ width: `${percent}%` }} />
      </div>
      <p className="text-sm font-semibold text-slate-800" data-testid="notice-left">
        {left == null ? "—" : left <= 0 ? t("lastDayReached") : t("daysLeft", { n: left })}
      </p>
      {r.requestedLwd && r.requestedLwd !== r.lastWorkingDate && (
        <p className="text-xs text-slate-500">{t("requestedLwd", { date: exitDate(r.requestedLwd, lang) })}</p>
      )}
    </div>
  );
}

// ── Handover ──

export function HandoverSection(props: SectionProps) {
  const { state, t, lang, token, session } = props;
  const h = state.handover;
  const [summary, setSummary] = useState(h.summary ?? "");
  const [items, setItems] = useState<OffboardingHandoverItem[]>(h.items ?? []);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setSummary(h.summary ?? "");
    setItems(h.items ?? []);
  }, [h.summary, h.items]);
  const statuses: HandoverItemStatus[] = h.itemStatuses?.length
    ? h.itemStatuses
    : ["pending", "handed_over", "not_applicable"];
  const editable = h.editable;
  const setItem = (i: number, patch: Partial<OffboardingHandoverItem>) =>
    setItems((list) => list.map((it, j) => (j === i ? { ...it, ...patch } : it)));

  if (!state.resignation.accepted)
    return (
      <p className="text-sm text-slate-600" data-testid="section-handover">
        {t("handoverClosed")}
      </p>
    );

  return (
    <div className="space-y-4" data-testid="section-handover">
      <p className="text-sm text-slate-600">{t("handoverIntro")}</p>
      {!editable && (
        <p
          className="flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900"
          data-testid="handover-locked"
        >
          <Lock size={14} aria-hidden /> {t("handoverLocked")}
        </p>
      )}
      <PortalField label={t("handoverSummary")} htmlFor="ho-summary">
        <textarea
          id="ho-summary"
          rows={4}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          disabled={!editable}
          className={cn(INPUT, "py-2")}
          data-testid="ho-summary"
        />
      </PortalField>
      <div className="space-y-2">
        <p className="text-xs font-semibold text-slate-600">{t("handoverItems")}</p>
        {items.map((it, i) => (
          <div key={i} className="space-y-2 rounded-2xl border border-slate-200 p-3" data-testid={`ho-item-${i}`}>
            <input
              value={it.item}
              onChange={(e) => setItem(i, { item: e.target.value })}
              disabled={!editable}
              placeholder={t("item")}
              aria-label={t("item")}
              className={INPUT}
            />
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                value={it.handedTo}
                onChange={(e) => setItem(i, { handedTo: e.target.value })}
                disabled={!editable}
                placeholder={t("handedTo")}
                aria-label={t("handedTo")}
                className={INPUT}
              />
              <select
                value={it.status}
                onChange={(e) => setItem(i, { status: e.target.value as HandoverItemStatus })}
                disabled={!editable}
                aria-label={t("itemStatus")}
                className={INPUT}
              >
                {statuses.map((s) => (
                  <option key={s} value={s}>
                    {t(`item_${s}` as ExitStringKey)}
                  </option>
                ))}
              </select>
            </div>
            {editable && (
              <button
                type="button"
                onClick={() => setItems((list) => list.filter((_, j) => j !== i))}
                className="inline-flex min-h-9 items-center gap-1 text-xs font-semibold text-red-600"
              >
                <Trash2 size={13} aria-hidden /> {t("removeItem")}
              </button>
            )}
          </div>
        ))}
        {editable && (
          <button
            type="button"
            onClick={() => setItems((list) => [...list, { item: "", handedTo: "", status: "pending" }])}
            className={SECONDARY_BUTTON}
            data-testid="ho-add"
          >
            <Plus size={15} /> {t("addItem")}
          </button>
        )}
      </div>
      {h.submittedAt && (
        <p className="text-xs text-slate-500">
          {t("handoverSaved", { date: exitDate(h.submittedAt.slice(0, 10), lang) })}
        </p>
      )}
      <Problem text={problem} testId="ho-error" />
      {saved && <Done text={t("saved")} testId="ho-saved" />}
      {editable && (
        <button
          type="button"
          className={cn(PRIMARY_BUTTON, "w-full sm:w-auto")}
          disabled={busy}
          onClick={async () => {
            const clean = items
              .filter((i) => i.item.trim())
              .map((i) => ({ ...i, item: i.item.trim(), handedTo: i.handedTo.trim() }));
            if (!summary.trim() && clean.length === 0) {
              setProblem(t("handoverEmpty"));
              return;
            }
            setBusy(true);
            setSaved(false);
            const next = await run(
              props,
              () => saveExitHandover(token, session, { summary: summary.trim(), items: clean }),
              setProblem,
              t("saveFailed"),
            );
            setBusy(false);
            if (next) setSaved(true);
          }}
          data-testid="ho-save"
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} {t("saveHandover")}
        </button>
      )}
    </div>
  );
}

// ── Clearance ──

export function ClearanceSection({ state, t }: SectionProps) {
  const c = state.clearance;
  return (
    <div className="space-y-4" data-testid="section-clearance">
      <p className="text-sm text-slate-600">{t("clearanceIntro")}</p>
      {c.total === 0 ? (
        <p className="text-sm text-slate-500">{t("noClearance")}</p>
      ) : (
        <>
          <p className="text-sm font-semibold text-slate-800" data-testid="clearance-progress">
            {t("clearanceProgress", { done: c.cleared, total: c.total })}
          </p>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden>
            <div className="h-full rounded-full bg-emerald-500" style={{ width: `${c.percent}%` }} />
          </div>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
            {c.items.map((it, i) => (
              <li
                key={`${it.label}-${i}`}
                className="flex min-h-12 items-center justify-between gap-3 px-3.5 py-2.5"
                data-testid={`clearance-${i}`}
              >
                <span className="text-sm text-slate-900">{it.label}</span>
                <PortalPill tone={CLEARANCE_TONE[it.status] ?? "grey"}>
                  {t(`clear_${it.status}` as ExitStringKey)}
                </PortalPill>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

// ── Exit interview ──

const RATING_WORDS: Record<ExitRatingKey, { en: string; ta: string }> = {
  overall: { en: "Overall experience at the company", ta: "நிறுவனத்தில் ஒட்டுமொத்த அனுபவம்" },
  environment: { en: "Work environment", ta: "பணிச்சூழல்" },
  manager: { en: "Relationship with your reporting manager", ta: "உங்கள் மேலாளருடனான உறவு" },
  salary: { en: "Salary and benefits", ta: "சம்பளம் மற்றும் சலுகைகள்" },
  growth: { en: "Career growth opportunities", ta: "தொழில் வளர்ச்சி வாய்ப்புகள்" },
  balance: { en: "Work-life balance", ta: "பணி-வாழ்க்கை சமநிலை" },
  support: { en: "HR and management support", ta: "HR மற்றும் நிர்வாக ஆதரவு" },
};

const REASON_WORDS: Record<string, string> = {
  career_growth: "தொழில் வளர்ச்சி",
  higher_salary: "அதிக சம்பளம்",
  relocation: "இடமாற்றம்",
  higher_studies: "உயர் கல்வி",
  health: "உடல்நலம்",
  family: "குடும்பக் காரணங்கள்",
  work_environment: "பணிச்சூழல்",
  manager: "மேலாளர்",
  work_life_balance: "பணி-வாழ்க்கை சமநிலை",
  retirement: "ஓய்வு",
  other: "மற்றவை",
};

export type InterviewDraft = {
  ratings: Partial<Record<ExitRatingKey, number>>;
  primaryReason: string;
  reasons: string[];
  suggestions: string;
  wouldRejoin: boolean | null;
  wouldRecommend: boolean | null;
};

export const EMPTY_INTERVIEW: InterviewDraft = {
  ratings: {},
  primaryReason: "",
  reasons: [],
  suggestions: "",
  wouldRejoin: null,
  wouldRecommend: null,
};

/** The form's own checks (the server checks again): every rating 1-5, a main reason. */
export function interviewProblems(
  draft: InterviewDraft,
  keys: readonly ExitRatingKey[],
): { ratings?: true; reason?: true } {
  const out: { ratings?: true; reason?: true } = {};
  if (keys.some((k) => !draft.ratings[k] || draft.ratings[k]! < 1 || draft.ratings[k]! > 5)) out.ratings = true;
  if (!draft.primaryReason) out.reason = true;
  return out;
}

function YesNo({
  value,
  onChange,
  label,
  testId,
  t,
}: {
  value: boolean | null;
  onChange: (v: boolean) => void;
  label: string;
  testId: string;
  t: ExitTranslate;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium text-slate-800">{label}</p>
      <div className="flex gap-2" role="radiogroup" aria-label={label}>
        {([true, false] as const).map((v) => (
          <button
            key={String(v)}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={cn(
              "min-h-11 min-w-20 rounded-xl border px-3 text-sm font-semibold",
              value === v
                ? "border-[#006496] bg-[#006496] text-white"
                : "border-slate-300 text-slate-700 hover:bg-slate-50",
            )}
            data-testid={`${testId}-${v ? "yes" : "no"}`}
          >
            {v ? t("yes") : t("no")}
          </button>
        ))}
      </div>
    </div>
  );
}

export function InterviewSection(props: SectionProps) {
  const { state, t, lang, token, session } = props;
  const iv = state.interview;
  const [draft, setDraft] = useState<InterviewDraft>(EMPTY_INTERVIEW);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keys = (
    iv.ratings?.length ? iv.ratings.map((r) => r.key) : (Object.keys(RATING_WORDS) as ExitRatingKey[])
  ) as ExitRatingKey[];
  const label = (key: ExitRatingKey, fallback?: string) =>
    (lang === "ta" ? RATING_WORDS[key]?.ta : fallback || RATING_WORDS[key]?.en) ?? key;
  const reasonLabel = (key: string, fallback: string) => (lang === "ta" ? (REASON_WORDS[key] ?? fallback) : fallback);
  const problems = interviewProblems(draft, keys);

  if (!iv.enabled)
    return (
      <p className="text-sm text-slate-600" data-testid="section-interview">
        {t("interviewOff")}
      </p>
    );
  if (iv.submitted)
    return (
      <div data-testid="section-interview">
        <Done
          text={t("interviewDone", { date: exitDate(iv.submittedAt?.slice(0, 10) ?? null, lang) })}
          testId="interview-done"
        />
      </div>
    );
  if (!iv.available)
    return (
      <p className="text-sm text-slate-600" data-testid="section-interview">
        {t("interviewNotYet")}
      </p>
    );

  return (
    <div className="space-y-5" data-testid="section-interview">
      <p className="text-sm text-slate-600">{t("interviewIntro")}</p>
      <p
        className="flex items-start gap-1.5 rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-600"
        data-testid="interview-confidential"
      >
        <Lock size={13} className="mt-0.5 shrink-0" aria-hidden /> {iv.confidentialNote}
      </p>
      <div className="space-y-4">
        <p className="text-xs text-slate-500">{t("rateHint")}</p>
        {keys.map((k) => {
          const server = iv.ratings?.find((r) => r.key === k);
          return (
            <div key={k} className="space-y-1.5" data-testid={`rate-${k}`}>
              <p className="text-sm font-medium text-slate-800">{label(k, server?.label)}</p>
              <div className="flex gap-1.5" role="radiogroup" aria-label={label(k, server?.label)}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={draft.ratings[k] === n}
                    onClick={() => setDraft((d) => ({ ...d, ratings: { ...d.ratings, [k]: n } }))}
                    className={cn(
                      "h-11 w-11 rounded-xl border text-sm font-bold",
                      draft.ratings[k] === n
                        ? "border-[#006496] bg-[#006496] text-white"
                        : (draft.ratings[k] ?? 0) >= n
                          ? "border-sky-200 bg-sky-50 text-sky-800"
                          : "border-slate-300 text-slate-600 hover:bg-slate-50",
                    )}
                    data-testid={`rate-${k}-${n}`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
        {tried && problems.ratings && (
          <p role="alert" className="text-xs font-medium text-red-600">
            {t("rateAll")}
          </p>
        )}
      </div>
      <PortalField
        label={t("primaryReason")}
        htmlFor="iv-primary"
        error={tried && problems.reason ? t("chooseReason") : null}
      >
        <select
          id="iv-primary"
          value={draft.primaryReason}
          onChange={(e) => setDraft((d) => ({ ...d, primaryReason: e.target.value }))}
          className={INPUT}
          data-testid="iv-primary"
        >
          <option value="">{t("choose")}</option>
          {iv.reasons.map((r) => (
            <option key={r.key} value={r.key}>
              {reasonLabel(r.key, r.label)}
            </option>
          ))}
        </select>
      </PortalField>
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-slate-600">{t("otherReasons")}</p>
        <div className="flex flex-wrap gap-1.5">
          {iv.reasons
            .filter((r) => r.key !== draft.primaryReason)
            .map((r) => {
              const on = draft.reasons.includes(r.key);
              return (
                <button
                  key={r.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setDraft((d) => ({
                      ...d,
                      reasons: on ? d.reasons.filter((x) => x !== r.key) : [...d.reasons, r.key],
                    }))
                  }
                  className={cn(
                    "min-h-9 rounded-full border px-3 text-xs font-semibold",
                    on ? "border-[#006496] bg-sky-50 text-[#006496]" : "border-slate-300 text-slate-600",
                  )}
                  data-testid={`iv-reason-${r.key}`}
                >
                  {reasonLabel(r.key, r.label)}
                </button>
              );
            })}
        </div>
      </div>
      <PortalField label={t("suggestions")} htmlFor="iv-suggestions">
        <textarea
          id="iv-suggestions"
          rows={4}
          value={draft.suggestions}
          onChange={(e) => setDraft((d) => ({ ...d, suggestions: e.target.value }))}
          className={cn(INPUT, "py-2")}
          data-testid="iv-suggestions"
        />
      </PortalField>
      <YesNo
        value={draft.wouldRejoin}
        onChange={(v) => setDraft((d) => ({ ...d, wouldRejoin: v }))}
        label={t("wouldRejoin")}
        testId="iv-rejoin"
        t={t}
      />
      <YesNo
        value={draft.wouldRecommend}
        onChange={(v) => setDraft((d) => ({ ...d, wouldRecommend: v }))}
        label={t("wouldRecommend")}
        testId="iv-recommend"
        t={t}
      />
      <Problem text={problem} testId="iv-error" />
      <button
        type="button"
        className={cn(PRIMARY_BUTTON, "w-full sm:w-auto")}
        disabled={busy}
        onClick={async () => {
          setTried(true);
          if (problems.ratings || problems.reason) return;
          setBusy(true);
          await run(
            props,
            () =>
              submitExitInterview(token, session, {
                ratings: draft.ratings as Record<ExitRatingKey, number>,
                primaryReason: draft.primaryReason,
                reasons: draft.reasons,
                suggestions: draft.suggestions.trim(),
                wouldRejoin: draft.wouldRejoin,
                wouldRecommend: draft.wouldRecommend,
              }),
            setProblem,
            t("saveFailed"),
          );
          setBusy(false);
        }}
        data-testid="iv-submit"
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {t("submitInterview")}
      </button>
    </div>
  );
}

// ── Personal contact ──

const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;

export function ContactSection(props: SectionProps) {
  const { state, t, token, session } = props;
  const c = state.contact;
  const [email, setEmail] = useState(c.personalEmail ?? "");
  const [phone, setPhone] = useState(c.personalPhone ?? "");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(c.pendingEmail ?? null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [saved, setSaved] = useState(false);
  const emailProblem = email.trim() && !EMAIL_RE.test(email.trim()) ? t("badEmail") : null;
  const digits = phone.replace(/\D/g, "");
  const phoneProblem = phone.trim() && digits.length < 10 ? t("badPhone") : null;

  const save = async () => {
    setTried(true);
    setSaved(false);
    if (emailProblem || phoneProblem) return;
    setBusy(true);
    setProblem(null);
    try {
      const body: { personalEmail?: string; personalPhone?: string } = {};
      if (phone.trim() !== (c.personalPhone ?? "")) body.personalPhone = phone.trim();
      if (email.trim() && email.trim().toLowerCase() !== (c.personalEmail ?? "").toLowerCase())
        body.personalEmail = email.trim();
      if (!body.personalEmail && !body.personalPhone && email.trim() && !c.verified) body.personalEmail = email.trim();
      const next = await saveExitContact(token, session, body);
      props.onState(next);
      if (next.contactResult?.codeSent) setSentTo(next.contactResult.email ?? email.trim());
      else setSaved(true);
    } catch (err) {
      if (isExpired(err)) props.onExpired();
      else setProblem(portalErrorText(err, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (!/^\d{6}$/.test(code)) return;
    setBusy(true);
    const next = await run(props, () => saveExitContact(token, session, { code }), setProblem, t("saveFailed"));
    setBusy(false);
    if (next) {
      setSentTo(null);
      setCode("");
      setSaved(true);
    }
  };

  return (
    <div className="space-y-4" data-testid="section-contact">
      <p className="text-sm text-slate-600">{t("contactIntro")}</p>
      <PortalField label={t("personalEmail")} htmlFor="ct-email" error={tried ? emailProblem : null}>
        <input
          id="ct-email"
          type="email"
          inputMode="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={INPUT}
          data-testid="ct-email"
        />
      </PortalField>
      <div>
        <PortalPill tone={c.verified ? "green" : "amber"} testId="ct-verified">
          {c.verified ? t("verified") : t("notVerified")}
        </PortalPill>
      </div>
      <PortalField label={t("personalPhone")} htmlFor="ct-phone" error={tried ? phoneProblem : null}>
        <input
          id="ct-phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className={INPUT}
          data-testid="ct-phone"
        />
      </PortalField>
      <Problem text={problem} testId="ct-error" />
      {saved && <Done text={t("contactSaved")} testId="ct-saved" />}
      {sentTo ? (
        <div className="space-y-3 rounded-2xl border border-sky-200 bg-sky-50 p-4" data-testid="ct-code-box">
          <p className="text-sm text-sky-900">{t("codeSentTo", { email: sentTo })}</p>
          <PortalField label={t("code")} htmlFor="ct-code">
            <input
              id="ct-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className={cn(INPUT, "text-center text-lg tracking-[0.4em]")}
              data-testid="ct-code"
            />
          </PortalField>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            disabled={busy || code.length !== 6}
            onClick={verify}
            data-testid="ct-verify"
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} {t("verify")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={cn(PRIMARY_BUTTON, "w-full sm:w-auto")}
          disabled={busy}
          onClick={save}
          data-testid="ct-save"
        >
          {busy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />} {t("saveContact")}
        </button>
      )}
    </div>
  );
}

// ── Final settlement ──

export function SettlementSection({ state, t, lang }: SectionProps) {
  const s = state.settlement;
  if (!s.visible)
    return (
      <div className="space-y-3" data-testid="section-settlement">
        <p className="text-sm text-slate-600">{t("settlementIntro")}</p>
        <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-700" data-testid="settlement-wait">
          {t("settlementWait", { status: s.statusLabel })}
        </p>
        {s.wagesDueDate && (
          <p className="text-xs text-slate-500">{t("wagesDue", { date: exitDate(s.wagesDueDate, lang) })}</p>
        )}
      </div>
    );
  const earnings = (s.items ?? []).filter((i) => i.kind === "earning");
  const deductions = (s.items ?? []).filter((i) => i.kind === "deduction");
  const list = (rows: typeof earnings, title: string, testId: string) => (
    <div>
      <p className="mb-1.5 text-xs font-semibold text-slate-600">{title}</p>
      <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200" data-testid={testId}>
        {rows.map((i, n) => (
          <li key={`${i.label}-${n}`} className="flex min-h-11 items-center justify-between gap-3 px-3.5 py-2">
            <span className="text-sm text-slate-800">{i.label}</span>
            <span className="text-sm font-semibold tabular-nums text-slate-900">{inr(i.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div className="space-y-4" data-testid="section-settlement">
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-emerald-50 p-3 text-emerald-800">
          <p className="text-[11px]">{t("earnings")}</p>
          <p className="text-sm font-black tabular-nums">{inr(s.totals?.earnings)}</p>
        </div>
        <div className="rounded-2xl bg-amber-50 p-3 text-amber-800">
          <p className="text-[11px]">{t("deductions")}</p>
          <p className="text-sm font-black tabular-nums">{inr(s.totals?.deductions)}</p>
        </div>
        <div className="rounded-2xl bg-sky-50 p-3 text-sky-800">
          <p className="text-[11px]">{t("netPayable")}</p>
          <p className="text-sm font-black tabular-nums" data-testid="settlement-net">
            {inr(s.totals?.net)}
          </p>
        </div>
      </div>
      {earnings.length > 0 && list(earnings, t("earnings"), "settlement-earnings")}
      {deductions.length > 0 && list(deductions, t("deductions"), "settlement-deductions")}
      {s.paidAt && (
        <Done
          text={`${t("paidOn", { date: exitDate(s.paidAt.slice(0, 10), lang) })}${s.paymentMode ? ` · ${s.paymentMode}` : ""}${s.paymentRef ? ` · ${s.paymentRef}` : ""}`}
          testId="settlement-paid"
        />
      )}
    </div>
  );
}

// ── My documents ──

export function DocumentsSection(props: SectionProps) {
  const { state, t, lang, token, session } = props;
  const [busy, setBusy] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (state.documents.length === 0)
    return (
      <p className="text-sm text-slate-600" data-testid="section-documents">
        {t("noDocuments")}
      </p>
    );
  return (
    <div className="space-y-3" data-testid="section-documents">
      <Problem text={problem} testId="doc-error" />
      <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200">
        {state.documents.map((d) => (
          <li
            key={d.id}
            className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3"
            data-testid={`doc-${d.id}`}
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-slate-900">{d.title}</span>
              <span className="block text-xs text-slate-500">
                <span className="font-mono">{d.refNo}</span> ·{" "}
                {t("issuedOn", { date: exitDate(d.issuedAt?.slice(0, 10) ?? null, lang) })}
              </span>
            </span>
            <button
              type="button"
              className={SECONDARY_BUTTON}
              disabled={busy === d.id}
              onClick={async () => {
                setBusy(d.id);
                setProblem(null);
                try {
                  const blob = await fetchExitDocumentPdf(token, session, d.id);
                  saveBlob(blob, `${(d.refNo || d.title).replace(/[\\/]/g, "-")}.pdf`);
                } catch (err) {
                  if (isExpired(err)) props.onExpired();
                  else setProblem(portalErrorText(err, t("saveFailed")));
                } finally {
                  setBusy(null);
                }
              }}
              data-testid={`doc-download-${d.id}`}
            >
              {busy === d.id ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} {t("download")}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Raise a query ──

export function QuerySection(props: SectionProps) {
  const { state, t, lang, token, session } = props;
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  return (
    <div className="space-y-4" data-testid="section-query">
      <p className="text-sm text-slate-600">{t("queryIntro")}</p>
      <PortalField
        label={t("subject")}
        htmlFor="q-subject"
        error={tried && !subject.trim() ? t("querySubjectMissing") : null}
      >
        <input
          id="q-subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={200}
          className={INPUT}
          data-testid="q-subject"
        />
      </PortalField>
      <PortalField
        label={t("message")}
        htmlFor="q-message"
        error={tried && !message.trim() ? t("queryMessageMissing") : null}
      >
        <textarea
          id="q-message"
          rows={5}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className={cn(INPUT, "py-2")}
          data-testid="q-message"
        />
      </PortalField>
      <Problem text={problem} testId="q-error" />
      {sent && <Done text={t("querySent")} testId="q-sent" />}
      <button
        type="button"
        className={cn(PRIMARY_BUTTON, "w-full sm:w-auto")}
        disabled={busy}
        onClick={async () => {
          setTried(true);
          setSent(false);
          if (!subject.trim() || !message.trim()) return;
          setBusy(true);
          const next = await run(
            props,
            () => raiseExitQuery(token, session, { subject: subject.trim(), message: message.trim() }),
            setProblem,
            t("saveFailed"),
          );
          setBusy(false);
          if (next) {
            setSent(true);
            setSubject("");
            setMessage("");
            setTried(false);
          }
        }}
        data-testid="q-send"
      >
        {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {t("sendQuery")}
      </button>
      {state.queries.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-semibold text-slate-600">{t("earlierQueries")}</p>
          <ul className="space-y-1" data-testid="q-earlier">
            {state.queries.map((q, i) => (
              <li key={i} className="text-xs text-slate-600">
                {q.subject} · {exitDate(q.sentAt?.slice(0, 10) ?? null, lang)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
