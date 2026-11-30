import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Car, Eye, Pencil, Plus, Power, Search, UserRoundCheck } from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced } from "@/hooks/use-debounced";
import { useVehicleLookups, useVehicles, vehicleErrorText, type Vehicle } from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, Pill, RowAction, RowActions, muted } from "@/pages/hr/settlement/table-kit";
import { PermanentAssignDialog } from "../dialogs/PermanentDialogs";
import { VehicleDialog, VehicleStatusDialog } from "../dialogs/VehicleDialogs";
import {
  DOCUMENTS,
  OP_STATUS_LABEL,
  availabilityOf,
  documentChip,
  formatDate,
  normaliseRegNo,
  personName,
} from "../logic";
import {
  CategoryIcon,
  NativeSelect,
  OpStatusPill,
  PRIMARY,
  PlateChip,
  VehiclePhoto,
  VehicleStatusPill,
} from "../parts";
import { useVehiclePaths } from "../shell";

const URL_DEFAULTS = { q: "", category: "", status: "", branch: "", new: "" };
const PAGE_SIZE = 25;

/** The document due first (or already expired), as a chip. */
function NextDocument({ v }: { v: Vehicle }) {
  const dated = DOCUMENTS.map((d) => ({ ...d, date: v[d.key] }))
    .filter((d) => !!d.date)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (dated.length === 0) return <span className="text-xs text-muted-foreground">No dates entered</span>;
  const first = dated[0];
  const chip = documentChip(first.date, first.kind, v.alerts);
  return (
    <div className="min-w-0 leading-tight">
      <p className="truncate text-xs font-medium text-slate-700">{first.label}</p>
      {chip && (
        <Pill tone={chip.tone} className="mt-0.5">
          {chip.text}
        </Pill>
      )}
    </div>
  );
}

/** Who has it now: the current trip's employee, else the permanent holder. */
function Holder({ v }: { v: Vehicle }) {
  if (v.currentTrip)
    return (
      <div className="min-w-0 leading-tight">
        <p className="truncate text-sm text-slate-800">{personName(v.currentTrip.employee)}</p>
        <p className="text-[11px] text-muted-foreground">On a trip</p>
      </div>
    );
  if (v.permanent)
    return (
      <div className="min-w-0 leading-tight">
        <p className="truncate text-sm text-slate-800">{personName(v.permanent.employee ?? v.permanent.driver)}</p>
        <p className="text-[11px] text-muted-foreground">Permanent since {formatDate(v.permanent.since)}</p>
      </div>
    );
  return muted;
}

/**
 * Company Vehicle -> Vehicles: the fleet as the All Employees table (the HRMS table reference): the photo with the number
 * plate and the name, the category, who has it, the document due first, the status in the owner's colour, and the row
 * actions as icon buttons with the shared tooltip (view, edit, change status, assign permanently). Retired vehicles are
 * read-only history (shown with the Retired filter).
 */
