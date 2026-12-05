import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import EmployeeSearchSelect from "@/components/EmployeeSearchSelect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { departmentChoices, isIso, rangeLabel, type Filters } from "./logic";
import { MAX_DAYS, rangePatch, rangeValue, weekChoices, type PagePeriod, type PageUrl } from "./month";
import type { DepartmentOption, EmployeeOption } from "./types";

const fieldClass =
  "h-10 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300";

/** The search box's text: the page (and its list) follow every key at once, the address and the server 300 ms after
 *  the last one. A change of the address from elsewhere (Clear, a link) puts its words back in the box. */
export function useDebouncedSearch(committed: string, commit: (text: string) => void, delay = 300) {
  const [text, setText] = useState(committed);
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  useEffect(() => {
    setText((t) => (t.trim() === committed.trim() ? t : committed));
  }, [committed]);
  useEffect(() => {
    if (text.trim() === committed.trim()) return;
    const timer = window.setTimeout(() => commitRef.current(text), delay);
    return () => window.clearTimeout(timer);
  }, [text, committed, delay]);
  const clear = useCallback(() => {
    setText("");
    commitRef.current("");
  }, []);
  return { text, setText, clear };
}

/** Within the month: the whole of it, one Mon-Sun week of it, or a custom range (its From / To show under the bar). */
function RangeSelect({
  period,
  today,
  onChange,
}: {
  period: PagePeriod;
  today: string;
  onChange: (patch: Partial<PageUrl>) => void;
}) {
  const weeks = useMemo(() => weekChoices(period.month, today), [period.month, today]);
  return (
    <select
      aria-label="Days of the month"
      className={cn(
        fieldClass,
        "w-full min-w-0 xl:w-44",
        period.kind !== "month" && "border-indigo-300 text-indigo-900",
      )}
      value={rangeValue(period)}
      onChange={(e) => onChange(rangePatch(e.target.value, period))}
      data-testid="filter-range"
    >
      <option value="month">Whole month</option>
      {weeks.map((w) => (
        <option key={w.value} value={w.value}>
          {w.label}
        </option>
      ))}
      <option value="custom">Custom range</option>
    </select>
  );
}

/** Search, the days of the month, department and employee: one row on a desktop, stacked on a phone. Every change goes
 *  to the address. The employee picker lists only the employees with records in the period (the server's choices). */
export function FilterBar({
  filters,
  period,
  today,
  departments,
  employees,
  onChange,
  onClear,
  narrowed,
  search,
}: {
  filters: Filters;
  period: PagePeriod;
  today: string;
  departments: DepartmentOption[];
  employees: EmployeeOption[];
  onChange: (patch: Partial<PageUrl>) => void;
  onClear: () => void;
  narrowed: boolean;
  /** The box's own text (useDebouncedSearch): it answers at once, the address follows. */
  search: { text: string; setText: (text: string) => void; clear: () => void };
}) {
  const choices = useMemo(
    () => departmentChoices(departments, filters.tab, filters.dept),
    [departments, filters.tab, filters.dept],
  );
  // EmployeeSearchSelect reads the employee list's own shape
  const people = useMemo(
    () => employees.map((e) => ({ id: e.id, employeeCode: e.code, firstName: e.name, lastName: "" })),
    [employees],
  );

  return (
    <div className="space-y-2" role="search" aria-label="Analytics filters">
      <div className="flex flex-col gap-2 xl:flex-row xl:items-center">
        <div className="relative min-w-0 flex-1">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <Input
            value={search.text}
            onChange={(e) => search.setText(e.target.value)}
            placeholder="Search name, code, designation or department"
            aria-label="Search employees"
            className="h-10 bg-white pl-9 pr-9"
            data-testid="analytics-search"
          />
          {search.text && (
            <button
              type="button"
              onClick={search.clear}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3 xl:flex xl:items-center">
          <RangeSelect period={period} today={today} onChange={onChange} />
          <Select
            value={filters.dept ? String(filters.dept) : "all"}
            onValueChange={(v) => onChange({ dept: v === "all" ? "" : v })}
          >
            <SelectTrigger
              className={cn("h-10 bg-white xl:w-48", filters.dept && "border-indigo-300 text-indigo-900")}
              aria-label="Department"
              data-testid="filter-department"
            >
              <SelectValue placeholder="All departments" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All departments</SelectItem>
              {choices.map((d, i) => (
                <SelectItem key={d.id} value={String(d.id)}>
                  {d.label}
                  {choices.some((o, j) => j !== i && o.label === d.label) ? ` · #${d.id}` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="min-w-0 xl:w-56 [&_button]:h-10 [&_button]:bg-white">
            <EmployeeSearchSelect
              employees={people}
              value={filters.emp ? String(filters.emp) : "all"}
              onChange={(v) => onChange({ emp: v === "all" ? "" : v })}
              allowAll
              allPlaceholder="All employees"
              placeholder="Pick an employee"
              dataTestId="filter-employee"
            />
          </div>
          {narrowed && (
            <Button
              variant="ghost"
              className="h-10 gap-1.5 justify-self-start text-slate-600"
              onClick={onClear}
              data-testid="clear-filters"
            >
              <X size={14} /> Clear
            </Button>
          )}
        </div>
      </div>

      {period.kind === "custom" && (
        <div className="flex flex-wrap items-center gap-2" data-testid="custom-range">
          <label className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
            From
            <input
              type="date"
              className={cn(fieldClass, "min-w-0 w-[10rem]")}
              value={period.from}
              max={period.to}
              onChange={(e) => isIso(e.target.value) && onChange({ week: "", from: e.target.value, to: period.to })}
              data-testid="range-from"
            />
          </label>
          <label className="flex min-w-0 items-center gap-1.5 text-xs text-slate-500">
            To
            <input
              type="date"
              className={cn(fieldClass, "min-w-0 w-[10rem]")}
              value={period.to}
              min={period.from}
              max={today}
              onChange={(e) => isIso(e.target.value) && onChange({ week: "", from: period.from, to: e.target.value })}
              data-testid="range-to"
            />
          </label>
          <span className="text-[11px] text-slate-500">
            {rangeLabel(period.from, period.to)} · up to {MAX_DAYS} days
          </span>
        </div>
      )}
    </div>
  );
}
