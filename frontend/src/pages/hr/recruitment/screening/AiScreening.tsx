import {
  AlertTriangle,
  BrainCircuit,
  CheckCircle2,
  Cpu,
  Loader2,
  MinusCircle,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  careersErrorText,
  useRescreenCandidate,
  useScreeningAiStatus,
  type ScreeningAiStatus,
  type ScreeningCandidateWithAi,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { RowAction } from "@/pages/hr/settlement/table-kit";
import { ENGINE_LABEL, aiNote, aiPageNote, aiStateOf, blendText, recommendationLabel } from "./ai";

/** Which engine made the score: "Gemini AI" (violet) or "Local scorer" (grey); nothing for an older candidate. */
export function EngineBadge({ candidate, className }: { candidate: ScreeningCandidateWithAi; className?: string }) {
  if (!candidate.engine) return null;
  const gemini = candidate.engine === "gemini";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
        gemini ? "bg-violet-100 text-violet-700" : "bg-slate-100 text-slate-600",
        className,
      )}
      title={gemini && candidate.model ? `Scored with ${candidate.model}` : undefined}
      data-testid={`engine-badge-${candidate.id}`}
    >
      {gemini ? <BrainCircuit size={10} aria-hidden /> : <Cpu size={10} aria-hidden />}
      {ENGINE_LABEL[candidate.engine]}
    </span>
  );
}

function RecommendationChip({ candidate }: { candidate: ScreeningCandidateWithAi }) {
  const label = recommendationLabel(candidate.aiRecommendation);
  if (!label || !candidate.engine) return null;
  const tone =
    candidate.aiRecommendation === "shortlist"
      ? "bg-emerald-100 text-emerald-700"
      : candidate.aiRecommendation === "consider"
        ? "bg-amber-100 text-amber-700"
        : "bg-rose-100 text-rose-700";
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold", tone)}>
      {candidate.engine === "gemini" ? "AI suggests" : "Suggests"}: {label}
    </span>
  );
}

/**
 * The screening's reading of one resume: the AI's score next to the local one, the suggestion, the 2-3 sentence summary,
 * the strengths and the gaps (Gemini's, or the local scorer's own when Gemini was not used), which engine made the final
 * score, and a plain note when the AI was not used (off, fell back to the local scorer, or screened before AI screening
 * existed).
 */