export default function FleetTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { profilePath } = useVehiclePaths();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(url.q);
  const q = useDebounced(query, 200);
  const vehicles = useVehicles({ includeRetired: true });
  const lookups = useVehicleLookups();
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [adding, setAdding] = useState(false);
  const [statusOf, setStatusOf] = useState<Vehicle | null>(null);
  const [permanentOf, setPermanentOf] = useState<Vehicle | null>(null);

  useEffect(() => {
    if (url.new === "1" && canEdit) {
      setAdding(true);
      setUrl({ new: "" });
    }
  }, [url.new, canEdit, setUrl]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const plate = normaliseRegNo(q).toLowerCase();
    return (vehicles.data ?? []).filter((v) => {
      if (url.status ? v.status !== url.status : v.status === "retired") return false;
      if (url.category && String(v.category?.id ?? "") !== url.category) return false;
      if (url.branch && String(v.branch?.id ?? "") !== url.branch) return false;
      if (!needle) return true;
      const hay = [
        v.name,
        v.make,
        v.model,
        v.category?.name,
        v.permanent?.employee?.name,
        v.currentTrip?.employee?.name,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle) || (!!plate && normaliseRegNo(v.registrationNo).toLowerCase().includes(plate));
    });
  }, [vehicles.data, q, url.status, url.category, url.branch]);

  useEffect(() => setPage(1), [q, url.status, url.category, url.branch]);
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const columns = 6;

  return (
    <div className="space-y-4" data-testid="fleet-tab">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3.5 sm:p-4">
          <div className="relative w-full flex-1 sm:min-w-[14rem]">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              className="pl-9"
              placeholder="Search by number, name, model or holder…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setUrl({ q: e.target.value });
              }}
              aria-label="Search the vehicles"
              data-testid="fleet-search"
            />
          </div>
          <NativeSelect
            value={url.category}
            onChange={(v) => setUrl({ category: v })}
            label="Category"
            className="flex-1 basis-36 sm:w-44 sm:flex-none"
            testId="fleet-category"
          >
            <option value="">All categories</option>
            {(lookups.data?.categories ?? []).map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={url.status}
            onChange={(v) => setUrl({ status: v })}
            label="Status"
            className="flex-1 basis-36 sm:w-44 sm:flex-none"
            testId="fleet-status"
          >
            <option value="">In the fleet</option>
            {(["active", "under_service", "under_maintenance", "inactive", "retired"] as const).map((s) => (
              <option key={s} value={s}>
                {OP_STATUS_LABEL[s]}
              </option>
            ))}
          </NativeSelect>
          {!lookups.data?.unitScoped && (
            <NativeSelect
              value={url.branch}
              onChange={(v) => setUrl({ branch: v })}
              label="Branch"
              className="flex-1 basis-36 sm:w-44 sm:flex-none"
              testId="fleet-branch"
            >
              <option value="">All branches</option>
              {(lookups.data?.branches ?? []).map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          )}
          {canEdit && (
            <Button className={`${PRIMARY} max-sm:w-full`} onClick={() => setAdding(true)} data-testid="add-vehicle">
              <Plus size={15} /> Add vehicle
            </Button>
          )}
        </CardContent>
      </Card>

      <Card data-testid="fleet-table">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Vehicle</TableHead>
                <TableHead className="hidden md:table-cell">Category</TableHead>
                <TableHead className={FROM.lg}>With</TableHead>
                <TableHead className={FROM.xl}>Next document</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {vehicles.isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={columns} className="px-4">
                      <Skeleton className="h-10 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : vehicles.isError ? (
                <TableRow>
                  <TableCell colSpan={columns} className="px-4 py-8">
                    <p role="alert" className="text-center text-sm text-red-700" data-testid="fleet-error">
                      {vehicleErrorText(vehicles.error, "The vehicles could not be loaded.")}
                    </p>
                  </TableCell>
                </TableRow>
              ) : pageRows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-4">
                    <EmptyNote
                      icon={Car}
                      title={vehicles.data?.length ? "No vehicle matches these filters" : "No vehicles yet"}
                      hint={
                        vehicles.data?.length ? undefined : "Add the company's two-wheelers, cars, autos and lorries."
                      }
                      testId="fleet-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                pageRows.map((v) => {
                  const retired = v.status === "retired";
                  return (
                    <TableRow
                      key={v.id}
                      className="cursor-pointer"
                      onClick={() => navigate(profilePath(v.id))}
                      data-testid={`fleet-row-${v.id}`}
                    >
                      <TableCell className={`${FIRST} max-w-[20rem]`}>
                        <div className="flex min-w-0 items-center gap-3">
                          <VehiclePhoto
                            url={v.photoUrl}
                            alt={v.name}
                            icon={v.category?.icon}
                            group={v.category?.group}
                            categoryName={v.category?.name}
                            className="h-10 w-14 shrink-0 rounded-lg"
                            iconSize={18}
                          />
                          <div className="min-w-0">
                            <PlateChip regNo={v.registrationNo} size="sm" />
                            <p className="mt-0.5 truncate text-sm font-semibold text-slate-900">{v.name}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {[v.make, v.model, v.year].filter(Boolean).join(" · ") || "—"}
                            </p>
                            <div className="mt-1 sm:hidden">
                              <VehicleStatusPill status={availabilityOf(v)} label={v.availabilityLabel} />
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {v.category ? (
                          <span className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                            <CategoryIcon icon={v.category.icon} group={v.category.group} name={v.category.name} />
                            {v.category.name}
                          </span>
                        ) : (
                          muted
                        )}
                        {v.branch && <p className="text-[11px] text-muted-foreground">{v.branch.name}</p>}
                      </TableCell>
                      <TableCell className={`${FROM.lg} max-w-[14rem]`}>
                        <Holder v={v} />
                      </TableCell>
                      <TableCell className={`${FROM.xl} max-w-[14rem]`}>
                        <NextDocument v={v} />
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <div className="flex flex-wrap items-center gap-1">
                          <VehicleStatusPill
                            status={availabilityOf(v)}
                            label={v.availabilityLabel}
                            testId={`fleet-status-${v.id}`}
                          />
                          {(v.status === "under_service" || v.status === "under_maintenance") && (
                            <OpStatusPill status={v.status} />
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          <RowAction
                            label="View profile"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => navigate(profilePath(v.id))}
                            testId={`fleet-view-${v.id}`}
                            aria={`View ${v.registrationNo}`}
                          />
                          {canEdit && !retired && (
                            <>
                              <RowAction
                                label="Edit details"
                                icon={<Pencil size={15} />}
                                color="blue"
                                onClick={() => setEditing(v)}
                                testId={`fleet-edit-${v.id}`}
                                aria={`Edit ${v.registrationNo}`}
                              />
                              <RowAction
                                label={v.permanent ? "Change permanent assignment" : "Assign permanently"}
                                icon={<UserRoundCheck size={15} />}
                                color="violet"
                                onClick={() => setPermanentOf(v)}
                                testId={`fleet-permanent-${v.id}`}
                                aria={`Assign ${v.registrationNo} permanently`}
                              />
                              <RowAction
                                label="Change status"
                                icon={<Power size={15} />}
                                color="amber"
                                onClick={() => setStatusOf(v)}
                                testId={`fleet-status-change-${v.id}`}
                                aria={`Change the status of ${v.registrationNo}`}
                              />
                            </>
                          )}
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
          {rows.length > PAGE_SIZE && (
            <div className="border-t border-slate-100 px-3 py-2">
              <DataPagination
                page={safePage}
                totalPages={totalPages}
                onPageChange={setPage}
                pageSize={PAGE_SIZE}
                totalItems={rows.length}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <VehicleDialog
        open={adding || !!editing}
        onClose={() => (setAdding(false), setEditing(null))}
        vehicle={editing}
      />
      <VehicleStatusDialog open={!!statusOf} onClose={() => setStatusOf(null)} vehicle={statusOf} />
      <PermanentAssignDialog
        open={!!permanentOf}
        onClose={() => setPermanentOf(null)}
        vehicle={permanentOf}
        current={permanentOf?.permanent ?? null}
      />
    </div>
  );
}
