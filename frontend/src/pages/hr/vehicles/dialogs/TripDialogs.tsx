import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CalendarPlus, CheckCircle2, Clock3, Loader2, Undo2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  useCancelTrip,
  useCreateTrip,
  useReturnTrip,
  useUpdateTrip,
  useVehicleAvailability,
  useVehicleLookups,
  vehicleConflict,
  vehicleErrorCode,
  vehicleErrorExtra,
  vehicleErrorText,
  type VehicleCardTrip,
  type VehicleRef,
  type VehicleTrip,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  durationText,
  formatWhen,
  fromLocalInput,
  isoToLocalInput,
  nextQuarter,
  numberOrNull,
  personName,
  toLocalInput,
  tripProblems,
  type TripForm,
} from "../logic";
import { CategoryIcon, FormRow, NativeSelect, PRIMARY, PlateChip, ServerProblem } from "../parts";
import { PersonPicker } from "../PersonPicker";

type Base = { open: boolean; onClose: () => void };

/** The booking a refusal names: who has the vehicle, and when. */
function ConflictLine({ trip }: { trip: Partial<VehicleTrip> | null }) {
  if (!trip) return null;
  return (
    <p className="mt-1 text-xs" data-testid="trip-conflict">
      {trip.vehicle?.registrationNo ? `${trip.vehicle.registrationNo}: ` : ""}
      booked by <b>{personName(trip.employee ?? null)}</b> from {formatWhen(trip.startAt)} to{" "}
      {formatWhen(trip.actualReturnAt ?? trip.expectedReturnAt)}
      {trip.purpose ? ` (${trip.purpose})` : ""}.
    </p>
  );
}

const emptyForm = (vehicleId?: number | null): TripForm => {
  const start = nextQuarter();
  const end = new Date(start.getTime() + 4 * 3_600_000);
  return {
    vehicleId: vehicleId ? String(vehicleId) : "",
    employeeId: "",
    driverId: "",
    start: toLocalInput(start),
    end: toLocalInput(end),
    purpose: "",
    destination: "",
    startOdometer: "",
    notes: "",
  };
};

/**
 * Book a vehicle (a temporary assignment): the employee from the HRMS, an optional driver, the window, the purpose. Only
 * the vehicles free in that window can be picked (GET availability); the busy ones are listed with the reason, and a
 * vehicle asked for from a card that is not free says why. A permanently assigned vehicle Settings let others book needs
 * its holder's release (a tick). The server checks the overlap again when it saves (409 overlap, shown with the booking).
 */
