import { Link } from "wouter";
import { AlertTriangle, ArrowRight, Factory, ShieldCheck, Users } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { errorMessage } from "../compensation/logic";
import { useKindOverview, type RevisionKind } from "./requests/api";
import { KIND_META } from "./requests/logic";

/**
 * The hub's Overview: one card per page (Staff, Production) with what is waiting, approved but not in effect yet and
 * applied, who approves, and the way in. A production card without a Factory Manager says so: nothing can be sent then.
 */
export default function OverviewTab({ kinds }: { kinds: RevisionKind[] }) {
  return (
    <div className="space-y-4 pt-3" data-testid="increment-overview">
      <div className="grid gap-4 lg:grid-cols-2">
        {kinds.map((kind) => (
          <KindCard key={kind} kind={kind} />
        ))}
      </div>
      <Card className="rounded-2xl">
        <CardContent className="flex items-start gap-3 p-4 text-sm text-slate-700">
          <ShieldCheck size={18} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden />
          <div className="space-y-1">
            <p className="font-semibold text-slate-900">Every salary change is approved before it takes effect</p>
            <p className="text-muted-foreground">
              The salary set when an employee is created stays fixed. Increments, promotions with a salary change and
              salary corrections are raised on the Staff or Production page and go to the approver as a secure link by
              email and WhatsApp. Once approved, the new salary is used from the payroll period holding the effective
              date; a finalized period never changes.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function KindCard({ kind }: { kind: RevisionKind }) {
  const meta = KIND_META[kind];
  const overview = useKindOverview(kind);
  const counts = overview.data?.counts;
  const fm = overview.data?.factoryManager ?? null;
  const Icon = kind === "production" ? Factory : Users;
  const figure = (label: string, value: number | undefined, tone: string, testId: string) => (
    <div className={cn("rounded-xl px-3 py-2", tone)} data-testid={testId}>
      <p className="text-[11px] font-medium opacity-75">{label}</p>
      {overview.isLoading ? (
        <Skeleton className="mt-1 h-6 w-10 bg-white/60" />
      ) : (
        <p className="text-xl font-black tabular-nums">{value ?? 0}</p>
      )}
    </div>
  );
  return (
    <Card className="rounded-2xl" data-testid={`overview-${kind}`}>
      <CardContent className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                kind === "production" ? "bg-amber-50 text-amber-700" : "bg-blue-50 text-blue-700",
              )}
            >
              <Icon size={18} aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="font-bold text-slate-900">{meta.title}</p>
              <p className="text-xs text-muted-foreground">{overview.data?.approverRule || meta.approverRule}</p>
            </div>
          </div>
          <Link
            href={meta.path}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            data-testid={`overview-${kind}-open`}
          >
            Open <ArrowRight size={13} aria-hidden />
          </Link>
        </div>
        {overview.isError ? (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert">
            {errorMessage(overview.error, "The figures could not be loaded.")}
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {figure("Waiting for approval", counts?.pending, "bg-amber-50 text-amber-800", `overview-${kind}-pending`)}
            {figure(
              "Approved, not in effect",
              counts?.approved,
              "bg-blue-50 text-blue-800",
              `overview-${kind}-approved`,
            )}
            {figure("Applied", counts?.applied, "bg-green-50 text-green-800", `overview-${kind}-applied`)}
          </div>
        )}
        {kind === "production" &&
          overview.isSuccess &&
          (fm ? (
            <p className="text-xs text-slate-700" data-testid="overview-factory-manager">
              Factory Manager: <b>{fm.name}</b> <span className="font-mono text-muted-foreground">{fm.code}</span>
              {fm.designation ? <span className="text-muted-foreground"> · {fm.designation}</span> : null}
            </p>
          ) : (
            <p
              className="flex flex-wrap items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              data-testid="overview-no-factory-manager"
            >
              <AlertTriangle size={13} aria-hidden /> No Factory Manager is set, so production requests cannot be sent.
              <Link href="/hr/user-management?tab=approvals" className="font-semibold underline">
                Set one
              </Link>
            </p>
          ))}
      </CardContent>
    </Card>
  );
}
