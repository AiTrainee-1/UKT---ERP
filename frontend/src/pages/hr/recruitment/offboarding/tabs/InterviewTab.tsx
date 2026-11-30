import { useLocation } from "wouter";
import { BarChart3, Building2, Eye, Lock, MessageSquareQuote, Repeat, ThumbsUp, Users } from "lucide-react";
import { EmptyNote, KpiTile, SectionCard } from "@/components/payroll/kit/parts";
import { Skeleton } from "@/components/ui/skeleton";
import {
  offboardingErrorText,
  useOffboardingAnalytics,
  useResignations,
  type OffboardingAnalytics,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { RATING_KEYS, RATING_LABEL, employeeName, ratingText } from "../logic";
import { NativeSelect } from "../parts";
import { requestPath } from "../routes";
import { RequestTable } from "../RequestTable";
import { QueueFilters, useQueueState } from "./QueueTabs";

const DEFAULTS = { q: "", page: "1", show: "analytics" };

const share = (part: { yes: number; no: number } | undefined) => {
  if (!part) return "—";
  const total = part.yes + part.no;
  return total === 0 ? "—" : `${Math.round((part.yes / total) * 100)}%`;
};

/** A horizontal bar of a count among the largest one. */
function Bar({ value, max, label, testId }: { value: number; max: number; label: string; testId?: string }) {
  const width = max > 0 ? Math.max(4, Math.round((value / max) * 100)) : 0;
  return (
    <li className="space-y-1" data-testid={testId}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate text-slate-700">{label}</span>
        <span className="font-semibold tabular-nums text-slate-900">{value}</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full bg-[#006496]" style={{ width: `${width}%` }} />
      </div>
    </li>
  );
}

function Analytics({ data }: { data: OffboardingAnalytics }) {
  const iv = data.interviews;
  const reasons = iv?.primaryReasons ?? [];
  const departments = (data.byDepartment ?? []).filter((d) => d.exits > 0 || d.resignations > 0);
  const maxReason = Math.max(0, ...reasons.map((r) => r.count));
  const maxDept = Math.max(0, ...departments.map((d) => d.resignations));
  return (
    <div className="space-y-5" data-testid="interview-analytics">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiTile
          label="Exit interviews received"
          value={iv?.responses ?? 0}
          icon={Users}
          tone="bg-slate-100 text-slate-800"
          testId="tile-responses"
        />
        <KpiTile
          label="Would rejoin"
          value={share(iv?.wouldRejoin ?? undefined)}
          icon={Repeat}
          tone="bg-emerald-50 text-emerald-800"
          testId="tile-rejoin"
        />
        <KpiTile
          label="Would recommend the company"
          value={share(iv?.wouldRecommend ?? undefined)}
          icon={ThumbsUp}
          tone="bg-blue-50 text-blue-800"
          testId="tile-recommend"
        />
        <KpiTile
          label="Days from resignation to exit"
          value={data.averageDaysToSeparation == null ? "—" : data.averageDaysToSeparation.toFixed(0)}
          sub="On average"
          icon={Building2}
          tone="bg-violet-50 text-violet-800"
          testId="tile-days"
        />
      </div>
      {iv && !iv.shown && (
        <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600" data-testid="analytics-held-back">
          The ratings and reasons show once {iv.minimumResponses} exit interviews have come in, so that no one can be
          singled out.
        </p>
      )}
      <div className="grid gap-5 xl:grid-cols-3">
        <SectionCard title="Satisfaction" description="Average rating out of 5" icon={BarChart3} testId="ratings">
          <ul className="space-y-2.5">
            {RATING_KEYS.map((k) => {
              const v = iv?.ratings?.[k]?.average ?? null;
              return (
                <li key={k} className="space-y-1" data-testid={`rating-${k}`}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-slate-700">{RATING_LABEL[k]}</span>
                    <span className="font-semibold tabular-nums text-slate-900">{ratingText(v)}</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-violet-500"
                      style={{ width: `${v == null ? 0 : Math.round((v / 5) * 100)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </SectionCard>
        <SectionCard title="Reasons for leaving" icon={MessageSquareQuote} testId="exit-reasons">
          {reasons.length === 0 ? (
            <EmptyNote icon={MessageSquareQuote} title="No reasons yet" />
          ) : (
            <ul className="space-y-2.5">
              {reasons.map((r) => (
                <Bar key={r.reason} value={r.count} max={maxReason} label={r.label} testId={`reason-${r.reason}`} />
              ))}
            </ul>
          )}
        </SectionCard>
        <SectionCard
          title="Resignations by department"
          description="Exits counted once separated"
          icon={Building2}
          testId="department-exits"
        >
          {departments.length === 0 ? (
            <EmptyNote icon={Building2} title="No resignations yet" />
          ) : (
            <ul className="space-y-2.5">
              {departments.map((d) => (
                <Bar
                  key={`${d.departmentId ?? "none"}-${d.name}`}
                  value={d.resignations}
                  max={maxDept}
                  label={`${d.name}${d.exits ? ` (${d.exits} exited)` : ""}`}
                />
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

/**
 * Exit interviews (the owner: confidential feedback, analysed for common reasons, department exits and satisfaction): the
 * aggregate figures, or the list of who has sent theirs, chosen from a dropdown (never a second row of tabs). The answers
 * of one person open only for a login with the right to read exit feedback; the figures here are totals only.
 */
export default function InterviewTab() {
  const [, navigate] = useLocation();
  const state = useQueueState(DEFAULTS);
  const show = state.params.show === "submitted" ? "submitted" : "analytics";
  const analytics = useOffboardingAnalytics(show === "analytics");
  const list = useResignations(
    { interview: "submitted", q: state.params.q, page: state.page, pageSize: state.pageSize },
    show === "submitted",
  );
  const chooser = (
    <NativeSelect
      value={show}
      onChange={(v) => state.setParams({ show: v, page: "1" })}
      label="Show"
      className="w-full sm:w-64"
      testId="interview-show"
    >
      <option value="analytics">Exit reasons and ratings</option>
      <option value="submitted">Submitted interviews</option>
    </NativeSelect>
  );
  return (
    <div className="space-y-4" data-testid="interview-tab">
      <p className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
        <Lock size={13} aria-hidden /> Exit feedback is confidential. It is never a condition for salary or for the
        documents the law requires.
      </p>
      {show === "submitted" ? (
        <>
          <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search submitted interviews">
            {chooser}
          </QueueFilters>
          <RequestTable
            variant="interview"
            rows={list.data?.items ?? []}
            loading={list.isLoading}
            error={list.isError ? offboardingErrorText(list.error, "The list could not be loaded.") : null}
            total={list.data?.total ?? 0}
            page={state.page}
            pageSize={state.pageSize}
            onPage={(p) => state.setParams({ page: String(p) })}
            onPageSize={(s) => {
              state.setPageSize(s);
              state.setParams({ page: "1" });
            }}
            onOpen={(row) => navigate(requestPath(row.id, "interview"))}
            emptyTitle="No exit interview has come in yet"
            emptyHint="The form goes to the employee 5 days before the last working date."
            testId="interview-table"
            actions={(row) => (
              <RowActions>
                <RowAction
                  label="Open the interview"
                  icon={<Eye size={15} />}
                  color="blue"
                  onClick={() => navigate(requestPath(row.id, "interview"))}
                  testId={`interview-open-${row.id}`}
                  aria={`Open ${employeeName(row)}'s exit interview`}
                />
              </RowActions>
            )}
          />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">{chooser}</div>
          {analytics.isLoading ? (
            <Skeleton className="h-72 w-full rounded-2xl" />
          ) : analytics.isError || !analytics.data ? (
            <p
              role="alert"
              className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
              data-testid="analytics-error"
            >
              {offboardingErrorText(analytics.error, "The figures could not be loaded.")}
            </p>
          ) : (
            <Analytics data={analytics.data} />
          )}
        </>
      )}
    </div>
  );
}
