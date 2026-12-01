import type { ReactNode } from "react";
import { Pencil, Power, Search, Users, X } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Contractor } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { isContractorStatus, unitsText, type ContractorStatusFilter, type Rights } from "./logic";
import {
  EmptyRow,
  FIRST,
  FROM,
  FilterSelect,
  LAST,
  LoadError,
  Pill,
  RowAction,
  RowActions,
  SkeletonRows,
} from "./parts";

type Props = {
  search: string;
  onSearch: (v: string) => void;
  status: ContractorStatusFilter;
  onStatus: (v: ContractorStatusFilter) => void;
  rows: Contractor[];
  /** Every contractor (the counts above the table). */
  all: Contractor[];
  unitNames: ReadonlyMap<number, string>;
  showUnits: boolean;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  rights: Rights;
  onEdit: (c: Contractor) => void;
  /** Whether the Contract Employees tab is open to this login (the "Show workers" action leads there). */
  canShowWorkers: boolean;
  onShowWorkers: (c: Contractor) => void;
  onToggleStatus: (c: Contractor) => void;
  addButton: ReactNode;
};

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "all", label: "Active and inactive" },
];

/** Contractors: the firms that supply the workers, with their units and today's headcount. */
export function ContractorsTab(p: Props) {
  const cols = p.showUnits ? 8 : 7;
  const filtered = p.search.trim() !== "" || p.status !== "active";
  const active = p.all.filter((c) => c.status === "active").length;
  return (
    <div className="space-y-4" data-testid="cw-contractors">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:flex-nowrap sm:p-4">
          <div className="relative flex-1 max-sm:basis-full">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9 pr-9"
              placeholder="Search by name, firm, contact or phone"
              aria-label="Search contractors"
              value={p.search}
              onChange={(e) => p.onSearch(e.target.value)}
              data-testid="cw-contractor-search"
            />
            {p.search && (
              <button
                type="button"
                onClick={() => p.onSearch("")}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <FilterSelect
            label="Status"
            testId="cw-contractor-status"
            value={p.status}
            onChange={(v) => isContractorStatus(v) && p.onStatus(v)}
            options={STATUS_OPTIONS}
            className="w-full sm:w-48"
          />
        </CardContent>
      </Card>

      {p.failed ? (
        <LoadError what="the contractors" onRetry={p.onRetry} />
      ) : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs text-muted-foreground">
            <span data-testid="cw-contractors-count">
              {p.loading ? "Loading" : `${p.rows.length} shown · ${active} active of ${p.all.length}`}
            </span>
            {filtered && (
              <button
                type="button"
                onClick={() => {
                  p.onSearch("");
                  p.onStatus("active");
                }}
                className="font-semibold text-blue-600 hover:underline"
              >
                Clear filters
              </button>
            )}
          </div>
          <CardContent className="p-0">
            <Table data-testid="cw-contractors-table">
              <TableHeader>
                <TableRow>
                  <TableHead className={cn(FIRST, "max-sm:pl-3.5")}>Contractor</TableHead>
                  <TableHead className="hidden md:table-cell">Contact</TableHead>
                  {p.showUnits && <TableHead className={FROM.xl}>Units</TableHead>}
                  <TableHead className="hidden text-right sm:table-cell">Workers</TableHead>
                  <TableHead className={cn(FROM.lg, "text-right")}>Active</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Present today</TableHead>
                  <TableHead className="hidden sm:table-cell">Status</TableHead>
                  <TableHead className={cn(LAST, "text-right max-sm:pr-3.5")}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {p.loading ? (
                  <SkeletonRows cols={cols} rows={4} />
                ) : p.rows.length === 0 ? (
                  <EmptyRow
                    cols={cols}
                    filtered={filtered}
                    title={filtered ? "No contractor matches" : "No contractors yet"}
                    hint={
                      filtered
                        ? "Change or clear the search and the status."
                        : "Add the firms that supply contract workers, then add their workers."
                    }
                    onClear={() => {
                      p.onSearch("");
                      p.onStatus("active");
                    }}
                    action={p.addButton}
                    testId="cw-contractors-empty"
                  />
                ) : (
                  p.rows.map((c) => {
                    const inactive = c.status === "inactive";
                    return (
                      <TableRow key={c.id} data-testid={`cw-contractor-${c.id}`} data-status={c.status}>
                        <TableCell className={cn(FIRST, "max-w-[16rem] max-sm:pl-3.5")}>
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Avatar name={c.name} size={32} />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-slate-900">{c.name}</p>
                              {(c.firmName || c.gstin) && (
                                <p className="truncate text-xs text-muted-foreground">
                                  {c.firmName || `GSTIN ${c.gstin}`}
                                </p>
                              )}
                              {/* phones only: the counts and status, whose columns are hidden there */}
                              <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600 sm:hidden">
                                <span>
                                  {c.activeCount} active · {c.presentToday} present
                                </span>
                                {inactive && <Pill tone="neutral">Inactive</Pill>}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden max-w-[12rem] md:table-cell">
                          <p className="truncate text-sm text-slate-700">{c.contactPerson || "—"}</p>
                          {c.phone && <p className="truncate text-xs text-muted-foreground">{c.phone}</p>}
                        </TableCell>
                        {p.showUnits && (
                          <TableCell className={cn(FROM.xl, "max-w-[12rem] text-sm text-muted-foreground")}>
                            <span className="line-clamp-2">{unitsText(c.units, p.unitNames) || "—"}</span>
                          </TableCell>
                        )}
                        <TableCell className="hidden text-right tabular-nums sm:table-cell">{c.workerCount}</TableCell>
                        <TableCell className={cn(FROM.lg, "text-right tabular-nums")}>{c.activeCount}</TableCell>
                        <TableCell
                          className="hidden text-right font-semibold tabular-nums text-green-700 sm:table-cell"
                          data-testid={`cw-contractor-present-${c.id}`}
                        >
                          {c.presentToday}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <Pill tone={inactive ? "neutral" : "success"}>{inactive ? "Inactive" : "Active"}</Pill>
                        </TableCell>
                        <TableCell className={cn(LAST, "text-right max-sm:pr-3.5")}>
                          <RowActions>
                            {p.canShowWorkers && (
                              <RowAction
                                label="Show workers"
                                aria={`Show the workers of ${c.name}`}
                                icon={<Users size={15} />}
                                color="blue"
                                onClick={() => p.onShowWorkers(c)}
                                testId={`cw-contractor-workers-${c.id}`}
                              />
                            )}
                            {p.rights.editContractors && (
                              <RowAction
                                label="Edit contractor"
                                aria={`Edit ${c.name}`}
                                icon={<Pencil size={15} />}
                                color="blue"
                                onClick={() => p.onEdit(c)}
                                testId={`cw-contractor-edit-${c.id}`}
                              />
                            )}
                            {p.rights.editContractors && (
                              <RowAction
                                label={inactive ? "Activate contractor" : "Deactivate contractor"}
                                aria={inactive ? `Activate ${c.name}` : `Deactivate ${c.name}`}
                                icon={<Power size={15} />}
                                color={inactive ? "emerald" : "red"}
                                onClick={() => p.onToggleStatus(c)}
                                testId={`cw-contractor-toggle-${c.id}`}
                              />
                            )}
                          </RowActions>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
