import { Building2, SlidersHorizontal, Users, type LucideIcon } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AudienceMode, FormAudience } from "@/lib/api-client/custom-hooks/forms";
import { cn } from "@/lib/utils";
import { EmployeeMultiPicker } from "@/pages/hr/report-center/filters/EmployeeMultiPicker";
import { MultiSelectFilter, type MultiOption } from "@/pages/hr/report-center/filters/MultiSelectFilter";
import { AUDIENCE_LABEL } from "./logic";

const CHOICES: { mode: AudienceMode; icon: LucideIcon; help: string }[] = [
  { mode: "all", icon: Users, help: "Every active employee can open the link." },
  { mode: "filters", icon: SlidersHorizontal, help: "Staff or production, some units, some departments." },
  { mode: "selected", icon: Building2, help: "Only the employees you pick." },
];

/** Who may fill the form: everyone active, by type / unit / department, or picked employees. */
export function AudienceEditor({
  value,
  onChange,
  branches,
  departments,
  error,
  disabled,
}: {
  value: FormAudience;
  onChange: (next: FormAudience) => void;
  branches: MultiOption[];
  departments: MultiOption[];
  error?: string;
  disabled?: boolean;
}) {
  const set = (patch: Partial<FormAudience>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-4" data-testid="builder-audience">
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Who fills it">
        {CHOICES.map(({ mode, icon: Icon, help }) => {
          const on = value.mode === mode;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled}
              onClick={() => set({ mode })}
              className={cn(
                "flex items-start gap-3 rounded-xl border p-3 text-left transition-colors",
                on
                  ? "border-indigo-300 bg-indigo-50/70 ring-1 ring-indigo-200"
                  : "border-slate-200 bg-white hover:bg-slate-50",
              )}
              data-testid={`audience-${mode}`}
            >
              <span
                className={cn(
                  "mt-0.5 rounded-lg p-1.5",
                  on ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-600",
                )}
              >
                <Icon size={15} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900">{AUDIENCE_LABEL[mode]}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{help}</span>
              </span>
            </button>
          );
        })}
      </div>

      {value.mode === "filters" && (
        <div className="grid gap-3 sm:grid-cols-3" data-testid="audience-filters">
          <label className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Employee type</span>
            <Select
              value={value.employmentType || "all"}
              onValueChange={(v) => set({ employmentType: v === "staff" || v === "production" ? v : "" })}
              disabled={disabled}
            >
              <SelectTrigger className="h-9" aria-label="Employee type" data-testid="audience-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Staff and production</SelectItem>
                <SelectItem value="staff">Staff</SelectItem>
                <SelectItem value="production">Production</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Units</span>
            <MultiSelectFilter
              label="Units"
              placeholder="All units"
              options={branches}
              value={value.branchIds.map(String)}
              onChange={(v) => set({ branchIds: v.map(Number) })}
            />
          </div>
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Departments</span>
            <MultiSelectFilter
              label="Departments"
              placeholder="All departments"
              options={departments}
              value={value.departmentIds.map(String)}
              onChange={(v) => set({ departmentIds: v.map(Number) })}
            />
          </div>
        </div>
      )}

      {value.mode === "selected" && (
        <div className="max-w-md space-y-1.5" data-testid="audience-employees">
          <span className="text-xs font-semibold text-slate-700">Employees</span>
          <EmployeeMultiPicker
            label="Employees"
            departmentIds={[]}
            value={value.employeeIds.map(String)}
            onChange={(v) => set({ employeeIds: v.map(Number) })}
          />
        </div>
      )}

      {error && (
        <p className="text-xs font-medium text-red-600" role="alert" data-testid="audience-error">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Only active employees can open the form, and each one only with their own employee code and date of birth.
      </p>
    </div>
  );
}