export function AiInsights({
  candidate,
  status,
  testId = "ai-insights",
}: {
  candidate: ScreeningCandidateWithAi;
  status?: ScreeningAiStatus;
  testId?: string;
}) {
  const state = aiStateOf(candidate, status);
  const note = aiNote(candidate, status);
  const strengths = candidate.aiStrengths ?? [];
  const gaps = candidate.aiGaps ?? [];
  return (
    <div className="space-y-2.5 rounded-xl border border-violet-100 bg-violet-50/40 p-3" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-800">
          <Sparkles size={13} aria-hidden /> {state === "gemini" ? "AI screening" : "Screening summary"}
        </span>
        <EngineBadge candidate={candidate} />
        {state === "gemini" && candidate.aiScore != null && (
          <span
            className="inline-flex items-center rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-violet-700 ring-1 ring-violet-200"
            title={blendText(status) ?? undefined}
            data-testid="ai-score"
          >
            AI {Math.round(candidate.aiScore)}/100
            {candidate.localScore != null && ` · local ${Math.round(candidate.localScore)}`}
          </span>
        )}
        <RecommendationChip candidate={candidate} />
      </div>
      {candidate.aiSummary && state !== "before" && (
        <p className="text-xs leading-relaxed text-gray-700" data-testid="ai-summary">
          {candidate.aiSummary}
        </p>
      )}
      {state !== "before" && (strengths.length > 0 || gaps.length > 0) && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div>
            <p className="mb-1 text-[11px] font-semibold text-emerald-700">Strengths</p>
            {strengths.length === 0 ? (
              <p className="text-[11px] text-gray-400">None noted</p>
            ) : (
              <ul className="space-y-0.5" data-testid="ai-strengths">
                {strengths.map((s, i) => (
                  <li key={i} className="flex items-start gap-1 text-[11px] leading-snug text-gray-600">
                    <CheckCircle2 size={11} aria-hidden className="mt-0.5 shrink-0 text-emerald-500" /> {s}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="mb-1 text-[11px] font-semibold text-rose-700">Gaps</p>
            {gaps.length === 0 ? (
              <p className="text-[11px] text-gray-400">None noted</p>
            ) : (
              <ul className="space-y-0.5" data-testid="ai-gaps">
                {gaps.map((g, i) => (
                  <li key={i} className="flex items-start gap-1 text-[11px] leading-snug text-gray-600">
                    <MinusCircle size={11} aria-hidden className="mt-0.5 shrink-0 text-rose-400" /> {g}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {note && (
        <p
          className={cn(
            "flex items-start gap-1.5 rounded-lg px-2 py-1.5 text-[11px] leading-snug",
            state === "fallback" ? "bg-amber-50 text-amber-800" : "bg-white text-gray-500",
          )}
          data-testid="ai-note"
        >
          <AlertTriangle size={12} aria-hidden className="mt-px shrink-0" /> {note}
        </p>
      )}
      {state === "gemini" && candidate.redacted !== false && (
        <p className="text-[10px] text-gray-400">
          Phone, email, Aadhaar, PAN and address were removed before the resume was sent to the AI.
        </p>
      )}
    </div>
  );
}

/** One line under a pipeline card: the start of the AI's summary, or why there is none. */
export function AiSummaryLine({
  candidate,
  status,
}: {
  candidate: ScreeningCandidateWithAi;
  status?: ScreeningAiStatus;
}) {
  const state = aiStateOf(candidate, status);
  if (state === "gemini" && candidate.aiSummary)
    return (
      <p
        className="line-clamp-2 flex items-start gap-1 text-[11px] leading-snug text-gray-600"
        title={candidate.aiSummary}
        data-testid={`ai-line-${candidate.id}`}
      >
        <Sparkles size={11} aria-hidden className="mt-0.5 shrink-0 text-violet-500" />
        <span>{candidate.aiSummary}</span>
      </p>
    );
  const note = aiNote(candidate, status);
  if (!note) return null;
  return (
    <p
      className={cn("line-clamp-2 text-[11px] leading-snug", state === "fallback" ? "text-amber-700" : "text-gray-400")}
      data-testid={`ai-line-${candidate.id}`}
    >
      {note}
    </p>
  );
}

/**
 * "Re-screen with AI": runs the screening again on the stored resume. As an icon (the pipeline cards' actions) or a
 * labelled button (the single upload's result). Its accessible name says "Run", so a View-only lock disables it.
 */
export function RescreenButton({
  candidate,
  onDone,
  variant = "icon",
  disabled,
}: {
  candidate: ScreeningCandidateWithAi;
  onDone?: (updated: ScreeningCandidateWithAi) => void;
  variant?: "icon" | "button";
  disabled?: boolean;
}) {
  const { toast } = useToast();
  const rescreen = useRescreenCandidate();
  const name = candidate.candidateName ?? candidate.originalFilename;
  const blocked = disabled || !candidate.hasResume;
  const run = () =>
    rescreen.mutate(candidate.id, {
      onSuccess: (updated) => {
        const usedAi = updated.engine === "gemini";
        toast({
          title: `${name} re-screened`,
          description: usedAi
            ? `Scored with Gemini AI: ${updated.matchScore != null ? `${Math.round(updated.matchScore)}/100` : "done"}.`
            : updated.aiFallbackReason?.trim() || "The AI could not be used, so the local score was used.",
          variant: usedAi ? "default" : "destructive",
        });
        onDone?.(updated);
      },
      onError: (err) =>
        toast({
          title: "Could not re-screen",
          description: careersErrorText(err, "Please try again in a moment."),
          variant: "destructive",
        }),
    });
  const title = candidate.hasResume
    ? "Re-screen with AI"
    : "The resume file was removed, so it cannot be screened again";
  if (variant === "button")
    return (
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={run}
        disabled={blocked || rescreen.isPending}
        aria-label={`Run the screening of ${name} again with AI`}
        title={title}
        data-testid={`rescreen-${candidate.id}`}
      >
        {rescreen.isPending ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Re-screen with
        AI
      </Button>
    );
  return (
    <RowAction
      label={title}
      icon={<RefreshCw size={14} />}
      color="violet"
      onClick={run}
      busy={rescreen.isPending}
      disabled={blocked}
      testId={`rescreen-${candidate.id}`}
      aria={`Run the screening of ${name} again with AI`}
    />
  );
}

/** The page's note when AI screening is off, cannot run, or used up today's limit (nothing while it runs normally, or
 *  for a login that may not read the settings). */
export function AiPageNote({ status }: { status: ScreeningAiStatus | undefined }) {
  const note = aiPageNote(status);
  if (!note) return null;
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-sm",
        note.tone === "off"
          ? "bg-slate-50 text-slate-600 ring-1 ring-slate-200"
          : "bg-amber-50 text-amber-800 ring-1 ring-amber-200",
      )}
      data-testid="ai-page-note"
    >
      {note.tone === "off" ? (
        <Cpu size={16} aria-hidden className="mt-0.5 shrink-0" />
      ) : (
        <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0" />
      )}
      <span>{note.text}</span>
    </div>
  );
}

/** The AI status for the page (re-exported so the page imports one place). */
export const useAiStatus = useScreeningAiStatus;
