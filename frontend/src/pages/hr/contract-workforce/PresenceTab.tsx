import { CalendarDays, FileSpreadsheet, Loader2, Search, X } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ContractPresenceList, ContractPresenceRow } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  DAY_LABEL,
  DAY_TONE,
  NO_PRESENCE_FILTERS,
  dayTitle,
  isPresenceStatus,
  presentRate,
  timeText,
  type Option,
  type PresenceFilters,
} from "./logic";
import { ChipPill, EmptyRow, FIRST, FROM, FilterSelect, LAST, LoadError, SkeletonRows, muted } from "./parts";

type Props = {
  date: string;
  today: string;
  onDate: (date: string) => void;
  filters: PresenceFilters;
  onFilters: (patch: Partial<PresenceFilters>) => void;
  contractorOptions: Option[];
  unitOptions: Option[];
  showUnit: boolean;
  data: ContractPresenceList | undefined;
  /** The rows after the search and status (logic.filterPresence + sortPresence). */
  rows: ContractPresenceRow[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  stale: boolean;
  /** null when this login cannot open a worker (the Contract Employees tab is hidden to it). */
  onOpen: ((workerId: number) => void) | null;
  onExport: () => void;
  exporting: boolean;
};

const STATUS_OPTIONS = [
  { value: "present", label: "Present" },
  { value: "absent", label: "Absent" },
];

/** Daily Presence: one day's list, who punched (first and last punch, how many) and who did not. */
export function PresenceTab(p: Props) {
  const cols = p.showUnit ? 7 : 6;
  const filtered =
    p.filters.search.trim() !== "" ||
    p.filters.contractorId !== NO_PRESENCE_FILTERS.contractorId ||
    p.filters.unitId !== NO_PRESENCE_FILTERS.unitId ||
    p.filters.status !== NO_PRESENCE_FILTERS.status;
  const c = p.data?.counts;
  const isToday = p.date === p.today;
  return (
    <div className="space-y-4" data-testid="cw-presence">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-3.5 sm:p-4">
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <label htmlFor="cw-presence-date" className="sr-only">
              Day
            </label>
            <CalendarDays size={16} className="shrink-0 text-slate-500" aria-hidden />
            <Input
              id="cw-presence-date"
              type="date"
              value={p.date}
              max={p.today}
              onChange={(e) => e.target.value && p.onDate(e.target.value)}
              className="w-full sm:w-44"
              data-testid="cw-presence-date"
            />
            {!isToday && (
              <Button variant="outline" size="sm" className="h-10 shrink-0" onClick={() => p.onDate(p.today)}>
                Today
              </Button>
            )}
          </div>
          <div className="relative min-w-[12rem] flex-1 max-sm:basis-full">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9 pr-9"
              placeholder="Name, code or device id"
              aria-label="Search the day's list"
              value={p.filters.search}
              onChange={(e) => p.onFilters({ search: e.target.value })}
              data-testid="cw-presence-search"
            />
            {p.filters.search && (
              <button
                type="button"
                onClick={() => p.onFilters({ search: "" })}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-gray-400 hover:text-gray-700"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <FilterSelect
            label="Contractor"
            testId="cw-presence-contractor"
            value={p.filters.contractorId}
            onChange={(contractorId) => p.onFilters({ contractorId })}
            allLabel="All contractors"
            options={p.contractorOptions}
            className="w-full max-sm:min-w-0 max-sm:grow max-sm:basis-[calc(50%-0.375rem)] sm:w-44"
          />
          {p.showUnit && (
            <FilterSelect
              label="Unit"
              testId="cw-presence-unit"
              value={p.filters.unitId}
              onChange={(unitId) => p.onFilters({ unitId })}
              allLabel="All units"
              options={p.unitOptions}
              className="w-full max-sm:min-w-0 max-sm:grow max-sm:basis-[calc(50%-0.375rem)] sm:w-36"
            />
          )}
          <FilterSelect
            label="Status"
            testId="cw-presence-status"
            value={p.filters.status}
            onChange={(v) => isPresenceStatus(v) && p.onFilters({ status: v })}
            allLabel="Present and absent"
            options={STATUS_OPTIONS}
            className="w-full max-sm:min-w-0 max-sm:grow max-sm:basis-[calc(50%-0.375rem)] sm:w-44"
          />
        </CardContent>
      </Card>

      {p.failed ? (
        <LoadError what="the day's presence" onRetry={p.onRetry} />
      ) : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">{dayTitle(p.date)}</h3>
              <p className="text-xs text-muted-foreground" data-testid="cw-presence-counts">
                {c
                  ? `${c.present} present · ${c.absent} absent of ${c.registered} (${presentRate(c.present, c.registered)})${
                      filtered ? ` · ${p.rows.length} shown` : ""
                    }`
                  : "Loading"}
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={p.onExport}
              disabled={p.exporting || !p.data || p.data.rows.length === 0}
              data-testid="cw-presence-export"
            >
              {p.exporting ? <Loader2 size={14} className="animate-spin" /> : <FileSpreadsheet size={14} />}
              Excel
            </Button>
          </div>
          <CardContent className="p-0">
            <Table data-testid="cw-presence-table">
              <TableHeader>
                <TableRow>
                  <TableHead className={cn(FIRST, "max-sm:pl-3.5")}>Worker</TableHead>
                  <TableHead className="hidden md:table-cell">Contractor</TableHead>
                  {p.showUnit && <TableHead className={FROM.xl}>Unit</TableHead>}
                  <TableHead className="hidden sm:table-cell">First punch</TableHead>
                  <TableHead className={FROM.lg}>Last punch</TableHead>
                  <TableHead className={cn(FROM.lg, "text-right")}>Punches</TableHead>
                  <TableHead className={cn(LAST, "max-sm:pr-3.5")}>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={p.stale ? "opacity-60 transition-opacity" : "transition-opacity"}>
                {p.loading ? (
                  <SkeletonRows cols={cols} />
                ) : p.rows.length === 0 ? (
                  <EmptyRow
                    cols={cols}
                    filtered={filtered}
                    title={filtered ? "Nobody matches these filters" : "Nobody to count on this day"}
                    hint={
                      filtered
                        ? "Change or clear the filters to see more."
                        : "Workers count from their joining date until they leave."
                    }
                    onClear={() => p.onFilters(NO_PRESENCE_FILTERS)}
                    testId="cw-presence-empty"
                  />
                ) : (
                  p.rows.map((r) => {
                    return (
                      <TableRow
                        key={r.workerId || r.code}
                        className={p.onOpen ? "cursor-pointer" : undefined}
                        onClick={() => r.workerId && p.onOpen?.(r.workerId)}
                        data-testid={`cw-presence-row-${r.code}`}
                        data-status={r.status}
                      >
                        <TableCell className={cn(FIRST, "max-w-[18rem] max-sm:pl-3.5")}>
                          <div className="flex min-w-0 items-center gap-2.5">
                            <Avatar name={r.name} size={32} />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-slate-900">{r.name}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                <span className="font-mono">{r.code}</span>
                                {r.deviceUserId && (
                                  <>
                                    {" "}
                                    · ID <span className="font-mono">{r.deviceUserId}</span>
                                  </>
                                )}
                              </p>
                              {/* phones only: the first punch, whose column is hidden there */}
                              {r.firstPunch && (
                                <p className="text-xs text-slate-600 sm:hidden">First punch {timeText(r.firstPunch)}</p>
                              )}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="hidden max-w-[12rem] md:table-cell">
                          <span className="block truncate text-sm text-slate-700">{r.contractor?.name || "—"}</span>
                          {r.workType && (
                            <span className="block truncate text-xs text-muted-foreground">{r.workType}</span>
                          )}
                        </TableCell>
                        {p.showUnit && (
                          <TableCell className={cn(FROM.xl, "max-w-[9rem] text-sm text-muted-foreground")}>
                            <span className="block truncate">{r.unit?.name || "—"}</span>
                          </TableCell>
                        )}
                        <TableCell className="hidden font-mono text-sm tabular-nums sm:table-cell">
                          {timeText(r.firstPunch) || muted}
                        </TableCell>
                        <TableCell className={cn(FROM.lg, "font-mono text-sm tabular-nums")}>
                          {timeText(r.lastPunch) || muted}
                        </TableCell>
                        <TableCell className={cn(FROM.lg, "text-right tabular-nums")}>
                          {r.punchCount || muted}
                        </TableCell>
                        <TableCell className={cn(LAST, "max-sm:pr-3.5")}>
                          <ChipPill
                            chip={{ label: DAY_LABEL[r.status], tone: DAY_TONE[r.status] }}
                            testId={`cw-presence-status-${r.code}`}
                          />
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
