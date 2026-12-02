import { useMemo, useState } from "react";
import { CalendarPlus, ChevronRight, Clock3, Hourglass, Loader2, UserSearch } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  useListEmployeesLite,
  useOtBalance,
  type OtBalance,
  type OtBalanceItem,
  type OtItemType,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { errorMessage, minutesText } from "../logic";
import { ErrorNotice, Notice } from "../ui";
import { dayText } from "../leave/place-comp-logic";
import { claimByLabel } from "../expiry-text";
import { OtAssignBody } from "./OtAssignDialog";
import {
  amountText,
  availableItems,
  balanceLine,
  balanceRest,
  itemOfBalance,
  itemPause,
  type OtAssignTarget,
} from "./ot-assign-logic";
import type { Pause } from "./ot-logic";

const TYPE_LABEL: Record<OtItemType, string> = {
  allowance: "OT allowance (Type 1)",
  shift: "OT shift (Type 2)",
};

/**
 * "Assign compensation" (owner brief 2026-11-30): HR picks a staff employee, sees what the employee has (Type 1 allowances
 * and Type 2 shift values, with the worked Sundays / holidays among them, GET /compensation/ot/balance), picks one
 * available item, then the day on its calendar (OtAssignBody), and assigns it. An allowance applies at once; a Type 2 value
 * is sent to the Department Head, then HR (owner 2026-12-02). Only the item's type changes with the dropdown: the page has
 * one row of tabs, so nothing here is a tab.
 */
