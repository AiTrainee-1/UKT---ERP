import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import {
  Activity,
  ArrowLeft,
  CalendarPlus,
  CheckCircle2,
  ClipboardList,
  FileDown,
  FileWarning,
  History,
  Info,
  Pencil,
  Power,
  RefreshCw,
  Route,
  UserRoundCheck,
  UserRoundX,
  Wrench,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Avatar, EmptyNote, SectionCard } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  downloadServiceInvoice,
  invalidateVehicles,
  useVehicle,
  useVehicleFetch,
  useVehicleLookups,
  vehicleErrorText,
  type VehicleDetail,
  type VehicleServiceRecord,
  type VehicleTrip,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, Figure, LAST, PersonCell, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { PermanentAssignDialog, PermanentEndDialog } from "../dialogs/PermanentDialogs";
import { ServiceCompleteDialog, ServiceCreateDialog } from "../dialogs/ServiceDialogs";
import { BookTripDialog, ReturnTripDialog } from "../dialogs/TripDialogs";
import { VehicleDialog, VehicleStatusDialog } from "../dialogs/VehicleDialogs";
import {
  DOCUMENTS,
  OP_STATUS_LABEL,
  SERVICE_TYPE_LABEL,
  availabilityOf,
  cardActions,
  documentChip,
  formatDate,
  formatWhen,
  formatWhenNear,
  overdueMinutesOf,
  personCode,
  personName,
  rupees,
} from "../logic";
import {
  AlertChip,
  CategoryIcon,
  Detail,
  LoadProblem,
  NativeSelect,
  OverdueBadge,
  PlateChip,
  ServiceStatusPill,
  TripStatusPill,
  VehiclePhoto,
  VehicleStatusPill,
} from "../parts";
import { PROFILE_TABS, PROFILE_TAB_LABEL, type ProfileTab } from "../routes";
import { useVehicleShell, useVehiclePaths } from "../shell";

const TAB_ICON: Record<ProfileTab, ReactNode> = {
  overview: <Info size={13} />,
  assignments: <Route size={13} />,
  service: <Wrench size={13} />,
  activity: <Activity size={13} />,
};

const OWN_KEYS = { assignments: ["show"] } as const;

type Dialog =
  | "edit"
  | "status"
  | "book"
  | "permanent"
  | "permanent-end"
  | "service"
  | { kind: "return"; trip: VehicleTrip }
  | { kind: "complete"; record: VehicleServiceRecord }
  | null;

