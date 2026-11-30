import { Link } from "wouter";
import { AlertTriangle, CalendarClock, ChevronRight, Clock, Megaphone, UserPlus } from "lucide-react";
import type {
  ApplicantStage,
  RecruitmentDashboard,
  RecruitmentDashboardWorkforce,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { candidatePath, tabPath as onboardingTabPath } from "../../onboarding/routes";
import { PIPELINE_STAGES, STAGE_LABEL, formatDate, joinParts, sourceLabel } from "../logic";
import { Tile } from "../parts";
import { REQUIRED_ROLES_PATH, applicantsViewPath, openingsTabPath, requirementsTabPath } from "../routes";

type Data = RecruitmentDashboard & RecruitmentDashboardWorkforce;

/** Does the server send the Phase 4 figures (an older server does not: the panel then stays away). */
export const hasWorkforceFigures = (data: Partial<Data> | undefined | null) =>
  !!data && (data.workforce != null || data.pipeline != null || data.applicantsBySource != null);

function Bars({
  rows,
  testId,
  empty,
}: {
  rows: { key: string; label: string; value: number; tone?: string }[];
  testId: string;
  empty: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.every((r) => !r.value)) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="space-y-1.5" data-testid={testId}>
      {rows.map((r) => (
        <li key={r.key} className="flex items-center gap-2 text-sm" data-testid={`${testId}-${r.key}`}>
          <span className="w-24 shrink-0 truncate text-slate-600">{r.label}</span>
          <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100" aria-hidden>
            <span
              className={cn("block h-full rounded-full", r.tone ?? "bg-[#006496]")}
              style={{ width: `${(r.value / max) * 100}%` }}
            />
          </span>
          <span className="w-9 shrink-0 text-right font-semibold tabular-nums text-slate-800">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

function Panel({
  title,
  link,
  children,
  testId,
}: {
  title: string;
  link?: { href: string; label: string };
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <section className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white px-4 py-4" data-testid={testId}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900">{title}</h3>
        {link && (
          <Link
            href={link.href}
            className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#006496] hover:underline"
          >
            {link.label} <ChevronRight size={12} aria-hidden />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * The Recruitment Dashboard's Phase 4 figures (below the existing ones, which stay): the suggestions ("3 departments
 * short", "2 resignations without a replacement"), the workforce (sanctioned, active, joining, leaving, open, still to
 * hire), the pipeline by stage, this month's applicants by source, hiring at a glance (time to hire, interviews this week,
 * published openings, requirements waiting) and the upcoming joiners.
 */
export default function WorkforcePanel({ data }: { data: Data }) {
  if (!hasWorkforceFigures(data)) return null;
  const w = data.workforce;
  const s = data.suggestions;
  const waiting =
    data.requisitionsWaiting ??
    (data.requisitionsByStatus?.submitted ?? 0) + (data.requisitionsByStatus?.md_review ?? 0);
  const funnel = PIPELINE_STAGES.map((stage: ApplicantStage) => ({
    key: stage,
    label: STAGE_LABEL[stage],
    value: data.pipeline?.[stage] ?? 0,
  }));
  const sources = Object.entries(data.applicantsBySource ?? {})
    .map(([key, value]) => ({ key, label: sourceLabel(key), value: Number(value) || 0, tone: "bg-violet-500" }))
    .sort((a, b) => b.value - a.value);
  const joiners = data.upcomingJoiners ?? [];

  return (
    <div className="space-y-4" data-testid="workforce-panel">
      {s && (s.departmentsShort > 0 || s.resignationsWithoutReplacement > 0) && (
        <Link
          href={`${requirementsTabPath("open")}?show=suggested`}
          className="flex flex-wrap items-center gap-2 rounded-2xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-800 hover:bg-orange-100"
          data-testid="workforce-suggestions"
        >
          <AlertTriangle size={15} className="shrink-0" aria-hidden />
          <b>
            {joinParts(
              s.departmentsShort > 0
                ? `${s.departmentsShort} ${s.departmentsShort === 1 ? "department" : "departments"} short`
                : null,
              s.resignationsWithoutReplacement > 0
                ? `${s.resignationsWithoutReplacement} ${s.resignationsWithoutReplacement === 1 ? "resignation" : "resignations"} without a replacement`
                : null,
            )}
          </b>
          <span className="ml-auto inline-flex items-center gap-0.5 text-xs font-semibold">
            Raise requirements <ChevronRight size={12} aria-hidden />
          </span>
        </Link>
      )}

      {w && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-base font-bold text-[#1a3a4a]">Workforce</h2>
            <Link
              href={REQUIRED_ROLES_PATH}
              className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#006496] hover:underline"
            >
              Required Roles <ChevronRight size={12} aria-hidden />
            </Link>
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6" data-testid="workforce-tiles">
            <Tile label="Sanctioned" value={w.sanctioned} tone="blue" testId="wf-sanctioned" />
            <Tile label="Active" value={w.active} testId="wf-active" />
            <Tile label="Joining" value={w.joining} tone="emerald" testId="wf-joining" />
            <Tile label="Leaving" value={w.leaving} tone="amber" testId="wf-leaving" />
            <Tile label="Open requirements" value={w.open} tone="violet" testId="wf-open" />
            <Tile
              label="Still to hire"
              value={Math.max(0, w.gap)}
              sub={w.gap < 0 ? `Over by ${-w.gap}` : undefined}
              tone={w.gap > 0 ? "red" : "emerald"}
              testId="wf-gap"
            />
          </div>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
        <Panel title="Pipeline" link={{ href: applicantsViewPath("board"), label: "Applicants" }} testId="wf-funnel">
          <Bars rows={funnel} testId="funnel" empty="No applicant in the pipeline." />
        </Panel>
        <Panel title="Applicants this month by source" testId="wf-sources">
          <Bars rows={sources} testId="sources" empty="No applicant this month." />
        </Panel>
        <Panel title="Hiring at a glance" testId="wf-glance">
          <dl className="space-y-2.5 text-sm">
            <div className="flex items-center gap-2">
              <Clock size={14} className="text-slate-400" aria-hidden />
              <dt className="flex-1 text-slate-600">Time to hire (median)</dt>
              <dd className="font-bold tabular-nums text-slate-900" data-testid="wf-time-to-hire">
                {data.timeToHireDays != null ? `${Math.round(data.timeToHireDays)} days` : "—"}
              </dd>
            </div>
            <div className="flex items-center gap-2">
              <CalendarClock size={14} className="text-slate-400" aria-hidden />
              <dt className="flex-1 text-slate-600">
                <Link href="/hr/interviews/schedule" className="hover:underline">
                  Interviews this week
                </Link>
              </dt>
              <dd className="font-bold tabular-nums text-slate-900">{data.interviewsThisWeek ?? 0}</dd>
            </div>
            <div className="flex items-center gap-2">
              <Megaphone size={14} className="text-slate-400" aria-hidden />
              <dt className="flex-1 text-slate-600">
                <Link href={openingsTabPath("published")} className="hover:underline">
                  Openings published
                </Link>
              </dt>
              <dd className="font-bold tabular-nums text-slate-900">{data.openingsPublished ?? 0}</dd>
            </div>
            <div className="flex items-center gap-2">
              <AlertTriangle size={14} className="text-slate-400" aria-hidden />
              <dt className="flex-1 text-slate-600">
                <Link href={requirementsTabPath("waiting")} className="hover:underline">
                  Requirements waiting approval
                </Link>
              </dt>
              <dd className={cn("font-bold tabular-nums", waiting ? "text-amber-700" : "text-slate-900")}>{waiting}</dd>
            </div>
          </dl>
        </Panel>
        <Panel
          title="Upcoming joiners"
          link={{ href: onboardingTabPath("candidates"), label: "Onboarding" }}
          testId="wf-joiners"
        >
          {joiners.length === 0 ? (
            <p className="text-sm text-slate-500">No joiner expected.</p>
          ) : (
            <ul className="space-y-2">
              {joiners.slice(0, 5).map((j) => (
                <li key={j.id} className="flex items-center gap-2" data-testid={`joiner-${j.id}`}>
                  <UserPlus size={14} className="shrink-0 text-emerald-600" aria-hidden />
                  <Link href={candidatePath(j.id)} className="min-w-0 flex-1 hover:underline">
                    <p className="truncate text-sm font-medium text-slate-800">{j.name}</p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {joinParts(j.designation, j.department)}
                    </p>
                  </Link>
                  <span className="shrink-0 text-xs text-slate-600">{formatDate(j.expectedJoiningDate)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