export function AssignCompensationDialog({
  open,
  onOpenChange,
  defaultType,
  pauseFor,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The type the dialog starts on (the page it is opened from). */
  defaultType: OtItemType;
  /** Why assigning an item of this type is paused now, or null. */
  pauseFor: (type: OtItemType) => Pause;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] max-w-xl overflow-y-auto" data-testid="otac-dialog">
        {open && <PickerBody defaultType={defaultType} pauseFor={pauseFor} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function PickerBody({
  defaultType,
  pauseFor,
  onClose,
}: {
  defaultType: OtItemType;
  pauseFor: (type: OtItemType) => Pause;
  onClose: () => void;
}) {
  const [employeeId, setEmployeeId] = useState("");
  const [type, setType] = useState<OtItemType>(defaultType);
  const [chosen, setChosen] = useState<OtAssignTarget | null>(null);
  // staff only: production employees never have OT compensation
  const employees = useListEmployeesLite({ status: "active", employmentType: "staff" });
  const id = employeeId ? Number(employeeId) : null;
  const balance = useOtBalance(id);
  const person = useMemo(
    () => (employees.data ?? []).find((e) => String(e.id) === employeeId) ?? null,
    [employees.data, employeeId],
  );

  if (chosen) {
    return (
      <OtAssignBody
        target={chosen}
        pause={itemPause(pauseFor(chosen.item.type), chosen.item)}
        onCancel={onClose}
        onDone={onClose}
        onBack={() => setChosen(null)}
      />
    );
  }

  const name =
    balance.data?.employee?.employeeName ||
    (person ? `${person.firstName ?? ""} ${person.lastName ?? ""}`.trim() : "") ||
    "the employee";
  const code = balance.data?.employee?.employeeCode || person?.employeeCode || null;

  const pickItem = (item: OtBalanceItem) =>
    id !== null && setChosen({ employeeId: id, employeeName: name, employeeCode: code, item: itemOfBalance(item) });

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-6 text-left">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white shadow-sm">
            <CalendarPlus size={16} aria-hidden />
          </span>
          Assign OT compensation
        </DialogTitle>
        <DialogDescription>
          Pick a staff employee, then one of their OT allowances (Type 1) or OT shift values (Type 2, with the Sundays
          and holidays they worked), then the day. An OT allowance applies at once; a Type 2 value is sent to the
          Department Head, then HR, and is given only when HR approves it.
        </DialogDescription>
      </DialogHeader>

      <section className="space-y-1.5">
        <Label className="text-sm font-bold text-slate-900">Employee</Label>
        {employees.isError ? (
          <ErrorNotice testId="otac-employees-error">
            Could not read the employees. {errorMessage(employees.error, "Check the connection and try again.")}
          </ErrorNotice>
        ) : (
          <EmployeeSearchSelect
            employees={employees.data}
            value={employeeId}
            onChange={setEmployeeId}
            placeholder={employees.isLoading ? "Reading the employees…" : "Search a staff employee by code or name…"}
            dataTestId="otac-employee"
          />
        )}
      </section>

      {id === null ? (
        <p className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 px-3 py-4 text-xs text-slate-500">
          <UserSearch size={16} className="shrink-0 text-slate-400" aria-hidden />
          Choose the employee first: their available OT compensation is listed here.
        </p>
      ) : balance.isLoading ? (
        <p className="flex items-center gap-2 py-4 text-sm text-slate-600" role="status" data-testid="otac-loading">
          <Loader2 size={16} className="animate-spin" aria-hidden /> Reading {name}&apos;s OT compensation…
        </p>
      ) : balance.isError || !balance.data ? (
        <div className="space-y-2">
          <ErrorNotice testId="otac-error">
            Could not read the OT compensation. {errorMessage(balance.error, "Check the connection and try again.")}
          </ErrorNotice>
          <Button type="button" variant="outline" size="sm" onClick={() => void balance.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <BalancePart balance={balance.data} type={type} onType={setType} name={name} onPick={pickItem} />
      )}

      <div className="flex justify-end border-t border-slate-100 pt-3">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function BalancePart({
  balance,
  type,
  onType,
  name,
  onPick,
}: {
  balance: OtBalance;
  type: OtItemType;
  onType: (type: OtItemType) => void;
  name: string;
  onPick: (item: OtBalanceItem) => void;
}) {
  if (!balance.isStaff) {
    return (
      <Notice accent="amber" testId="otac-not-staff">
        <p>{balance.message ?? `${name} is a production employee: OT compensation is for staff only.`}</p>
      </Notice>
    );
  }
  const items = availableItems(balance, type);
  const rest = balanceRest(balance, type);
  // the type's own switch (the server says it per block); the whole feature off is said once, above
  const typeOff = balance.enabled && !(type === "allowance" ? balance.allowance.enabled : balance.shift.enabled);
  return (
    <section className="space-y-3" data-testid="otac-balance">
      {!balance.enabled && (
        <Notice accent="amber" testId="otac-off">
          <p>OT compensation is switched off in Settings, so nothing can be assigned now.</p>
        </Notice>
      )}
      {type === "shift" && balance.hod?.problem && (
        // a Type 2 value goes to the Department Head first (2026-12-02): say ahead what the server would refuse (no_hod)
        <Notice accent="amber" testId="otac-no-hod">
          <p>{balance.hod.problem}</p>
        </Notice>
      )}
      {typeOff && (
        <Notice accent="amber" testId="otac-type-off">
          <p>
            {type === "allowance" ? "The OT late-in allowance (Type 1)" : "OT shift compensation (Type 2)"} is switched
            off in Settings → Compensation, so it cannot be assigned now.
          </p>
        </Notice>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(["allowance", "shift"] as const).map((t) => (
          <div
            key={t}
            className={cn(
              "flex items-start gap-2.5 rounded-xl border p-3",
              type === t ? "border-sky-200 bg-sky-50/60" : "border-slate-200 bg-white",
            )}
            data-testid={`otac-figure-${t}`}
          >
            <span
              className={cn(
                "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                t === "allowance" ? "bg-indigo-50 text-indigo-700" : "bg-amber-50 text-amber-700",
              )}
            >
              {t === "allowance" ? <Clock3 size={14} aria-hidden /> : <Hourglass size={14} aria-hidden />}
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-semibold text-slate-500">{TYPE_LABEL[t]}</span>
              <span className="block text-sm font-bold tabular-nums text-slate-900">{balanceLine(balance, t)}</span>
            </span>
          </div>
        ))}
      </div>

      <div className="space-y-1.5">
        <Label className="text-sm font-bold text-slate-900">What to assign</Label>
        <Select value={type} onValueChange={(v) => onType(v === "shift" ? "shift" : "allowance")}>
          <SelectTrigger className="h-9 rounded-xl" aria-label="What to assign" data-testid="otac-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="allowance">{TYPE_LABEL.allowance}</SelectItem>
            <SelectItem value="shift">{TYPE_LABEL.shift}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {items.length === 0 ? (
        <p
          className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500"
          data-testid="otac-none"
        >
          No {type === "allowance" ? "OT allowance" : "OT shift value"} of {name} is available to assign.
          {rest ? ` ${rest}.` : ""}
        </p>
      ) : (
        <ul className="space-y-1.5" data-testid="otac-items">
          {items.map((item) => (
            <li key={`${item.type}-${item.recordId}`}>
              <button
                type="button"
                onClick={() => onPick(item)}
                className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left shadow-sm transition-colors hover:border-sky-300 hover:bg-sky-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                data-testid={`otac-item-${item.recordId}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-slate-900">
                    {item.offDay ? (item.workLabel ?? "Sunday / holiday work") : "OT"} of {dayText(item.workDate)} ·{" "}
                    {amountText(item)}
                  </span>
                  <span className="block truncate text-[11px] text-slate-500">
                    {item.offDay
                      ? "System value from the day's punches"
                      : item.extraMinutes != null
                        ? `${minutesText(item.extraMinutes)} past the shift end`
                        : "Overtime"}
                    {item.lastPunch ? ` · last punch ${item.lastPunch}` : ""}
                    {item.type === "shift" ? " · the Department Head, then HR" : ""}
                  </span>
                  {claimByLabel(item) && (
                    <span
                      className="block text-[11px] font-semibold text-amber-700"
                      data-testid={`otac-item-${item.recordId}-use-by`}
                    >
                      {claimByLabel(item)}
                    </span>
                  )}
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-semibold text-sky-700">
                  Choose date <ChevronRight size={14} aria-hidden />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {items.length > 0 && rest && <p className="text-[11px] text-slate-500">Also: {rest}.</p>}
    </section>
  );
}
