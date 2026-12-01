import type { ReactNode } from "react";
import { SearchX, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableCell, TableRow } from "@/components/ui/table";
import { Pill } from "../settlement/table-kit";
import type { Chip, Option } from "./logic";

// The house parts this page is built from (owner 2026-11-27: the All Employees table is THE reference): the Factory
// Employees figures and form fields, the Loan & Advance table kit (status pills, icon row actions with a portal tooltip,
// columns that only show from a width on) and the org pages' load error.
export { LoadError } from "../org-structure/parts";
export { StatButton } from "../production-employees/parts";
export { Field, FormSection, SELECT_CLASS } from "../factory-employees/parts";
export { FIRST, FROM, LAST, Pill, RowAction, RowActions, muted } from "../settlement/table-kit";

/** A status pill from a chip of logic.ts (its hover text too). */
export function ChipPill({ chip, testId }: { chip: Chip; testId?: string }) {
  return (
    <span title={chip.title} className="inline-flex">
      <Pill tone={chip.tone} testId={testId}>
        {chip.label}
      </Pill>
    </span>
  );
}

/** A filter dropdown in the house look (All Employees' filter card): "all" first, then the options. */
export function FilterSelect({
  value,
  onChange,
  allLabel,
  options,
  label,
  testId,
  className = "w-full sm:w-44",
}: {
  value: string;
  onChange: (v: string) => void;
  /** The "everyone" choice (value "all"); left out when the options carry their own. */
  allLabel?: string;
  options: readonly Option[];
  label: string;
  testId: string;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={className} aria-label={label} data-testid={testId}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {allLabel && <SelectItem value="all">{allLabel}</SelectItem>}
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The rows of a table while its first load is in flight. */
export function SkeletonRows({ cols, rows = 6 }: { cols: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <TableRow key={i} className="hover:bg-transparent">
          <TableCell colSpan={cols} className="px-4 py-3">
            <div className="flex items-center gap-3">
              <Skeleton className="h-8 w-8 rounded-xl" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-48 max-w-full" />
                <Skeleton className="h-3 w-28" />
              </div>
              <Skeleton className="hidden h-5 w-20 rounded-full sm:block" />
            </div>
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

/** Why a table is empty, with the way on (clear the filters, or add the first one). */
export function EmptyRow({
  cols,
  filtered,
  title,
  hint,
  onClear,
  action,
  testId,
}: {
  cols: number;
  filtered: boolean;
  title: string;
  hint: string;
  onClear?: () => void;
  action?: ReactNode;
  testId: string;
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={cols} className="px-4 py-12">
        <div className="flex flex-col items-center gap-3 text-center" data-testid={testId}>
          <div className="rounded-2xl bg-slate-100 p-3.5 text-slate-500">
            {filtered ? <SearchX size={22} /> : <Users size={22} />}
          </div>
          <div>
            <p className="font-semibold text-slate-900">{title}</p>
            <p className="mt-0.5 max-w-md text-sm text-muted-foreground">{hint}</p>
          </div>
          {filtered && onClear ? (
            <Button variant="outline" size="sm" onClick={onClear}>
              Clear filters
            </Button>
          ) : (
            action
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** The device user id: the number HR enrols on the biometric device (the Unit Code look of All Employees). */
export function DeviceId({ value, testId }: { value: string; testId?: string }) {
  return value ? (
    <span
      className="rounded border border-teal-200 bg-teal-50 px-2 py-1 font-mono text-xs font-bold text-teal-700"
      title="Device user id: enrol this number on the biometric device"
      data-testid={testId}
    >
      {value}
    </span>
  ) : (
    <span className="text-xs text-muted-foreground">—</span>
  );
}
