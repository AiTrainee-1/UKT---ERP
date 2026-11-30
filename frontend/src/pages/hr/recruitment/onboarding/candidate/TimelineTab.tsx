import { CheckCircle2, Circle, CircleDot, ClipboardList, Loader2 } from "lucide-react";
import { ActivityTimeline } from "@/components/hr-automation/ActivityTimeline";
import { formatWhen } from "@/components/hr-automation/shared";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  onboardingErrorText,
  useUpdateOnboardingTask,
  type OnboardingCandidateDetail,
  type OnboardingStatus,
} from "@/lib/api-client/custom-hooks";
import { STATUS_LABEL, daysText, isClosed } from "../logic";

/** The main road of an onboarding (the side roads, correction and resubmission, show only when they happened). */
const ROAD: OnboardingStatus[] = [
  "registered",
  "invitation_sent",
  "portal_accessed",
  "in_progress",
  "submitted",
  "under_verification",
  "correction_required",
  "resubmitted",
  "verified",
  "letters_issued",
  "acknowledgement_pending",
  "ready_to_join",
  "joined",
  "ready_for_approval",
  "inserted",
];
const SIDE_ROADS: OnboardingStatus[] = ["correction_required", "resubmitted"];

type Stage = {
  status: OnboardingStatus;
  state: "done" | "current" | "pending";
  at: string | null;
  days: number | null;
};

/** "under a day", "1 day", "4 days" (a stage's time, kept to one decimal by the server). */
export const spanText = (days: number | null | undefined): string =>
  days == null ? "" : days < 1 ? "under a day" : `${Math.round(days)} ${Math.round(days) === 1 ? "day" : "days"}`;

/** Each stage of the road with when it was reached and how many days it took (the owner: find the delayed cases). */
export function stagesOf(detail: OnboardingCandidateDetail): Stage[] {
  const reached = new Map<string, string | null>();
  const durations = new Map<string, number>();
  for (const d of detail.stageDurations ?? []) {
    if (!reached.has(d.status)) reached.set(d.status, d.from);
    if (!d.current) durations.set(d.status, (durations.get(d.status) ?? 0) + d.days);
  }
  const current = detail.candidate.status;
  const closed = isClosed(current) && current !== "inserted";
  const currentIndex = ROAD.indexOf(current);
  return ROAD.filter((s) => !SIDE_ROADS.includes(s) || reached.has(s) || s === current).map((status) => {
    const index = ROAD.indexOf(status);
    const state: Stage["state"] =
      status === current && !closed
        ? current === "inserted"
          ? "done"
          : "current"
        : reached.has(status) || (currentIndex >= 0 && index < currentIndex)
          ? "done"
          : "pending";
    const days = status === current ? (detail.daysInStage ?? null) : (durations.get(status) ?? null);
    return { status, state, at: reached.get(status) ?? null, days };
  });
}

/**
 * Where the candidate stands: the road of stages (reached when, days in each, the current one with its days so far), the
 * follow-up tasks once inserted, and next to it everything that happened (HR, the system, the candidate), newest first.
 */
export default function TimelineTab({ detail, canEdit }: { detail: OnboardingCandidateDetail; canEdit: boolean }) {
  const { toast } = useToast();
  const stages = stagesOf(detail);
  const updateTask = useUpdateOnboardingTask();
  const status = detail.candidate.status;
  const tasks = detail.tasks ?? [];

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]" data-testid="timeline-tab">
      <div className="space-y-4">
        <section className="clay-card rounded-2xl border border-slate-100 bg-white px-4 py-4" data-testid="stages">
          <h3 className="mb-3 text-sm font-bold text-slate-900">Stages</h3>
          {(status === "cancelled" || status === "did_not_join") && (
            <p className="mb-3 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700">
              {STATUS_LABEL[status]} {formatWhen(detail.candidate.cancelledAt)}
              {detail.candidate.cancelReason ? `: ${detail.candidate.cancelReason}` : ""}
            </p>
          )}
          <ol className="space-y-2.5">
            {stages.map((s) => (
              <li
                key={s.status}
                className="flex items-start gap-2.5"
                data-testid={`stage-${s.status}`}
                data-state={s.state}
              >
                {s.state === "done" ? (
                  <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden />
                ) : s.state === "current" ? (
                  <CircleDot size={16} className="mt-0.5 shrink-0 text-[#006496]" aria-hidden />
                ) : (
                  <Circle size={16} className="mt-0.5 shrink-0 text-slate-300" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      "text-sm",
                      s.state === "current"
                        ? "font-bold text-slate-900"
                        : s.state === "done"
                          ? "text-slate-800"
                          : "text-slate-400",
                    )}
                  >
                    {STATUS_LABEL[s.status]}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {s.state === "current"
                      ? `Current stage · ${daysText(s.days)}`
                      : s.state === "done"
                        ? [s.at ? formatWhen(s.at) : null, spanText(s.days) || null].filter(Boolean).join(" · ") ||
                          "Done"
                        : "Pending"}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        {tasks.length > 0 && (
          <section className="clay-card rounded-2xl border border-slate-100 bg-white px-4 py-4" data-testid="tasks">
            <h3 className="mb-1 flex items-center gap-1.5 text-sm font-bold text-slate-900">
              <ClipboardList size={15} className="text-[#006496]" aria-hidden /> Follow-up tasks
            </h3>
            <p className="mb-3 text-xs text-muted-foreground">
              What still needs a person after the insert (biometric enrolment is done at the device).
            </p>
            <ul className="space-y-2">
              {tasks.map((t) => {
                const busy = updateTask.isPending && updateTask.variables?.taskId === t.id;
                return (
                  <li key={t.id} className="flex items-start gap-2.5" data-testid={`task-${t.key}`}>
                    {busy ? (
                      <Loader2 size={16} className="mt-0.5 animate-spin text-slate-400" aria-hidden />
                    ) : (
                      <input
                        type="checkbox"
                        checked={t.status === "done"}
                        disabled={!canEdit || updateTask.isPending}
                        onChange={(e) =>
                          updateTask.mutate(
                            { id: detail.candidate.id, taskId: t.id, status: e.target.checked ? "done" : "open" },
                            {
                              onError: (err) =>
                                toast({
                                  title: "Couldn't update the task",
                                  description: onboardingErrorText(err, "Please try again."),
                                  variant: "destructive",
                                }),
                            },
                          )
                        }
                        className="mt-0.5 h-4 w-4 accent-emerald-600"
                        aria-label={`${t.label}: done`}
                        data-testid={`task-check-${t.key}`}
                      />
                    )}
                    <div className="min-w-0">
                      <p
                        className={cn(
                          "text-sm",
                          t.status === "done" ? "text-slate-500 line-through" : "text-slate-900",
                        )}
                      >
                        {t.label}
                      </p>
                      {t.status === "done" && (
                        <p className="text-[11px] text-muted-foreground">
                          Done {formatWhen(t.doneAt)}
                          {t.doneBy ? ` by ${t.doneBy}` : ""}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      <section className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white px-5 py-4">
        <ActivityTimeline entries={detail.timeline ?? []} title="What happened" />
      </section>
    </div>
  );
}
