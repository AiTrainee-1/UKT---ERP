import { useEffect, useRef, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Option } from "../salary-slip-center/logic";
import { ALL, type MissedFilters } from "./logic";

const SEARCH_DELAY_MS = 250;

/** The search box: typed here, handed to the address after a pause (one history entry per pause, not per letter). */
function SearchBox({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const [draft, setDraft] = useState(value);
  const committed = useRef(value);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    // the page changed the search (Clear filters, the address): the box follows
    if (value !== committed.current) {
      committed.current = value;
      setDraft(value);
    }
  }, [value]);
  useEffect(() => {
    if (draft === committed.current) return;
    const timer = setTimeout(() => {
      committed.current = draft;
      latest.current(draft);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft]);
  const clear = () => {
    committed.current = "";
    setDraft("");
    onChange("");
  };
  return (
    <div className="relative min-w-0 flex-1 lg:min-w-[220px]">
      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="Search by name, code or designation"
        aria-label="Search employees"
        className="h-10 pl-9 pr-9"
        data-testid="mp-search"
      />
      {draft && (
        <button
          type="button"
          onClick={clear}
          aria-label="Clear the search text"
          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** A dropdown chooser (owner rule: never a second row of tabs; secondary choosers are selects), with counts. */
export function FilterSelect({
  value,
  onChange,
  label,
  allLabel,
  options,
  testId,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  /** The "every ..." choice (value "all"); left out when the options hold every choice themselves. */
  allLabel?: string;
  options: (Option & { count?: number | null })[];
  testId: string;
  className?: string;
}) {
  const shown = (o: { label: string; count?: number | null }) =>
    o.count === undefined ? o.label : `${o.label} (${o.count ?? "—"})`;
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={className ?? "h-10 min-w-0 lg:w-48"} aria-label={label} data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {allLabel !== undefined && <SelectItem value={ALL}>{allLabel}</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} data-testid={`${testId}-${o.value}`}>
            {shown(o)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * The list's one toolbar card: the tab's own choosers (selects), the search, department and unit, what the list is
 * showing with Clear filters, and the export menu at the right.
 */
export function Toolbar({
  head,
  choosers,
  filters,
  onChange,
  departments,
  units,
  showing,
  filtered,
  onClear,
  files,
}: {
  /** The stage's header line (its count, net and next step), drawn first. */
  head?: ReactNode;
  /** The tab's own choosers (status, moved from / view, reason), drawn first. */
  choosers?: ReactNode;
  filters: MissedFilters;
  onChange: (patch: Partial<MissedFilters>) => void;
  departments: Option[];
  /** Empty or one unit: the unit filter is not shown. */
  units: Option[];
  showing: string | null;
  filtered: boolean;
  onClear: () => void;
  /** The export menu (the listed or ticked employees with figures). */
  files?: ReactNode;
}) {
  return (
    <div className="clay-card space-y-2.5 rounded-2xl bg-card p-3" data-testid="mp-toolbar">
      {head}
      <div className="flex flex-col gap-2 xl:flex-row xl:flex-wrap xl:items-center" role="search">
        {choosers && <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:flex xl:flex-wrap">{choosers}</div>}
        <SearchBox value={filters.search} onChange={(search) => onChange({ search })} />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:flex xl:flex-wrap">
          <FilterSelect
            value={filters.department}
            onChange={(department) => onChange({ department })}
            label="Filter by department"
            allLabel="All departments"
            options={departments}
            testId="mp-department"
          />
          {units.length > 1 && (
            <FilterSelect
              value={filters.unit}
              onChange={(unit) => onChange({ unit })}
              label="Filter by unit"
              allLabel="All units"
              options={units}
              testId="mp-unit"
            />
          )}
        </div>
        {files && <div className="xl:ml-auto">{files}</div>}
      </div>
      {(showing || filtered) && (
        <p className="text-xs text-muted-foreground">
          {showing && <span data-testid="mp-showing">{showing}</span>}
          {filtered && (
            <button
              type="button"
              onClick={onClear}
              className="ml-2 font-semibold text-indigo-600 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="mp-clear-filters"
            >
              Clear filters
            </button>
          )}
        </p>
      )}
    </div>
  );
}
