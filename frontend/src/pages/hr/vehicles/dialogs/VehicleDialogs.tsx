import { useEffect, useMemo, useState } from "react";
import { Archive, Car, Loader2, Power, Save, Settings2, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  useCreateVehicle,
  useSetVehicleStatus,
  useUpdateVehicle,
  useVehicleLookups,
  vehicleErrorCode,
  vehicleErrorText,
  type Vehicle,
  type VehicleInput,
  type VehicleOpStatus,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  DOCUMENTS,
  FUEL_TYPES,
  GROUP_LABEL,
  OP_STATUS_LABEL,
  displayRegNo,
  plateText,
  regNoProblem,
  todayIso,
} from "../logic";
import { FilePick, FormRow, NativeSelect, PRIMARY, PlateChip, ServerProblem, VehiclePhoto } from "../parts";

type Base = { open: boolean; onClose: () => void };

type Form = {
  registrationNo: string;
  name: string;
  make: string;
  model: string;
  categoryId: string;
  year: string;
  fuelType: string;
  colour: string;
  seatingCapacity: string;
  loadCapacity: string;
  chassisNo: string;
  engineNo: string;
  currentOdometer: string;
  lastServiceOn: string;
  lastServiceOdometer: string;
  branchId: string;
  notes: string;
  insuranceExpiry: string;
  fitnessExpiry: string;
  pollutionExpiry: string;
  permitExpiry: string;
  roadTaxExpiry: string;
};

const s = (v: unknown) => (v == null ? "" : String(v));

const formOf = (v: Vehicle | null | undefined): Form => ({
  registrationNo: s(v?.registrationNo),
  name: s(v?.name),
  make: s(v?.make),
  model: s(v?.model),
  categoryId: s(v?.category?.id),
  year: s(v?.year),
  fuelType: s(v?.fuelType),
  colour: s(v?.colour),
  seatingCapacity: s(v?.seatingCapacity),
  loadCapacity: s(v?.loadCapacity),
  chassisNo: s(v?.chassisNo),
  engineNo: s(v?.engineNo),
  currentOdometer: s(v?.currentOdometer),
  lastServiceOn: s(v?.lastServiceOn).slice(0, 10),
  lastServiceOdometer: s(v?.lastServiceOdometer),
  branchId: s(v?.branch?.id),
  notes: s(v?.notes),
  insuranceExpiry: s(v?.insuranceExpiry).slice(0, 10),
  fitnessExpiry: s(v?.fitnessExpiry).slice(0, 10),
  pollutionExpiry: s(v?.pollutionExpiry).slice(0, 10),
  permitExpiry: s(v?.permitExpiry).slice(0, 10),
  roadTaxExpiry: s(v?.roadTaxExpiry).slice(0, 10),
});

const PHOTO_TYPES = "image/png,image/jpeg,image/webp";
const MAX_PHOTO_MB = 5;

