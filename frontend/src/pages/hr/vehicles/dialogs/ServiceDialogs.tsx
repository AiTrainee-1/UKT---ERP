import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Paperclip, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  useCompleteService,
  useCreateService,
  useVehicleLookups,
  vehicleErrorText,
  type ServiceType,
  type VehicleRef,
  type VehicleServiceRecord,
} from "@/lib/api-client/custom-hooks";
import { SERVICE_TYPES, SERVICE_TYPE_LABEL, costTotal, formatDate, numberOrNull, rupees, todayIso } from "../logic";
import { FilePick, FormRow, NativeSelect, PRIMARY, PlateChip, ServerProblem } from "../parts";

type Base = { open: boolean; onClose: () => void };

const INVOICE_TYPES = "application/pdf,image/png,image/jpeg";
const MAX_INVOICE_MB = 10;

const fileProblem = (f: File | null) =>
  f && f.size > MAX_INVOICE_MB * 1024 * 1024 ? `The invoice is larger than ${MAX_INVOICE_MB} MB.` : null;

/** Money fields: parts, labour and the total (worked out from the two when left empty). */
function CostFields({
  parts,
  labour,
  total,
  onChange,
  prefix,
}: {
  parts: string;
  labour: string;
  total: string;
  onChange: (key: "parts" | "labour" | "total", value: string) => void;
  prefix: string;
}) {
  const sum = costTotal(numberOrNull(parts), numberOrNull(labour), null);
  // parts or labour given: the total is their sum (the server's rule), shown and not typed
  const derived = sum != null && sum > 0;
  return (
    <>
      <FormRow label="Parts (₹)" htmlFor={`${prefix}-parts`}>
        <Input
          id={`${prefix}-parts`}
          type="number"
          min={0}
          step="0.01"
          inputMode="decimal"
          value={parts}
          onChange={(e) => onChange("parts", e.target.value)}
          className="h-9 rounded-xl"
          data-testid={`${prefix}-parts`}
        />
      </FormRow>
      <FormRow label="Labour (₹)" htmlFor={`${prefix}-labour`}>
        <Input
          id={`${prefix}-labour`}
          type="number"
          min={0}
          step="0.01"
          inputMode="decimal"
          value={labour}
          onChange={(e) => onChange("labour", e.target.value)}
          className="h-9 rounded-xl"
          data-testid={`${prefix}-labour`}
        />
      </FormRow>
      <FormRow
        label="Total (₹)"
        htmlFor={`${prefix}-total`}
        hint={derived ? `Parts + labour = ${rupees(sum)}` : "When there is no split into parts and labour."}
      >
        <Input
          id={`${prefix}-total`}
          type="number"
          min={0}
          step="0.01"
          inputMode="decimal"
          value={derived ? String(sum) : total}
          readOnly={derived}
          onChange={(e) => onChange("total", e.target.value)}
          className="h-9 rounded-xl read-only:bg-slate-50"
          data-testid={`${prefix}-total`}
        />
      </FormRow>
    </>
  );
}

type ServiceForm = {
  vehicleId: string;
  type: ServiceType;
  reason: string;
  providerName: string;
  providerPhone: string;
  startDate: string;
  expectedCompletion: string;
  odometer: string;
  parts: string;
  labour: string;
  total: string;
  notes: string;
};

const blank = (vehicleId?: number | null): ServiceForm => ({
  vehicleId: vehicleId ? String(vehicleId) : "",
  type: "service",
  reason: "",
  providerName: "",
  providerPhone: "",
  startDate: todayIso(),
  expectedCompletion: "",
  odometer: "",
  parts: "",
  labour: "",
  total: "",
  notes: "",
});

/**
 * Send a vehicle to service (or record maintenance, a repair, an accident, an inspection). While the record is open the
 * vehicle is under service / maintenance and no new assignment is taken.
 */
