import { Bot, Building2, Crown, History, Mail, User, UserCheck, Users } from "lucide-react";
import type { ComponentType } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import {
  hrAutomationErrorText,
  useAutomationActivity,
  type AutomationActivityEntry,
  type HrAutomationModuleFilter,
} from "@/lib/api-client/custom-hooks";
import { formatWhen } from "./shared";

type IconType = ComponentType<{ size?: number; className?: string }>;

/** Who did it: the dot's icon and colour, and the word under the title ("Department Head", never "HOD"). */
const ACTOR: Record<string, { icon: IconType; tone: string; word: string }> = {
  hr: { icon: UserCheck, tone: "bg-blue-100 text-blue-700", word: "HR" },
  system: { icon: Bot, tone: "bg-slate-100 text-slate-600", word: "System" },
  candidate: { icon: User, tone: "bg-violet-100 text-violet-700", word: "Candidate" },
  employee: { icon: User, tone: "bg-emerald-100 text-emerald-700", word: "Employee" },
  department: { icon: Building2, tone: "bg-amber-100 text-amber-700", word: "Department" },
  hod: { icon: Users, tone: "bg-amber-100 text-amber-700", word: "Department Head" },
  md: { icon: Crown, tone: "bg-rose-100 text-rose-700", word: "MD" },
};

/** An email event gets the envelope whoever sent it. */
const iconFor = (entry: AutomationActivityEntry): IconType =>
  entry.event.startsWith("email") ? Mail : (ACTOR[entry.actorType]?.icon ?? History);

/**
 * What happened to a record, newest first, as a vertical timeline: the event, who did it (HR, the system, the candidate,
 * the employee, the Department Head, the MD) and when, with its detail. Pass `entries` to draw a list the page already has,
 * or the record (refType + refId) to read it from the server.
 */
export function ActivityTimeline({
  module,
  refType,
  refId,
  entries,
  title = "Activity",
  className,
}: {
  module?: HrAutomationModuleFilter;
  refType?: string;
  refId?: number | null;
  entries?: AutomationActivityEntry[];
  title?: string;
  className?: string;
}) {
  const fetched = useAutomationActivity(
    { module: module ?? "all", refType: refType ?? "", refId: refId ?? null },
    entries === undefined && !!refType,
  );
  const list = entries ?? (Array.isArray(fetched.data) ? fetched.data : []);
  const loading = entries === undefined && fetched.isLoading;

  return (
    <section className={cn("min-w-0", className)} data-testid="activity-timeline">
      <h3 className="mb-3 text-sm font-bold text-slate-900">{title}</h3>
      {loading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : entries === undefined && fetched.isError ? (
        <p role="alert" className="text-sm text-red-700">
          {hrAutomationErrorText(fetched.error, "The activity could not be loaded.")}
        </p>
      ) : list.length === 0 ? (
        <p className="text-sm text-slate-500">Nothing has happened yet.</p>
      ) : (
        <ol className="relative space-y-4 border-l border-slate-200 pl-6">
          {list.map((entry) => {
            const actor = ACTOR[entry.actorType] ?? { tone: "bg-slate-100 text-slate-600", word: entry.actorType };
            const Icon = iconFor(entry);
            return (
              <li key={entry.id} className="relative" data-testid={`activity-${entry.id}`}>
                <span
                  className={cn(
                    "absolute -left-[37px] top-0 flex h-6 w-6 items-center justify-center rounded-full ring-4 ring-white",
                    actor.tone,
                  )}
                  aria-hidden
                >
                  <Icon size={12} />
                </span>
                <p className="text-sm font-semibold leading-snug text-slate-900">{entry.title}</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {actor.word}
                  {entry.actorName ? ` · ${entry.actorName}` : ""} · {formatWhen(entry.createdAt)}
                </p>
                {entry.detail && (
                  <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-600">{entry.detail}</p>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export default ActivityTimeline;
