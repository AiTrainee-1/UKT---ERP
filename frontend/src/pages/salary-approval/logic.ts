// The salary approval link page's rules, apart from the screen so they can be tested on their own.

import { ApiError } from "@/lib/api-client/custom-fetch";
import type { LinkState, SalaryApprovalData } from "./api";

export type LinkProblem = {
  kind: "invalid" | "expired" | "revoked" | "unavailable";
  title: string;
  text: string;
  hint?: string;
};

/** Why the link does not open, in plain words. */
export function linkProblem(error: unknown): LinkProblem {
  if (error instanceof ApiError) {
    const code = (error.data as { code?: unknown } | null)?.code;
    if (code === "link_expired") {
      return {
        kind: "expired",
        title: "This link has expired",
        text: "The approval link works for a limited time only and that time is over.",
        hint: "Ask HR to send it again: a new link will reach you by email and WhatsApp.",
      };
    }
    if (code === "link_revoked") {
      return {
        kind: "revoked",
        title: "This link was replaced",
        text: "HR sent a newer link for this request, or closed it. This one no longer works.",
        hint: "Please use the latest message you received.",
      };
    }
    if (error.status === 404 || code === "link_invalid") {
      return {
        kind: "invalid",
        title: "This link is not valid",
        text: "Check that the whole address was copied from the message.",
      };
    }
  }
  return {
    kind: "unavailable",
    title: "The request could not be opened",
    text: "The server could not be reached. Check your connection and try again.",
  };
}

/** Refusals of a decision that mean the page itself changed (decided, cancelled, finalized): read it again. */
export function decisionReloads(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const code = (error.data as { code?: unknown } | null)?.code;
  return code === "link_used" || code === "not_pending" || code === "period_finalized" || error.status === 410;
}

export const STATE_TEXT: Record<LinkState, { label: string; tone: "warning" | "success" | "danger" | "neutral" }> = {
  open: { label: "Waiting for your decision", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  applied: { label: "Approved and in effect", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  cancelled: { label: "Cancelled by HR", tone: "neutral" },
  used: { label: "Already decided", tone: "neutral" },
};

/** What happened, once the request is no longer waiting: one sentence for the page. */
export function outcomeText(data: SalaryApprovalData): string | null {
  const r = data.request;
  const by = r.decidedBy ?? "the approver";
  switch (data.state) {
    case "approved":
      return `Approved by ${by}. The new ${r.kind === "production" ? "rate" : "salary"} takes effect from ${r.effectiveFromLabel ?? "the effective date"}.`;
    case "applied":
      return `Approved by ${by} and now in effect.`;
    case "rejected":
      return `Rejected by ${by}. The ${r.kind === "production" ? "rate" : "salary"} stays as it is.`;
    case "cancelled":
      return "HR cancelled this request. Nothing changes and nothing is needed from you.";
    case "used":
      return "This link was already used to decide the request.";
    default:
      return null;
  }
}

export const REMARK_MIN = 3;

/** Why a rejection cannot be sent yet, or null. */
export const rejectProblem = (note: string): string | null =>
  note.trim().length < REMARK_MIN ? `Write the reason for rejecting (at least ${REMARK_MIN} characters).` : null;
