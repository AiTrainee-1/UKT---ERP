import { useState, type ReactNode } from "react";
import { useRoute } from "wouter";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Building2,
  CalendarClock,
  CheckCircle2,
  Loader2,
  Lock,
  ShieldAlert,
  ShieldCheck,
  UserRound,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { TONE } from "@/lib/statusTones";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/pages/hr/compensation/logic";
import { formatDate } from "@/pages/hr/career/dates";
import { changeText, rupees, unitSuffix } from "@/pages/hr/increment/requests/logic";
import { SplitCompare } from "@/pages/hr/increment/requests/parts";
import { formatDateTime } from "@/pages/hr/settlement/shared";
import { useDecide, useReload, useSalaryApproval, type SalaryApprovalData } from "./api";
import { STATE_TEXT, decisionReloads, linkProblem, outcomeText, rejectProblem } from "./logic";

const BAND = "linear-gradient(118deg, #00263d 0%, #004b72 42%, #006496 64%, #3640b0 100%)";
const CARD = "rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]";

function Shell({ children, approver }: { children: ReactNode; approver?: string | null }) {
  return (
    <div className="min-h-screen bg-[#f3f5f9] text-slate-900 antialiased" data-testid="salary-approval">
      <div className="relative overflow-hidden text-white" style={{ background: BAND }}>
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 pb-20 pt-5 sm:px-6">
          <p className="inline-flex items-center gap-2 text-[13px] font-semibold text-white/90">
            <ShieldCheck size={16} aria-hidden /> Salary change approval
          </p>
        </div>
      </div>
      <main className="mx-auto -mt-14 max-w-3xl space-y-4 px-4 pb-6 sm:px-6">{children}</main>
      <footer className="mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 pb-10 pt-2 text-center text-[11.5px] text-slate-500">
        <Lock size={12} aria-hidden />
        <span>A private link{approver ? ` for ${approver}` : ""}. Please do not forward it.</span>
      </footer>
    </div>
  );
}