export function ServiceCreateDialog({ open, onClose, vehicle }: Base & { vehicle?: VehicleRef | null }) {
  const { toast } = useToast();
  const create = useCreateService();
  const lookups = useVehicleLookups(open && !vehicle);
  const [form, setForm] = useState<ServiceForm>(() => blank(vehicle?.id));
  const [invoice, setInvoice] = useState<File | null>(null);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(blank(vehicle?.id));
    setInvoice(null);
    setShown(false);
    setProblem(null);
  }, [open, vehicle?.id]);

  const set = <K extends keyof ServiceForm>(key: K, value: ServiceForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const money = (raw: string) => numberOrNull(raw);
  const badMoney = [form.parts, form.labour, form.total].some((v) => v.trim() && !(Number(v) >= 0));
  const problems = {
    vehicle: !form.vehicleId ? "Choose the vehicle." : null,
    reason: !form.reason.trim() ? "Enter the reason." : null,
    start: !form.startDate ? "Enter the start date." : null,
    expected:
      form.expectedCompletion && form.startDate && form.expectedCompletion < form.startDate
        ? "Before the start date."
        : null,
    money: badMoney ? "Amounts must be zero or more." : null,
    invoice: fileProblem(invoice),
  };
  const offered = (lookups.data?.vehicles ?? []).filter((v) => v.status !== "retired" && v.status !== "inactive");

  const submit = () => {
    setShown(true);
    if (Object.values(problems).some(Boolean)) return;
    create.mutate(
      {
        input: {
          vehicleId: Number(form.vehicleId),
          type: form.type,
          reason: form.reason.trim(),
          providerName: form.providerName.trim(),
          providerPhone: form.providerPhone.trim(),
          startDate: form.startDate,
          expectedCompletion: form.expectedCompletion || null,
          odometer: numberOrNull(form.odometer),
          costParts: money(form.parts),
          costLabour: money(form.labour),
          costTotal: costTotal(money(form.parts), money(form.labour), money(form.total)),
          notes: form.notes.trim(),
        },
        invoice,
      },
      {
        onSuccess: (saved) => {
          const booked = Array.isArray(saved?.conflictingTrips) ? saved.conflictingTrips.length : 0;
          toast({
            title: `${SERVICE_TYPE_LABEL[form.type]} recorded`,
            description:
              booked > 0
                ? `The vehicle cannot be assigned until it is completed. ${booked} booking${booked === 1 ? " falls" : "s fall"} in this time: change or cancel ${booked === 1 ? "it" : "them"} on Assignments.`
                : "The vehicle cannot be assigned until it is completed.",
          });
          onClose();
        },
        onError: (err) => setProblem(vehicleErrorText(err, "The record could not be saved.")),
      },
    );
  };
  const err = (k: keyof typeof problems) => (shown ? problems[k] : null);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !create.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-6"
        data-testid="service-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wrench size={18} className="text-orange-600" aria-hidden /> Send to service
          </DialogTitle>
          <DialogDescription>
            {vehicle ? (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <PlateChip regNo={vehicle.registrationNo} size="sm" /> {vehicle.name}
              </span>
            ) : (
              "Record a service, maintenance, repair, accident or inspection."
            )}
          </DialogDescription>
        </DialogHeader>
        <p
          className="rounded-xl bg-orange-50 px-3 py-2 text-xs font-medium text-orange-800"
          data-testid="service-blocks"
        >
          While this record is open the vehicle shows as under service and cannot be assigned.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {!vehicle && (
            <FormRow label="Vehicle" htmlFor="svc-vehicle" required error={err("vehicle")} className="sm:col-span-2">
              <NativeSelect
                id="svc-vehicle"
                value={form.vehicleId}
                onChange={(v) => set("vehicleId", v)}
                label="Vehicle"
                className="w-full"
                testId="service-vehicle"
              >
                <option value="">Choose a vehicle</option>
                {offered.map((v) => (
                  <option key={v.id} value={String(v.id)}>
                    {v.registrationNo} · {v.name}
                  </option>
                ))}
              </NativeSelect>
            </FormRow>
          )}
          <FormRow label="Type" htmlFor="svc-type" required>
            <NativeSelect
              id="svc-type"
              value={form.type}
              onChange={(v) => set("type", v as ServiceType)}
              label="Type"
              className="w-full"
              testId="service-type"
            >
              {SERVICE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {SERVICE_TYPE_LABEL[t]}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="Odometer (km)" htmlFor="svc-odo">
            <Input
              id="svc-odo"
              type="number"
              min={0}
              inputMode="numeric"
              value={form.odometer}
              onChange={(e) => set("odometer", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="service-odometer"
            />
          </FormRow>
          <FormRow label="Reason" htmlFor="svc-reason" required error={err("reason")} className="sm:col-span-2">
            <Input
              id="svc-reason"
              value={form.reason}
              onChange={(e) => set("reason", e.target.value)}
              placeholder="Periodic service, brake noise, accident repair…"
              className="h-9 rounded-xl"
              data-testid="service-reason"
            />
          </FormRow>
          <FormRow label="Garage / provider" htmlFor="svc-provider">
            <Input
              id="svc-provider"
              value={form.providerName}
              onChange={(e) => set("providerName", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="service-provider"
            />
          </FormRow>
          <FormRow label="Provider phone" htmlFor="svc-phone">
            <Input
              id="svc-phone"
              type="tel"
              value={form.providerPhone}
              onChange={(e) => set("providerPhone", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="service-phone"
            />
          </FormRow>
          <FormRow label="Start date" htmlFor="svc-start" required error={err("start")}>
            <Input
              id="svc-start"
              type="date"
              value={form.startDate}
              onChange={(e) => set("startDate", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="service-start"
            />
          </FormRow>
          <FormRow label="Expected completion" htmlFor="svc-expected" error={err("expected")}>
            <Input
              id="svc-expected"
              type="date"
              value={form.expectedCompletion}
              min={form.startDate || undefined}
              onChange={(e) => set("expectedCompletion", e.target.value)}
              className="h-9 rounded-xl"
              data-testid="service-expected"
            />
          </FormRow>
          <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
            <CostFields
              parts={form.parts}
              labour={form.labour}
              total={form.total}
              onChange={(k, v) => set(k, v)}
              prefix="service"
            />
          </div>
          {err("money") && (
            <p role="alert" className="text-xs font-medium text-red-600 sm:col-span-2">
              {err("money")}
            </p>
          )}
          <FormRow
            label="Invoice"
            className="sm:col-span-2"
            error={err("invoice")}
            hint={`PDF or a photo, up to ${MAX_INVOICE_MB} MB.`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <FilePick
                id="svc-invoice"
                accept={INVOICE_TYPES}
                onPick={setInvoice}
                label={invoice ? "Change file" : "Attach invoice"}
                testId="service-invoice"
              />
              {invoice && (
                <span className="inline-flex min-w-0 items-center gap-1 text-xs text-slate-600">
                  <Paperclip size={12} aria-hidden /> <span className="truncate">{invoice.name}</span>
                </span>
              )}
            </div>
          </FormRow>
          <FormRow label="Notes" htmlFor="svc-notes" className="sm:col-span-2">
            <Textarea
              id="svc-notes"
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              className="rounded-xl"
              data-testid="service-notes"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="service-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>
            Cancel
          </Button>
          <Button
            className="gap-1.5 bg-orange-600 text-white hover:bg-orange-700"
            onClick={submit}
            disabled={create.isPending}
            data-testid="service-save"
          >
            {create.isPending ? <Loader2 size={14} className="animate-spin" /> : <Wrench size={14} />}
            Save record
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Complete a service record: the date it came back, the final costs and the invoice. The vehicle is free again. */
export function ServiceCompleteDialog({ open, onClose, record }: Base & { record: VehicleServiceRecord | null }) {
  const { toast } = useToast();
  const complete = useCompleteService();
  const [completedOn, setCompletedOn] = useState(todayIso());
  const [parts, setParts] = useState("");
  const [labour, setLabour] = useState("");
  const [total, setTotal] = useState("");
  const [odometer, setOdometer] = useState("");
  const [notes, setNotes] = useState("");
  const [invoice, setInvoice] = useState<File | null>(null);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !record) return;
    setCompletedOn(todayIso());
    const str = (v: unknown) => (v == null || v === "" ? "" : String(v));
    setParts(record.costParts ? str(record.costParts) : "");
    setLabour(record.costLabour ? str(record.costLabour) : "");
    setTotal(record.costTotal ? str(record.costTotal) : "");
    setOdometer(str(record.odometer));
    setNotes("");
    setInvoice(null);
    setShown(false);
    setProblem(null);
  }, [open, record]);

  if (!record) return null;
  const bad = {
    date: !completedOn
      ? "Enter the date it was completed."
      : completedOn < record.startDate.slice(0, 10)
        ? "Before the start date."
        : null,
    money: [parts, labour, total].some((v) => v.trim() && !(Number(v) >= 0)) ? "Amounts must be zero or more." : null,
    invoice: fileProblem(invoice),
  };
  const submit = () => {
    setShown(true);
    if (bad.date || bad.money || bad.invoice) return;
    const p = numberOrNull(parts);
    const l = numberOrNull(labour);
    complete.mutate(
      {
        id: record.id,
        input: {
          completedOn,
          costParts: p,
          costLabour: l,
          costTotal: costTotal(p, l, numberOrNull(total)),
          odometer: numberOrNull(odometer),
          notes: notes.trim(),
        },
        invoice,
      },
      {
        onSuccess: () => {
          toast({ title: "Marked completed", description: `${record.vehicle.registrationNo} can be assigned again.` });
          onClose();
        },
        onError: (err) => setProblem(vehicleErrorText(err, "The record could not be completed.")),
      },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !complete.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-xl" data-testid="complete-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckCircle2 size={18} className="text-emerald-600" aria-hidden /> Mark completed
          </DialogTitle>
          <DialogDescription>
            {SERVICE_TYPE_LABEL[record.type] ?? record.type} of {record.vehicle.registrationNo} since{" "}
            {formatDate(record.startDate)}
            {record.reason ? `: ${record.reason}` : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormRow label="Completed on" htmlFor="done-on" required error={shown ? bad.date : null}>
            <Input
              id="done-on"
              type="date"
              value={completedOn}
              onChange={(e) => setCompletedOn(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="complete-on"
            />
          </FormRow>
          <FormRow label="Odometer (km)" htmlFor="done-odo">
            <Input
              id="done-odo"
              type="number"
              min={0}
              value={odometer}
              onChange={(e) => setOdometer(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="complete-odometer"
            />
          </FormRow>
          <div className="hidden sm:block" />
          <CostFields
            parts={parts}
            labour={labour}
            total={total}
            onChange={(k, v) => (k === "parts" ? setParts(v) : k === "labour" ? setLabour(v) : setTotal(v))}
            prefix="complete"
          />
          {shown && bad.money && (
            <p role="alert" className="text-xs font-medium text-red-600 sm:col-span-3">
              {bad.money}
            </p>
          )}
          <FormRow
            label="Invoice"
            className="sm:col-span-3"
            error={shown ? bad.invoice : null}
            hint={record.invoiceUrl ? "An invoice is already attached; a new file replaces it." : undefined}
          >
            <div className="flex flex-wrap items-center gap-2">
              <FilePick
                id="done-invoice"
                accept={INVOICE_TYPES}
                onPick={setInvoice}
                label={invoice ? "Change file" : "Attach invoice"}
                testId="complete-invoice"
              />
              {invoice && <span className="truncate text-xs text-slate-600">{invoice.name}</span>}
            </div>
          </FormRow>
          <FormRow label="Notes" htmlFor="done-notes" className="sm:col-span-3">
            <Textarea
              id="done-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="rounded-xl"
              data-testid="complete-notes"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="complete-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={complete.isPending}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={complete.isPending} data-testid="complete-save">
            {complete.isPending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
            Mark completed
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
