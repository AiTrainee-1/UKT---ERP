import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Fingerprint, Pencil, UserCheck, UserMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useContractWorkerPresence, type ContractWorker } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  cellTitle,
  dayChip,
  enrolmentChip,
  genderLabel,
  longDate,
  monthCounts,
  monthGrid,
  monthOf,
  monthTitle,
  shiftMonth,
  stampText,
  timeText,
  type CalendarCell,
  type CellStatus,
  type Rights,
} from "./logic";
import { ChipPill, DeviceId, LoadError } from "./parts";

function Fact({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-gray-50 px-3 py-2" data-testid={testId}>
      <p className="text-[11px] font-medium text-gray-500">{label}</p>
      <div className="truncate text-sm font-semibold text-gray-900">{children}</div>
    </div>
  );
}

const CELL: Record<CellStatus, string> = {
  present: "border-green-200 bg-green-50 text-green-900",
  absent: "border-red-200 bg-red-50 text-red-800",
  not_joined: "border-transparent bg-slate-50 text-slate-300",
  left: "border-transparent bg-slate-50 text-slate-300",
  future: "border-transparent bg-white text-slate-300",
  none: "border-slate-100 bg-white text-slate-500",
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** One contract worker: who they are, their device enrolment and their month of present / absent days. */
export function WorkerSheet({
  worker,
  today,
  rights,
  onClose,
  onEdit,
  onEnrol,
  onUnenrol,
  onLeave,
  onRejoin,
}: {
  worker: ContractWorker | null;
  today: string;
  rights: Rights;
  onClose: () => void;
  onEdit: (w: ContractWorker) => void;
  onEnrol: (w: ContractWorker) => void;
  onUnenrol: (w: ContractWorker) => void;
  onLeave: (w: ContractWorker) => void;
  onRejoin: (w: ContractWorker) => void;
}) {
  const [monthAsked, setMonth] = useState<string | null>(null);
  const [shownFor, setShownFor] = useState<number | null>(null);
  // a new worker opens on this month
  if ((worker?.id ?? null) !== shownFor) {
    setShownFor(worker?.id ?? null);
    setMonth(null);
  }
  const month = monthAsked ?? monthOf(today);
  const presence = useContractWorkerPresence(worker?.id ?? null, month);
  const cells: CalendarCell[] = worker
    ? monthGrid(month, presence.data ?? [], { today, joiningDate: worker.joiningDate, leftOn: worker.leftOn })
    : [];
  const counts = monthCounts(cells);
  const thisMonth = monthOf(today);
  const firstMonth = worker?.joiningDate ? monthOf(worker.joiningDate) : null;

  return (
    <Sheet open={worker !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg" data-testid="cw-worker-sheet">
        {worker && (
          <>
            <SheetHeader className="text-left">
              <SheetTitle className="pr-6">{worker.name}</SheetTitle>
              <SheetDescription>
                <span className="font-mono">{worker.code}</span>
                {worker.phone && <> · {worker.phone}</>}
              </SheetDescription>
              <div className="flex flex-wrap items-center gap-1.5">
                <ChipPill chip={dayChip(worker.today)} testId="cw-sheet-today" />
                <ChipPill chip={enrolmentChip(worker)} testId="cw-sheet-enrol" />
                {worker.status === "left" && (
                  <ChipPill chip={{ label: `Left ${longDate(worker.leftOn)}`, tone: "neutral" }} />
                )}
              </div>
            </SheetHeader>

            <div className="mt-5 space-y-5">
              <section className="grid grid-cols-2 gap-2">
                <Fact label="Device user id" testId="cw-sheet-device-id">
                  <DeviceId value={worker.deviceUserId} />
                </Fact>
                <Fact label="Contractor">{worker.contractor?.name || "—"}</Fact>
                <Fact label="Unit">{worker.unit?.name || "—"}</Fact>
                <Fact label="Work type">{worker.workType || "—"}</Fact>
                <Fact label="Joined">{longDate(worker.joiningDate) || "—"}</Fact>
                <Fact label="Gender">{genderLabel(worker.gender) || "—"}</Fact>
                <Fact label="ID proof" testId="cw-sheet-id-proof">
                  {worker.idProofMasked ? `${worker.idProofType ?? "ID"} ${worker.idProofMasked}` : "—"}
                </Fact>
                <Fact label="Enrolled on">
                  {worker.enrolledDevices.length
                    ? worker.enrolledDevices.map((d) => d.label || "Any device").join(", ")
                    : worker.enrolled
                      ? "A device"
                      : "Not enrolled"}
                </Fact>
                <Fact label="First punch" testId="cw-sheet-first-punch">
                  {stampText(worker.firstPunchAt) || "Never"}
                </Fact>
                <Fact label="Last punch">{stampText(worker.lastPunchAt) || "Never"}</Fact>
              </section>

              {worker.notes && (
                <p className="rounded-xl bg-gray-50 px-3 py-2 text-sm text-gray-700">
                  <span className="block text-[11px] font-medium text-gray-500">Notes</span>
                  {worker.notes}
                </p>
              )}

              {rights.editWorkers && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" className="gap-1.5" onClick={() => onEdit(worker)} data-testid="cw-sheet-edit">
                    <Pencil size={13} /> Edit details
                  </Button>
                  {worker.enrolled ? (
                    <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onUnenrol(worker)}>
                      <Fingerprint size={13} /> Unenrol
                    </Button>
                  ) : (
                    worker.status === "active" && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => onEnrol(worker)}
                        data-testid="cw-sheet-enrol-action"
                      >
                        <Fingerprint size={13} /> Mark enrolled
                      </Button>
                    )
                  )}
                  {worker.status === "active" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 text-red-700"
                      onClick={() => onLeave(worker)}
                    >
                      <UserMinus size={13} /> Mark as left
                    </Button>
                  )}
                  {worker.status === "left" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5 text-emerald-700"
                      onClick={() => onRejoin(worker)}
                      data-testid="cw-sheet-rejoin"
                    >
                      <UserCheck size={13} /> Re-join
                    </Button>
                  )}
                </div>
              )}

              <section className="space-y-2" data-testid="cw-calendar">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-gray-900">Presence</h3>
                  <div className="flex items-center gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label="Previous month"
                      disabled={!!firstMonth && month <= firstMonth}
                      onClick={() => setMonth(shiftMonth(month, -1))}
                      data-testid="cw-calendar-prev"
                    >
                      <ChevronLeft size={16} />
                    </Button>
                    <span className="min-w-[8.5rem] text-center text-sm font-semibold" data-testid="cw-calendar-month">
                      {monthTitle(month)}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label="Next month"
                      disabled={month >= thisMonth}
                      onClick={() => setMonth(shiftMonth(month, 1))}
                      data-testid="cw-calendar-next"
                    >
                      <ChevronRight size={16} />
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground" data-testid="cw-calendar-counts">
                  {presence.data ? `${counts.present} present · ${counts.absent} absent` : "Loading"}
                </p>
                {presence.isError && !presence.data ? (
                  <LoadError what="the month" onRetry={() => void presence.refetch()} />
                ) : presence.isLoading ? (
                  <Skeleton className="h-56 w-full rounded-xl" />
                ) : (
                  <div className={cn("grid grid-cols-7 gap-1", presence.isPlaceholderData && "opacity-60")}>
                    {WEEKDAYS.map((d) => (
                      <span key={d} className="pb-1 text-center text-[10px] font-semibold text-slate-500">
                        {d}
                      </span>
                    ))}
                    {cells.map((c) =>
                      c.kind === "blank" ? (
                        <span key={c.key} aria-hidden />
                      ) : (
                        <span
                          key={c.key}
                          title={cellTitle(c)}
                          aria-label={cellTitle(c)}
                          data-testid={`cw-day-${c.date}`}
                          data-status={c.status}
                          className={cn(
                            "flex min-h-[3rem] flex-col items-center justify-start rounded-lg border px-0.5 py-1 text-center",
                            CELL[c.status],
                            c.today && "ring-2 ring-teal-500 ring-offset-1",
                          )}
                        >
                          <span className="text-xs font-bold">{c.day}</span>
                          {c.status === "present" && (
                            <span className="text-[10px] font-semibold tabular-nums">{timeText(c.firstPunch)}</span>
                          )}
                          {c.status === "absent" && <span className="text-[10px] font-bold">A</span>}
                        </span>
                      ),
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-slate-500">
                  <span className="flex items-center gap-1">
                    <span className="h-2.5 w-2.5 rounded bg-green-200" /> Present (first punch)
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="h-2.5 w-2.5 rounded bg-red-200" /> Absent
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="h-2.5 w-2.5 rounded bg-slate-200" /> Not counted
                  </span>
                </div>
              </section>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
