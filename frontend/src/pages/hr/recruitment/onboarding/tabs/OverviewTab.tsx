import type { ComponentType } from "react";
import { useLocation } from "wouter";
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  Hourglass,
  ListTodo,
  RotateCcw,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { EmptyNote, KpiTile, SectionCard } from "@/components/payroll/kit/parts";
import { Skeleton } from "@/components/ui/skeleton";
import { formatWhen } from "@/components/hr-automation/shared";
import { onboardingErrorText, useOnboardingOverview, type OnboardingTileKey } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { STATUS_OWNER, TILE_STATUSES, daysText, tilesOf } from "../logic";
import { OverduePill, StatusPill } from "../parts";
import { candidatePath, tabPath } from "../routes";

type IconType = ComponentType<{ size?: number; className?: string }>;

const TILES: { key: OnboardingTileKey | "total" | "overdue"; label: string; icon: IconType; tone: string }[] = [
  { key: "total", label: "Total candidates", icon: Users, tone: "bg-slate-100 text-slate-800" },
  { key: "awaitingSubmission", label: "Awaiting submission", icon: Hourglass, tone: "bg-blue-50 text-blue-800" },
  { key: "underVerification", label: "Under verification", icon: ClipboardCheck, tone: "bg-violet-50 text-violet-800" },
  { key: "correctionRequired", label: "Correction required", icon: RotateCcw, tone: "bg-amber-50 text-amber-800" },
  { key: "readyToInsert", label: "Ready to insert", icon: UserPlus, tone: "bg-indigo-50 text-indigo-800" },
  { key: "onboarded", label: "Onboarded", icon: UserCheck, tone: "bg-emerald-50 text-emerald-800" },
  { key: "overdue", label: "Overdue", icon: AlertTriangle, tone: "bg-red-50 text-red-800" },
];

/**
 * The module at a glance (the owner's dashboard): the seven figures (each opens the Candidates list with its filter),
 * what is waiting for whom, and the automatic emails due next.
 */
export default function OverviewTab() {
  const [, navigate] = useLocation();
  const overview = useOnboardingOverview();
  const tiles = tilesOf(overview.data);

  const openList = (key: OnboardingTileKey | "total" | "overdue") => {
    if (key === "total") return navigate(tabPath("candidates"));
    if (key === "overdue") return navigate(`${tabPath("candidates")}?overdue=1`);
    if (key === "onboarded") return navigate(`${tabPath("history")}?status=inserted`);
    navigate(`${tabPath("candidates")}?status=${TILE_STATUSES[key].join(",")}`);
  };

  if (overview.isError)
    return (
      <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid="overview-error">
        {onboardingErrorText(overview.error, "The overview could not be loaded.")}
      </p>
    );

  const actions = overview.data?.pendingActions ?? [];
  const upcoming = overview.data?.upcomingEmails ?? [];

  return (
    <div className="space-y-5" data-testid="onboarding-overview">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
        {TILES.map((t) => (
          <KpiTile
            key={t.key}
            label={t.label}
            value={tiles[t.key]}
            icon={t.icon}
            tone={t.tone}
            loading={overview.isLoading}
            onClick={() => openList(t.key)}
            testId={`tile-${t.key}`}
          />
        ))}
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <SectionCard
          title="Pending actions"
          description="What is waiting, and who has to act"
          icon={ListTodo}
          testId="pending-actions"
        >
          {overview.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : actions.length === 0 ? (
            <EmptyNote icon={ListTodo} title="Nothing is waiting" hint="New work shows here as candidates move on." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {actions.map((a, i) => (
                <li key={`${a.candidateId}-${a.action}-${i}`}>
                  <button
                    type="button"
                    onClick={() => navigate(candidatePath(a.candidateId))}
                    className="flex w-full items-center gap-3 rounded-xl px-1 py-2.5 text-left transition-colors hover:bg-slate-50"
                    data-testid={`pending-${a.candidateId}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{a.action || a.statusLabel}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {a.name || "Candidate"}
                        {a.refNo ? ` · ${a.refNo}` : ""}
                        {` · ${STATUS_OWNER[a.status] ?? "HR"}`}
                        {` · ${daysText(a.daysInStage)} waiting`}
                      </p>
                    </div>
                    {a.overdue && <OverduePill />}
                    {a.status && !a.overdue && <StatusPill status={a.status} />}
                    <ChevronRight size={15} className="shrink-0 text-slate-400" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          title="Upcoming emails"
          description="Automatic emails due next (they stop on their own when a stage is done)"
          icon={CalendarClock}
          testId="upcoming-emails"
        >
          {overview.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : upcoming.length === 0 ? (
            <EmptyNote icon={CalendarClock} title="No email is scheduled" />
          ) : (
            <ul className="divide-y divide-slate-100">
              {upcoming.map((job) => (
                <li key={job.id} className="flex items-start gap-3 py-2.5" data-testid={`upcoming-${job.id}`}>
                  <span className="mt-0.5 rounded-lg bg-blue-50 p-1.5 text-blue-700">
                    <CalendarClock size={13} aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {job.emailTypeLabel || job.emailType}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {job.candidateName || job.recipientName || (Array.isArray(job.to) ? job.to[0] : job.to) || "—"}
                      {job.candidateRefNo ? ` · ${job.candidateRefNo}` : ""}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "whitespace-nowrap text-xs tabular-nums",
                      job.status === "failed" ? "text-red-600" : "text-slate-600",
                    )}
                  >
                    {formatWhen(job.dueAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
