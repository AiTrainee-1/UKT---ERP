import { useState } from "react";
import { CheckCircle2, Download, FileSignature, Loader2, XCircle } from "lucide-react";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  acknowledgePortalLetter,
  fetchPortalLetterPdf,
  onboardingErrorText,
  type OnboardingPortalState,
  type PortalLanguage,
  type PortalLetter,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { TextField } from "./fields";
import { portalDate, type Translate } from "./i18n";

function LetterCard({
  letter,
  token,
  session,
  t,
  language,
  candidateName,
  onChanged,
  onExpired,
}: {
  letter: PortalLetter;
  token: string;
  session: string;
  t: Translate;
  language: PortalLanguage;
  candidateName: string;
  onChanged: (state: OnboardingPortalState) => void;
  onExpired: () => void;
}) {
  const [mode, setMode] = useState<"accept" | "decline" | null>(null);
  const [name, setName] = useState("");
  const [remark, setRemark] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<"download" | "save" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const refused = (err: unknown, fallback: string) => {
    if (err instanceof ApiError && err.status === 401) return onExpired();
    setProblem(onboardingErrorText(err, fallback));
  };

  const download = async () => {
    setProblem(null);
    setBusy("download");
    try {
      const blob = await fetchPortalLetterPdf(token, session, letter.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(letter.refNo || letter.title).replace(/[\\/]/g, "-")}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      refused(err, t("ackFailed"));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setShow(true);
    setProblem(null);
    if (name.trim().length < 3) return;
    if (mode === "decline" && remark.trim().length < 3) return;
    setBusy("save");
    try {
      const state = await acknowledgePortalLetter(token, session, letter.id, {
        accepted: mode === "accept",
        name: name.trim(),
        ...(remark.trim() ? { remark: remark.trim() } : {}),
      });
      setMode(null);
      onChanged(state);
    } catch (err) {
      refused(err, t("ackFailed"));
    } finally {
      setBusy(null);
    }
  };

  const pending = letter.requiresAck && letter.ackStatus === "pending";
  return (
    <li className="rounded-2xl border border-slate-200 bg-white p-3.5 sm:p-4" data-testid={`letter-${letter.id}`}>
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#006496]/10 text-[#006496]">
          <FileSignature size={20} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-slate-900">{letter.title}</p>
          <p className="text-xs text-slate-500">
            <span className="font-mono">{letter.refNo}</span> · {portalDate(letter.issuedAt, language)}
          </p>
          <p
            className={cn(
              "mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold",
              letter.ackStatus === "accepted"
                ? "bg-emerald-50 text-emerald-700"
                : letter.ackStatus === "declined"
                  ? "bg-red-50 text-red-700"
                  : pending
                    ? "bg-amber-50 text-amber-800"
                    : "bg-slate-100 text-slate-600",
            )}
            data-testid={`letter-${letter.id}-status`}
          >
            {letter.ackStatus === "accepted" ? (
              <>
                <CheckCircle2 size={12} aria-hidden />{" "}
                {t("acceptedOn", { date: portalDate(letter.acknowledgedAt ?? null, language) })}
              </>
            ) : letter.ackStatus === "declined" ? (
              <>
                <XCircle size={12} aria-hidden />{" "}
                {t("declinedOn", { date: portalDate(letter.acknowledgedAt ?? null, language) })}
              </>
            ) : pending ? (
              t("waitingAck")
            ) : (
              t("forInfo")
            )}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void download()}
          disabled={busy !== null}
          className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 sm:flex-none"
          data-testid={`letter-${letter.id}-download`}
        >
          {busy === "download" ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} aria-hidden />}
          {t("download")}
        </button>
        {pending && mode === null && (
          <>
            <button
              type="button"
              onClick={() => {
                setMode("accept");
                setName(candidateName);
                setShow(false);
              }}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white hover:bg-emerald-700 sm:flex-none"
              data-testid={`letter-${letter.id}-accept`}
            >
              <CheckCircle2 size={15} aria-hidden /> {t("accept")}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("decline");
                setName("");
                setShow(false);
              }}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-red-600 hover:bg-red-50 sm:flex-none"
              data-testid={`letter-${letter.id}-decline`}
            >
              <XCircle size={15} aria-hidden /> {t("decline")}
            </button>
          </>
        )}
      </div>
      {mode && (
        <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3" data-testid={`letter-${letter.id}-form`}>
          <TextField
            label={t("typeName")}
            value={name}
            onChange={setName}
            error={show && name.trim().length < 3 ? t("nameRequired") : null}
            autoComplete="name"
            testId={`letter-${letter.id}-name`}
          />
          {mode === "decline" && (
            <TextField
              label={t("declineReason")}
              value={remark}
              onChange={setRemark}
              error={show && remark.trim().length < 3 ? t("reasonRequired") : null}
              testId={`letter-${letter.id}-remark`}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy !== null}
              className={cn(
                "inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-60",
                mode === "accept" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700",
              )}
              data-testid={`letter-${letter.id}-save`}
            >
              {busy === "save" && <Loader2 size={15} className="animate-spin" />}
              {mode === "accept" ? t("confirmAccept") : t("confirmDecline")}
            </button>
            <button
              type="button"
              onClick={() => setMode(null)}
              className="inline-flex min-h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold text-slate-600 hover:bg-slate-100"
            >
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-600">
          {problem}
        </p>
      )}
    </li>
  );
}

/** Company documents: each letter HR issued, Download PDF, and Accept / Decline signed with the typed full name. */
export default function CompanyDocsStep({
  letters,
  t,
  ...rest
}: {
  letters: PortalLetter[];
  token: string;
  session: string;
  t: Translate;
  language: PortalLanguage;
  candidateName: string;
  onChanged: (state: OnboardingPortalState) => void;
  onExpired: () => void;
}) {
  return (
    <div className="space-y-4" data-testid="company-documents">
      <p className="text-sm text-slate-600">{letters.length ? t("lettersIntro") : t("noLetters")}</p>
      <ul className="space-y-3">
        {letters.map((l) => (
          <LetterCard key={l.id} letter={l} t={t} {...rest} />
        ))}
      </ul>
    </div>
  );
}
