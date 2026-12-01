import { useMemo, useRef, useState } from "react";
import { CheckCircle2, Fingerprint, Pencil, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useCreateContractWorker, useUpdateContractWorker, type ContractWorker } from "@/lib/api-client/custom-hooks";
import {
  GENDERS,
  WORKER_FIELD_ORDER,
  emptyWorkerForm,
  enrolMessage,
  errorText,
  firstProblemField,
  workerCreateBody,
  workerFormFrom,
  workerPatchBody,
  workerProblems,
  type Option,
  type WorkerField,
  type WorkerForm,
} from "./logic";
import { Field, FormSection, SELECT_CLASS } from "./parts";

type Props = {
  /** null = a new worker. */
  worker: ContractWorker | null;
  contractors: Option[];
  units: Option[];
  /** An unscoped login picks the unit; a branch login's own is used. */
  needsUnit: boolean;
  ownUnitId: number | null;
  /** The list's contractor / unit filter: a new worker starts with it. */
  defaults: { contractorId?: string; unitId?: string };
  /** Work types already in use (offered as suggestions). */
  workTypes: string[];
  /** The ID proof types to offer (logic.idProofOptions). */
  idProofTypes: string[];
  today: string;
  onClose: () => void;
  /** After a create: tick "Enrolled on device" for the new worker right away. */
  onEnrolNow: (w: ContractWorker) => void;
};

/**
 * Add or edit a contract worker: basic details only (owner 2026-12-01). The SYSTEM gives the device user id on save
 * (900001 and up); the dialog then shows it in large type, "Enrol this number on the device: 900012", with the way on.
 */