function Problem({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const p = linkProblem(error);
  return (
    <Shell>
      <div className={cn(CARD, "space-y-3 p-8 text-center")} role="alert" data-testid="link-problem" data-kind={p.kind}>
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
          <ShieldAlert size={26} aria-hidden />
        </div>
        <h1 className="text-xl font-bold text-slate-900" data-testid="link-problem-title">
          {p.title}
        </h1>
        <p className="text-sm text-slate-600">{p.text}</p>
        {p.hint && <p className="rounded-xl bg-slate-50 px-3 py-2 text-[12.5px] text-slate-500">{p.hint}</p>}
        {p.kind === "unavailable" && (
          <Button variant="outline" onClick={onRetry} data-testid="link-retry">
            Try again
          </Button>
        )}
      </div>
    </Shell>
  );
}

function Figure({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-slate-50 px-4 py-3">
      <p className="text-[11px] font-medium text-slate-500">{label}</p>
      <div className="mt-0.5 text-sm font-semibold text-slate-900" data-testid={testId}>
        {children}
      </div>
    </div>
  );
}

/** /salary-approval/:token - the approver's page for one salary change: everything about it, then Approve or Reject. */
export default function SalaryApproval() {
  const [, params] = useRoute("/salary-approval/:token");
  const token = params?.token ?? "";
  const query = useSalaryApproval(token);
  const reload = useReload(token);

  if (query.isLoading) {
    return (
      <Shell>
        <div className={cn(CARD, "space-y-3 p-6")} aria-busy="true" aria-label="Loading">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-24 w-full" />
        </div>
      </Shell>
    );
  }
  if (query.isError || !query.data) return <Problem error={query.error} onRetry={() => void reload()} />;
  return <Page data={query.data} token={token} />;
}

function Page({ data, token }: { data: SalaryApprovalData; token: string }) {
  const r = data.request;
  const state = STATE_TEXT[data.state] ?? STATE_TEXT.used;
  const outcome = outcomeText(data);
  const production = r.kind === "production";
  const word = production ? "Overall Shift Salary" : "monthly salary";
  const promotionLines = r.promotion
    ? [
        r.promotion.newDesignation && r.promotion.newDesignation !== r.promotion.previousDesignation
          ? `Designation: ${r.promotion.previousDesignation ?? "none"} → ${r.promotion.newDesignation}`
          : null,
        r.promotion.newDepartment && r.promotion.newDepartment !== r.promotion.previousDepartment
          ? `Department: ${r.promotion.previousDepartment ?? "none"} → ${r.promotion.newDepartment}`
          : null,
      ].filter((x): x is string => !!x)
    : [];

  return (
    <Shell approver={data.approver.name}>
      <section className={cn(CARD, "space-y-5 p-5 sm:p-6")} data-testid="link-request">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[#006496]">
              <Building2 size={13} aria-hidden /> {data.company} · {r.typeLabel}
            </p>
            <h1 className="mt-1 text-2xl font-bold leading-tight text-slate-900" data-testid="link-employee">
              {r.employee.name} <span className="font-mono text-sm font-normal text-slate-500">{r.employee.code}</span>
            </h1>
            <p className="text-sm text-slate-600">
              {[r.employee.designation, r.employee.department, r.employee.branchName].filter(Boolean).join(" · ") ||
                "—"}
            </p>
          </div>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold",
              TONE[state.tone],
            )}
            data-testid="link-state"
            data-state={data.state}
          >
            {state.label}
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Figure label={`Current ${word}`} testId="link-current">
            <span className="tabular-nums">
              {rupees(r.previousAmount)}
              {unitSuffix(r.amountUnit)}
            </span>
          </Figure>
          <Figure label={`Proposed ${word}`} testId="link-new">
            <span className="inline-flex items-center gap-1 tabular-nums">
              <ArrowRight size={13} className="text-slate-400" aria-hidden />
              {rupees(r.newAmount)}
              {unitSuffix(r.amountUnit)}
            </span>
          </Figure>
          <Figure label="Change" testId="link-change">
            <span
              className={cn(
                "tabular-nums",
                r.changeAmount > 0 ? "text-emerald-700" : r.changeAmount < 0 ? "text-red-600" : "text-slate-600",
              )}
            >
              {r.changeAmount === 0 ? "Amount unchanged" : changeText(r.changeAmount, r.changePercent)}
            </span>
          </Figure>
        </div>

        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="flex items-start gap-2">
            <CalendarClock size={15} className="mt-0.5 shrink-0 text-slate-400" aria-hidden />
            <div>
              <dt className="text-[11px] text-slate-500">Effective date</dt>
              <dd className="font-medium text-slate-800" data-testid="link-effective">
                {formatDate(r.effectiveDate)}
                {r.effectiveFromLabel && <span className="block text-xs text-slate-500">{r.effectiveFromLabel}</span>}
              </dd>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <UserRound size={15} className="mt-0.5 shrink-0 text-slate-400" aria-hidden />
            <div>
              <dt className="text-[11px] text-slate-500">Requested by</dt>
              <dd className="font-medium text-slate-800">
                {r.requestedBy ?? "HR"}
                {r.createdAt && <span className="block text-xs text-slate-500">{formatDateTime(r.createdAt)}</span>}
              </dd>
            </div>
          </div>
        </dl>

        {promotionLines.length > 0 && (
          <div
            className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 text-sm text-indigo-900"
            data-testid="link-promotion"
          >
            <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
              <BadgeCheck size={14} aria-hidden /> Promotion
            </p>
            {promotionLines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}

        <div className="space-y-1">
          <p className="text-[11px] font-medium text-slate-500">Reason</p>
          <p className="whitespace-pre-line text-sm text-slate-800" data-testid="link-reason">
            {r.reason || "—"}
          </p>
        </div>

        {(production || r.previousSplit || r.newSplit) && (
          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-700">
              {production ? "Per-Day Shift Salary and Others" : `Split of the ${word}`}
            </p>
            <SplitCompare
              before={r.previousSplit}
              after={r.newSplit}
              kind={r.kind}
              beforeAmount={r.previousAmount}
              afterAmount={r.newAmount}
              testId="link-split"
            />
          </div>
        )}
      </section>

      {data.history.length > 0 && (
        <section className={cn(CARD, "space-y-3 p-5 sm:p-6")} data-testid="link-history">
          <p className="text-sm font-semibold text-slate-900">Earlier changes</p>
          <ul className="divide-y text-sm">
            {data.history.map((h, i) => (
              <li key={`${h.effectiveDate}-${i}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="text-slate-700">
                  {formatDate(h.effectiveDate)} · {h.typeLabel}
                  {h.approvedBy && <span className="text-slate-500"> · approved by {h.approvedBy}</span>}
                </span>
                <span className="tabular-nums text-slate-800">
                  {rupees(h.previousAmount)} → {rupees(h.newAmount)}
                  {h.changePercent != null && (
                    <span className="ml-1 text-xs text-slate-500">
                      ({h.changePercent > 0 ? "+" : ""}
                      {h.changePercent}%)
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Decision data={data} token={token} outcome={outcome} />
    </Shell>
  );
}

function Decision({ data, token, outcome }: { data: SalaryApprovalData; token: string; outcome: string | null }) {
  const decide = useDecide(token);
  const reload = useReload(token);
  const [asking, setAsking] = useState<"approve" | "reject" | null>(null);
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const r = data.request;
  const word = r.kind === "production" ? "rate" : "salary";

  if (!data.canDecide) {
    return (
      <section className={cn(CARD, "flex items-start gap-3 p-5")} data-testid="link-outcome">
        {data.state === "rejected" ? (
          <XCircle size={20} className="mt-0.5 shrink-0 text-red-600" aria-hidden />
        ) : (
          <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden />
        )}
        <div className="space-y-1 text-sm">
          <p className="font-semibold text-slate-900">{outcome ?? "Nothing is needed from you."}</p>
          {r.decidedAt && <p className="text-xs text-slate-500">{formatDateTime(r.decidedAt)}</p>}
          {r.decisionNote && <p className="text-slate-700">“{r.decisionNote}”</p>}
        </div>
      </section>
    );
  }

  const open = (what: "approve" | "reject") => {
    setAsking(what);
    setNote("");
    setTried(false);
    setError(null);
  };
  const problem = asking === "reject" ? rejectProblem(note) : null;
  const send = async () => {
    setTried(true);
    if (!asking || problem) return;
    setError(null);
    try {
      await decide.mutateAsync({ decision: asking, note: note.trim() });
      setAsking(null);
    } catch (e) {
      setError(errorMessage(e, "Your decision could not be saved. Check your connection and try again."));
      if (decisionReloads(e)) void reload();
    }
  };

  return (
    <section className={cn(CARD, "space-y-4 p-5 sm:p-6")} data-testid="link-decide">
      <div>
        <p className="text-sm font-semibold text-slate-900">Your decision, {data.approver.name}</p>
        <p className="text-xs text-slate-500">
          As {data.approver.roleLabel}.{" "}
          {data.expiresAt ? `This link works until ${formatDateTime(data.expiresAt)}.` : ""} It can be used once.
        </p>
      </div>
      {data.blockedReason && (
        <p
          className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
          role="alert"
          data-testid="link-blocked"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden /> {data.blockedReason}
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button
          className="h-11 gap-1.5 bg-emerald-600 hover:bg-emerald-700"
          onClick={() => open("approve")}
          disabled={!data.canApprove}
          data-testid="link-approve"
        >
          <CheckCircle2 size={16} aria-hidden /> Approve
        </Button>
        <Button
          variant="outline"
          className="h-11 gap-1.5 border-red-200 text-red-700 hover:bg-red-50"
          onClick={() => open("reject")}
          data-testid="link-reject"
        >
          <XCircle size={16} aria-hidden /> Reject
        </Button>
      </div>

      <Dialog open={asking !== null} onOpenChange={(o) => !o && !decide.isPending && setAsking(null)}>
        <DialogContent className="max-w-md" data-testid={`link-dialog-${asking ?? "none"}`}>
          <DialogHeader>
            <DialogTitle>
              {asking === "approve" ? "Approve this salary change?" : "Reject this salary change?"}
            </DialogTitle>
            <DialogDescription>
              {asking === "approve"
                ? `${r.employee.name}'s ${word} becomes ${rupees(r.newAmount)}${unitSuffix(r.amountUnit)} from ${r.effectiveFromLabel ?? formatDate(r.effectiveDate)}. Your approval is final and this link stops working.`
                : `${r.employee.name}'s ${word} stays ${rupees(r.previousAmount)}${unitSuffix(r.amountUnit)}. HR sees your reason. This link stops working.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="link-note" className="text-sm font-semibold text-slate-800">
              {asking === "reject" ? (
                <>
                  Reason <span className="font-normal text-red-600">(required)</span>
                </>
              ) : (
                <>
                  Remark <span className="font-normal text-slate-500">(optional)</span>
                </>
              )}
            </label>
            <Textarea
              id="link-note"
              rows={3}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-invalid={(tried && !!problem) || undefined}
              data-testid="link-note"
            />
            {tried && problem && (
              <p className="text-xs text-red-600" role="alert" data-testid="link-note-problem">
                {problem}
              </p>
            )}
            {error && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700" role="alert" data-testid="link-error">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setAsking(null)} disabled={decide.isPending}>
              Go back
            </Button>
            <Button
              onClick={() => void send()}
              disabled={decide.isPending}
              className={asking === "reject" ? "bg-red-600 hover:bg-red-700" : "bg-emerald-600 hover:bg-emerald-700"}
              data-testid="link-confirm"
            >
              {decide.isPending && <Loader2 size={14} className="mr-1.5 animate-spin" aria-hidden />}
              {asking === "reject" ? "Reject" : "Approve"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
