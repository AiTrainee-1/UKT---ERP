import type { ReactNode } from "react";
import { Eye, Fingerprint, Pencil, Search, UserCheck, UserMinus, X } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ContractWorker } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import {
  ENROL_FILTER_LABEL,
  STATUS_FILTER_LABEL,
  TODAY_FILTER_LABEL,
  dayChip,
  enrolmentChip,
  isEnrolFilter,
  isTodayFilter,
  isWorkerStatusFilter,
  longDate,
  showingText,
  type EnrolFilter,
  type Option,
  type Rights,
  type TodayFilter,
  type WorkerFilters,
  type WorkerStatusFilter,
} from "./logic";
import {
  ChipPill,
  DeviceId,
  EmptyRow,
  FIRST,
  FROM,
  FilterSelect,
  LAST,
  LoadError,
  RowAction,
  RowActions,
  SkeletonRows,
} from "./parts";

export type WorkerActions = {
  onView: (w: ContractWorker) => void;
  onEdit: (w: ContractWorker) => void;
  onEnrol: (w: ContractWorker) => void;
  onUnenrol: (w: ContractWorker) => void;
  onLeave: (w: ContractWorker) => void;
  /** A worker who left comes back (PATCH status active). */
  onRejoin: (w: ContractWorker) => void;
};

type Props = {
  filters: WorkerFilters;
  onFilters: (patch: Partial<WorkerFilters>) => void;
  onClear: () => void;
  filtered: boolean;
  contractorOptions: Option[];
  unitOptions: Option[];
  /** A branch login sees its own unit only: no unit filter or column. */
  showUnit: boolean;
  rows: ContractWorker[];
  total: number;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  stale: boolean;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  rights: Rights;
  actions: WorkerActions;
  addButton: ReactNode;
};

const enrolOptions = (["yes", "no", "never_punched"] as const).map((v) => ({ value: v, label: ENROL_FILTER_LABEL[v] }));
const todayOptions = (["present", "absent"] as const).map((v) => ({ value: v, label: TODAY_FILTER_LABEL[v] }));
const statusOptions = (["active", "left", "all"] as const).map((v) => ({ value: v, label: STATUS_FILTER_LABEL[v] }));

/** Phones: a filter takes half the row (two a row), as All Employees. */
const PHONE_FILTER = "w-full max-sm:min-w-0 max-sm:grow max-sm:basis-[calc(50%-0.375rem)]";

