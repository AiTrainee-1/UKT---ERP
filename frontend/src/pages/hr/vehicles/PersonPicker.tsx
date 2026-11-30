import { useEffect, useState } from "react";
import { Check, ChevronDown, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDebounced } from "@/hooks/use-debounced";
import { useVehiclePeople, type VehiclePerson } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { personCode } from "./logic";

/**
 * An HRMS employee picker for the module (the booking, permanent and driver forms, the filters): it searches the active
 * employees of the login's unit by name or code on the server (GET vehicles/people, the page's own key, so a role that
 * cannot open the Employees page can still pick one). Looks like the HRMS EmployeeSearchSelect.
 */
export function PersonPicker({
  value,
  onChange,
  placeholder = "Search by employee code or name…",
  allowAll,
  allLabel = "All employees",
  testId = "person-picker",
  invalid,
}: {
  /** The employee's id as a string ("" = none; "all" with allowAll). */
  value: string;
  onChange: (id: string, person: VehiclePerson | null) => void;
  placeholder?: string;
  allowAll?: boolean;
  allLabel?: string;
  testId?: string;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = useDebounced(query, 250);
  const [picked, setPicked] = useState<VehiclePerson | null>(null);
  const id = /^\d+$/.test(value) ? Number(value) : null;
  // the chosen employee's name when only the id is known (an address, a saved filter)
  const known = useVehiclePeople({ ids: id != null ? [id] : [] }, id != null && picked?.id !== id);
  const list = useVehiclePeople({ q: q.trim() }, open);
  useEffect(() => {
    if (id == null) setPicked(null);
    else if (picked?.id !== id) {
      const found = known.data?.find((p) => p.id === id);
      if (found) setPicked(found);
    }
  }, [id, known.data, picked?.id]);

  const choose = (next: VehiclePerson | null, raw: string) => {
    setPicked(next);
    onChange(raw, next);
    setOpen(false);
    setQuery("");
  };
  const people = list.data ?? [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          className={cn("h-9 w-full justify-between rounded-xl text-left font-normal", invalid && "border-red-300")}
          data-testid={testId}
        >
          <span className="flex min-w-0 items-center gap-2 truncate">
            {value === "all" && allowAll ? (
              <span className="text-muted-foreground">{allLabel}</span>
            ) : picked && id != null ? (
              <>
                {personCode(picked) && (
                  <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-gray-900">
                    {personCode(picked)}
                  </span>
                )}
                <span className="truncate text-sm text-gray-700">{picked.name}</span>
              </>
            ) : id != null ? (
              <span className="text-sm text-gray-700">Employee #{id}</span>
            ) : (
              <span className="truncate text-sm text-muted-foreground">{placeholder}</span>
            )}
          </span>
          <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[320px] max-w-[calc(100vw-2rem)] p-0" align="start" data-testid={`${testId}-list`}>
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <Input
            autoFocus
            placeholder="Employee code or name…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="h-8 border-0 p-0 text-sm focus-visible:ring-0"
            aria-label="Search employees"
            data-testid={`${testId}-search`}
          />
          {list.isFetching && <Loader2 size={14} className="shrink-0 animate-spin text-slate-400" aria-hidden />}
        </div>
        <div className="max-h-[240px] space-y-0.5 overflow-y-auto p-1">
          {allowAll && (
            <button
              type="button"
              className={cn(
                "flex w-full items-center rounded-sm px-2 py-1.5 text-left text-sm hover:bg-slate-100",
                value === "all" && "bg-slate-100 font-semibold",
              )}
              onClick={() => choose(null, "all")}
            >
              <Check className={cn("mr-2 h-4 w-4", value === "all" ? "opacity-100" : "opacity-0")} aria-hidden />
              {allLabel}
            </button>
          )}
          {people.length > 0 ? (
            people.map((p) => {
              const on = p.id != null && String(p.id) === value;
              return (
                <button
                  key={p.id ?? p.name}
                  type="button"
                  className={cn(
                    "flex w-full items-center gap-3 rounded-sm px-2 py-2 text-left text-sm hover:bg-slate-100",
                    on && "bg-slate-100",
                  )}
                  onClick={() => choose(p, String(p.id))}
                  data-testid={`${testId}-option-${p.id}`}
                >
                  <Check
                    className={cn("h-4 w-4 shrink-0", on ? "text-primary opacity-100" : "opacity-0")}
                    aria-hidden
                  />
                  <span className="shrink-0 rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs font-bold text-gray-800">
                    {personCode(p) || "—"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate", on ? "font-semibold" : "font-medium")}>{p.name}</span>
                    {p.department && (
                      <span className="block truncate text-xs text-muted-foreground">{p.department}</span>
                    )}
                  </span>
                </button>
              );
            })
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {list.isLoading ? "Searching…" : "No employee found."}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
