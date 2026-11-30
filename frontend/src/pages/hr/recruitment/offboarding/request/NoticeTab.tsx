import { useEffect, useState } from "react";
import { CalendarClock, ClipboardList, Loader2, Plus, Save, ShieldCheck, TimerReset, Trash2 } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  offboardingErrorText,
  useSaveHandover,
  type OffboardingHandoverItem,
  type ResignationDetail,
} from "@/lib/api-client/custom-hooks";
import { HANDOVER_ITEM_LABEL, allowed, daysText, formatDate, noticeOf, todayIso } from "../logic";
import { Detail, FormRow, HandoverPill, NativeSelect, NoticeBar, ServerProblem } from "../parts";

/** The handover HR records (the employee's own comes from the exit portal): what is handed over, to whom, done or not. */
function HandoverForm({ detail, onDone }: { detail: ResignationDetail; onDone: () => void }) {
  const { toast } = useToast();
  const save = useSaveHandover();
  const h = detail.handover;
  const [summary, setSummary] = useState(h?.summary ?? "");
  const [items, setItems] = useState<OffboardingHandoverItem[]>(h?.items?.length ? h.items : []);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setSummary(h?.summary ?? "");
    setItems(h?.items?.length ? h.items : []);
  }, [h]);
  const setItem = (i: number, patch: Partial<OffboardingHandoverItem>) =>
    setItems((list) => list.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const empty = !summary.trim() && items.every((i) => !i.item.trim());
  return (
    <div className="space-y-3" data-testid="handover-form">
      <FormRow label="Work handover summary" htmlFor="ho-summary">
        <Textarea
          id="ho-summary"
          rows={3}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          className="rounded-xl text-sm"
          placeholder="Pending work, files, passwords handed over to the department, contacts"
          data-testid="ho-summary"
        />
      </FormRow>
      <div className="space-y-2">
        <p className="text-xs font-semibold text-slate-600">Items</p>
        {items.map((it, i) => (
          <div
            key={i}
            className="grid gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_8rem_auto]"
            data-testid={`ho-item-${i}`}
          >
            <Input
              value={it.item}
              onChange={(e) => setItem(i, { item: e.target.value })}
              placeholder="Laptop, project files, keys…"
              aria-label="Item"
              className="h-9 rounded-xl"
            />
            <Input
              value={it.handedTo}
              onChange={(e) => setItem(i, { handedTo: e.target.value })}
              placeholder="Handed to"
              aria-label="Handed to"
              className="h-9 rounded-xl"
            />
            <NativeSelect
              value={it.status}
              onChange={(v) => setItem(i, { status: v as OffboardingHandoverItem["status"] })}
              label="Status"
            >
              <option value="pending">Pending</option>
              <option value="handed_over">Handed over</option>
              <option value="not_applicable">Not applicable</option>
            </NativeSelect>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 text-red-500 hover:bg-red-50"
              onClick={() => setItems((list) => list.filter((_, j) => j !== i))}
              aria-label="Remove the item"
            >
              <Trash2 size={14} />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={() => setItems((list) => [...list, { item: "", handedTo: "", status: "pending" }])}
          data-testid="ho-add"
        >
          <Plus size={13} /> Add an item
        </Button>
      </div>
      <ServerProblem text={problem} testId="ho-error" />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onDone} disabled={save.isPending}>
          Cancel
        </Button>
        <Button
          className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
          disabled={save.isPending || empty}
          onClick={() => {
            setProblem(null);
            save.mutate(
              {
                id: detail.request.id,
                summary: summary.trim(),
                items: items
                  .filter((i) => i.item.trim())
                  .map((i) => ({ ...i, item: i.item.trim(), handedTo: i.handedTo.trim() })),
                handedToId: h?.handedTo?.id ?? null,
              },
              {
                onSuccess: () => {
                  toast({ title: "Handover saved" });
                  onDone();
                },
                onError: (err: unknown) => setProblem(offboardingErrorText(err, "The handover could not be saved.")),
              },
            );
          }}
          data-testid="ho-save"
        >
          {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          Save handover
        </Button>
      </div>
    </div>
  );
}

/**
 * The notice period (the owner's tracker: served / total, the days left, the resignation and last working dates, how the
 * date was worked out, every change of it with its reason, an early release or a waiver) with Change the last working
 * date / Early release / Notice waiver, and next to it the work handover (the employee's from the exit portal, or one HR
 * records) with the Department Head's acknowledgement.
 */
export default function NoticeTab({
  detail,
  canEdit,
  onChangeLwd,
  onEarlyRelease,
  onWaiver,
  today = todayIso(),
}: {
  detail: ResignationDetail;
  canEdit: boolean;
  onChangeLwd: () => void;
  onEarlyRelease: () => void;
  onWaiver: () => void;
  today?: string;
}) {
  const { toast } = useToast();
  const acknowledge = useSaveHandover();
  const [editing, setEditing] = useState(false);
  const r = detail.request;
  const figures = noticeOf({ ...r, notice: detail.notice ?? r.notice }, today);
  const n = detail.notice ?? r.notice;
  const h = detail.handover;
  const history = n?.history ?? [];
  const mayHandover = canEdit && allowed(detail, "handover");

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="notice-tab">
      <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5" data-testid="notice-card">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
            <CalendarClock size={15} className="text-[#006496]" aria-hidden /> Notice period
          </h3>
          <span className="text-xs text-slate-500">
            {n?.days ?? figures.days}-day {n?.basis === "working" ? "working-day" : "calendar"} notice
          </span>
        </div>
        <NoticeBar percent={figures.percent} served={figures.served} days={figures.days} testId="notice-progress" />
        <p className="mt-2 text-sm font-semibold text-slate-800" data-testid="notice-left">
          {figures.left === 0 ? "The last working day has been reached" : `${daysText(figures.left)} left`}
        </p>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          <Detail label="Resignation date">{formatDate(r.submittedOn)}</Detail>
          <Detail label="Last working date" testId="notice-lwd">
            {formatDate(figures.lwd)}
            {n?.confirmed ? " (confirmed)" : ""}
          </Detail>
          <Detail label="By the policy">{formatDate(n?.computed ?? r.computedLwd)}</Detail>
          <Detail label="Asked for by the employee">{formatDate(n?.requested ?? r.requestedLwd)}</Detail>
        </dl>
        {(r.earlyRelease || r.noticeWaiver || n?.short) && (
          <div className="mt-3 space-y-1.5 text-xs">
            {r.earlyRelease && (
              <p className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-sky-900" data-testid="early-release-note">
                Early release approved{n?.earlyReleaseApprovedBy ? ` by ${n.earlyReleaseApprovedBy}` : ""}
                {n?.earlyReleaseReason ? `: ${n.earlyReleaseReason}` : ""}
              </p>
            )}
            {r.noticeWaiver && (
              <p className="rounded-lg bg-sky-50 px-2.5 py-1.5 text-sky-900" data-testid="waiver-note">
                Notice waived{n?.noticeWaiverApprovedBy ? ` by ${n.noticeWaiverApprovedBy}` : ""}
                {n?.noticeWaiverReason ? `: ${n.noticeWaiverReason}` : ""}
              </p>
            )}
            {n?.short && !r.earlyRelease && !r.noticeWaiver && (
              <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-amber-900" data-testid="short-note">
                The notice is {n.shortByDays} {n.shortByDays === 1 ? "day" : "days"} shorter than the policy: the
                settlement may suggest a notice period recovery.
              </p>
            )}
          </div>
        )}
        {history.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-3">
            <p className="mb-1.5 text-xs font-semibold text-slate-600">Changes of the last working date</p>
            <ul className="space-y-1.5" data-testid="lwd-history">
              {history.map((c, i: number) => (
                <li key={i} className="text-xs text-slate-600">
                  <span className="font-medium text-slate-800">
                    {formatDate(c.from)} → {formatDate(c.to)}
                  </span>
                  {c.reason ? ` · ${c.reason}` : ""}
                  {c.by ? ` · ${c.by}` : ""}
                  {c.at ? `, ${formatWhen(c.at)}` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
        {canEdit && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
            {allowed(detail, "changeLwd") && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={onChangeLwd}
                data-testid="notice-change-lwd"
              >
                <CalendarClock size={13} /> Change last working date
              </Button>
            )}
            {allowed(detail, "earlyRelease") && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={onEarlyRelease}
                data-testid="notice-early"
              >
                <TimerReset size={13} /> Early release
              </Button>
            )}
            {allowed(detail, "noticeWaiver") && (
              <Button size="sm" variant="outline" className="gap-1.5" onClick={onWaiver} data-testid="notice-waiver">
                <ShieldCheck size={13} /> {r.noticeWaiver ? "Withdraw the waiver" : "Notice waiver"}
              </Button>
            )}
          </div>
        )}
      </section>

      <section
        className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
        data-testid="handover-card"
      >
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
            <ClipboardList size={15} className="text-[#006496]" aria-hidden /> Work handover
          </h3>
          <HandoverPill
            status={h?.hodAcknowledgedAt ? "acknowledged" : h?.submittedAt ? "submitted" : "not_started"}
            testId="handover-status"
          />
        </div>
        {editing ? (
          <HandoverForm detail={detail} onDone={() => setEditing(false)} />
        ) : !h || (!h.summary && (h.items ?? []).length === 0) ? (
          <p className="text-sm text-slate-500" data-testid="handover-empty">
            Nothing handed over yet. The employee fills it in on the exit portal (a reminder goes 15 days before the
            last working date), or HR records it here.
          </p>
        ) : (
          <div className="space-y-3">
            {h.summary && <p className="whitespace-pre-line text-sm text-slate-800">{h.summary}</p>}
            {(h.items ?? []).length > 0 && (
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100" data-testid="handover-items">
                {h.items.map((it, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-slate-900">{it.item}</span>
                      {it.handedTo && <span className="block truncate text-xs text-slate-500">to {it.handedTo}</span>}
                    </span>
                    <span className={it.status === "pending" ? "text-xs text-amber-700" : "text-xs text-emerald-700"}>
                      {HANDOVER_ITEM_LABEL[it.status] ?? it.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-slate-500">
              {h.submittedAt
                ? `Submitted ${formatWhen(h.submittedAt)}${h.submittedBy ? ` by ${h.submittedBy}` : ""}`
                : ""}
              {h.hodAcknowledgedAt
                ? ` · acknowledged by ${h.hodAcknowledgedBy ?? "the Department Head"} ${formatWhen(h.hodAcknowledgedAt)}`
                : ""}
            </p>
          </div>
        )}
        {mayHandover && !editing && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => setEditing(true)}
              data-testid="handover-edit"
            >
              <ClipboardList size={13} /> {h?.submittedAt ? "Edit handover" : "Record handover"}
            </Button>
            {h?.submittedAt && !h.hodAcknowledgedAt && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                disabled={acknowledge.isPending}
                onClick={() =>
                  acknowledge.mutate(
                    {
                      id: r.id,
                      summary: h.summary,
                      items: h.items ?? [],
                      handedToId: h.handedTo?.id ?? null,
                      acknowledge: true,
                    },
                    {
                      onSuccess: () => toast({ title: "Handover acknowledged" }),
                      onError: (err: unknown) =>
                        toast({
                          title: "Couldn't record the acknowledgement",
                          description: offboardingErrorText(err, "Please try again."),
                          variant: "destructive",
                        }),
                    },
                  )
                }
                data-testid="handover-ack"
              >
                {acknowledge.isPending ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                Department Head acknowledged
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
