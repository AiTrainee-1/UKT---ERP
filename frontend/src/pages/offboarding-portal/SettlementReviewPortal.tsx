import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Loader2, LogOut, ThumbsDown, ThumbsUp } from "lucide-react";
import { OtpGate, type PortalGateContext } from "@/components/hr-automation/portal/OtpGate";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "@/components/hr-automation/portal/PortalShell";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SETTLEMENT_REVIEW_PURPOSE,
  decideSettlementReview,
  settlementReviewKey,
  useSettlementReviewState,
  type OffboardingDecision,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { exitDate } from "./i18n";
import { INPUT, PRIMARY_BUTTON, PortalField, SECONDARY_BUTTON, inr, isExpired, portalErrorText } from "./parts";

function ReviewApp({ token, ctx }: { token: string; ctx: PortalGateContext }) {
  const queryClient = useQueryClient();
  const { session, expire, logout } = ctx;
  const query = useSettlementReviewState(token, session);
  const [comment, setComment] = useState("");
  const [tried, setTried] = useState<OffboardingDecision | null>(null);
  const [busy, setBusy] = useState<OffboardingDecision | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<OffboardingDecision | null>(null);
  const state = query.data;
  const ended = query.isError && isExpired(query.error);
  useEffect(() => {
    if (ended) expire();
  }, [ended, expire]);

  if (query.isLoading)
    return (
      <PortalShell company={ctx.info.company} portalName="Settlement review" wide>
        <div className={cn(PORTAL_CARD, "space-y-3 p-6")} data-testid="review-loading">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-40 w-full" />
        </div>
      </PortalShell>
    );
  if (query.isError || !state)
    return (
      <PortalShell company={ctx.info.company} portalName="Settlement review" wide>
        <div className={cn(PORTAL_CARD, "space-y-3 p-7 text-center")} role="alert" data-testid="review-error">
          <AlertTriangle size={24} className="mx-auto text-rose-500" aria-hidden />
          <p className="text-sm text-slate-700">
            {portalErrorText(query.error, "The settlement could not be loaded.")}
          </p>
          <button type="button" onClick={() => void query.refetch()} className={SECONDARY_BUTTON}>
            Try again
          </button>
        </div>
      </PortalShell>
    );

  const s = state.settlement;
  const emp = state.employee;
  const items = s.items ?? [];
  const decide = async (decision: OffboardingDecision) => {
    setTried(decision);
    if (decision === "reject" && comment.trim().length < 3) return;
    setBusy(decision);
    setProblem(null);
    try {
      const next = await decideSettlementReview(token, session, { decision, comment: comment.trim() });
      queryClient.setQueryData(settlementReviewKey(token, session), next);
      setDone(decision);
    } catch (err) {
      if (isExpired(err)) expire();
      else setProblem(portalErrorText(err, "Your decision could not be saved. Please try again."));
    } finally {
      setBusy(null);
    }
  };
  const list = (kind: "earning" | "deduction", title: string) => {
    const rows = items.filter((i) => i.kind === kind);
    if (rows.length === 0) return null;
    return (
      <div>
        <p className="mb-1.5 text-xs font-semibold text-slate-600">{title}</p>
        <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200" data-testid={`review-${kind}s`}>
          {rows.map((i, n) => (
            <li
              key={`${i.code}-${n}`}
              className="flex flex-wrap items-start justify-between gap-x-3 gap-y-0.5 px-3.5 py-2.5"
            >
              <span className="min-w-0">
                <span className="block text-sm text-slate-900">{i.label}</span>
                {i.basis && <span className="block text-xs text-slate-500">{i.basis}</span>}
              </span>
              <span className="text-sm font-semibold tabular-nums text-slate-900">{inr(i.amount)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <PortalShell company={ctx.info.company} portalName="Settlement review" wide>
      <div className={cn(PORTAL_CARD, "overflow-hidden")} data-testid="review-portal">
        <div className="space-y-1.5 border-b border-slate-100 p-4 sm:p-6">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#006496]">
              {state.step ? state.step.label : "Full & final settlement"}
            </p>
            {session && (
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100"
              >
                <LogOut size={13} aria-hidden /> Sign out
              </button>
            )}
          </div>
          <h1
            className="text-lg font-bold text-slate-900"
            style={{ fontFamily: PORTAL_HEADING_FONT }}
            data-testid="review-employee"
          >
            {emp.name} · {emp.code}
          </h1>
          <p className="text-xs text-slate-500">
            {[emp.designation, emp.department].filter(Boolean).join(" · ")} · last working date{" "}
            {exitDate(emp.lastWorkingDate, "en")} · {emp.refNo}
          </p>
        </div>
        <div className="space-y-4 p-4 sm:p-6">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-emerald-50 p-3 text-emerald-800">
              <p className="text-[11px]">Earnings</p>
              <p className="text-sm font-black tabular-nums">{inr(s.totals?.earnings)}</p>
            </div>
            <div className="rounded-2xl bg-amber-50 p-3 text-amber-800">
              <p className="text-[11px]">Deductions</p>
              <p className="text-sm font-black tabular-nums">{inr(s.totals?.deductions)}</p>
            </div>
            <div className="rounded-2xl bg-sky-50 p-3 text-sky-800">
              <p className="text-[11px]">Net payable</p>
              <p className="text-sm font-black tabular-nums" data-testid="review-net">
                {inr(s.totals?.net)}
              </p>
            </div>
          </div>
          {list("earning", "Earnings")}
          {list("deduction", "Deductions")}
          <p className="text-xs text-slate-500">
            Wages due by {exitDate(s.wagesDueDate, "en")}
            {s.gratuityDueDate ? ` · gratuity by ${exitDate(s.gratuityDueDate, "en")}` : ""}
          </p>
          {done ? (
            <p
              className="flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800"
              data-testid="review-done"
            >
              <CheckCircle2 size={15} aria-hidden />
              {done === "approve" ? "Approved. HR has been told." : "Sent back to HR with your reason."}
            </p>
          ) : !state.canDecide ? (
            <p className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm text-slate-600" data-testid="review-closed">
              This settlement is not waiting for your review any more ({s.statusLabel ?? s.status}).
            </p>
          ) : (
            <div className="space-y-3">
              <PortalField
                label="Comment (needed to send it back)"
                htmlFor="review-comment"
                error={tried === "reject" && comment.trim().length < 3 ? "Write why it goes back." : null}
              >
                <textarea
                  id="review-comment"
                  rows={3}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  className={cn(INPUT, "py-2")}
                  data-testid="review-comment"
                />
              </PortalField>
              {problem && (
                <p
                  role="alert"
                  className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
                  data-testid="review-problem"
                >
                  {problem}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={PRIMARY_BUTTON}
                  disabled={!!busy}
                  onClick={() => void decide("approve")}
                  data-testid="review-approve"
                >
                  {busy === "approve" ? <Loader2 size={15} className="animate-spin" /> : <ThumbsUp size={15} />} Approve
                </button>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  disabled={!!busy}
                  onClick={() => void decide("reject")}
                  data-testid="review-reject"
                >
                  {busy === "reject" ? <Loader2 size={15} className="animate-spin" /> : <ThumbsDown size={15} />} Send
                  back
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </PortalShell>
  );
}

/**
 * /settlement-review/:token: an outside reviewer of a full & final settlement (Accounts, the auditor or management with
 * an email in Settings -> Offboarding -> Approval chain; Phase 3, 2026-11-28): the employee, every item with how it was
 * worked out, the totals and the due dates, then Approve or Send back (with the reason). Behind the phase 1 code gate
 * (purpose "settlement_review").
 */
export default function SettlementReviewPortal() {
  const [, params] = useRoute("/settlement-review/:token");
  const token = params?.token ?? "";
  return (
    <OtpGate purpose={SETTLEMENT_REVIEW_PURPOSE} token={token} portalName="Settlement review" wide>
      {(ctx) => <ReviewApp token={token} ctx={ctx} />}
    </OtpGate>
  );
}
