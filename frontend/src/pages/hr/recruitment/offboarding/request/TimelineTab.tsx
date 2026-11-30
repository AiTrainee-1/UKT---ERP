import { CheckCircle2, Circle, CircleDot, ClipboardList, Loader2 } from "lucide-react";
import { ActivityTimeline } from "@/components/hr-automation/ActivityTimeline";
import { formatWhen } from "@/components/hr-automation/shared";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  offboardingErrorText,
  useUpdateOffboardingTask,
  type OffboardingStage,
  type ResignationDetail,
} from "@/lib/api-client/custom-hooks";
import { STAGE_LABEL, daysText } from "../logic";

/** The main road of a resignation (the MD step shows only when it happened or is current). */
const ROAD: OffboardingStage[] = [
  "submitted",
  "under_review",
  "md_review",
  "accepted",
  "notice_period",
  "clearance",
  "settlement",
  "ready_for_separation",
  "separated",
  "completed",
];
const SIDE_ROADS: OffboardingStage[] = ["md_review"];
const ENDS: OffboardingStage[] = ["rejected", "withdrawn"];

type Stage = { stage: OffboardingStage; state: "done" | "current" | "pending"; at: string | null; days: number | null };

/** "under a day", "1 day", "4 days" (a stage's time, kept to one decimal by the server). */
export const spanText = (days: number | null | undefined): string =>
  days == null ? "" : days < 1 ? "under a day" : `${Math.round(days)} ${Math.round(days) === 1 ? "day" : "days"}`;

/** Each stage of the road with when it was reached and how many days it took (the owner: find the delayed cases). */
export function stagesOf(detail: ResignationDetail): Stage[] {
  const reached = new Map<string, string | null>();
  const durations = new Map<string, number>();
  for (const d of detail.stageDurations ?? []) {
    if (!reached.has(d.stage)) reached.set(d.stage, d.from);
    if (!d.current) durations.set(d.stage, (durations.get(d.stage) ?? 0) + d.days);
  }
  for (const h of detail.request.stageHistory ?? []) if (!reached.has(h.stage)) reached.set(h.stage, h.at);
  const current = detail.request.stage;
  // a withdrawal request sits on the road where the resignation was; the ends stop it
  const stopped = ENDS.includes(current);
  const currentIndex = ROAD.indexOf(current);
  return ROAD.filter((s) => !SIDE_ROADS.includes(s) || reached.has(s) || s === current).map((stage) => {
    const index = ROAD.indexOf(stage);
    const state: Stage["state"] =
      stage === current
        ? current === "completed"
          ? "done"
          : "current"
        : reached.has(stage) || (!stopped && currentIndex >= 0 && index < currentIndex)
          ? "done"
          : "pending";
    const days = stage === current ? (detail.daysInStage ?? null) : (durations.get(stage) ?? null);
    return { stage, state, at: reached.get(stage) ?? null, days };
  });
}

/**
 * Where the resignation stands (the owner's tracking page): the road of stages (reached when, days in each, the current
 * one with its days so far), the follow-up tasks once separated (biometric removal, ID card, assets, PF / ESI exit, Form
 * 16), and next to it everything that happened (HR, the system, the employee, the departments), newest first.
 */
export default function TimelineTab({ detail, canEdit }: { detail: ResignationDetail; canEdit: boolean }) {
  const { toast } = useToast();
  const stages = stagesOf(detail);
  const update = useUpdateOffboardingTask();
  const stage = detail.request.stage;
  const tasks = detail.tasks ?? [];

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]" data-testid="timeline-tab">
      <div className="space-y-4">
        <section className="clay-card rounded-2xl border border-slate-100 bg-white px-4 py-4" data-testid="stages">
          <h3 className="mb-3 text-sm font-bold text-slate-900">Stages</h3>
          {(ENDS.includes(stage) || stage === "withdrawal_requested") && (
            <p className="mb-3 rounded-xl bg-slate-100 px-3 py-2 text-xs text-slate-700" data-testid="stage-end">
              {STAGE_LABEL[stage]} {formatWhen(detail.request.withdrawal?.withdrawnAt ?? detail.request.stageChangedAt)}
              {detail.request.withdrawal?.reason ? `: ${detail.request.withdrawal.reason}` : ""}
            </p>
          )}
          <ol className="space-y-2.5">
            {stages.map((s) => (
              <li
                key={s.stage}
                className="flex items-start gap-2.5"
                data-testid={`stage-${s.stage}`}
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
                    {STAGE_LABEL[s.stage]}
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
              What still needs a person after the separation (the employee's records are never deleted).
            </p>
            <ul className="space-y-2">
              {tasks.map((t) => {
                const busy = update.isPending && update.variables?.taskId === t.id;
                return (
                  <li key={t.id} className="flex items-start gap-2.5" data-testid={`task-${t.key}`}>
                    {busy ? (
                      <Loader2 size={16} className="mt-0.5 animate-spin text-slate-400" aria-hidden />
                    ) : (
                      <input
                        type="checkbox"
                        checked={t.status === "done"}
                        disabled={!canEdit || update.isPending}
                        onChange={(e) =>
                          update.mutate(
                            { id: detail.request.id, taskId: t.id, status: e.target.checked ? "done" : "open" },
                            {
                              onError: (err: unknown) =>
                                toast({
                                  title: "Couldn't update the task",
                                  description: offboardingErrorText(err, "Please try again."),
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