export function WorkerDialog(p: Props) {
  const { toast } = useToast();
  const create = useCreateContractWorker();
  const update = useUpdateContractWorker();
  const editing = p.worker !== null;
  const [form, setForm] = useState<WorkerForm>(() =>
    p.worker ? workerFormFrom(p.worker) : emptyWorkerForm({ ...p.defaults, today: p.today }),
  );
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [created, setCreated] = useState<ContractWorker | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const busy = create.isPending || update.isPending;

  const problems = useMemo(
    () => workerProblems(form, { needsUnit: p.needsUnit, editing, hadIdProof: !!p.worker?.idProofMasked }),
    [form, p.needsUnit, editing, p.worker],
  );
  const shown = (k: WorkerField) => (submitted ? problems[k] : undefined);
  const set = <K extends WorkerField>(k: K, v: WorkerForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setServerError(null);
  };

  const submit = async () => {
    setSubmitted(true);
    const bad = firstProblemField(problems, WORKER_FIELD_ORDER);
    if (bad) {
      document.getElementById(`cw-w-${bad}`)?.focus();
      return;
    }
    try {
      if (p.worker) {
        const body = workerPatchBody(form, p.worker);
        if (!body) {
          p.onClose();
          return;
        }
        const saved = await update.mutateAsync({ id: p.worker.id, body });
        toast({ title: `${saved.name || form.name} saved` });
        p.onClose();
        return;
      }
      const saved = await create.mutateAsync(workerCreateBody(form, p.ownUnitId));
      setCreated(saved);
      toast({
        title: `${saved.name || form.name} added`,
        description: saved.deviceUserId ? enrolMessage(saved.deviceUserId) : undefined,
      });
    } catch (e) {
      const message = errorText(e);
      setServerError(message);
      topRef.current?.scrollIntoView?.({ block: "start" });
      toast({
        title: editing ? "The changes were not saved" : "The worker was not added",
        description: message,
        variant: "destructive",
      });
    }
  };

  const addAnother = () => {
    setCreated(null);
    setSubmitted(false);
    setForm(emptyWorkerForm({ contractorId: form.contractorId, unitId: form.unitId, today: p.today }));
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && p.onClose()}>
      <DialogContent
        className="flex max-h-[94vh] w-[calc(100%-1rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        data-testid="cw-worker-dialog"
      >
        <DialogHeader className="border-b bg-gradient-to-br from-teal-50 via-white to-sky-50/60 px-5 py-4 pr-14 text-left">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
              {editing ? <Pencil size={18} /> : <UserPlus size={19} />}
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-lg font-black">
                {editing ? `Edit ${p.worker?.name}` : "New contract employee"}
              </DialogTitle>
              <DialogDescription className="text-xs">
                {editing
                  ? `${p.worker?.code} · device user id ${p.worker?.deviceUserId} (it never changes)`
                  : "Not an employee: no payroll, leave or apps. Only headcount and daily present / absent."}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {created ? (
          <div className="space-y-4 px-5 py-6" data-testid="cw-worker-created">
            <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
              <span>
                <b>{created.name}</b> added as <span className="font-mono">{created.code}</span>
                {created.contractor?.name ? ` under ${created.contractor.name}` : ""}.
              </span>
            </div>
            <div className="rounded-2xl border-2 border-dashed border-teal-300 bg-teal-50/60 px-4 py-5 text-center">
              <p className="text-sm font-semibold text-teal-900">Enrol this number on the device:</p>
              <p
                className="mt-1 font-mono text-4xl font-black tracking-wider text-teal-800"
                data-testid="cw-new-device-id"
              >
                {created.deviceUserId || "—"}
              </p>
              <p className="mx-auto mt-2 max-w-md text-xs text-teal-900/80">
                Add it as the user id on the biometric device and record the worker&apos;s finger or face. Their first
                punch marks them registered by itself; you can also tick it now.
              </p>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="ghost" onClick={addAnother} data-testid="cw-worker-another">
                Add another
              </Button>
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => p.onEnrolNow(created)}
                data-testid="cw-worker-enrol-now"
              >
                <Fingerprint size={15} /> Mark enrolled now
              </Button>
              <Button onClick={p.onClose} data-testid="cw-worker-done">
                Done
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-4 py-4 sm:px-5" ref={topRef}>
              {serverError && (
                <p
                  className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
                  role="alert"
                  data-testid="cw-worker-error"
                >
                  <b>{editing ? "Not saved:" : "Not added:"}</b> {serverError}
                </p>
              )}

              <FormSection title="The worker">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Name" htmlFor="cw-w-name" required error={shown("name")} className="sm:col-span-2">
                    <Input
                      id="cw-w-name"
                      value={form.name}
                      maxLength={120}
                      onChange={(e) => set("name", e.target.value)}
                      data-testid="cw-w-name"
                    />
                  </Field>
                  <Field label="Phone" htmlFor="cw-w-phone" error={shown("phone")}>
                    <Input
                      id="cw-w-phone"
                      inputMode="tel"
                      value={form.phone}
                      onChange={(e) => set("phone", e.target.value)}
                      data-testid="cw-w-phone"
                    />
                  </Field>
                  <Field label="Gender" htmlFor="cw-w-gender" error={shown("gender")}>
                    <select
                      id="cw-w-gender"
                      className={SELECT_CLASS}
                      value={form.gender}
                      onChange={(e) => set("gender", e.target.value)}
                      data-testid="cw-w-gender"
                    >
                      <option value="">Not given</option>
                      {GENDERS.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
              </FormSection>

              <FormSection title="Work">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Contractor" htmlFor="cw-w-contractorId" required error={shown("contractorId")}>
                    <select
                      id="cw-w-contractorId"
                      className={SELECT_CLASS}
                      value={form.contractorId}
                      onChange={(e) => set("contractorId", e.target.value)}
                      data-testid="cw-w-contractor"
                    >
                      <option value="">Choose the contractor</option>
                      {p.contractors.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {p.needsUnit && (
                    <Field label="Unit" htmlFor="cw-w-unitId" required error={shown("unitId")}>
                      <select
                        id="cw-w-unitId"
                        className={SELECT_CLASS}
                        value={form.unitId}
                        onChange={(e) => set("unitId", e.target.value)}
                        data-testid="cw-w-unit"
                      >
                        <option value="">Choose the unit</option>
                        {p.units.map((u) => (
                          <option key={u.value} value={u.value}>
                            {u.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  <Field label="Work type" htmlFor="cw-w-workType" hint="Loading, housekeeping, tailoring...">
                    <Input
                      id="cw-w-workType"
                      list="cw-work-types"
                      value={form.workType}
                      maxLength={80}
                      onChange={(e) => set("workType", e.target.value)}
                      data-testid="cw-w-worktype"
                    />
                    <datalist id="cw-work-types">
                      {p.workTypes.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </Field>
                  <Field label="Joining date" htmlFor="cw-w-joiningDate" required error={shown("joiningDate")}>
                    <Input
                      id="cw-w-joiningDate"
                      type="date"
                      value={form.joiningDate}
                      onChange={(e) => set("joiningDate", e.target.value)}
                      data-testid="cw-w-joining"
                    />
                  </Field>
                </div>
                {!p.contractors.length && (
                  <p className="text-xs font-medium text-amber-800" data-testid="cw-w-no-contractors">
                    No active contractor yet: add one on the Contractors tab first.
                  </p>
                )}
              </FormSection>

              <FormSection
                title="ID proof"
                hint={
                  editing && p.worker?.idProofMasked
                    ? `On record: ${p.worker.idProofMasked}. Type the number again only to change it.`
                    : "Optional. Only the last 4 digits are ever shown again."
                }
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Type" htmlFor="cw-w-idProofType" error={shown("idProofType")}>
                    <select
                      id="cw-w-idProofType"
                      className={SELECT_CLASS}
                      value={form.idProofType}
                      onChange={(e) => set("idProofType", e.target.value)}
                      data-testid="cw-w-idtype"
                    >
                      <option value="">None</option>
                      {p.idProofTypes.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Number" htmlFor="cw-w-idProofNumber" error={shown("idProofNumber")}>
                    <Input
                      id="cw-w-idProofNumber"
                      value={form.idProofNumber}
                      autoComplete="off"
                      placeholder={editing && p.worker?.idProofMasked ? p.worker.idProofMasked : undefined}
                      onChange={(e) => set("idProofNumber", e.target.value)}
                      data-testid="cw-w-idnumber"
                    />
                  </Field>
                </div>
              </FormSection>

              <FormSection title="Notes">
                <Textarea
                  id="cw-w-notes"
                  aria-label="Notes"
                  rows={2}
                  maxLength={500}
                  value={form.notes}
                  onChange={(e) => set("notes", e.target.value)}
                  data-testid="cw-w-notes"
                />
              </FormSection>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t bg-white px-5 py-3 sm:flex-row sm:items-center sm:justify-end">
              <Button variant="ghost" onClick={p.onClose} disabled={busy}>
                Cancel
              </Button>
              <Button onClick={() => void submit()} disabled={busy} data-testid="cw-worker-save">
                {busy ? "Saving…" : editing ? "Save changes" : "Add and get the device id"}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