function Overview({ v }: { v: VehicleDetail }) {
  const trip = v.currentTrip;
  const status = availabilityOf(v);
  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]" data-testid="profile-overview">
      <SectionCard title="Details" icon={ClipboardList} testId="profile-details">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 2xl:grid-cols-3">
          <Detail label="Category">
            {v.category ? (
              <span className="inline-flex items-center gap-1.5">
                <CategoryIcon icon={v.category.icon} group={v.category.group} name={v.category.name} />
                {v.category.name}
              </span>
            ) : null}
          </Detail>
          <Detail label="Branch (unit)">{v.branch?.name ?? "Company-wide"}</Detail>
          <Detail label="Make and model">{[v.make, v.model].filter(Boolean).join(" ")}</Detail>
          <Detail label="Year">{v.year ? String(v.year) : null}</Detail>
          <Detail label="Fuel">{v.fuelType}</Detail>
          <Detail label="Colour">{v.colour}</Detail>
          <Detail label="Seats">{v.seatingCapacity ? String(v.seatingCapacity) : null}</Detail>
          <Detail label="Load capacity">{v.loadCapacity}</Detail>
          <Detail label="Odometer">
            {v.currentOdometer != null ? `${v.currentOdometer.toLocaleString("en-IN")} km` : null}
          </Detail>
          <Detail label="Last service">
            {v.lastServiceOn
              ? `${formatDate(v.lastServiceOn)}${v.lastServiceOdometer != null ? ` at ${v.lastServiceOdometer.toLocaleString("en-IN")} km` : ""}`
              : null}
          </Detail>
          <Detail label="Chassis number">
            {v.chassisNo ? <span className="font-mono">{v.chassisNo}</span> : null}
          </Detail>
          <Detail label="Engine number">{v.engineNo ? <span className="font-mono">{v.engineNo}</span> : null}</Detail>
          <Detail label="Added">
            {v.createdAt ? `${formatDate(v.createdAt)}${v.createdBy ? ` by ${v.createdBy}` : ""}` : null}
          </Detail>
        </dl>
        {v.notes && (
          <p className="mt-4 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-700 [overflow-wrap:anywhere]">
            {v.notes}
          </p>
        )}
      </SectionCard>

      <div className="grid content-start gap-5">
        <SectionCard title="Right now" icon={Route} testId="profile-now">
          <div className="space-y-2">
            <VehicleStatusPill status={status} label={v.availabilityLabel} testId="profile-status" />
            {trip ? (
              <div className="flex items-center gap-2.5">
                <Avatar name={trip.employee?.name} size={32} />
                <div className="min-w-0 text-sm">
                  <p className="truncate font-semibold text-slate-900">{personName(trip.employee)}</p>
                  <p className="text-xs text-slate-600">
                    Since {formatWhenNear(trip.startAt)}, returns by {formatWhenNear(trip.expectedReturnAt)}
                  </p>
                  {status === "overdue" && (
                    <div className="mt-1">
                      <OverdueBadge minutes={overdueMinutesOf(trip)} testId="profile-overdue" />
                    </div>
                  )}
                </div>
              </div>
            ) : v.permanent ? (
              <div className="flex items-center gap-2.5">
                <Avatar name={v.permanent.employee?.name ?? v.permanent.driver?.name} size={32} />
                <div className="min-w-0 text-sm">
                  <p className="truncate font-semibold text-slate-900">
                    {personName(v.permanent.employee ?? v.permanent.driver)}
                  </p>
                  <p className="text-xs text-slate-600">
                    Permanently assigned since {formatDate(v.permanent.since)}
                    {v.permanent.driver && v.permanent.employee ? ` · driver ${v.permanent.driver.name}` : ""}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-600">
                {status === "available" ? "Free: nobody has it." : `${OP_STATUS_LABEL[v.status] ?? v.status}.`}
              </p>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Documents" icon={FileWarning} testId="profile-documents">
          <ul className="space-y-2">
            {DOCUMENTS.map((d) => {
              const chip = documentChip(v[d.key], d.kind, v.alerts);
              return (
                <li key={d.key} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-slate-700">{d.label}</span>
                  {chip ? (
                    <Pill tone={chip.tone} testId={`doc-${d.key}`}>
                      {chip.text}
                    </Pill>
                  ) : (
                    <span className="text-xs text-muted-foreground">Not entered</span>
                  )}
                </li>
              );
            })}
          </ul>
          {v.alerts.filter((a) => a.group !== "documents").length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1 border-t border-slate-100 pt-3">
              {v.alerts
                .filter((a) => a.group !== "documents")
                .map((a, i) => (
                  <AlertChip key={i} alert={a} showGroup />
                ))}
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

function AssignmentsSection({
  v,
  canEdit,
  onReturn,
}: {
  v: VehicleDetail;
  canEdit: boolean;
  onReturn: (t: VehicleTrip) => void;
}) {
  const [url, setUrl] = useUrlParams({ show: "trips" });
  const show = url.show === "permanent" ? "permanent" : "trips";
  return (
    <div className="space-y-3" data-testid="profile-assignments">
      <div className="flex items-center gap-2">
        <label htmlFor="profile-show" className="text-xs font-semibold text-slate-600">
          Show
        </label>
        <NativeSelect
          id="profile-show"
          value={show}
          onChange={(value) => setUrl({ show: value })}
          label="Assignments shown"
          className="w-56"
          testId="profile-show"
        >
          <option value="trips">Temporary trips</option>
          <option value="permanent">Permanent history</option>
        </NativeSelect>
      </div>
      {show === "trips" ? (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={FIRST}>Employee</TableHead>
                  <TableHead className="hidden md:table-cell">When</TableHead>
                  <TableHead className={FROM.lg}>Purpose</TableHead>
                  <TableHead className={FROM.xl}>Odometer</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className={`${LAST} text-right`}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {v.trips.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={6} className="p-4">
                      <EmptyNote icon={Route} title="No trips yet" testId="profile-trips-empty" />
                    </TableCell>
                  </TableRow>
                ) : (
                  v.trips.map((t) => (
                    <TableRow key={t.id} data-testid={`profile-trip-${t.id}`}>
                      <TableCell className={`${FIRST} max-w-[16rem]`}>
                        <PersonCell
                          name={personName(t.employee)}
                          code={personCode(t.employee) || "—"}
                          department={t.employee?.department}
                        />
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap md:table-cell">
                        <p className="text-sm text-slate-800">{formatWhen(t.startAt)}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {t.actualReturnAt
                            ? `Back ${formatWhen(t.actualReturnAt)}`
                            : `Due ${formatWhen(t.expectedReturnAt)}`}
                        </p>
                      </TableCell>
                      <TableCell className={`${FROM.lg} max-w-[16rem]`}>
                        <p className="truncate text-sm text-slate-700">{t.purpose || "—"}</p>
                        {t.returnRemarks && (
                          <p className="truncate text-[11px] text-muted-foreground" title={t.returnRemarks}>
                            {t.returnRemarks}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className={`${FROM.xl} whitespace-nowrap text-sm tabular-nums text-slate-700`}>
                        {t.startOdometer != null || t.endOdometer != null
                          ? `${t.startOdometer ?? "?"} → ${t.endOdometer ?? "?"} km`
                          : "—"}
                      </TableCell>
                      <TableCell>
                        <TripStatusPill status={t.status} />
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          {canEdit && (t.status === "active" || t.status === "overdue") && (
                            <RowAction
                              label="Mark returned"
                              icon={<CheckCircle2 size={15} />}
                              color="emerald"
                              onClick={() => onReturn(t)}
                              testId={`profile-return-${t.id}`}
                              aria="Mark returned"
                            />
                          )}
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={FIRST}>Holder</TableHead>
                  <TableHead className="hidden sm:table-cell">From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead className={`${FROM.lg} ${LAST}`}>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {v.permanentHistory.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={4} className="p-4">
                      <EmptyNote icon={History} title="Never permanently assigned" testId="profile-permanent-empty" />
                    </TableCell>
                  </TableRow>
                ) : (
                  v.permanentHistory.map((p) => (
                    <TableRow key={p.id} data-testid={`profile-permanent-${p.id}`}>
                      <TableCell className={`${FIRST} max-w-[16rem]`}>
                        <PersonCell
                          name={personName(p.employee ?? p.driver)}
                          code={p.employee ? personCode(p.employee) || "—" : "Driver"}
                          department={p.driver && p.employee ? `Driver ${p.driver.name}` : p.employee?.department}
                        />
                      </TableCell>
                      <TableCell className="hidden whitespace-nowrap text-sm sm:table-cell">
                        {formatDate(p.fromDate)}
                        {p.assignedBy && <p className="text-[11px] text-muted-foreground">by {p.assignedBy}</p>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {p.toDate ? (
                          <>
                            {formatDate(p.toDate)}
                            {p.endedBy && <p className="text-[11px] text-muted-foreground">by {p.endedBy}</p>}
                          </>
                        ) : (
                          <Pill tone="accent">Current</Pill>
                        )}
                      </TableCell>
                      <TableCell className={`${FROM.lg} ${LAST} max-w-[20rem]`}>
                        <p className="truncate text-sm text-slate-700" title={p.reason ?? undefined}>
                          {p.reason || "—"}
                        </p>
                        {p.endReason && (
                          <p className="truncate text-[11px] text-muted-foreground" title={p.endReason}>
                            Ended: {p.endReason}
                          </p>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ServiceSection({
  v,
  canEdit,
  onComplete,
}: {
  v: VehicleDetail;
  canEdit: boolean;
  onComplete: (r: VehicleServiceRecord) => void;
}) {
  const { toast } = useToast();
  const api = useVehicleFetch();
  const total =
    v.stats?.serviceCostTotal ??
    v.service.filter((r) => r.status !== "cancelled").reduce((n, r) => n + (Number(r.costTotal) || 0), 0);
  return (
    <div className="space-y-3" data-testid="profile-service">
      <p className="text-sm text-slate-600">
        {v.service.length} record{v.service.length === 1 ? "" : "s"} · {rupees(total)} spent in all
      </p>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Work</TableHead>
                <TableHead className="hidden md:table-cell">Dates</TableHead>
                <TableHead className={`${FROM.lg} text-right`}>Cost</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {v.service.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <EmptyNote icon={Wrench} title="No service records yet" testId="profile-service-empty" />
                  </TableCell>
                </TableRow>
              ) : (
                v.service.map((r) => (
                  <TableRow key={r.id} data-testid={`profile-service-${r.id}`}>
                    <TableCell className={`${FIRST} max-w-[18rem]`}>
                      <p className="text-sm font-semibold text-slate-900">
                        {r.typeLabel ?? SERVICE_TYPE_LABEL[r.type] ?? r.type}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[r.reason, r.providerName].filter(Boolean).join(" · ") || "—"}
                      </p>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap md:table-cell">
                      <p className="text-sm text-slate-800">From {formatDate(r.startDate)}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {r.actualCompletion
                          ? `Completed ${formatDate(r.actualCompletion)}`
                          : `Expected ${formatDate(r.expectedCompletion)}`}
                      </p>
                    </TableCell>
                    <TableCell className={`${FROM.lg} text-right`}>
                      <Figure value={rupees(r.costTotal ?? 0)} strong />
                    </TableCell>
                    <TableCell>
                      <ServiceStatusPill status={r.status} />
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>
                      <RowActions>
                        {canEdit && r.status === "open" && (
                          <RowAction
                            label="Mark completed"
                            icon={<CheckCircle2 size={15} />}
                            color="emerald"
                            onClick={() => onComplete(r)}
                            testId={`profile-complete-${r.id}`}
                            aria="Mark completed"
                          />
                        )}
                        {r.invoiceUrl && (
                          <RowAction
                            label="Download invoice"
                            icon={<FileDown size={15} />}
                            color="blue"
                            onClick={() =>
                              void downloadServiceInvoice(r.id, undefined, api).catch((e) =>
                                toast({
                                  title: "Could not download",
                                  description: vehicleErrorText(e, ""),
                                  variant: "destructive",
                                }),
                              )
                            }
                            testId={`profile-invoice-${r.id}`}
                            aria="Download invoice"
                          />
                        )}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function ActivitySection({ v }: { v: VehicleDetail }) {
  if (v.activity.length === 0)
    return <EmptyNote icon={Activity} title="Nothing recorded yet" testId="profile-activity-empty" />;
  return (
    <div className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4" data-testid="profile-activity">
      <ol className="relative space-y-4 border-l border-slate-200 pl-5">
        {v.activity.map((a) => (
          <li key={a.id} className="relative" data-testid={`activity-${a.id}`}>
            <span
              className="absolute -left-[1.6rem] top-1 h-2.5 w-2.5 rounded-full bg-[#006496] ring-4 ring-sky-50"
              aria-hidden
            />
            <p className="text-sm font-semibold text-slate-900">{a.title}</p>
            {a.detail && <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">{a.detail}</p>}
            <p className="mt-0.5 text-[11px] text-slate-400">
              {formatWhen(a.createdAt)}
              {a.actor ? ` · ${a.actor}` : ""}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * One vehicle (/hr/vehicles/fleet/<id>/<tab>): the photo, the plate and the status, the header actions, and ONE row of
 * tabs: Overview | Assignments | Service | Activity. A retired vehicle is read-only history.
 */
export default function VehicleProfile({ id, tab, canEdit }: { id: number; tab: ProfileTab; canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { Layout } = useVehicleShell();
  const { profileBase, tabPath: vehicleTabPath } = useVehiclePaths();
  const queryClient = useQueryClient();
  const vehicle = useVehicle(id);
  const lookups = useVehicleLookups();
  const [dialog, setDialog] = useState<Dialog>(null);
  const v = vehicle.data;
  const retired = v?.status === "retired";
  const mayEdit = canEdit && !retired;
  const status = v ? availabilityOf(v) : "available";
  const card = v
    ? {
        id: v.id,
        registrationNo: v.registrationNo,
        name: v.name,
        category: v.category,
        status,
        photoUrl: v.photoUrl,
        permanent: v.permanent ?? null,
        currentTrip: v.currentTrip ?? null,
        nextTrip: null,
        openService: null,
        alerts: [],
      }
    : null;
  const actions = card ? cardActions(card, lookups.data?.rules) : null;
  const ref = v ? { id: v.id, registrationNo: v.registrationNo, name: v.name, category: v.category } : null;
  const close = () => setDialog(null);

  return (
    <Layout>
      <div className="space-y-5" data-testid="vehicle-profile">
        <Link
          href={vehicleTabPath("fleet")}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#006496] hover:underline"
        >
          <ArrowLeft size={14} aria-hidden /> Vehicles
        </Link>

        {vehicle.isLoading ? (
          <Skeleton className="h-40 w-full rounded-2xl" />
        ) : vehicle.isError || !v ? (
          <LoadProblem
            text={vehicleErrorText(vehicle.error, "This vehicle could not be loaded.")}
            testId="profile-error"
          />
        ) : (
          <>
            <header className="clay-card flex flex-wrap items-start gap-4 rounded-2xl border border-slate-100 bg-white p-4 sm:p-5">
              <VehiclePhoto
                url={v.photoUrl}
                alt={v.name}
                icon={v.category?.icon}
                group={v.category?.group}
                categoryName={v.category?.name}
                className="h-28 w-full shrink-0 rounded-2xl sm:h-28 sm:w-44"
                iconSize={40}
                testId="profile-photo"
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <PlateChip regNo={v.registrationNo} testId="profile-plate" />
                  <VehicleStatusPill status={status} label={v.availabilityLabel} />
                </div>
                <h2 className="truncate text-2xl font-black text-gray-900">{v.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {[v.category?.name, [v.make, v.model].filter(Boolean).join(" "), v.year, v.branch?.name]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {retired && (
                  <p
                    className="inline-flex rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700"
                    data-testid="profile-retired"
                  >
                    Retired: read-only history
                  </p>
                )}
              </div>
              <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-xs"
                  onClick={() => invalidateVehicles(queryClient)}
                  disabled={vehicle.isFetching}
                >
                  <RefreshCw size={13} className={vehicle.isFetching ? "animate-spin" : ""} /> Refresh
                </Button>
                {mayEdit && (
                  <>
                    <Button
                      size="sm"
                      className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
                      onClick={() => setDialog("book")}
                      disabled={!actions?.canAssign}
                      title={actions?.assignWhy ?? undefined}
                      data-testid="profile-book"
                    >
                      <CalendarPlus size={13} /> Book
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-xs"
                      onClick={() => setDialog("edit")}
                      data-testid="profile-edit"
                    >
                      <Pencil size={13} /> Edit
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-xs"
                      onClick={() => setDialog("permanent")}
                      data-testid="profile-permanent"
                    >
                      <UserRoundCheck size={13} /> {v.permanent ? "Change holder" : "Assign permanently"}
                    </Button>
                    {v.permanent && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5 text-xs"
                        onClick={() => setDialog("permanent-end")}
                        data-testid="profile-permanent-end"
                      >
                        <UserRoundX size={13} /> End assignment
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-xs"
                      onClick={() => setDialog("service")}
                      disabled={!actions?.canService}
                      data-testid="profile-service-new"
                    >
                      <Wrench size={13} /> Send to service
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-xs"
                      onClick={() => setDialog("status")}
                      data-testid="profile-status-change"
                    >
                      <Power size={13} /> Status
                    </Button>
                  </>
                )}
              </div>
            </header>

            <SubtabBar
              base={profileBase(id)}
              items={PROFILE_TABS.map((t) => ({
                value: t,
                label: PROFILE_TAB_LABEL[t],
                icon: TAB_ICON[t],
                ...(t === "assignments" && v.trips.length ? { count: v.trips.length } : {}),
                ...(t === "service" && v.service.length ? { count: v.service.length } : {}),
              }))}
              value={tab}
              testId="profile-tabs"
              ownKeys={OWN_KEYS}
            />

            {tab === "overview" && <Overview v={v} />}
            {tab === "assignments" && (
              <AssignmentsSection v={v} canEdit={mayEdit} onReturn={(trip) => setDialog({ kind: "return", trip })} />
            )}
            {tab === "service" && (
              <ServiceSection
                v={v}
                canEdit={mayEdit}
                onComplete={(record) => setDialog({ kind: "complete", record })}
              />
            )}
            {tab === "activity" && <ActivitySection v={v} />}

            <VehicleDialog open={dialog === "edit"} onClose={close} vehicle={v} />
            <VehicleStatusDialog open={dialog === "status"} onClose={close} vehicle={v} />
            <BookTripDialog open={dialog === "book"} onClose={close} vehicle={ref} />
            <PermanentAssignDialog
              open={dialog === "permanent"}
              onClose={close}
              vehicle={ref}
              current={v.permanent ?? null}
            />
            <PermanentEndDialog
              open={dialog === "permanent-end"}
              onClose={close}
              vehicle={ref}
              current={v.permanent ?? null}
            />
            <ServiceCreateDialog open={dialog === "service"} onClose={close} vehicle={ref} />
            <ReturnTripDialog
              open={typeof dialog === "object" && dialog?.kind === "return"}
              onClose={close}
              trip={typeof dialog === "object" && dialog?.kind === "return" ? dialog.trip : null}
            />
            <ServiceCompleteDialog
              open={typeof dialog === "object" && dialog?.kind === "complete"}
              onClose={close}
              record={typeof dialog === "object" && dialog?.kind === "complete" ? dialog.record : null}
            />
          </>
        )}
        {!vehicle.isLoading && vehicle.isError && (
          <Button variant="outline" size="sm" onClick={() => navigate(vehicleTabPath("fleet"))}>
            Back to the vehicles
          </Button>
        )}
      </div>
    </Layout>
  );
}
