import type { ComponentType } from "react";
import { Link, useLocation } from "wouter";
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  Hourglass,
  ListTodo,
  LogOut,
  ShieldCheck,
  UserMinus,
  UserX,
  Wallet,
} from "lucide-react";
import { EmptyNote, KpiTile, SectionCard } from "@/components/payroll/kit/parts";
import { Skeleton } from "@/components/ui/skeleton";
import { formatWhen } from "@/components/hr-automation/shared";
import { offboardingErrorText, useOffboardingOverview, type OffboardingTileKey } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { STAGE_OWNER, daysText, formatDate, tilesOf } from "../logic";
import { StagePill } from "../parts";
import { requestPath, tabPath } from "../routes";

type IconType = ComponentType<{ size?: number; className?: string }>;

const TILES: { key: OffboardingTileKey | "total"; label: string; icon: IconType; tone: string }[] = [
  { key: "total", label: "Total resignations", icon: UserMinus, tone: "bg-slate-100 text-slate-800" },
  { key: "approvalPending", label: "Approval pending", icon: ClipboardCheck, tone: "bg-amber-50 text-amber-800" },
  { key: "noticePeriod", label: "Notice period", icon: Hourglass, tone: "bg-blue-50 text-blue-800" },
  { key: "clearancePending", label: "Clearance pending", icon: ShieldCheck, tone: "bg-violet-50 text-violet-800" },
  { key: "settlementPending", label: "Settlement pending", icon: Wallet, tone: "bg-indigo-50 text-indigo-800" },
  { key: "readyForSeparation", label: "Ready for separation", icon: UserX, tone: "bg-rose-50 text-rose-800" },
  { key: "exited", label: "Successfully exited", icon: LogOut, tone: "bg-emerald-50 text-emerald-800" },
];

/** Where each figure opens: the tab that does that work. */
const TILE_TARGET: Record<OffboardingTileKey | "total", string> = {
  total: tabPath("requests"),
  approvalPending: `${tabPath("requests")}?stage=submitted,under_review,md_review,withdrawal_requested`,
  noticePeriod: tabPath("notice-period"),
  clearancePending: tabPath("clearance"),
  settlementPending: tabPath("settlement"),
  readyForSeparation: tabPath("approvals"),
  exited: tabPath("history"),
};

/**
 * The module at a glance (the owner's "Resignation & Exit Management" dashboard): the figures (each opens the tab that
 * does that work), wages whose legal date has passed, what is waiting for whom (and who leaves within two weeks), and
 * the automatic emails due next.
 */
export default function OverviewTab() {
  const [, navigate] = useLocation();
  const overview = useOffboardingOverview();
  const tiles = tilesOf(overview.data);

  if (overview.isError)
    return (
      <p role="alert" className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700" data-testid="overview-error">
        {offboardingErrorText(overview.error, "The overview could not be loaded.")}
      </p>
    );

  const actions = overview.data?.pendingActions ?? [];
  const leaving = overview.data?.leavingSoon ?? [];
  const upcoming = overview.data?.upcomingEmails ?? [];
  const wages = overview.data?.wagesOverdue ?? [];

  return (
    <div className="space-y-5" data-testid="offboarding-overview">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
        {TILES.map((t) => (
          <KpiTile
            key={t.key}
            label={t.label}
            value={tiles[t.key]}
            icon={t.icon}
            tone={t.tone}
            loading={overview.isLoading}
            onClick={() => navigate(TILE_TARGET[t.key])}
            testId={`tile-${t.key}`}
          />
        ))}
      </div>

      {wages.length > 0 && (
        <div role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800" data-testid="wages-overdue">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle size={15} aria-hidden /> Wages past their legal date (2 working days after the last working
            day)
          </p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {wages.map((w) => (
              <li key={w.resignationId}>
                <Link href={requestPath(w.resignationId, "settlement")} className="font-semibold hover:underline">
                  {w.employeeName || w.refNo}
                </Link>{" "}
                · due {formatDate(w.wagesDueDate)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <SectionCard
          title="Pending actions"
          description="What is waiting, who has to act, and who leaves within two weeks"
          icon={ListTodo}
          testId="pending-actions"
        >
          {overview.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : actions.length === 0 && leaving.length === 0 ? (
            <EmptyNote icon={ListTodo} title="Nothing is waiting" hint="New work shows here as resignations move on." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {actions.map((a, i) => (
                <li key={`${a.resignationId}-${a.action}-${i}`}>
                  <button
                    type="button"
                    onClick={() => navigate(requestPath(a.resignationId))}
                    className="flex w-full items-center gap-3 rounded-xl px-1 py-2.5 text-left transition-colors hover:bg-slate-50"
                    data-testid={`pending-${a.resignationId}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{a.action || a.stageLabel}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {a.employeeName || "Employee"}
                        {a.refNo ? ` · ${a.refNo}` : ""}
                        {` · ${STAGE_OWNER[a.stage] ?? "HR"}`}
                        {` · ${daysText(a.daysInStage)} waiting`}
                      </p>
                    </div>
                    {a.stage && <StagePill stage={a.stage} />}
                    <ChevronRight size={15} className="shrink-0 text-slate-400" aria-hidden />
                  </button>
                </li>
              ))}
              {leaving.map((l) => (
                <li key={`leaving-${l.resignationId}`}>
                  <button
                    type="button"
                    onClick={() => navigate(requestPath(l.resignationId, "notice"))}
                    className="flex w-full items-center gap-3 rounded-xl px-1 py-2.5 text-left transition-colors hover:bg-slate-50"
                    data-testid={`leaving-${l.resignationId}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">
                        Last working day {formatDate(l.lastWorkingDate)}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {l.employeeName || "Employee"}
                        {l.refNo ? ` · ${l.refNo}` : ""}
                      </p>
                    </div>
                    <StagePill stage={l.stage} />
                    <ChevronRight size={15} className="shrink-0 text-slate-400" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          title="Upcoming emails"
          description="Automatic emails due next (a short notice skips the reminders already past)"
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
                      {job.employeeName || job.recipientName || (Array.isArray(job.to) ? job.to[0] : job.to) || "—"}
                      {job.refNo ? ` · ${job.refNo}` : ""}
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
