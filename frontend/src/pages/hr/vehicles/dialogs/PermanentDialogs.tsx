import { useEffect, useState } from "react";
import { Loader2, UserRoundCheck, UserRoundX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  useAssignPermanent,
  useEndPermanent,
  useVehicleLookups,
  vehicleErrorText,
  type VehiclePermanentNow,
  type VehicleRef,
} from "@/lib/api-client/custom-hooks";
import { formatDate, personName, todayIso } from "../logic";
import { FormRow, NativeSelect, PRIMARY, PlateChip, ServerProblem } from "../parts";
import { PersonPicker } from "../PersonPicker";

type Base = { open: boolean; onClose: () => void };

/**
 * Assign a vehicle permanently (a dedicated employee and/or driver), or change who has it: the current assignment ends
 * the day before the new one starts and stays in the history. While it is permanently assigned the vehicle is not offered
 * for temporary bookings (unless Settings allow it).
 */
export function PermanentAssignDialog({
  open,
  onClose,
  vehicle,
  current,
}: Base & { vehicle: VehicleRef | null; current: VehiclePermanentNow | null }) {
  const { toast } = useToast();
  const assign = useAssignPermanent();
  const lookups = useVehicleLookups(open);
  const [employeeId, setEmployeeId] = useState("");
  const [driverId, setDriverId] = useState("");
  const [fromDate, setFromDate] = useState(todayIso());
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmployeeId("");
    setDriverId("");
    setFromDate(todayIso());
    setReason("");
    setShown(false);
    setProblem(null);
  }, [open, vehicle?.id]);

  if (!vehicle) return null;
  const changing = !!current;
  const problems = {
    who: !employeeId && !driverId ? "Choose the employee, the driver, or both." : null,
    from: !fromDate ? "Enter the date it starts." : null,
    reason: !reason.trim() ? "Enter the reason." : null,
  };
  const submit = () => {
    setShown(true);
    if (problems.who || problems.from || problems.reason) return;
    assign.mutate(
      {
        vehicleId: vehicle.id,
        input: {
          employeeId: employeeId ? Number(employeeId) : null,
          driverId: driverId ? Number(driverId) : null,
          fromDate,
          reason: reason.trim(),
        },
      },
      {
        onSuccess: () => {
          toast({
            title: changing ? "Permanent assignment changed" : "Assigned permanently",
            description: vehicle.registrationNo,
          });
          onClose();
        },
        onError: (err) => setProblem(vehicleErrorText(err, "The assignment could not be saved.")),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !assign.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg" data-testid="permanent-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserRoundCheck size={18} className="text-purple-600" aria-hidden />
            {changing ? "Change the permanent assignment" : "Assign permanently"}
          </DialogTitle>
          <DialogDescription>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <PlateChip regNo={vehicle.registrationNo} size="sm" /> {vehicle.name}
            </span>
          </DialogDescription>
        </DialogHeader>
        {changing && (
          <p className="rounded-xl bg-purple-50 px-3 py-2 text-xs text-purple-800" data-testid="permanent-current">
            Now with <b>{personName(current.employee ?? current.driver)}</b>
            {current.employee && current.driver ? ` (driver ${current.driver.name})` : ""} since{" "}
            {formatDate(current.since)}. That assignment ends when the new one starts, and stays in the history.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="Employee" className="sm:col-span-2" error={shown ? problems.who : null}>
            <PersonPicker value={employeeId} onChange={(id) => setEmployeeId(id)} testId="permanent-employee" />
          </FormRow>
          <FormRow label="Driver" htmlFor="permanent-driver">
            <NativeSelect
              id="permanent-driver"
              value={driverId}
              onChange={setDriverId}
              label="Driver"
              className="w-full"
              testId="permanent-driver"
            >
              <option value="">No driver</option>
              {(lookups.data?.drivers ?? [])
                .filter((d) => d.isActive !== false && d.id != null)
                .map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.name}
                  </option>
                ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="From" htmlFor="permanent-from" required error={shown ? problems.from : null}>
            <Input
              id="permanent-from"
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="permanent-from"
            />
          </FormRow>
          <FormRow
            label="Reason"
            htmlFor="permanent-reason"
            required
            className="sm:col-span-2"
            error={shown ? problems.reason : null}
          >
            <Textarea
              id="permanent-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Sales rounds, factory pick-ups…"
              className="rounded-xl"
              data-testid="permanent-reason"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="permanent-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={assign.isPending}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={assign.isPending} data-testid="permanent-save">
            {assign.isPending ? <Loader2 size={14} className="animate-spin" /> : <UserRoundCheck size={14} />}
            {changing ? "Change assignment" : "Assign"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** End the permanent assignment: the vehicle becomes available again (the history keeps it). */
export function PermanentEndDialog({
  open,
  onClose,
  vehicle,
  current,
}: Base & { vehicle: VehicleRef | null; current: VehiclePermanentNow | null }) {
  const { toast } = useToast();
  const end = useEndPermanent();
  const [toDate, setToDate] = useState(todayIso());
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setToDate(todayIso());
    setReason("");
    setShown(false);
    setProblem(null);
  }, [open, vehicle?.id]);
  if (!vehicle || !current) return null;
  const bad = {
    to: !toDate
      ? "Enter the last day."
      : current.since && toDate < current.since.slice(0, 10)
        ? "Before it started."
        : null,
    reason: !reason.trim() ? "Enter the reason." : null,
  };
  const submit = () => {
    setShown(true);
    if (bad.to || bad.reason) return;
    end.mutate(
      { vehicleId: vehicle.id, toDate, reason: reason.trim() },
      {
        onSuccess: () => {
          toast({ title: "Permanent assignment ended", description: `${vehicle.registrationNo} is available again.` });
          onClose();
        },
        onError: (err) => setProblem(vehicleErrorText(err, "The assignment could not be ended.")),
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !end.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="permanent-end-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UserRoundX size={18} className="text-red-600" aria-hidden /> End the permanent assignment?
          </DialogTitle>
          <DialogDescription>
            {vehicle.registrationNo} with {personName(current.employee ?? current.driver)} since{" "}
            {formatDate(current.since)}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <FormRow label="Last day" htmlFor="end-to" required error={shown ? bad.to : null}>
            <Input
              id="end-to"
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="end-to"
            />
          </FormRow>
          <FormRow label="Reason" htmlFor="end-reason" required error={shown ? bad.reason : null}>
            <Textarea
              id="end-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="rounded-xl"
              data-testid="end-reason"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="end-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={end.isPending}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={submit} disabled={end.isPending} data-testid="end-save">
            {end.isPending && <Loader2 size={14} className="mr-1.5 animate-spin" />}
            End assignment
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