/** The form's problems (keyed by field). */
export function vehicleFormProblems(
  f: Form,
  photo: File | null,
  now = new Date(),
): Partial<Record<keyof Form | "photo", string>> {
  const out: Partial<Record<keyof Form | "photo", string>> = {};
  const reg = regNoProblem(f.registrationNo);
  if (reg) out.registrationNo = reg;
  if (!f.name.trim()) out.name = "Enter a name (for example Sales car 1).";
  if (!f.categoryId) out.categoryId = "Choose the category.";
  if (f.year.trim()) {
    const y = Number(f.year);
    if (!Number.isInteger(y) || y < 1950 || y > now.getFullYear() + 1)
      out.year = `Between 1950 and ${now.getFullYear() + 1}.`;
  }
  if (f.currentOdometer.trim() && !(Number.isInteger(Number(f.currentOdometer)) && Number(f.currentOdometer) >= 0))
    out.currentOdometer = "A whole number of km.";
  if (
    f.lastServiceOdometer.trim() &&
    !(Number.isInteger(Number(f.lastServiceOdometer)) && Number(f.lastServiceOdometer) >= 0)
  )
    out.lastServiceOdometer = "A whole number of km.";
  if (f.lastServiceOn && f.lastServiceOn > todayIso(now)) out.lastServiceOn = "Today or earlier.";
  if (f.seatingCapacity.trim() && !(Number.isInteger(Number(f.seatingCapacity)) && Number(f.seatingCapacity) > 0))
    out.seatingCapacity = "A whole number of seats.";
  if (photo && photo.size > MAX_PHOTO_MB * 1024 * 1024) out.photo = `The photo is larger than ${MAX_PHOTO_MB} MB.`;
  if (photo && !/^image\//.test(photo.type)) out.photo = "Choose a PNG, JPEG or WebP picture.";
  return out;
}

/**
 * Add a vehicle, or edit one: the photo (with a preview), the registration number (kept upper case without spaces; the
 * server refuses a number already used), the category, the details and the document expiry dates that raise the
 * dashboard's alerts.
 */
export function VehicleDialog({ open, onClose, vehicle }: Base & { vehicle?: Vehicle | null }) {
  const { toast } = useToast();
  const create = useCreateVehicle();
  const update = useUpdateVehicle();
  const lookups = useVehicleLookups(open);
  const unitScoped = lookups.data?.unitScoped ?? false;
  const fuelTypes = lookups.data?.fuelTypes.length ? lookups.data.fuelTypes : FUEL_TYPES;
  const editing = !!vehicle;
  const [form, setForm] = useState<Form>(() => formOf(vehicle));
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setForm(formOf(vehicle));
    setPhoto(null);
    setRemovePhoto(false);
    setShown(false);
    setProblem(null);
    setFieldErrors({});
  }, [open, vehicle]);

  useEffect(() => {
    if (!photo || typeof URL.createObjectURL !== "function") {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const problems = useMemo(() => vehicleFormProblems(form, photo), [form, photo]);
  const err = (k: keyof Form | "photo") => fieldErrors[k] ?? (shown ? problems[k] : undefined);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setFieldErrors((e) => {
      if (!(key in e)) return e;
      const next = { ...e };
      delete next[key];
      return next;
    });
  };
  const saving = create.isPending || update.isPending;
  const activeCategories = (lookups.data?.categories ?? []).filter(
    (c) => c.isActive || String(c.id) === form.categoryId,
  );

  const input = (): VehicleInput => ({
    registrationNo: displayRegNo(form.registrationNo),
    name: form.name.trim(),
    make: form.make.trim(),
    model: form.model.trim(),
    categoryId: form.categoryId ? Number(form.categoryId) : null,
    year: form.year.trim() ? Number(form.year) : null,
    fuelType: form.fuelType,
    colour: form.colour.trim(),
    seatingCapacity: form.seatingCapacity.trim() ? Number(form.seatingCapacity) : null,
    loadCapacity: form.loadCapacity.trim(),
    chassisNo: form.chassisNo.trim(),
    engineNo: form.engineNo.trim(),
    currentOdometer: form.currentOdometer.trim() ? Number(form.currentOdometer) : null,
    lastServiceOn: form.lastServiceOn || null,
    lastServiceOdometer: form.lastServiceOdometer.trim() ? Number(form.lastServiceOdometer) : null,
    branchId: form.branchId ? Number(form.branchId) : null,
    notes: form.notes.trim(),
    insuranceExpiry: form.insuranceExpiry || null,
    fitnessExpiry: form.fitnessExpiry || null,
    pollutionExpiry: form.pollutionExpiry || null,
    permitExpiry: form.permitExpiry || null,
    roadTaxExpiry: form.roadTaxExpiry || null,
  });

  const onError = (e: unknown) => {
    setFieldErrors(
      vehicleErrorCode(e) === "duplicate_registration"
        ? { registrationNo: vehicleErrorText(e, "Another vehicle already has this registration number.") }
        : {},
    );
    setProblem(vehicleErrorText(e, editing ? "The vehicle could not be saved." : "The vehicle could not be added."));
  };

  const submit = () => {
    setShown(true);
    setProblem(null);
    if (Object.keys(problems).length > 0) return;
    const body = input();
    if (editing && vehicle) {
      update.mutate(
        { id: vehicle.id, input: { ...body, ...(removePhoto && !photo ? { removePhoto: true } : {}) }, photo },
        {
          onSuccess: () => {
            toast({ title: "Vehicle saved", description: plateText(body.registrationNo) });
            onClose();
          },
          onError,
        },
      );
    } else {
      create.mutate(
        { input: body, photo },
        {
          onSuccess: () => {
            toast({ title: "Vehicle added", description: plateText(body.registrationNo) });
            onClose();
          },
          onError,
        },
      );
    }
  };

  const text = (
    key: keyof Form,
    label: string,
    props: { placeholder?: string; required?: boolean; type?: string } = {},
  ) => (
    <FormRow label={label} htmlFor={`veh-${key}`} required={props.required} error={err(key)}>
      <Input
        id={`veh-${key}`}
        type={props.type ?? "text"}
        value={form[key]}
        placeholder={props.placeholder}
        onChange={(e) => set(key, e.target.value)}
        className="h-9 rounded-xl"
        data-testid={`veh-${key}`}
      />
    </FormRow>
  );

  const shownPhoto = preview ?? (removePhoto ? null : (vehicle?.photoUrl ?? null));
  const category = activeCategories.find((c) => String(c.id) === form.categoryId);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-3xl overflow-y-auto p-4 sm:p-6"
        data-testid="vehicle-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Car size={18} className="text-[#006496]" aria-hidden /> {editing ? "Edit vehicle" : "Add vehicle"}
          </DialogTitle>
          <DialogDescription>
            The registration number is kept in capitals without spaces; each vehicle has its own.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 md:grid-cols-[13rem_minmax(0,1fr)]">
          <div className="space-y-2">
            {preview ? (
              <img
                src={preview}
                alt="New vehicle photo"
                className="aspect-[4/3] w-full rounded-2xl object-cover ring-1 ring-slate-200"
                data-testid="veh-photo-preview"
              />
            ) : (
              <VehiclePhoto
                url={shownPhoto}
                alt={form.name || "Vehicle photo"}
                icon={category?.icon}
                group={category?.group}
                categoryName={category?.name}
                className="aspect-[4/3] w-full rounded-2xl ring-1 ring-slate-200"
                iconSize={44}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <FilePick
                id="veh-photo"
                accept={PHOTO_TYPES}
                onPick={(f) => {
                  setPhoto(f);
                  if (f) setRemovePhoto(false);
                }}
                label={shownPhoto ? "Change photo" : "Add photo"}
                testId="veh-photo"
              />
              {editing && vehicle?.photoUrl && !removePhoto && !photo && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 text-xs text-red-600"
                  onClick={() => setRemovePhoto(true)}
                >
                  Remove
                </Button>
              )}
            </div>
            {err("photo") ? (
              <p role="alert" className="text-xs font-medium text-red-600">
                {err("photo")}
              </p>
            ) : (
              <p className="text-[11px] text-slate-500">PNG, JPEG or WebP, up to {MAX_PHOTO_MB} MB.</p>
            )}
            {form.registrationNo.trim() && (
              <div className="pt-1" data-testid="veh-plate-preview">
                <PlateChip regNo={form.registrationNo} />
              </div>
            )}
          </div>

          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            {text("registrationNo", "Registration number", { required: true, placeholder: "TN 38 AB 1234" })}
            {text("name", "Vehicle name", { required: true, placeholder: "Sales car 1" })}
            <FormRow label="Category" htmlFor="veh-categoryId" required error={err("categoryId")}>
              <NativeSelect
                id="veh-categoryId"
                value={form.categoryId}
                onChange={(v) => set("categoryId", v)}
                label="Category"
                className="w-full"
                testId="veh-categoryId"
              >
                <option value="">Choose a category</option>
                {(["two_wheeler", "four_wheeler_other"] as const).map((g) => {
                  const rows = activeCategories.filter((c) => c.group === g);
                  return rows.length === 0 ? null : (
                    <optgroup key={g} label={GROUP_LABEL[g]}>
                      {rows.map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.name}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </NativeSelect>
            </FormRow>
            {!unitScoped ? (
              <FormRow label="Branch (unit)" htmlFor="veh-branchId">
                <NativeSelect
                  id="veh-branchId"
                  value={form.branchId}
                  onChange={(v) => set("branchId", v)}
                  label="Branch"
                  className="w-full"
                  testId="veh-branchId"
                >
                  <option value="">Company-wide</option>
                  {(lookups.data?.branches ?? []).map((b) => (
                    <option key={b.id} value={String(b.id)}>
                      {b.name}
                    </option>
                  ))}
                </NativeSelect>
              </FormRow>
            ) : (
              <div className="hidden sm:block" />
            )}
            {text("make", "Make", { placeholder: "Maruti Suzuki" })}
            {text("model", "Model", { placeholder: "Ertiga VXi" })}
            {text("year", "Year", { type: "number" })}
            <FormRow label="Fuel" htmlFor="veh-fuelType">
              <NativeSelect
                id="veh-fuelType"
                value={form.fuelType}
                onChange={(v) => set("fuelType", v)}
                label="Fuel"
                className="w-full"
                testId="veh-fuelType"
              >
                <option value="">Not set</option>
                {fuelTypes.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
                {form.fuelType && !fuelTypes.some((f) => f.key === form.fuelType) && (
                  <option value={form.fuelType}>{form.fuelType}</option>
                )}
              </NativeSelect>
            </FormRow>
            {text("colour", "Colour")}
            {text("seatingCapacity", "Seats", { type: "number" })}
            {text("loadCapacity", "Load capacity", { placeholder: "1.5 tonnes" })}
            {text("currentOdometer", "Odometer now (km)", { type: "number" })}
            {text("lastServiceOn", "Last service on", { type: "date" })}
            {text("lastServiceOdometer", "Last service at (km)", { type: "number" })}
            {text("chassisNo", "Chassis number")}
            {text("engineNo", "Engine number")}
          </div>
        </div>

        <section className="rounded-2xl border border-slate-200 bg-slate-50 p-3" aria-labelledby="veh-docs">
          <h4 id="veh-docs" className="text-sm font-bold text-slate-900">
            Document expiry dates
          </h4>
          <p className="text-xs text-slate-500">The dashboard warns before each date (Settings: alert days).</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {DOCUMENTS.map((d) => (
              <FormRow key={d.key} label={d.label} htmlFor={`veh-${d.key}`}>
                <Input
                  id={`veh-${d.key}`}
                  type="date"
                  value={form[d.key]}
                  onChange={(e) => set(d.key, e.target.value)}
                  className="h-9 rounded-xl bg-white"
                  data-testid={`veh-${d.key}`}
                />
              </FormRow>
            ))}
          </div>
        </section>

        <FormRow label="Notes" htmlFor="veh-notes">
          <Textarea
            id="veh-notes"
            rows={2}
            value={form.notes}
            onChange={(e) => set("notes", e.target.value)}
            className="rounded-xl"
            data-testid="veh-notes"
          />
        </FormRow>

        <ServerProblem text={problem} testId="vehicle-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={saving} data-testid="vehicle-save">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {editing ? "Save vehicle" : "Add vehicle"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_CHOICES: { value: VehicleOpStatus; hint: string; icon: typeof Wrench; tone: string }[] = [
  { value: "active", hint: "Back in use: it can be assigned again.", icon: Power, tone: "text-green-700" },
  {
    value: "under_service",
    hint: "In for a service: assignments are refused until it is active again.",
    icon: Wrench,
    tone: "text-orange-700",
  },
  {
    value: "under_maintenance",
    hint: "Being repaired or maintained: assignments are refused.",
    icon: Settings2,
    tone: "text-orange-700",
  },
  {
    value: "inactive",
    hint: "Taken out of use for now; it can be made active again.",
    icon: Power,
    tone: "text-slate-600",
  },
  {
    value: "retired",
    hint: "Permanently out of the fleet. Its history stays, read-only; this cannot be undone here.",
    icon: Archive,
    tone: "text-slate-600",
  },
];

/** Change a vehicle's status (service, maintenance, deactivate, retire, back to active) with the reason. */
export function VehicleStatusDialog({ open, onClose, vehicle }: Base & { vehicle: Vehicle | null }) {
  const { toast } = useToast();
  const setStatus = useSetVehicleStatus();
  const [status, setPicked] = useState<VehicleOpStatus | "">("");
  const [reason, setReason] = useState("");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setPicked("");
    setReason("");
    setShown(false);
    setProblem(null);
  }, [open, vehicle?.id]);
  if (!vehicle) return null;
  const choices = STATUS_CHOICES.filter((c) => c.value !== vehicle.status);
  const submit = () => {
    setShown(true);
    if (!status || !reason.trim()) return;
    setStatus.mutate(
      { id: vehicle.id, status, reason: reason.trim() },
      {
        onSuccess: () => {
          toast({
            title: `Now ${OP_STATUS_LABEL[status].toLowerCase()}`,
            description: plateText(vehicle.registrationNo),
          });
          onClose();
        },
        onError: (e) => setProblem(vehicleErrorText(e, "The status could not be changed.")),
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !setStatus.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg" data-testid="status-dialog">
        <DialogHeader>
          <DialogTitle>Change status</DialogTitle>
          <DialogDescription>
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <PlateChip regNo={vehicle.registrationNo} size="sm" /> is now{" "}
              {OP_STATUS_LABEL[vehicle.status]?.toLowerCase()}.
            </span>
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2" role="radiogroup" aria-label="New status">
          {choices.map((c) => {
            const Icon = c.icon;
            const on = status === c.value;
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setPicked(c.value)}
                className={cn(
                  "flex items-start gap-3 rounded-xl border bg-white px-3 py-2.5 text-left transition-all",
                  on ? "border-[#006496] ring-2 ring-sky-200" : "border-slate-200 hover:border-slate-300",
                )}
                data-testid={`status-${c.value}`}
              >
                <Icon size={16} className={cn("mt-0.5 shrink-0", c.tone)} aria-hidden />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-slate-900">{OP_STATUS_LABEL[c.value]}</span>
                  <span className="block text-xs text-slate-500">{c.hint}</span>
                </span>
              </button>
            );
          })}
        </div>
        {shown && !status && (
          <p role="alert" className="text-xs font-medium text-red-600">
            Choose the new status.
          </p>
        )}
        <FormRow
          label="Reason"
          htmlFor="status-reason"
          required
          error={shown && !reason.trim() ? "Enter the reason." : null}
        >
          <Textarea
            id="status-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl"
            data-testid="status-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="status-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={setStatus.isPending}>
            Cancel
          </Button>
          <Button
            className={status === "retired" ? "gap-1.5" : PRIMARY}
            variant={status === "retired" ? "destructive" : "default"}
            onClick={submit}
            disabled={setStatus.isPending}
            data-testid="status-save"
          >
            {setStatus.isPending && <Loader2 size={14} className="animate-spin" />}
            {status === "retired" ? "Retire vehicle" : "Change status"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
