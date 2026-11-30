import { useEffect, useState } from "react";
import { Ban, CalendarClock, Loader2, RotateCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataPagination } from "@/components/ui/DataPagination";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { FIRST, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  hrAutomationErrorText,
  useHrQueue,
  useHrQueueAction,
  type HrAutomationModuleFilter,
  type HrQueueAction,
  type HrQueueJob,
  type HrQueueStatus,
} from "@/lib/api-client/custom-hooks";
import { COMMUNICATION_KEY } from "./EmailLogPanel";
import { QUEUE_STATUS_LABEL, QUEUE_STATUS_TONE, formatWhen, listOf, moduleLabel } from "./shared";

const PAGE_SIZE = 25;

const DONE_WORD: Record<HrQueueAction, string> = {
  cancel: "Cancelled",
  "send-now": "Sent now",
  retry: "Set to try again",
};

const canAct = (job: HrQueueJob) => job.status === "scheduled" || job.status === "failed";

/**
 * The automatic emails waiting in the queue (and what became of the others): due time, tries, the last error, with Send
 * now, Retry (a failed one) and Cancel (with an optional reason).
 */
export function EmailQueuePanel({
  module,
  refType,
  refId,
  title = "Scheduled emails",
  className,
  testId = "email-queue",
}: {
  module: HrAutomationModuleFilter;
  refType?: string;
  refId?: number | null;
  title?: string;
  className?: string;
  testId?: string;
}) {
  const { toast } = useToast();
  const mayAct = useLevel()(COMMUNICATION_KEY) === "edit";
  const [status, setStatus] = useState<HrQueueStatus | "">("");
  const [page, setPage] = useState(1);
  const [cancelling, setCancelling] = useState<HrQueueJob | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<{ id: number; action: HrQueueAction } | null>(null);
  const act = useHrQueueAction();

  useEffect(() => setPage(1), [status, module, refType, refId]);

  const forRecord = refType !== undefined;
  const { data, isLoading, isError, error, isPlaceholderData } = useHrQueue(
    { module, refType, refId, status, page, pageSize: PAGE_SIZE },
    !forRecord || refId != null,
  );
  const rows = Array.isArray(data?.items) ? data.items : [];
  const total = typeof data?.total === "number" ? data.total : rows.length;

  const run = (job: HrQueueJob, action: HrQueueAction, why?: string) => {
    setBusy({ id: job.id, action });
    act.mutate(
      { id: job.id, action, reason: why },
      {
        onSuccess: () => {
          toast({ title: DONE_WORD[action], description: job.emailTypeLabel || job.emailType });
          setCancelling(null);
          setReason("");
        },
        onError: (err) =>
          toast({
            title: "That did not work",
            description: hrAutomationErrorText(err, "Please try again."),
            variant: "destructive",
          }),
        onSettled: () => setBusy(null),
      },
    );
  };

  return (
    <section
      className={cn("@container clay-card min-w-0 rounded-2xl border border-slate-100 bg-white", className)}
      data-testid={testId}
    >
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            {isLoading ? "Loading" : `${total} email${total === 1 ? "" : "s"}`} · reminders and notices the system sends
            on its own, at their time
          </p>
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as HrQueueStatus | "")}
          aria-label="Status"
          className="h-9 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700"
          data-testid={`${testId}-status`}
        >
          <option value="">All statuses</option>
          {(Object.keys(QUEUE_STATUS_LABEL) as HrQueueStatus[]).map((s) => (
            <option key={s} value={s}>
              {QUEUE_STATUS_LABEL[s]}
            </option>
          ))}
        </select>
      </header>

      <div className="mt-3">
        {isLoading ? (
          <div className="space-y-2 px-4 pb-4">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : isError ? (
          <p role="alert" className="mx-4 mb-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700">
            {hrAutomationErrorText(error, "The queue could not be loaded.")}
          </p>
        ) : rows.length === 0 ? (
          <div
            className="mx-4 mb-4 flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-200 px-6 py-8 text-center"
            data-testid={`${testId}-empty`}
          >
            <CalendarClock size={22} className="text-slate-400" aria-hidden />
            <p className="text-sm font-semibold text-slate-700">Nothing in the queue</p>
            <p className="max-w-sm text-xs text-slate-500">
              {status ? "Pick another status to see more." : "Automatic reminders appear here when they are scheduled."}
            </p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Email</TableHead>
                <TableHead className="hidden @2xl:table-cell">To</TableHead>
                <TableHead className="hidden @xl:table-cell">Due</TableHead>
                <TableHead className="hidden @lg:table-cell">Status</TableHead>
                <TableHead className={cn(LAST, "text-right")}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={isPlaceholderData ? "opacity-60 transition-opacity" : "transition-opacity"}>
              {rows.map((job) => {
                const to = listOf(job.to);
                const tries = `${job.attempts} of ${job.maxAttempts} tries`;
                return (
                  <TableRow key={job.id} data-testid={`queue-row-${job.id}`}>
                    <TableCell className={cn(FIRST, "w-full max-w-0")}>
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {job.emailTypeLabel || job.emailType}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {job.stage ? `${job.stage} · ` : ""}
                        {module === "all" ? `${moduleLabel(job.module)} · ` : ""}
                        <span className="@xl:hidden">Due {formatWhen(job.dueAt)}</span>
                        <span className="hidden @xl:inline">{tries}</span>
                      </p>
                      {job.lastError && (
                        <p className="line-clamp-1 text-xs text-red-700" title={job.lastError}>
                          {job.lastError}
                        </p>
                      )}
                      {job.cancelledReason && (
                        <p className="line-clamp-1 text-xs text-slate-500" title={job.cancelledReason}>
                          Cancelled: {job.cancelledReason}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 @lg:hidden">
                        <Pill tone={QUEUE_STATUS_TONE[job.status] ?? "neutral"}>
                          {QUEUE_STATUS_LABEL[job.status] ?? job.status}
                        </Pill>
                        <span className="truncate text-xs text-slate-600 @2xl:hidden">
                          To {job.recipientName || to[0] || "—"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-[14rem] @2xl:table-cell">
                      <p className="truncate text-sm text-slate-700">{job.recipientName || to[0] || "—"}</p>
                      <p className="truncate text-xs text-muted-foreground">{job.recipientName ? to.join(", ") : ""}</p>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-xs text-slate-600 @xl:table-cell">
                      {formatWhen(job.dueAt)}
                    </TableCell>
                    <TableCell className="hidden @lg:table-cell">
                      <Pill tone={QUEUE_STATUS_TONE[job.status] ?? "neutral"} testId={`queue-status-${job.id}`}>
                        {QUEUE_STATUS_LABEL[job.status] ?? job.status}
                      </Pill>
                    </TableCell>
                    <TableCell className={LAST}>
                      {mayAct && canAct(job) ? (
                        <RowActions>
                          <RowAction
                            label="Send now"
                            icon={<Send size={15} />}
                            color="blue"
                            onClick={() => run(job, "send-now")}
                            busy={busy?.id === job.id && busy.action === "send-now"}
                            disabled={busy !== null}
                            testId={`queue-send-${job.id}`}
                            aria="Send this email now"
                          />
                          {job.status === "failed" && (
                            <RowAction
                              label="Try again"
                              icon={<RotateCw size={15} />}
                              color="emerald"
                              onClick={() => run(job, "retry")}
                              busy={busy?.id === job.id && busy.action === "retry"}
                              disabled={busy !== null}
                              testId={`queue-retry-${job.id}`}
                              aria="Try this email again"
                            />
                          )}
                          <RowAction
                            label="Cancel"
                            icon={<Ban size={15} />}
                            color="red"
                            onClick={() => {
                              setReason("");
                              setCancelling(job);
                            }}
                            disabled={busy !== null}
                            testId={`queue-cancel-${job.id}`}
                            aria="Cancel this email"
                          />
                        </RowActions>
                      ) : (
                        <span className="block text-right text-xs text-slate-400">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {!isLoading && !isError && total > PAGE_SIZE && (
        <DataPagination
          page={page}
          totalPages={Math.max(1, Math.ceil(total / PAGE_SIZE))}
          onPageChange={setPage}
          totalItems={total}
          className="border-t px-4"
        />
      )}

      <Dialog open={cancelling !== null} onOpenChange={(o) => !o && setCancelling(null)}>
        <DialogContent className="max-w-md" data-testid="queue-cancel-dialog">
          <DialogHeader>
            <DialogTitle>Cancel this email?</DialogTitle>
            <DialogDescription>
              {cancelling
                ? `${cancelling.emailTypeLabel || cancelling.emailType}, due ${formatWhen(cancelling.dueAt)}. It will not be sent.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason (optional)"
            aria-label="Reason for cancelling"
            data-testid="queue-cancel-reason"
          />
          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setCancelling(null)} disabled={act.isPending}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              size="sm"
              className="gap-1.5"
              onClick={() => cancelling && run(cancelling, "cancel", reason.trim())}
              disabled={act.isPending}
              data-testid="queue-cancel-confirm"
            >
              {act.isPending ? <Loader2 size={13} className="animate-spin" /> : <Ban size={13} />}
              Cancel the email
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export default EmailQueuePanel;
