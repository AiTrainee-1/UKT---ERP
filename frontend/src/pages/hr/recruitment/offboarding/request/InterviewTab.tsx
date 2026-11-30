import { Lock, MessageSquareQuote } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import type { ExitInterview, ExitInterviewAnswers } from "@/lib/api-client/custom-hooks";
import { RATING_KEYS, RATING_LABEL, yesNo } from "../logic";
import { Detail } from "../parts";

/** Five dots, the given number filled. */
function Dots({ value }: { value: number | null | undefined }) {
  const n = value == null ? 0 : Math.round(value);
  return (
    <span className="inline-flex items-center gap-1" aria-label={value == null ? "No answer" : `${n} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <span
          key={i}
          className={i <= n ? "h-2.5 w-2.5 rounded-full bg-violet-500" : "h-2.5 w-2.5 rounded-full bg-slate-200"}
        />
      ))}
    </span>
  );
}

function Answers({ answers, labels }: { answers: ExitInterviewAnswers; labels: Record<string, string> }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="interview-answers">
      <ul className="space-y-2">
        {RATING_KEYS.map((k) => (
          <li key={k} className="flex items-center justify-between gap-3 text-sm" data-testid={`answer-rating-${k}`}>
            <span className="min-w-0 text-slate-700">{RATING_LABEL[k]}</span>
            <Dots value={answers.ratings?.[k]} />
          </li>
        ))}
      </ul>
      <dl className="grid gap-3 sm:grid-cols-2">
        <Detail label="Main reason for leaving" testId="answer-primary">
          {answers.primaryReasonLabel || answers.primaryReason}
        </Detail>
        <Detail label="Other reasons">{(answers.reasons ?? []).map((r) => labels[r] ?? r).join(", ")}</Detail>
        <Detail label="Would rejoin">{yesNo(answers.wouldRejoin)}</Detail>
        <Detail label="Would recommend the company">{yesNo(answers.wouldRecommend)}</Detail>
        <div className="sm:col-span-2">
          <Detail label="Suggestions for the company">{answers.suggestions}</Detail>
        </div>
      </dl>
    </div>
  );
}

/** The exit reasons' words (the server's constants.EXIT_REASONS), for the "Other reasons" line. */
export const EXIT_REASON_LABEL: Record<string, string> = {
  career_growth: "Career growth",
  higher_salary: "Better salary",
  relocation: "Relocation",
  higher_studies: "Higher studies",
  health: "Health",
  family: "Family reasons",
  work_environment: "Work environment",
  manager: "Reporting manager",
  work_life_balance: "Work-life balance",
  retirement: "Retirement",
  other: "Other",
};

/**
 * The exit interview (confidential, the owner): whether the form came back, and the answers only for a login with the
 * approval right to read exit feedback (the server leaves them out otherwise). Never a condition for salary or documents.
 */
export default function InterviewTab({ interview }: { interview: ExitInterview | null | undefined }) {
  return (
    <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5" data-testid="interview-tab">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
          <MessageSquareQuote size={15} className="text-[#006496]" aria-hidden /> Exit interview
        </h3>
        <span className="flex items-center gap-1 text-xs text-slate-500">
          <Lock size={12} aria-hidden /> Confidential
        </span>
      </div>
      {interview && !interview.enabled && !interview.submitted ? (
        <p className="text-sm text-slate-600" data-testid="interview-off">
          The exit interview is switched off in Settings.
        </p>
      ) : !interview || !interview.submitted ? (
        <p className="text-sm text-slate-600" data-testid="interview-pending">
          Not submitted yet. The form goes to the employee before the last working date (5 days before, by default).
        </p>
      ) : interview.answers ? (
        <>
          <p className="mb-3 text-xs text-slate-500">Submitted {formatWhen(interview.submittedAt)}</p>
          <Answers answers={interview.answers} labels={EXIT_REASON_LABEL} />
        </>
      ) : (
        <p className="text-sm text-slate-600" data-testid="interview-redacted">
          Submitted {formatWhen(interview.submittedAt)}. The answers are confidential: only HR with the approval right
          &quot;Read exit interview answers&quot; can open them. The Exit interview tab shows the totals.
        </p>
      )}
    </section>
  );
}