/** Contract Employees: the filters, then the house table (All Employees' look) and its pagination. */
export function WorkersTab(p: Props) {
  const cols = p.showUnit ? 8 : 7;
  return (
    <div className="space-y-4" data-testid="cw-workers">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
          <div className="relative min-w-[12rem] flex-1 max-sm:basis-full">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9 pr-9"
              placeholder="Name, code, device id or phone"
              aria-label="Search contract employees"
              value={p.filters.search}
              onChange={(e) => p.onFilters({ search: e.target.value })}
              data-testid="cw-worker-search"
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
            testId="cw-filter-contractor"
            value={p.filters.contractorId}
            onChange={(contractorId) => p.onFilters({ contractorId })}
            allLabel="All contractors"
            options={p.contractorOptions}
            className={cn(PHONE_FILTER, "sm:w-40")}
          />
          {p.showUnit && (
            <FilterSelect
              label="Unit"
              testId="cw-filter-unit"
              value={p.filters.unitId}
              onChange={(unitId) => p.onFilters({ unitId })}
              allLabel="All units"
              options={p.unitOptions}
              className={cn(PHONE_FILTER, "sm:w-32")}
            />
          )}
          <FilterSelect
            label="Status"
            testId="cw-filter-status"
            value={p.filters.status}
            onChange={(v) => isWorkerStatusFilter(v) && p.onFilters({ status: v as WorkerStatusFilter })}
            options={statusOptions}
            className={cn(PHONE_FILTER, "sm:w-32")}
          />
          <FilterSelect
            label="Device enrolment"
            testId="cw-filter-enrolled"
            value={p.filters.enrolled}
            onChange={(v) => isEnrolFilter(v) && p.onFilters({ enrolled: v as EnrolFilter })}
            allLabel={ENROL_FILTER_LABEL.all}
            options={enrolOptions}
            className={cn(PHONE_FILTER, "sm:w-44")}
          />
          <FilterSelect
            label="Today"
            testId="cw-filter-today"
            value={p.filters.today}
            onChange={(v) => isTodayFilter(v) && p.onFilters({ today: v as TodayFilter })}
            allLabel={TODAY_FILTER_LABEL.all}
            options={todayOptions}
            className={cn(PHONE_FILTER, "sm:w-40")}
          />
        </CardContent>
      </Card>

      {p.failed ? (
        <LoadError what="the contract employees" onRetry={p.onRetry} />
      ) : (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs text-muted-foreground">
            <span data-testid="cw-workers-showing">
              {p.loading ? "Loading" : showingText(p.page, p.pageSize, p.total)}
            </span>
            {p.filtered && (
              <button
                type="button"
                onClick={p.onClear}
                className="font-semibold text-blue-600 hover:underline"
                data-testid="cw-workers-clear"
              >
                Clear filters
              </button>
            )}
          </div>
          <CardContent className="p-0">
            <Table data-testid="cw-workers-table">
              <TableHeader>
                <TableRow>
                  <TableHead className={cn(FIRST, "hidden sm:table-cell")}>Code</TableHead>
                  <TableHead className="hidden md:table-cell">Device ID</TableHead>
                  <TableHead className="max-sm:pl-3.5">Name</TableHead>
                  <TableHead className={FROM.lg}>Contractor</TableHead>
                  {p.showUnit && <TableHead className={FROM.xl}>Unit</TableHead>}
                  <TableHead className="hidden md:table-cell">Device</TableHead>
                  <TableHead className="hidden sm:table-cell">Today</TableHead>
                  <TableHead className={cn(LAST, "text-right max-sm:pr-3.5")}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={p.stale ? "opacity-60 transition-opacity" : "transition-opacity"}>
                {p.loading ? (
                  <SkeletonRows cols={cols} />
                ) : p.rows.length === 0 ? (
                  <EmptyRow
                    cols={cols}
                    filtered={p.filtered}
                    title={p.filtered ? "Nobody matches these filters" : "No contract employees yet"}
                    hint={
                      p.filtered
                        ? "Change or clear the filters to see more."
                        : "Add a contractor's workers here. Each one gets a device user id to enrol on the biometric device."
                    }
                    onClear={p.onClear}
                    action={p.addButton}
                    testId="cw-workers-empty"
                  />
                ) : (
                  p.rows.map((w) => (
                    <WorkerRow key={w.id} w={w} showUnit={p.showUnit} rights={p.rights} actions={p.actions} />
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!p.failed && p.total > 0 && (
        <DataPagination
          page={p.page}
          totalPages={Math.max(1, Math.ceil(p.total / p.pageSize))}
          onPageChange={p.onPage}
          pageSize={p.pageSize}
          onPageSizeChange={p.onPageSize}
          totalItems={p.total}
          className="shrink-0 rounded-lg border-t bg-card px-4 shadow-sm"
        />
      )}
    </div>
  );
}

function WorkerRow({
  w,
  showUnit,
  rights,
  actions,
}: {
  w: ContractWorker;
  showUnit: boolean;
  rights: Rights;
  actions: WorkerActions;
}) {
  const left = w.status === "left";
  const enrol = enrolmentChip(w);
  const today = dayChip(w.today);
  // under the name: the phone, and (below lg, where the Contractor column is hidden) the contractor and work type
  const sub = w.phone ?? "";
  const narrowSub = [w.contractor?.name, w.workType].filter(Boolean).join(" · ");
  return (
    <TableRow data-testid={`cw-row-${w.code}`} data-status={w.status}>
      <TableCell className={cn(FIRST, "hidden sm:table-cell")}>
        <Badge variant="outline" className="font-mono text-xs">
          {w.code}
        </Badge>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <DeviceId value={w.deviceUserId} testId={`cw-device-id-${w.code}`} />
      </TableCell>
      <TableCell className="max-w-[13rem] max-sm:max-w-none max-sm:pl-3.5">
        <button
          type="button"
          onClick={() => actions.onView(w)}
          className="flex w-full min-w-0 items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={`cw-name-${w.code}`}
        >
          <Avatar name={w.name} size={32} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-slate-900" title={w.name}>
                {w.name}
              </span>
              {left && (
                <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-px text-[10px] font-semibold text-slate-600">
                  Left {longDate(w.leftOn)}
                </span>
              )}
            </span>
            {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
            {narrowSub && <span className="block truncate text-xs text-muted-foreground lg:hidden">{narrowSub}</span>}
            {/* phones only: the Code, Device ID and Today columns, which are hidden there */}
            <span className="mt-1 flex flex-wrap items-center gap-1.5 sm:hidden">
              <Badge variant="outline" className="font-mono text-xs">
                {w.code}
              </Badge>
              <DeviceId value={w.deviceUserId} />
              <ChipPill chip={today} />
            </span>
          </span>
        </button>
      </TableCell>
      <TableCell className={cn(FROM.lg, "max-w-[12rem]")}>
        <span className="block truncate text-sm text-slate-700" data-testid={`cw-contractor-${w.code}`}>
          {w.contractor?.name || "—"}
        </span>
        {w.workType && (
          <span className="block truncate text-xs text-muted-foreground" data-testid={`cw-worktype-${w.code}`}>
            {w.workType}
          </span>
        )}
      </TableCell>
      {showUnit && (
        <TableCell className={cn(FROM.xl, "max-w-[9rem] text-sm text-muted-foreground")}>
          <span className="block truncate">{w.unit?.name || "—"}</span>
        </TableCell>
      )}
      <TableCell className="hidden md:table-cell">
        <ChipPill chip={enrol} testId={`cw-enrol-${w.code}`} />
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <ChipPill chip={today} testId={`cw-today-${w.code}`} />
      </TableCell>
      <TableCell className={cn(LAST, "text-right max-sm:pr-3.5")}>
        {/* phones: the buttons two by two, which leaves the name its room (as All Employees) */}
        <RowActions>
          <div className="grid grid-cols-2 justify-items-end gap-0.5 sm:flex sm:items-center sm:justify-end">
            <RowAction
              label="View details"
              aria={`View ${w.name}`}
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => actions.onView(w)}
              testId={`cw-view-${w.code}`}
            />
            {rights.editWorkers && (
              <RowAction
                label="Edit details"
                aria={`Edit ${w.name}`}
                icon={<Pencil size={15} />}
                color="blue"
                onClick={() => actions.onEdit(w)}
                testId={`cw-edit-${w.code}`}
              />
            )}
            {rights.editWorkers &&
              (w.enrolled ? (
                <RowAction
                  label="Unenrol from device"
                  aria={`Unenrol ${w.name} from the device`}
                  icon={<Fingerprint size={15} />}
                  color="amber"
                  onClick={() => actions.onUnenrol(w)}
                  testId={`cw-unenrol-${w.code}`}
                />
              ) : (
                <RowAction
                  label="Mark enrolled on device"
                  aria={`Mark ${w.name} enrolled on the device`}
                  icon={<Fingerprint size={15} />}
                  color="emerald"
                  onClick={() => actions.onEnrol(w)}
                  testId={`cw-enrol-action-${w.code}`}
                  disabled={left}
                />
              ))}
            {rights.editWorkers &&
              (left ? (
                <RowAction
                  label="Re-join (active again)"
                  aria={`Mark ${w.name} active again`}
                  icon={<UserCheck size={15} />}
                  color="emerald"
                  onClick={() => actions.onRejoin(w)}
                  testId={`cw-rejoin-${w.code}`}
                />
              ) : (
                <RowAction
                  label="Mark as left"
                  aria={`Mark ${w.name} as left`}
                  icon={<UserMinus size={15} />}
                  color="red"
                  onClick={() => actions.onLeave(w)}
                  testId={`cw-leave-${w.code}`}
                />
              ))}
          </div>
        </RowActions>
      </TableCell>
    </TableRow>
  );
}
