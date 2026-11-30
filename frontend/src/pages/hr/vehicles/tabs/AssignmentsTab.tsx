import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  CalendarPlus,
  Clock3,
  Eye,
  History,
  Route,
  Search,
  Undo2,
  UserRoundCheck,
  UserRoundX,
  XCircle,
} from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced } from "@/hooks/use-debounced";
import {
  usePermanentAssignments,
  useVehicleLookups,
  useVehicleTrips,
  vehicleErrorText,
  type VehiclePermanentNow,
  type VehicleRef,
  type VehicleTrip,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, PersonCell, RowAction, RowActions, muted } from "@/pages/hr/settlement/table-kit";
import { PermanentAssignDialog, PermanentEndDialog } from "../dialogs/PermanentDialogs";
import { BookTripDialog, CancelTripDialog, ExtendTripDialog, ReturnTripDialog } from "../dialogs/TripDialogs";
import {
  TRIP_STATUS_LABEL,
  formatDate,
  formatWhenNear,
  normaliseRegNo,
  overdueMinutesOf,
  personCode,
  personName,
} from "../logic";
import { NativeSelect, OverdueBadge, PRIMARY, PlateChip, TripStatusPill } from "../parts";
import { PersonPicker } from "../PersonPicker";
import { useVehiclePaths } from "../shell";

const URL_DEFAULTS = { view: "temporary", status: "", vehicle: "", employee: "", from: "", to: "", q: "", holder: "" };
const PAGE_SIZE = 25;

type TripDialog = { kind: "return" | "cancel" | "extend"; trip: VehicleTrip } | { kind: "book" } | null;

function VehicleCell({ v }: { v: { registrationNo: string; name: string } }) {
  return (
    <div className="min-w-0">
      <PlateChip regNo={v.registrationNo} size="sm" />
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{v.name}</p>
    </div>
  );
}

const DATE_LABEL =
  "flex flex-1 basis-40 items-center gap-1.5 text-xs font-semibold text-slate-600 sm:flex-none sm:basis-auto";

