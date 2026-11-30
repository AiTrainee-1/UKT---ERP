import { useEffect, useMemo, useState } from "react";
import { IdCard, Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  useCreateDriver,
  useUpdateDriver,
  vehicleErrorCode,
  vehicleErrorText,
  type DriverInput,
  type VehicleDriver,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { FilePick, FormRow, PRIMARY, ServerProblem } from "../parts";
import { PersonPicker } from "../PersonPicker";

type Base = { open: boolean; onClose: () => void };

type Kind = "employee" | "external";

/**
 * Add a driver or edit one: an HRMS employee (name and phone come from the employee) or an outside driver (name and
 * phone typed here), the licence (number, class, expiry: the dashboard warns before it expires), a photo, active or not.
 */
export function DriverDialog({ open, onClose, driver }: Base & { driver?: VehicleDriver | null }) {
  const { toast } = useToast();
  const create = useCreateDriver();
  const update = useUpdateDriver();
  const editing = !!driver;
  const [kind, setKind] = useState<Kind>("employee");
  const [employeeId, setEmployeeId] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [licenceNo, setLicenceNo] = useState("");
  const [licenceClass, setLicenceClass] = useState("");
  const [licenceExpiry, setLicenceExpiry] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [notes, setNotes] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setKind(driver ? (driver.employee ? "employee" : "external") : "employee");
    setEmployeeId(driver?.employee ? String(driver.employee.id) : "");
    setName(driver?.name ?? "");
    setPhone(driver?.phone ?? "");
    setLicenceNo(driver?.licenceNo ?? "");
    setLicenceClass(driver?.licenceClass ?? "");
    setLicenceExpiry(driver?.licenceExpiry?.slice(0, 10) ?? "");
    setIsActive(driver?.isActive ?? true);
    setNotes(driver?.notes ?? "");
    setPhoto(null);
    setShown(false);
    setProblem(null);
    setFieldErrors({});
  }, [open, driver]);

  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    if (kind === "employee" && !employeeId) out.employeeId = "Choose the employee.";
    if (kind === "external" && !name.trim()) out.name = "Enter the driver's name.";
    if (kind === "external" && !phone.trim()) out.phone = "Enter a phone number.";
    else if (phone.trim() && !/^[+\d][\d\s-]{6,}$/.test(phone.trim())) out.phone = "Digits only, at least 7.";
    if (!licenceNo.trim()) out.licenceNo = "Enter the licence number.";
    if (photo && !/^image\//.test(photo.type)) out.photo = "Choose a PNG or JPEG picture.";
    return out;
  }, [kind, employeeId, name, phone, licenceNo, photo]);
  const err = (k: string) => fieldErrors[k] ?? (shown ? problems[k] : undefined);
  const saving = create.isPending || update.isPending;

  const submit = () => {
    setShown(true);
    setProblem(null);
    if (Object.keys(problems).length > 0) return;
    const input: DriverInput = {
      employeeId: kind === "employee" ? Number(employeeId) : null,
      name: name.trim(),
      phone: phone.trim(),
      licenceNo: licenceNo.trim().toUpperCase(),
      licenceClass: licenceClass.trim(),
      licenceExpiry: licenceExpiry || null,
      isActive,
      notes: notes.trim(),
    };
    const done = {
      onSuccess: () => {
        toast({ title: editing ? "Driver saved" : "Driver added" });
        onClose();
      },
      onError: (e: unknown) => {
        const code = vehicleErrorCode(e);
        setFieldErrors(
          code === "duplicate_licence"
            ? { licenceNo: vehicleErrorText(e, "Another driver has this licence.") }
            : code === "duplicate_driver"
              ? { employeeId: vehicleErrorText(e, "This employee is already a driver.") }
              : {},
        );
        setProblem(vehicleErrorText(e, "The driver could not be saved."));
      },
    };
    if (editing && driver) update.mutate({ id: driver.id, input, photo }, done);
    else create.mutate({ input, photo }, done);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-xl overflow-y-auto p-4 sm:p-6"
        data-testid="driver-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <IdCard size={18} className="text-[#006496]" aria-hidden /> {editing ? "Edit driver" : "Add driver"}
          </DialogTitle>
          <DialogDescription>An HRMS employee who drives, or a driver from outside the company.</DialogDescription>
        </DialogHeader>

        <div
          className="inline-flex w-fit rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold"
          role="radiogroup"
          aria-label="Who the driver is"
        >
          {(
            [
              ["employee", "HRMS employee"],
              ["external", "Outside driver"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={kind === value}
              onClick={() => setKind(value)}
              className={cn(
                "rounded-lg px-3 py-1.5 transition-colors",
                kind === value ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800",
              )}
              data-testid={`driver-kind-${value}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {kind === "employee" ? (
            <FormRow label="Employee" required error={err("employeeId")} className="sm:col-span-2">
              <PersonPicker
                value={employeeId}
                onChange={(id) => setEmployeeId(id)}
                testId="driver-employee"
                invalid={!!err("employeeId")}
              />
            </FormRow>
          ) : (
            <>
              <FormRow label="Name" htmlFor="drv-name" required error={err("name")}>
                <Input
                  id="drv-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-9 rounded-xl"
                  data-testid="driver-name"
                />
              </FormRow>
              <FormRow label="Phone" htmlFor="drv-phone" required error={err("phone")}>
                <Input
                  id="drv-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="h-9 rounded-xl"
                  data-testid="driver-phone"
                />
              </FormRow>
            </>
          )}
          <FormRow label="Licence number" htmlFor="drv-licence" required error={err("licenceNo")}>
            <Input
              id="drv-licence"
              value={licenceNo}
              onChange={(e) => setLicenceNo(e.target.value)}
              className="h-9 rounded-xl font-mono uppercase"
              data-testid="driver-licence"
            />
          </FormRow>
          <FormRow label="Licence class" htmlFor="drv-class" hint="LMV, MCWG, HMV, TRANS…">
            <Input
              id="drv-class"
              value={licenceClass}
              onChange={(e) => setLicenceClass(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="driver-class"
            />
          </FormRow>
          <FormRow label="Licence expiry" htmlFor="drv-expiry">
            <Input
              id="drv-expiry"
              type="date"
              value={licenceExpiry}
              onChange={(e) => setLicenceExpiry(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="driver-expiry"
            />
          </FormRow>
          <FormRow label="Photo" error={err("photo")}>
            <div className="flex flex-wrap items-center gap-2">
              <FilePick
                id="drv-photo"
                accept="image/png,image/jpeg,image/webp"
                onPick={setPhoto}
                label={photo ? "Change photo" : driver?.photoUrl ? "Replace photo" : "Add photo"}
                testId="driver-photo"
              />
              {photo && <span className="truncate text-xs text-slate-600">{photo.name}</span>}
            </div>
          </FormRow>
          <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
              className="h-4 w-4 accent-[#006496]"
              data-testid="driver-active"
            />
            Active (offered when a vehicle is booked or assigned)
          </label>
          <FormRow label="Notes" htmlFor="drv-notes" className="sm:col-span-2">
            <Textarea
              id="drv-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="rounded-xl"
              data-testid="driver-notes"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="driver-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={saving} data-testid="driver-save">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {editing ? "Save driver" : "Add driver"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
