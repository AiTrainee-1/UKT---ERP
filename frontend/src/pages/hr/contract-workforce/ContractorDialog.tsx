import { useMemo, useState } from "react";
import { Building2, Check, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useCreateContractor, useUpdateContractor, type Contractor } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  CONTRACTOR_FIELD_ORDER,
  contractorBody,
  contractorFormFrom,
  contractorPatchBody,
  contractorProblems,
  emptyContractorForm,
  errorText,
  firstProblemField,
  toggleUnit,
  type ContractorField,
  type ContractorForm,
  type Option,
} from "./logic";
import { Field, FormSection } from "./parts";

type Props = {
  /** null = a new contractor. */
  contractor: Contractor | null;
  units: Option[];
  /** An unscoped login picks the units; a branch login's own is used. */
  showUnits: boolean;
  ownUnitId: number | null;
  onClose: () => void;
};

/** Add or edit a contractor: the firm, its contact, GSTIN (optional) and the units it supplies workers to. */
export function ContractorDialog(p: Props) {
  const { toast } = useToast();
  const create = useCreateContractor();
  const update = useUpdateContractor();
  const editing = p.contractor !== null;
  const [form, setForm] = useState<ContractorForm>(() =>
    p.contractor ? contractorFormFrom(p.contractor) : emptyContractorForm(p.ownUnitId),
  );
  const [submitted, setSubmitted] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const busy = create.isPending || update.isPending;

  const problems = useMemo(() => contractorProblems(form), [form]);
  const shown = (k: ContractorField) => (submitted ? problems[k] : undefined);
  const set = <K extends ContractorField>(k: K, v: ContractorForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setServerError(null);
  };

  const submit = async () => {
    setSubmitted(true);
    const bad = firstProblemField(problems, CONTRACTOR_FIELD_ORDER);
    if (bad) {
      document.getElementById(`cw-c-${bad}`)?.focus();
      return;
    }
    try {
      if (p.contractor) {
        const body = contractorPatchBody(form, p.contractor);
        if (body) await update.mutateAsync({ id: p.contractor.id, body });
        toast({ title: `${form.name.trim()} saved` });
      } else {
        await create.mutateAsync(contractorBody(form));
        toast({ title: `${form.name.trim()} added`, description: "Now add their workers on Contract Employees." });
      }
      p.onClose();
    } catch (e) {
      const message = errorText(e);
      setServerError(message);
      toast({
        title: editing ? "The contractor was not saved" : "The contractor was not added",
        description: message,
        variant: "destructive",
      });
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && p.onClose()}>
      <DialogContent
        className="flex max-h-[94vh] w-[calc(100%-1rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        data-testid="cw-contractor-dialog"
      >
        <DialogHeader className="border-b bg-gradient-to-br from-teal-50 via-white to-sky-50/60 px-5 py-4 pr-14 text-left">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-white shadow-sm">
              {editing ? <Pencil size={18} /> : <Building2 size={19} />}
            </span>
            <div className="min-w-0">
              <DialogTitle className="text-lg font-black">
                {editing ? `Edit ${p.contractor?.name}` : "New contractor"}
              </DialogTitle>
              <DialogDescription className="text-xs">
                The firm that supplies contract workers. Its workers are added on Contract Employees.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-gray-50/60 px-4 py-4 sm:px-5">
          {serverError && (
            <p
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
              role="alert"
              data-testid="cw-contractor-error"
            >
              <b>{editing ? "Not saved:" : "Not added:"}</b> {serverError}
            </p>
          )}

          <FormSection title="The contractor">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Name" htmlFor="cw-c-name" required error={shown("name")}>
                <Input
                  id="cw-c-name"
                  value={form.name}
                  maxLength={120}
                  onChange={(e) => set("name", e.target.value)}
                  data-testid="cw-c-name"
                />
              </Field>
              <Field label="Firm name" htmlFor="cw-c-firmName">
                <Input
                  id="cw-c-firmName"
                  value={form.firmName}
                  maxLength={160}
                  onChange={(e) => set("firmName", e.target.value)}
                  data-testid="cw-c-firm"
                />
              </Field>
              <Field label="Contact person" htmlFor="cw-c-contactPerson">
                <Input
                  id="cw-c-contactPerson"
                  value={form.contactPerson}
                  maxLength={120}
                  onChange={(e) => set("contactPerson", e.target.value)}
                  data-testid="cw-c-contact"
                />
              </Field>
              <Field label="Phone" htmlFor="cw-c-phone" error={shown("phone")}>
                <Input
                  id="cw-c-phone"
                  inputMode="tel"
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                  data-testid="cw-c-phone"
                />
              </Field>
              <Field label="Email" htmlFor="cw-c-email" error={shown("email")}>
                <Input
                  id="cw-c-email"
                  type="email"
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                  data-testid="cw-c-email"
                />
              </Field>
              <Field label="GSTIN" htmlFor="cw-c-gstin" error={shown("gstin")} hint="Optional">
                <Input
                  id="cw-c-gstin"
                  value={form.gstin}
                  maxLength={15}
                  onChange={(e) => set("gstin", e.target.value.toUpperCase())}
                  data-testid="cw-c-gstin"
                />
              </Field>
              <Field label="Address" htmlFor="cw-c-address" className="sm:col-span-2">
                <Textarea
                  id="cw-c-address"
                  rows={2}
                  maxLength={400}
                  value={form.address}
                  onChange={(e) => set("address", e.target.value)}
                  data-testid="cw-c-address"
                />
              </Field>
            </div>
          </FormSection>

          {p.showUnits && (
            <FormSection title="Units" hint="The units this contractor supplies workers to.">
              {p.units.length === 0 ? (
                <p className="text-sm text-muted-foreground">No units to choose from.</p>
              ) : (
                <div className="flex flex-wrap gap-2" role="group" aria-label="Units" data-testid="cw-c-units">
                  {p.units.map((u) => {
                    const on = form.unitIds.includes(Number(u.value));
                    return (
                      <button
                        key={u.value}
                        type="button"
                        aria-pressed={on}
                        onClick={() => set("unitIds", toggleUnit(form.unitIds, Number(u.value)))}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors",
                          on
                            ? "border-teal-300 bg-teal-50 text-teal-800"
                            : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50",
                        )}
                        data-testid={`cw-c-unit-${u.value}`}
                      >
                        {on && <Check size={12} />} {u.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </FormSection>
          )}

          <FormSection title="Notes">
            <Textarea
              id="cw-c-notes"
              aria-label="Notes"
              rows={2}
              maxLength={500}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              data-testid="cw-c-notes"
            />
          </FormSection>
        </div>

        <div className="flex flex-col-reverse gap-2 border-t bg-white px-5 py-3 sm:flex-row sm:items-center sm:justify-end">
          <Button variant="ghost" onClick={p.onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy} data-testid="cw-contractor-save">
            {busy ? "Saving…" : editing ? "Save changes" : "Add contractor"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