/** The temporary trips: booked, out, overdue, returned, cancelled, with their actions (the server pages them). */
function TripsView({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { profilePath } = useVehiclePaths();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const lookups = useVehicleLookups();
  const [page, setPage] = useState(1);
  const filters = {
    status: url.status || undefined,
    vehicleId: url.vehicle ? Number(url.vehicle) : null,
    employeeId: url.employee ? Number(url.employee) : null,
    from: url.from || undefined,
    to: url.to || undefined,
  };
  useEffect(() => setPage(1), [url.status, url.vehicle, url.employee, url.from, url.to]);
  const trips = useVehicleTrips({ ...filters, page, pageSize: PAGE_SIZE });
  const [dialog, setDialog] = useState<TripDialog>(null);
  const rows = trips.data?.items ?? [];
  const total = trips.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const columns = 6;

  return (
    <div className="space-y-4" data-testid="trips-view">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3.5 sm:p-4">
          <NativeSelect
            value={url.status}
            onChange={(v) => setUrl({ status: v })}
            label="Trip status"
            className="flex-1 basis-36 sm:w-40 sm:flex-none"
            testId="trips-status"
          >
            <option value="">All trips</option>
            {(["scheduled", "active", "overdue", "returned", "cancelled"] as const).map((s) => (
              <option key={s} value={s}>
                {TRIP_STATUS_LABEL[s]}
                {trips.data?.counts?.[s] != null ? ` (${trips.data.counts[s]})` : ""}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={url.vehicle}
            onChange={(v) => setUrl({ vehicle: v })}
            label="Vehicle"
            className="flex-1 basis-40 sm:w-48 sm:flex-none"
            testId="trips-vehicle"
          >
            <option value="">All vehicles</option>
            {(lookups.data?.vehicles ?? []).map((v) => (
              <option key={v.id} value={String(v.id)}>
                {v.registrationNo} · {v.name}
              </option>
            ))}
          </NativeSelect>
          <div className="min-w-0 flex-1 basis-48 sm:w-56 sm:flex-none">
            <PersonPicker
              value={url.employee || "all"}
              onChange={(id) => setUrl({ employee: id === "all" ? "" : id })}
              allowAll
              testId="trips-employee"
            />
          </div>
          <label className={DATE_LABEL}>
            From
            <Input
              type="date"
              value={url.from}
              onChange={(e) => setUrl({ from: e.target.value })}
              className="h-9 w-full rounded-xl text-sm sm:w-40"
              data-testid="trips-from"
            />
          </label>
          <label className={DATE_LABEL}>
            To
            <Input
              type="date"
              value={url.to}
              min={url.from || undefined}
              onChange={(e) => setUrl({ to: e.target.value })}
              className="h-9 w-full rounded-xl text-sm sm:w-40"
              data-testid="trips-to"
            />
          </label>
          {canEdit && (
            <Button
              className={`${PRIMARY} ml-auto max-sm:w-full`}
              onClick={() => setDialog({ kind: "book" })}
              data-testid="trips-book"
            >
              <CalendarPlus size={15} /> Book a vehicle
            </Button>
          )}
        </CardContent>
      </Card>

      <Card data-testid="trips-table">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Employee</TableHead>
                <TableHead>Vehicle</TableHead>
                <TableHead className="hidden md:table-cell">When</TableHead>
                <TableHead className={FROM.xl}>Purpose</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={trips.isPlaceholderData ? "opacity-60 transition-opacity" : "transition-opacity"}>
              {trips.isLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={columns} className="px-4">
                      <Skeleton className="h-9 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : trips.isError ? (
                <TableRow>
                  <TableCell colSpan={columns} className="px-4 py-8">
                    <p role="alert" className="text-center text-sm text-red-700" data-testid="trips-error">
                      {vehicleErrorText(trips.error, "The trips could not be loaded.")}
                    </p>
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-4">
                    <EmptyNote icon={Route} title="No trips match these filters" testId="trips-empty" />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((t) => {
                  const live = t.status === "active" || t.status === "overdue";
                  const late = t.status === "overdue" ? overdueMinutesOf(t) : 0;
                  return (
                    <TableRow key={t.id} data-testid={`trip-row-${t.id}`}>
                      <TableCell className={`${FIRST} max-w-[16rem]`}>
                        <PersonCell
                          name={personName(t.employee)}
                          code={personCode(t.employee) || "—"}
                          department={t.employee?.department}
                        />
                      </TableCell>
                      <TableCell className="max-w-[12rem]">
                        <VehicleCell v={t.vehicle} />
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap md:table-cell">
                        <p className="text-sm text-slate-800">{formatWhenNear(t.startAt)}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {t.actualReturnAt
                            ? `Back ${formatWhenNear(t.actualReturnAt)}`
                            : `Due ${formatWhenNear(t.expectedReturnAt)}`}
                        </p>
                      </TableCell>
                      <TableCell className={`${FROM.xl} max-w-[16rem]`}>
                        <p className="truncate text-sm text-slate-700" title={t.purpose ?? undefined}>
                          {t.purpose || "—"}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {[t.destination, t.driver ? `Driver ${t.driver.name}` : null].filter(Boolean).join(" · ") ||
                            "Self-drive"}
                        </p>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <div className="flex flex-col items-start gap-1">
                          <TripStatusPill status={t.status} testId={`trip-status-${t.id}`} />
                          {t.status === "overdue" && <OverdueBadge minutes={late} testId={`trip-overdue-${t.id}`} />}
                        </div>
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          {canEdit && live && (
                            <RowAction
                              label="Mark returned"
                              icon={<Undo2 size={15} />}
                              color="emerald"
                              onClick={() => setDialog({ kind: "return", trip: t })}
                              testId={`trip-return-${t.id}`}
                              aria="Mark returned"
                            />
                          )}
                          {canEdit && (live || t.status === "scheduled") && (
                            <RowAction
                              label="Change the return time"
                              icon={<Clock3 size={15} />}
                              color="blue"
                              onClick={() => setDialog({ kind: "extend", trip: t })}
                              testId={`trip-extend-${t.id}`}
                              aria="Change the return time"
                            />
                          )}
                          {canEdit && t.status === "scheduled" && (
                            <RowAction
                              label="Cancel booking"
                              icon={<XCircle size={15} />}
                              color="red"
                              onClick={() => setDialog({ kind: "cancel", trip: t })}
                              testId={`trip-cancel-${t.id}`}
                              aria="Cancel booking"
                            />
                          )}
                          <RowAction
                            label="View vehicle"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => navigate(profilePath(t.vehicle.id, "assignments"))}
                            testId={`trip-view-${t.id}`}
                            aria={`View ${t.vehicle.registrationNo}`}
                          />
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
          {total > PAGE_SIZE && (
            <div className="border-t border-slate-100 px-3 py-2">
              <DataPagination
                page={page}
                totalPages={totalPages}
                onPageChange={setPage}
                pageSize={PAGE_SIZE}
                totalItems={total}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <BookTripDialog open={dialog?.kind === "book"} onClose={() => setDialog(null)} />
      <ReturnTripDialog
        open={dialog?.kind === "return"}
        onClose={() => setDialog(null)}
        trip={dialog && dialog.kind === "return" ? dialog.trip : null}
      />
      <CancelTripDialog
        open={dialog?.kind === "cancel"}
        onClose={() => setDialog(null)}
        trip={dialog && dialog.kind === "cancel" ? dialog.trip : null}
      />
      <ExtendTripDialog
        open={dialog?.kind === "extend"}
        onClose={() => setDialog(null)}
        trip={dialog && dialog.kind === "extend" ? dialog.trip : null}
      />
    </div>
  );
}

type PermanentRow = { vehicle: VehicleRef; current: VehiclePermanentNow | null };

/** The permanent assignments: each vehicle with its holder (or none), assign / change / end, and its history. */
function PermanentView({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { profilePath } = useVehiclePaths();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(url.q);
  const q = useDebounced(query, 200);
  const lookups = useVehicleLookups();
  const current = usePermanentAssignments({ current: true });
  const [assignOf, setAssignOf] = useState<PermanentRow | null>(null);
  const [endOf, setEndOf] = useState<PermanentRow | null>(null);

  const rows = useMemo<PermanentRow[]>(() => {
    const byVehicle = new Map(
      (current.data ?? []).map((a) => [
        a.vehicleId ?? a.vehicle?.id,
        { id: a.id, employee: a.employee, driver: a.driver, since: a.fromDate, reason: a.reason },
      ]),
    );
    const needle = q.trim().toLowerCase();
    const plate = normaliseRegNo(q).toLowerCase();
    return (lookups.data?.vehicles ?? [])
      .filter((v) => v.status !== "retired")
      .map((v) => ({ vehicle: v, current: byVehicle.get(v.id) ?? null }))
      .filter((r) => (url.holder === "assigned" ? !!r.current : url.holder === "free" ? !r.current : true))
      .filter((r) => {
        if (!needle) return true;
        const hay = [r.vehicle.name, r.current?.employee?.name, r.current?.driver?.name]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return (
          hay.includes(needle) || (!!plate && normaliseRegNo(r.vehicle.registrationNo).toLowerCase().includes(plate))
        );
      })
      .sort(
        (a, b) =>
          Number(!!b.current) - Number(!!a.current) || a.vehicle.registrationNo.localeCompare(b.vehicle.registrationNo),
      );
  }, [lookups.data?.vehicles, current.data, q, url.holder]);
  const loading = lookups.isLoading || current.isLoading;
  const columns = 5;

  return (
    <div className="space-y-4" data-testid="permanent-view">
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
              placeholder="Search by number, name or holder…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setUrl({ q: e.target.value });
              }}
              aria-label="Search"
              data-testid="permanent-search"
            />
          </div>
          <NativeSelect
            value={url.holder}
            onChange={(v) => setUrl({ holder: v })}
            label="Show"
            className="flex-1 basis-40 sm:w-52 sm:flex-none"
            testId="permanent-holder"
          >
            <option value="">All vehicles</option>
            <option value="assigned">Permanently assigned</option>
            <option value="free">Not permanently assigned</option>
          </NativeSelect>
        </CardContent>
      </Card>

      <Card data-testid="permanent-table">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Vehicle</TableHead>
                <TableHead>Permanent holder</TableHead>
                <TableHead className={FROM.lg}>Driver</TableHead>
                <TableHead className="hidden md:table-cell">Since</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={columns} className="px-4">
                      <Skeleton className="h-9 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : current.isError ? (
                <TableRow>
                  <TableCell colSpan={columns} className="px-4 py-8">
                    <p role="alert" className="text-center text-sm text-red-700" data-testid="permanent-error">
                      {vehicleErrorText(current.error, "The permanent assignments could not be loaded.")}
                    </p>
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-4">
                    <EmptyNote icon={UserRoundCheck} title="No vehicle matches" testId="permanent-empty" />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => {
                  const { vehicle: v, current: p } = r;
                  const blocked = v.status === "inactive";
                  return (
                    <TableRow key={v.id} data-testid={`permanent-row-${v.id}`}>
                      <TableCell className={`${FIRST} max-w-[14rem]`}>
                        <VehicleCell v={v} />
                      </TableCell>
                      <TableCell className="max-w-[16rem]">
                        {p?.employee ? (
                          <PersonCell
                            name={personName(p.employee)}
                            code={personCode(p.employee) || "—"}
                            department={p.employee.department}
                          />
                        ) : p?.driver ? (
                          <p className="text-sm text-slate-800">Driver only</p>
                        ) : (
                          <span className="text-sm text-muted-foreground" data-testid={`permanent-none-${v.id}`}>
                            Not assigned
                          </span>
                        )}
                      </TableCell>
                      <TableCell className={FROM.lg}>
                        {p?.driver ? (
                          <div className="leading-tight">
                            <p className="text-sm text-slate-800">{p.driver.name}</p>
                            {p.driver.phone && <p className="text-[11px] text-muted-foreground">{p.driver.phone}</p>}
                          </div>
                        ) : (
                          muted
                        )}
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap md:table-cell">
                        {p ? (
                          <div className="leading-tight">
                            <p className="text-sm text-slate-800">{formatDate(p.since)}</p>
                            {p.reason && (
                              <p className="max-w-[14rem] truncate text-[11px] text-muted-foreground" title={p.reason}>
                                {p.reason}
                              </p>
                            )}
                          </div>
                        ) : (
                          muted
                        )}
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          {canEdit && !blocked && (
                            <RowAction
                              label={p ? "Change holder" : "Assign permanently"}
                              icon={<UserRoundCheck size={15} />}
                              color="violet"
                              onClick={() => setAssignOf(r)}
                              testId={`permanent-assign-${v.id}`}
                              aria={p ? "Change holder" : "Assign permanently"}
                            />
                          )}
                          {canEdit && p && (
                            <RowAction
                              label="End assignment"
                              icon={<UserRoundX size={15} />}
                              color="red"
                              onClick={() => setEndOf(r)}
                              testId={`permanent-end-${v.id}`}
                              aria="End assignment"
                            />
                          )}
                          <RowAction
                            label="Assignment history"
                            icon={<History size={15} />}
                            color="blue"
                            onClick={() => navigate(`${profilePath(v.id, "assignments")}?show=permanent`)}
                            testId={`permanent-history-${v.id}`}
                            aria={`History of ${v.registrationNo}`}
                          />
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

      <PermanentAssignDialog
        open={!!assignOf}
        onClose={() => setAssignOf(null)}
        vehicle={assignOf?.vehicle ?? null}
        current={assignOf?.current ?? null}
      />
      <PermanentEndDialog
        open={!!endOf}
        onClose={() => setEndOf(null)}
        vehicle={endOf?.vehicle ?? null}
        current={endOf?.current ?? null}
      />
    </div>
  );
}

/**
 * Company Vehicle -> Assignments: the temporary trips or the permanent assignments, chosen with a dropdown (never a
 * second row of tabs).
 */
export default function AssignmentsTab({ canEdit }: { canEdit: boolean }) {
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const view = url.view === "permanent" ? "permanent" : "temporary";
  return (
    <div className="space-y-4" data-testid="assignments-tab">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="assignments-view" className="text-xs font-semibold text-slate-600">
          Show
        </label>
        <NativeSelect
          id="assignments-view"
          value={view}
          onChange={(v) =>
            setUrl({ view: v, status: "", vehicle: "", employee: "", from: "", to: "", q: "", holder: "" })
          }
          label="Assignments shown"
          className="w-56"
          testId="assignments-view"
        >
          <option value="temporary">Temporary trips</option>
          <option value="permanent">Permanent assignments</option>
        </NativeSelect>
      </div>
      {view === "temporary" ? <TripsView canEdit={canEdit} /> : <PermanentView canEdit={canEdit} />}
    </div>
  );
}
