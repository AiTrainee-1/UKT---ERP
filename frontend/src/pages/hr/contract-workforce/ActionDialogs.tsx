import { useState } from "react";
import { Fingerprint, Loader2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import {
  useDeactivateContractor,
  useEnrolContractWorker,
  useMarkContractWorkerLeft,
  useUpdateContractWorker,
  useUpdateContractor,
  type ContractDevice,
  type ContractWorker,
  type Contractor,
} from "@/lib/api-client/custom-hooks";
import { errorText, isIsoDate, longDate, stampText } from "./logic";
import { Field, SELECT_CLASS } from "./parts";

/** Devices of the worker's unit first, then the rest, each by name. */
function devicesFor(devices: readonly ContractDevice[], unitId: number | null | undefined): ContractDevice[] {
  return [...devices].sort(
    (a, b) => Number(b.unit?.id === unitId) - Number(a.unit?.id === unitId) || a.label.localeCompare(b.label),
  );
}

/**
 * Enrol: HR has added the device user id on a biometric device and ticks it here (owner 2026-12-01), choosing the device
 * (or any device). Unenrol: untick it for one device. A worker's first punch from the id marks them registered by itself.
 */
export function EnrolDialog({
  target,
  devices,
  devicesLoading,
  onClose,
}: {
  target: { worker: ContractWorker; mode: "enrol" | "unenrol" } | null;
  devices: ContractDevice[];
  devicesLoading: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const enrol = useEnrolContractWorker();
  const [deviceId, setDeviceId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const w = target?.worker ?? null;
  const unenrolling = target?.mode === "unenrol";
  const enrolled = w?.enrolledDevices ?? [];
  const choices = unenrolling
    ? enrolled.map((d) => ({ value: d.id === null ? "" : String(d.id), label: d.label || "Any device" }))
    : [
        { value: "", label: "Any device" },
        ...devicesFor(devices, w?.unit?.id).map((d) => ({
          value: String(d.id),
          label: d.unit?.name ? `${d.label} · ${d.unit.name}` : d.label,
        })),
      ];
  const value = choices.some((c) => c.value === deviceId) ? deviceId : (choices[0]?.value ?? "");

  const close = () => {
    setDeviceId("");
    setError(null);
    onClose();
  };

  const run = async () => {
    if (!w) return;
    try {
      await enrol.mutateAsync({ id: w.id, deviceId: value ? Number(value) : null, enrolled: !unenrolling });
      toast({
        title: unenrolling ? `${w.name} unenrolled` : `${w.name} marked enrolled`,
        description: unenrolling
          ? "Punches from the number are still counted if they come."
          : `Device user id ${w.deviceUserId}. The first punch from it confirms the enrolment.`,
      });
      close();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Dialog open={w !== null} onOpenChange={(o) => !o && !enrol.isPending && close()}>
      <DialogContent className="w-[calc(100%-1rem)] max-w-md" data-testid="cw-enrol-dialog">
        {w && (
          <>
            <DialogHeader className="text-left">
              <DialogTitle className="flex items-center gap-2">
                <Fingerprint size={18} className={unenrolling ? "text-amber-600" : "text-emerald-600"} />
                {unenrolling ? `Unenrol ${w.name}?` : `Enrol ${w.name} on a device`}
              </DialogTitle>
              <DialogDescription>
                {unenrolling
                  ? "Untick the device this worker is no longer on. Use it when the user id was removed from the device."
                  : "Add this number as the user id on the biometric device, record the finger or face, then tick it here."}
              </DialogDescription>
            </DialogHeader>
            {!unenrolling && (
              <div className="rounded-xl border-2 border-dashed border-teal-300 bg-teal-50/60 px-4 py-3 text-center">
                <p className="text-xs font-semibold text-teal-900">Device user id</p>
                <p className="font-mono text-3xl font-black tracking-wider text-teal-800" data-testid="cw-enrol-number">
                  {w.deviceUserId}
                </p>
              </div>
            )}
            {(!unenrolling || choices.length > 1) && (
              <Field label={unenrolling ? "Device" : "Enrolled on"} htmlFor="cw-enrol-device">
                <select
                  id="cw-enrol-device"
                  className={SELECT_CLASS}
                  value={value}
                  disabled={devicesLoading && !unenrolling}
                  onChange={(e) => setDeviceId(e.target.value)}
                  data-testid="cw-enrol-device"
                >
                  {choices.map((c) => (
                    <option key={c.value || "any"} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {unenrolling && w.firstPunchAt && (
              <p className="text-xs text-muted-foreground">First punch from this id: {stampText(w.firstPunchAt)}.</p>
            )}
            {error && (
              <p className="text-sm font-medium text-red-600" role="alert" data-testid="cw-enrol-error">
                {error}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={close} disabled={enrol.isPending}>
                Cancel
              </Button>
              <Button
                onClick={() => void run()}
                disabled={enrol.isPending}
                variant={unenrolling ? "destructive" : "default"}
                className="gap-1.5"
                data-testid="cw-enrol-confirm"
              >
                {enrol.isPending && <Loader2 size={14} className="animate-spin" />}
                {unenrolling ? "Unenrol" : "Mark enrolled"}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Mark as left on a day: they count until that day and are never absent after it. */
export function LeaveDialog({
  worker,
  today,
  onClose,
}: {
  worker: ContractWorker | null;
  today: string;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const leave = useMarkContractWorkerLeft();
  const [leftOn, setLeftOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const day = leftOn || today;

  const close = () => {
    setLeftOn("");
    setError(null);
    onClose();
  };

  const run = async () => {
    if (!worker) return;
    if (!isIsoDate(day)) return setError("Enter the last working day.");
    if (worker.joiningDate && day < worker.joiningDate)
      return setError(`The last day cannot be before joining (${longDate(worker.joiningDate)}).`);
    try {
      await leave.mutateAsync({ id: worker.id, leftOn: day });
      toast({ title: `${worker.name} marked as left`, description: `Last day ${longDate(day)}.` });
      close();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Dialog open={worker !== null} onOpenChange={(o) => !o && !leave.isPending && close()}>
      <DialogContent className="w-[calc(100%-1rem)] max-w-md" data-testid="cw-leave-dialog">
        {worker && (
          <>
            <DialogHeader className="text-left">
              <DialogTitle>Mark {worker.name} as left?</DialogTitle>
              <DialogDescription>
                They stay on record with their presence history, are no longer counted from the day after, and drop out
                of the active list. Remove their user id from the device too.
              </DialogDescription>
            </DialogHeader>
            <Field label="Last working day" htmlFor="cw-leave-date" required>
              <Input
                id="cw-leave-date"
                type="date"
                value={day}
                min={worker.joiningDate ?? undefined}
                max={today}
                onChange={(e) => {
                  setLeftOn(e.target.value);
                  setError(null);
                }}
                data-testid="cw-leave-date"
              />
            </Field>
            {error && (
              <p className="text-sm font-medium text-red-600" role="alert" data-testid="cw-leave-error">
                {error}
              </p>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={close} disabled={leave.isPending}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => void run()}
                disabled={leave.isPending}
                className="gap-1.5"
                data-testid="cw-leave-confirm"
              >
                {leave.isPending && <Loader2 size={14} className="animate-spin" />}
                Mark as left
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A worker who left comes back: active again from today, the leaving date cleared (PATCH status active). */
export function RejoinDialog({ worker, onClose }: { worker: ContractWorker | null; onClose: () => void }) {
  const { toast } = useToast();
  const update = useUpdateContractWorker();

  const run = async () => {
    if (!worker) return;
    try {
      await update.mutateAsync({ id: worker.id, body: { status: "active" } });
      toast({
        title: `${worker.name} is active again`,
        description: `Enrol ${worker.deviceUserId} on the device again if it was removed.`,
      });
      onClose();
    } catch (e) {
      toast({ title: "Not re-joined", description: errorText(e), variant: "destructive" });
    }
  };

  return (
    <AlertDialog open={worker !== null} onOpenChange={(o) => !o && !update.isPending && onClose()}>
      <AlertDialogContent data-testid="cw-rejoin-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Mark {worker?.name} active again?</AlertDialogTitle>
          <AlertDialogDescription>
            They count again from today with the same code and device user id ({worker?.deviceUserId}); the leaving date
            ({longDate(worker?.leftOn)}) is cleared. Their earlier presence stays as it was.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={update.isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              void run();
            }}
            disabled={update.isPending}
            data-testid="cw-rejoin-confirm"
          >
            Mark active
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Deactivate (DELETE: kept on record) or bring back a contractor. */
export function ContractorStatusDialog({
  contractor,
  onClose,
}: {
  contractor: Contractor | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const deactivate = useDeactivateContractor();
  const update = useUpdateContractor();
  const busy = deactivate.isPending || update.isPending;
  const activating = contractor?.status === "inactive";

  const run = async () => {
    if (!contractor) return;
    try {
      if (activating) await update.mutateAsync({ id: contractor.id, body: { status: "active" } });
      else await deactivate.mutateAsync(contractor.id);
      toast({ title: `${contractor.name} ${activating ? "activated" : "deactivated"}` });
      onClose();
    } catch (e) {
      toast({
        title: activating ? "Not activated" : "Not deactivated",
        description: errorText(e),
        variant: "destructive",
      });
    }
  };

  return (
    <AlertDialog open={contractor !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent data-testid="cw-contractor-status-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {activating ? `Activate ${contractor?.name}?` : `Deactivate ${contractor?.name}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {activating
              ? "They can be chosen again for new workers."
              : `Nothing is deleted: the contractor and their ${contractor?.workerCount ?? 0} worker(s) stay on record. They can no longer be chosen for new workers.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(e) => {
              e.preventDefault();
              void run();
            }}
            disabled={busy}
            data-testid="cw-contractor-status-confirm"
          >
            {activating ? "Activate" : "Deactivate"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