export function BookTripDialog({ open, onClose, vehicle }: Base & { vehicle?: VehicleRef | null }) {
  const { toast } = useToast();
  const create = useCreateTrip();
  const lookups = useVehicleLookups(open);
  const rules = lookups.data?.rules;
  const [form, setForm] = useState<TripForm>(() => emptyForm(vehicle?.id));
  const [categoryId, setCategoryId] = useState("");
  const [released, setReleased] = useState(false);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState<VehicleTrip | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(emptyForm(vehicle?.id));
    setCategoryId("");
    setReleased(false);
    setShown(false);
    setProblem(null);
    setConflict(null);
  }, [open, vehicle?.id]);

  const set = <K extends keyof TripForm>(key: K, value: TripForm[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setProblem(null);
    setConflict(null);
  };

  const start = fromLocalInput(form.start);
  const end = fromLocalInput(form.end);
  const availability = useVehicleAvailability(
    {
      start,
      end,
      categoryId: categoryId ? Number(categoryId) : null,
      employeeId: form.employeeId ? Number(form.employeeId) : null,
    },
    open,
  );
  const free = availability.data?.vehicles ?? [];
  const busy = availability.data?.unavailable ?? [];
  const employeeConflict = availability.data?.employeeConflict ?? null;
  const asked = vehicle ? free.find((v) => v.id === vehicle.id) : null;
  const askedBusy = vehicle && availability.data && !asked ? busy.find((b) => b.vehicle.id === vehicle.id) : null;
  const chosen = free.find((v) => String(v.id) === form.vehicleId) ?? null;
  const windowOk = !!start && !!end && end > start;
  const minutes = windowOk ? (new Date(end).getTime() - new Date(start).getTime()) / 60_000 : 0;

  // a vehicle picked before the window changed and no longer free is dropped
  useEffect(() => {
    if (!availability.data || !form.vehicleId) return;
    if (!free.some((v) => String(v.id) === form.vehicleId)) setForm((f) => ({ ...f, vehicleId: "" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availability.data]);
  useEffect(() => setReleased(false), [form.vehicleId]);

  const problems = useMemo(() => {
    const out = tripProblems(form, rules);
    if (chosen?.needsHolderRelease && !released)
      out.vehicleId = "This vehicle is permanently assigned: tick that its holder has released it.";
    return out;
  }, [form, rules, chosen, released]);
  const problemOf = (k: keyof TripForm) => (shown ? problems[k] : undefined);
  const drivers = (lookups.data?.drivers ?? []).filter((d) => d.isActive !== false && d.id != null);
  const categories = (lookups.data?.categories ?? []).filter((c) => c.isActive);

  const submit = () => {
    setShown(true);
    if (Object.keys(problems).length > 0) return;
    create.mutate(
      {
        vehicleId: Number(form.vehicleId),
        employeeId: Number(form.employeeId),
        driverId: form.driverId ? Number(form.driverId) : null,
        startAt: start,
        expectedReturnAt: end,
        purpose: form.purpose.trim(),
        destination: form.destination.trim(),
        startOdometer: numberOrNull(form.startOdometer),
        notes: form.notes.trim(),
        ...(chosen?.needsHolderRelease ? { holderReleased: released } : {}),
      },
      {
        onSuccess: (trip) => {
          const warnings = Array.isArray(trip?.warnings) ? trip.warnings.filter(Boolean) : [];
          toast({
            title: "Vehicle booked",
            description: [chosen ? `${chosen.registrationNo} · ${formatWhen(start)}` : "", ...warnings]
              .filter(Boolean)
              .join(" "),
          });
          onClose();
        },
        onError: (err) => {
          const code = vehicleErrorCode(err);
          setConflict(code === "overlap" || code === "employee_busy" ? vehicleConflict(err) : null);
          if (vehicleErrorExtra<string>(err, "reason") === "permanent_release_required") setShown(true);
          setProblem(
            vehicleErrorText(
              err,
              code === "overlap"
                ? "This vehicle is already booked in that window."
                : code === "vehicle_unavailable"
                  ? "This vehicle cannot be assigned now."
                  : "The booking could not be saved.",
            ),
          );
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !create.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-3xl overflow-y-auto p-4 sm:p-6"
        data-testid="book-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarPlus size={18} className="text-[#006496]" aria-hidden /> Book a vehicle
          </DialogTitle>
          <DialogDescription>
            A temporary assignment: pick the window first, then one of the vehicles free in it.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="Employee" required error={problemOf("employeeId")} className="sm:col-span-2">
            <PersonPicker
              value={form.employeeId}
              onChange={(id) => set("employeeId", id)}
              testId="trip-employee"
              invalid={!!problemOf("employeeId")}
            />
          </FormRow>
          <FormRow label="Starts" htmlFor="trip-start" required error={problemOf("start")}>
            <Input
              id="trip-start"
              type="datetime-local"
              value={form.start}
              onChange={(e) => set("start", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="trip-start"
            />
          </FormRow>
          <FormRow
            label="Expected return"
            htmlFor="trip-end"
            required
            error={problemOf("end")}
            hint={windowOk ? `For ${durationText(minutes)}` : undefined}
          >
            <Input
              id="trip-end"
              type="datetime-local"
              value={form.end}
              onChange={(e) => set("end", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="trip-end"
            />
          </FormRow>
        </div>

        {employeeConflict && (
          <ServerProblem
            text="This employee already has a vehicle at that time (Settings: one vehicle per employee)."
            testId="trip-employee-busy"
          >
            <ConflictLine trip={employeeConflict} />
          </ServerProblem>
        )}

        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-3" aria-labelledby="trip-vehicles">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 id="trip-vehicles" className="text-sm font-bold text-slate-900">
              Vehicle <span className="text-red-500">*</span>
            </h4>
            <NativeSelect
              value={categoryId}
              onChange={setCategoryId}
              label="Category"
              className="h-8 text-xs"
              testId="trip-category"
            >
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </NativeSelect>
          </div>

          {vehicle && askedBusy ? (
            <ServerProblem
              text={`${vehicle.registrationNo} is not free in this window: ${askedBusy.reason}.`}
              testId="asked-busy"
            >
              <ConflictLine trip={askedBusy.conflict} />
            </ServerProblem>
          ) : vehicle && availability.data && !asked ? (
            <ServerProblem text={`${vehicle.registrationNo} is not free in this window.`} testId="asked-busy" />
          ) : null}

          {!windowOk ? (
            <p className="mt-2 text-xs text-slate-500" data-testid="trip-pick-window">
              Enter the start and the expected return to see the free vehicles.
            </p>
          ) : availability.isLoading ? (
            <Skeleton className="mt-2 h-20 w-full rounded-xl" />
          ) : availability.isError ? (
            <p role="alert" className="mt-2 text-xs text-red-700" data-testid="trip-window-error">
              {vehicleErrorText(availability.error, "The free vehicles could not be loaded.")}
            </p>
          ) : free.length === 0 ? (
            <p className="mt-2 text-sm font-medium text-amber-800" data-testid="trip-none-free">
              No vehicle is free in this window.
            </p>
          ) : (
            <>
              <p className="mt-1 text-xs text-slate-500" data-testid="trip-free-count">
                {free.length} free in this window
              </p>
              <div
                className="mt-2 grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2"
                role="radiogroup"
                aria-label="Free vehicles"
              >
                {free.map((v) => {
                  const on = String(v.id) === form.vehicleId;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => set("vehicleId", String(v.id))}
                      className={cn(
                        "flex min-w-0 items-center gap-2.5 rounded-xl border bg-white px-3 py-2 text-left transition-all",
                        on
                          ? "border-green-500 ring-2 ring-green-200"
                          : "border-slate-200 hover:border-slate-300 hover:shadow-sm",
                      )}
                      data-testid={`free-${v.id}`}
                    >
                      <span className="rounded-lg bg-green-50 p-1.5 text-green-700">
                        <CategoryIcon icon={v.category?.icon} group={v.category?.group} name={v.category?.name} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <PlateChip regNo={v.registrationNo} size="sm" />
                        <span className="mt-0.5 block truncate text-xs text-slate-600">
                          {v.name}
                          {v.category?.name ? ` · ${v.category.name}` : ""}
                        </span>
                        {v.needsHolderRelease && (
                          <span className="block truncate text-[11px] font-semibold text-purple-700">
                            Permanently with {personName(v.permanent?.employee ?? v.permanent?.driver)}
                          </span>
                        )}
                      </span>
                      {on && <CheckCircle2 size={16} className="shrink-0 text-green-600" aria-hidden />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {chosen?.needsHolderRelease && (
            <label
              className="mt-2 flex items-start gap-2 rounded-xl bg-purple-50 px-3 py-2 text-xs text-purple-900"
              data-testid="trip-release"
            >
              <input
                type="checkbox"
                checked={released}
                onChange={(e) => setReleased(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-purple-600"
                data-testid="trip-release-box"
              />
              Released by the permanent holder ({personName(chosen.permanent?.employee ?? chosen.permanent?.driver)})
              for this trip.
            </label>
          )}
          {windowOk && busy.length > 0 && (
            <details className="mt-2 text-xs text-slate-600" data-testid="trip-busy">
              <summary className="cursor-pointer font-semibold">
                {busy.length} {busy.length === 1 ? "vehicle is" : "vehicles are"} not free in this window
              </summary>
              <ul className="mt-1.5 space-y-1">
                {busy.map((b) => (
                  <li key={b.vehicle.id} className="flex flex-wrap items-center gap-1.5">
                    <PlateChip regNo={b.vehicle.registrationNo} size="sm" />
                    <span>{b.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {problemOf("vehicleId") && (
            <p role="alert" className="mt-2 text-xs font-medium text-red-600">
              {problemOf("vehicleId")}
            </p>
          )}
        </section>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow
            label="Purpose"
            htmlFor="trip-purpose"
            required={rules?.requirePurpose ?? true}
            error={problemOf("purpose")}
          >
            <Input
              id="trip-purpose"
              value={form.purpose}
              onChange={(e) => set("purpose", e.target.value)}
              placeholder="Bank visit, client delivery…"
              className="h-9 rounded-xl"
              data-testid="trip-purpose"
            />
          </FormRow>
          <FormRow label="Destination" htmlFor="trip-destination">
            <Input
              id="trip-destination"
              value={form.destination}
              onChange={(e) => set("destination", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="trip-destination"
            />
          </FormRow>
          <FormRow label="Driver" htmlFor="trip-driver" hint="Leave as self-drive when the employee drives.">
            <NativeSelect
              id="trip-driver"
              value={form.driverId}
              onChange={(v) => set("driverId", v)}
              label="Driver"
              className="w-full"
              testId="trip-driver"
            >
              <option value="">Self-drive (no driver)</option>
              {drivers.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                  {d.phone ? ` · ${d.phone}` : ""}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="Start odometer (km)" htmlFor="trip-odo" error={problemOf("startOdometer")}>
            <Input
              id="trip-odo"
              type="number"
              inputMode="numeric"
              min={0}
              value={form.startOdometer}
              onChange={(e) => set("startOdometer", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="trip-odometer"
            />
          </FormRow>
          <FormRow label="Notes" htmlFor="trip-notes" className="sm:col-span-2">
            <Textarea
              id="trip-notes"
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              className="rounded-xl"
              data-testid="trip-notes"
            />
          </FormRow>
        </div>

        <ServerProblem text={problem} testId="trip-error">
          <ConflictLine trip={conflict} />
        </ServerProblem>

        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={create.isPending} data-testid="trip-save">
            {create.isPending ? <Loader2 size={14} className="animate-spin" /> : <CalendarPlus size={14} />}
            Book vehicle
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A trip as the return / cancel / extend dialogs need it (from the trips list or a dashboard card). */
export type TripTarget = (VehicleTrip | (VehicleCardTrip & { vehicle: VehicleRef; startOdometer?: number | null })) & {
  startOdometer?: number | null;
};

/** Mark returned: the actual time (now by default), the end odometer and the fuel / condition remarks. */
export function ReturnTripDialog({ open, onClose, trip }: Base & { trip: TripTarget | null }) {
  const { toast } = useToast();
  const back = useReturnTrip();
  const [at, setAt] = useState("");
  const [odo, setOdo] = useState("");
  const [remarks, setRemarks] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAt(toLocalInput(new Date()));
    setOdo("");
    setRemarks("");
    setShown(false);
    setProblem(null);
  }, [open, trip?.id]);

  const startOdo = trip?.startOdometer ?? null;
  const odoValue = numberOrNull(odo);
  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    const when = fromLocalInput(at);
    if (!when) out.at = "Enter when it came back.";
    else if (trip && new Date(when) < new Date(trip.startAt)) out.at = "It cannot come back before it left.";
    if (odoValue != null && !(odoValue >= 0)) out.odo = "Enter a reading in km.";
    else if (odoValue != null && startOdo != null && odoValue < startOdo)
      out.odo = `Less than the start reading (${startOdo} km).`;
    return out;
  }, [at, odoValue, startOdo, trip]);

  if (!trip) return null;
  const submit = () => {
    setShown(true);
    if (Object.keys(problems).length > 0) return;
    back.mutate(
      { id: trip.id, actualReturnAt: fromLocalInput(at), endOdometer: odoValue, remarks: remarks.trim() },
      {
        onSuccess: () => {
          toast({ title: "Marked returned", description: `${trip.vehicle.registrationNo} is free again.` });
          onClose();
        },
        onError: (err) => setProblem(vehicleErrorText(err, "The return could not be saved.")),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !back.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg" data-testid="return-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Undo2 size={18} className="text-emerald-600" aria-hidden /> Mark returned
          </DialogTitle>
          <DialogDescription>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <PlateChip regNo={trip.vehicle.registrationNo} size="sm" /> with {personName(trip.employee)} since{" "}
              {formatWhen(trip.startAt)}, expected back {formatWhen(trip.expectedReturnAt)}.
            </span>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormRow label="Returned at" htmlFor="ret-at" required error={shown ? problems.at : undefined}>
            <Input
              id="ret-at"
              type="datetime-local"
              value={at}
              onChange={(e) => setAt(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="return-at"
            />
          </FormRow>
          <FormRow
            label="End odometer (km)"
            htmlFor="ret-odo"
            error={shown ? problems.odo : undefined}
            hint={startOdo != null ? `Started at ${startOdo} km` : undefined}
          >
            <Input
              id="ret-odo"
              type="number"
              inputMode="numeric"
              min={0}
              value={odo}
              onChange={(e) => setOdo(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="return-odometer"
            />
          </FormRow>
          <FormRow label="Fuel and condition" htmlFor="ret-remarks" className="sm:col-span-2">
            <Textarea
              id="ret-remarks"
              rows={3}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Fuel level, scratches, anything to note…"
              className="rounded-xl"
              data-testid="return-remarks"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="return-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={back.isPending}>
            Cancel
          </Button>
          <Button
            className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
            onClick={submit}
            disabled={back.isPending}
            data-testid="return-save"
          >
            {back.isPending ? <Loader2 size={14} className="animate-spin" /> : <Undo2 size={14} />}
            Mark returned
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Cancel a booking that has not been used (the reason is kept with it). */
export function CancelTripDialog({ open, onClose, trip }: Base & { trip: TripTarget | null }) {
  const { toast } = useToast();
  const cancel = useCancelTrip();
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setReason("");
    setShown(false);
    setProblem(null);
  }, [open, trip?.id]);
  if (!trip) return null;
  const submit = () => {
    setShown(true);
    if (!reason.trim()) return;
    cancel.mutate(
      { id: trip.id, reason: reason.trim() },
      {
        onSuccess: () => {
          toast({ title: "Booking cancelled" });
          onClose();
        },
        onError: (err) => setProblem(vehicleErrorText(err, "The booking could not be cancelled.")),
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !cancel.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="cancel-trip-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <XCircle size={18} className="text-red-600" aria-hidden /> Cancel this booking?
          </DialogTitle>
          <DialogDescription>
            {trip.vehicle.registrationNo} for {personName(trip.employee)}, {formatWhen(trip.startAt)} to{" "}
            {formatWhen(trip.expectedReturnAt)}. The vehicle is free again for that window.
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="Reason"
          htmlFor="cancel-reason"
          required
          error={shown && !reason.trim() ? "Enter the reason." : null}
        >
          <Textarea
            id="cancel-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl"
            data-testid="cancel-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="cancel-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={cancel.isPending}>
            Keep booking
          </Button>
          <Button variant="destructive" onClick={submit} disabled={cancel.isPending} data-testid="cancel-save">
            {cancel.isPending && <Loader2 size={14} className="mr-1.5 animate-spin" />}
            Cancel booking
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Extend (or bring forward) the expected return; the server checks the next booking of the vehicle again. */
export function ExtendTripDialog({ open, onClose, trip }: Base & { trip: TripTarget | null }) {
  const { toast } = useToast();
  const update = useUpdateTrip();
  const [until, setUntil] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState<VehicleTrip | null>(null);
  useEffect(() => {
    if (!open || !trip) return;
    const due = new Date(trip.expectedReturnAt);
    setUntil(Number.isNaN(due.getTime()) ? "" : toLocalInput(new Date(due.getTime() + 3_600_000)));
    setShown(false);
    setProblem(null);
    setConflict(null);
  }, [open, trip]);
  if (!trip) return null;
  const iso = fromLocalInput(until);
  const bad = !iso
    ? "Enter the new return time."
    : new Date(iso) <= new Date(trip.startAt)
      ? "It must be after the start."
      : null;
  const submit = () => {
    setShown(true);
    if (bad) return;
    update.mutate(
      { id: trip.id, expectedReturnAt: iso },
      {
        onSuccess: () => {
          toast({ title: "Return time changed", description: `Now expected ${formatWhen(iso)}.` });
          onClose();
        },
        onError: (err) => {
          setConflict(vehicleErrorCode(err) === "overlap" ? vehicleConflict(err) : null);
          setProblem(vehicleErrorText(err, "The return time could not be changed."));
        },
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !update.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="extend-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Clock3 size={18} className="text-blue-600" aria-hidden /> Change the return time
          </DialogTitle>
          <DialogDescription>
            {trip.vehicle.registrationNo} with {personName(trip.employee)}, expected back{" "}
            {formatWhen(trip.expectedReturnAt)}.
          </DialogDescription>
        </DialogHeader>
        <FormRow label="New expected return" htmlFor="extend-at" required error={shown ? bad : null}>
          <Input
            id="extend-at"
            type="datetime-local"
            value={until}
            min={isoToLocalInput(trip.startAt)}
            onChange={(e) => {
              setUntil(e.target.value);
              setProblem(null);
              setConflict(null);
            }}
            className="h-9 rounded-xl"
            data-testid="extend-at"
          />
        </FormRow>
        <ServerProblem text={problem} testId="extend-error">
          <ConflictLine trip={conflict} />
        </ServerProblem>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={update.isPending} data-testid="extend-save">
            {update.isPending ? <Loader2 size={14} className="animate-spin" /> : <Clock3 size={14} />}
            Save return time
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A one-line warning used where a booking cannot be made from (a card under service, a retired vehicle). */
export function BlockedNote({ text, testId }: { text: string; testId?: string }) {
  return (
    <p
      className="flex items-start gap-2 rounded-xl bg-orange-50 px-3 py-2 text-xs font-medium text-orange-800"
      data-testid={testId}
    >
      <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
      {text}
    </p>
  );
}
