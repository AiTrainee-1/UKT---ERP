// Resume Screening's AI additions (Phase 4, 2026-11-30): what a screened candidate's AI fields say, in words. Pure, so they
// are tested without the page. The server (recruitment_plus/screening_ai.py) writes a summary, strengths and gaps for
// every screening: Gemini's when it read the resume, else the local scorer's own; `aiFallbackReason` is its sentence for
// why Gemini was not used ("... so the local score was used.").
import type {
  ScreeningAiRecommendation,
  ScreeningAiStatus,
  ScreeningCandidateWithAi,
} from "@/lib/api-client/custom-hooks";

/** How a candidate was scored:
 *  - "gemini": the AI read the (redacted) resume and its score is blended with the local one;
 *  - "fallback": AI screening was on, but this resume was scored locally (no answer in time, the daily limit, ...);
 *  - "off": AI screening was switched off, so the local scorer alone;
 *  - "local": scored locally, and why is not known to this login;
 *  - "before": screened before AI screening existed (no engine recorded). */
export type AiState = "gemini" | "fallback" | "off" | "local" | "before";

const SWITCHED_OFF = /switched off/i;

export function aiStateOf(c: ScreeningCandidateWithAi, status?: ScreeningAiStatus): AiState {
  if (c.engine === "gemini") return "gemini";
  if (c.engine === "local") {
    if (c.aiFallbackReason) return SWITCHED_OFF.test(c.aiFallbackReason) ? "off" : "fallback";
    if (!status) return "local";
    return status.enabled ? "fallback" : "off";
  }
  return "before";
}

export const ENGINE_LABEL: Record<"gemini" | "local", string> = { gemini: "Gemini AI", local: "Local scorer" };

const RECOMMENDATION: Record<ScreeningAiRecommendation, string> = {
  shortlist: "Shortlist",
  consider: "Consider",
  reject: "Not a fit",
};

/** "Shortlist", "Consider", "Not a fit" (the suggestion; HR decides). */
export const recommendationLabel = (r: ScreeningAiRecommendation | null | undefined): string | null =>
  r ? (RECOMMENDATION[r] ?? null) : null;

/** The sentence under a candidate that was not scored by the AI (null when it was): the server's own reason first. */
export function aiNote(c: ScreeningCandidateWithAi, status?: ScreeningAiStatus): string | null {
  const state = aiStateOf(c, status);
  const reason = c.aiFallbackReason?.trim();
  switch (state) {
    case "gemini":
      return null;
    case "fallback":
      return `${reason || "The AI could not be used for this resume, so the local score was used."} Re-screen with AI to try again.`;
    case "off":
      return reason || "AI screening is off: this score is the local scorer's alone.";
    case "local":
      return reason || "Scored by the local scorer only.";
    case "before":
      return "Screened before AI screening was added. Re-screen with AI to get a summary, strengths and gaps.";
  }
}

/** The page's note about AI screening as a whole (null when it is on and can run). */
export function aiPageNote(status: ScreeningAiStatus | undefined): { tone: "off" | "warn"; text: string } | null {
  if (!status) return null;
  if (!status.enabled)
    return {
      tone: "off",
      text: "AI screening is off. Resumes are scored by the local scorer only (skills, experience, education and location). Switch it on in Recruitment settings, Recruitment tab.",
    };
  if (!status.configured)
    return {
      tone: "warn",
      text: "AI screening is on, but the Gemini key is not set on the server, so resumes are scored by the local scorer only.",
    };
  if (status.dailyLimit > 0 && status.usedToday != null && status.usedToday >= status.dailyLimit)
    return {
      tone: "warn",
      text: `Today's AI limit (${status.dailyLimit} resumes) is used up. New resumes are scored by the local scorer until midnight.`,
    };
  return null;
}

/** "Blended: 60% AI, 40% local" for the score's tooltip. */
export function blendText(status: ScreeningAiStatus | undefined): string | null {
  if (!status) return null;
  const ai = Math.round(Math.min(1, Math.max(0, status.weight)) * 100);
  return `Final score: ${ai}% the AI's score, ${100 - ai}% the local score`;
}
