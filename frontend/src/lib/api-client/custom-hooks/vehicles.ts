// vehicles: the Company Vehicle module (owner brief 2026-11-28), see ./index.ts.
//
// HR side only: backend/api/vehicles/ under /api/vehicles (require_hr, scoped to the login's unit; permission node
// `vehicles` "Company Vehicle" with the parts .dashboard .fleet .assignments .service .drivers .reports .settings: View
// reads, Edit writes). The page's own key guards what every tab reads (lookups, people, activity), so the pickers and
// filters use those and never another tab's list. Every shape: api-database-reference.md "Company Vehicle (vehicles/;
// migration 0200)". Where the server sends something the pages read differently (a vehicle's availability is an object,
// the alerts are three lists, the notify emails a list), the readers below give the pages one shape.
import { createContext, useContext } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { ApiError, customFetch, type CustomFetchOptions } from "../custom-fetch";

const BASE = "/api/vehicles";

// ── The vocabulary (backend/api/vehicles/constants.py) ──────────────────────────

/** The two groups a category belongs to (Settings -> Categories). */
export type VehicleGroup = "two_wheeler" | "four_wheeler_other";

/** What the dashboard shows a vehicle as (computed by the server): the owner's six colours. */
export type VehicleCardStatus = "available" | "in_use" | "permanent" | "service" | "overdue" | "retired" | "inactive";

/** The vehicle's own operational status (Vehicles -> Change status; an open service record sets the two middle ones). */
export type VehicleOpStatus = "active" | "under_service" | "under_maintenance" | "inactive" | "retired";

export type TripStatus = "scheduled" | "active" | "returned" | "cancelled" | "overdue";
export type ServiceType = "service" | "maintenance" | "repair" | "accident" | "inspection";
export type ServiceStatus = "open" | "completed" | "cancelled";
export type ReportKind =
  "availability" | "daily_usage" | "employee_usage" | "assignment_history" | "service_history" | "maintenance_expenses";
export type ExportFormat = "xlsx" | "pdf";

// ── Shapes ──────────────────────────────────────────────────────────────────────

/** An HRMS employee as the module shows them (serializers.person; a deleted one keeps its name with id null). */
export type VehiclePerson = {
  id: number | null;
  name: string;
  employeeCode?: string | null;
  code?: string | null;
  department?: string | null;
  phone?: string | null;
  photoUrl?: string | null;
  designation?: string | null;
};

export type VehicleDriverRef = {
  id: number | null;
  name: string;
  phone?: string | null;
  employeeId?: number | null;
  licenceNo?: string | null;
  licenceExpiry?: string | null;
  photoUrl?: string | null;
  isActive?: boolean;
};

export type VehicleCategoryRef = { id: number; name: string; group: VehicleGroup; icon?: string | null };
export type VehicleBranchRef = { id: number; name: string; code?: string | null; unit?: string | null };
export type VehicleRef = {
  id: number;
  registrationNo: string;
  name: string;
  category?: VehicleCategoryRef | null;
  status?: VehicleOpStatus;
  branchId?: number | null;
};

export type VehicleAlert = {
  kind: string;
  /** The server's own sentence ("Insurance expires in 12 days", "Service due in 300 km"). */
  label: string;
  dueDate: string | null;
  daysLeft: number | null;
  kmLeft?: number | null;
  severity?: "expired" | "due" | string;
  /** Which list it came from: a vehicle's document, a driver's licence, a service that is due. */
  group?: "documents" | "licences" | "service";
  vehicleId?: number | null;
  registrationNo?: string | null;
  vehicleName?: string | null;
  driverId?: number | null;
  driverName?: string | null;
};

export type VehiclePermanentNow = {
  id?: number;
  employee: VehiclePerson | null;
  driver: VehicleDriverRef | null;
  since: string | null;
  reason?: string | null;
};

export type VehicleCardTrip = {
  id: number;
  employee: VehiclePerson | null;
  driver: VehicleDriverRef | null;
  startAt: string;
  expectedReturnAt: string;
  purpose?: string | null;
  destination?: string | null;
  overdueMinutes?: number | null;
  status?: TripStatus;
};

export type VehicleOpenService = {
  id?: number;
  type: ServiceType | string;
  typeLabel?: string | null;
  reason?: string | null;
  startDate?: string | null;
  expectedCompletion: string | null;
};

/** One vehicle on the dashboard (serializers.vehicle_card). */
export type VehicleCard = {
  id: number;
  registrationNo: string;
  name: string;
  model?: string | null;
  make?: string | null;
  vehicleColour?: string | null;
  category: VehicleCategoryRef | null;
  branch?: VehicleBranchRef | null;
  photoUrl: string | null;
  status: VehicleCardStatus;
  statusLabel?: string | null;
  colour?: string | null;
  operationalStatus?: VehicleOpStatus;
  permanent: VehiclePermanentNow | null;
  currentTrip: VehicleCardTrip | null;
  nextTrip: VehicleCardTrip | null;
  openService: VehicleOpenService | null;
  alerts: VehicleAlert[];
};

export type TodayTrip = {
  id?: number;
  startAt: string;
  end: string;
  expectedReturnAt?: string | null;
  actualReturnAt?: string | null;
  employee: VehiclePerson | null;
  driver?: VehicleDriverRef | null;
  purpose?: string | null;
  status: TripStatus;
};
export type TodayRow = {
  vehicleId: number;
  registrationNo?: string;
  name?: string;
  category?: VehicleCategoryRef | null;
  status?: VehicleCardStatus;
  trips: TodayTrip[];
};

export type DashboardCounts = {
  total: number;
  available: number;
  inUse: number;
  permanent: number;
  temporaryToday: number;
  service: number;
  retired: number;
  overdue: number;
};

export type StatusSlice = { status: VehicleCardStatus; label?: string; count: number };
export type DayCount = { date: string; label?: string; count: number; hours?: number };

export type VehicleDashboard = {
  date: string | null;
  graceMinutes: number | null;
  counts: DashboardCounts;
  vehicles: VehicleCard[];
  today: TodayRow[];
  charts: { byStatus: StatusSlice[]; tripsPerDay: DayCount[] };
  alerts: VehicleAlert[];
};

export type ServiceDue = {
  byDate: { dueOn: string; daysLeft: number } | null;
  byKm: { dueAtKm: number; kmLeft: number | null } | null;
};

/** A vehicle (serializers.vehicle_json), with its availability read flat. */
export type Vehicle = {
  id: number;
  registrationNo: string;
  name: string;
  make: string | null;
  model: string | null;
  category: (VehicleCategoryRef & { serviceIntervalDays?: number | null; serviceIntervalKm?: number | null }) | null;
  photoUrl: string | null;
  year: number | null;
  fuelType: string | null;
  fuelTypeLabel?: string | null;
  colour: string | null;
  seatingCapacity: number | null;
  loadCapacity: string | null;
  chassisNo: string | null;
  engineNo: string | null;
  branch: VehicleBranchRef | null;
  notes: string | null;
  insuranceExpiry: string | null;
  fitnessExpiry: string | null;
  pollutionExpiry: string | null;
  permitExpiry: string | null;
  roadTaxExpiry: string | null;
  currentOdometer?: number | null;
  lastServiceOn?: string | null;
  lastServiceOdometer?: number | null;
  serviceDue?: ServiceDue | null;
  status: VehicleOpStatus;
  statusLabel?: string | null;
  statusReason?: string | null;
  isReadOnly?: boolean;
  /** The dashboard's view of it (available / in use / ...). */
  availability?: VehicleCardStatus | null;
  availabilityLabel?: string | null;
  permanent?: VehiclePermanentNow | null;
  currentTrip?: VehicleCardTrip | null;
  nextTrip?: VehicleCardTrip | null;
  openService?: VehicleOpenService | null;
  alerts?: VehicleAlert[];
  createdAt?: string | null;
  updatedAt?: string | null;
  createdBy?: string | null;
};

export type VehiclePermanentAssignment = {
  id: number;
  vehicleId?: number;
  vehicle?: VehicleRef | null;
  employee: VehiclePerson | null;
  driver: VehicleDriverRef | null;
  fromDate: string;
  toDate: string | null;
  isCurrent?: boolean;
  reason: string | null;
  assignedBy: string | null;
  endedBy: string | null;
  endReason: string | null;
};

export type VehicleTrip = {
  id: number;
  vehicleId?: number;
  vehicle: VehicleRef;
  employee: VehiclePerson | null;
  driver: VehicleDriverRef | null;
  startAt: string;
  expectedReturnAt: string;
  actualReturnAt: string | null;
  end?: string | null;
  status: TripStatus;
  statusLabel?: string | null;
  purpose: string | null;
  destination: string | null;
  startOdometer: number | null;
  endOdometer: number | null;
  distanceKm?: number | null;
  durationMinutes?: number | null;
  returnRemarks: string | null;
  notes?: string | null;
  overdueMinutes?: number | null;
  holderReleased?: boolean;
  createdBy?: string | null;
  createdAt?: string | null;
  returnedBy?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
};

export type VehicleServiceRecord = {
  id: number;
  vehicleId?: number;
  vehicle: VehicleRef;
  type: ServiceType;
  typeLabel?: string | null;
  reason: string | null;
  providerName: string | null;
  providerPhone: string | null;
  startDate: string;
  expectedCompletion: string | null;
  actualCompletion: string | null;
  odometer: number | null;
  costParts: number | null;
  costLabour: number | null;
  costTotal: number | null;
  invoiceUrl?: string | null;
  invoiceName?: string | null;
  notes: string | null;
  status: ServiceStatus;
  statusLabel?: string | null;
  isOverdue?: boolean;
  createdBy?: string | null;
  createdAt?: string | null;
  completedBy?: string | null;
  cancelReason?: string | null;
};

export type VehicleActivity = {
  id: number;
  vehicleId?: number | null;
  registrationNo?: string | null;
  event: string;
  title: string;
  detail: string | null;
  actor: string | null;
  createdAt: string;
};

export type VehicleDetail = Vehicle & {
  permanentHistory: VehiclePermanentAssignment[];
  trips: VehicleTrip[];
  service: VehicleServiceRecord[];
  activity: VehicleActivity[];
  alerts: VehicleAlert[];
  stats?: { trips: number; serviceRecords: number; serviceCostTotal: number } | null;
};

export type VehicleDriver = {
  id: number;
  employee: VehiclePerson | null;
  isExternal?: boolean;
  name: string;
  phone: string | null;
  licenceNo: string | null;
  licenceClass: string | null;
  licenceExpiry: string | null;
  licenceDaysLeft?: number | null;
  licenceStatus?: "none" | "valid" | "expiring" | "expired";
  photoUrl: string | null;
  branch?: VehicleBranchRef | null;
  isActive: boolean;
  notes: string | null;
};

export type VehicleCategory = VehicleCategoryRef & {
  groupLabel?: string;
  isActive: boolean;
  sort: number;
  serviceIntervalDays?: number | null;
  serviceIntervalKm?: number | null;
  vehicleCount?: number;
};

export type ServiceInterval = { categoryId: number; categoryName?: string; days: number | null; km: number | null };

/** The settings as the pages edit them (readSettings / settingsBody convert to and from the server's shape). */
export type VehicleSettings = {
  /** null = no limit (the server keeps 0). */
  maxTripHours: number | null;
  overdueGraceMinutes: number;
  requirePurpose: boolean;
  allowTempOnPermanent: boolean;
  oneActivePerEmployee: boolean;
  bookingDaysAhead: number;
  documentAlertDays: number;
  licenceAlertDays: number;
  serviceAlertDays: number;
  serviceAlertKm: number;
  serviceIntervals: ServiceInterval[];
  notifyOverdueEmail: boolean;
  /** Comma-separated in the form; a list on the server. */
  notifyEmails: string;
  updatedAt?: string | null;
  updatedBy?: string | null;
};

/** The booking rules every tab may read (lookups.rules). */
export type VehicleRules = Pick<
  VehicleSettings,
  | "maxTripHours"
  | "overdueGraceMinutes"
  | "requirePurpose"
  | "allowTempOnPermanent"
  | "oneActivePerEmployee"
  | "bookingDaysAhead"
>;

export type KeyLabel = { key: string; label: string; colour?: string };

/** What every tab's pickers and filters need, under the page's own key (GET lookups). */
export type VehicleLookups = {
  categories: VehicleCategory[];
  vehicles: VehicleRef[];
  drivers: VehicleDriverRef[];
  branches: VehicleBranchRef[];
  fuelTypes: KeyLabel[];
  rules: VehicleRules;
  unitScoped: boolean;
};

/** A vehicle in the booking window: free or not, and why (GET availability). */
export type AvailabilityRow = VehicleRef & {
  photoUrl?: string | null;
  branch?: VehicleBranchRef | null;
  available: boolean;
  needsHolderRelease?: boolean;
  reason?: string | null;
  reasonLabel?: string | null;
  conflict?: VehicleTrip | null;
  permanent?: VehiclePermanentNow | null;
};
export type AvailabilityBusy = { vehicle: AvailabilityRow; reason: string; conflict: VehicleTrip | null };
export type VehicleAvailability = {
  vehicles: AvailabilityRow[];
  unavailable: AvailabilityBusy[];
  employeeConflict: VehicleTrip | null;
};

export type ReportColumn = { key: string; label: string; type?: string; total?: boolean | string | null };
export type VehicleReportSummary = { label: string; value: unknown; format?: string };
export type VehicleReport = {
  kind: ReportKind;
  title?: string | null;
  description?: string | null;
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  totals: Record<string, unknown>;
  summary: VehicleReportSummary[];
  notes: string[];
  filters: { label: string; value: string }[];
};

export type ServiceDueRow = { vehicle: VehicleRef; serviceDue: ServiceDue | null; alerts: VehicleAlert[] };
export type ServiceList = {
  items: VehicleServiceRecord[];
  total: number;
  counts: Record<string, number>;
  totals: { costParts: number; costLabour: number; costTotal: number } | null;
  upcomingDue: ServiceDueRow[];
};

// ── Readers: one shape for the pages ──────────────────────────────────────────

type Loose = Record<string, unknown>;
const obj = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});
const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : fallback;
};
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** A list sent as an array, or as {items} / {results} / {rows} / {[key]}. */
export function listOf<T>(data: unknown, key?: string): T[] {
  if (Array.isArray(data)) return data as T[];
  const o = obj(data);
  for (const k of [key, "items", "results", "rows"].filter(Boolean) as string[]) {
    if (Array.isArray(o[k])) return o[k] as T[];
  }
  return [];
}

/** The total of a paged list ({total} / {count}), else its length. */
export function totalOf(data: unknown, fallback: number): number {
  const o = obj(data);
  return num(o.total ?? o.count, fallback);
}

const STATUS_KEYS: VehicleCardStatus[] = [
  "available",
  "in_use",
  "permanent",
  "service",
  "overdue",
  "retired",
  "inactive",
];
const CAMEL: Record<string, VehicleCardStatus> = { inUse: "in_use" };

/** The status donut's slices, sent as [{status, count}] or as {available: 3, in_use: 2, ...}. */
export function readSlices(v: unknown): StatusSlice[] {
  if (Array.isArray(v)) {
    return v
      .map((s) => obj(s))
      .map((s) => ({
        status: (CAMEL[String(s.status ?? s.key)] ?? String(s.status ?? s.key)) as VehicleCardStatus,
        label: typeof s.label === "string" ? s.label : undefined,
        count: num(s.count ?? s.value),
      }))
      .filter((s) => STATUS_KEYS.includes(s.status));
  }
  return Object.entries(obj(v))
    .map(([k, c]) => ({ status: (CAMEL[k] ?? k) as VehicleCardStatus, count: num(c) }))
    .filter((s) => STATUS_KEYS.includes(s.status));
}

/** The alerts, sent as one list or as {documents, licences, serviceDue} (each alert then says its list). */
export function readAlerts(v: unknown): VehicleAlert[] {
  if (Array.isArray(v)) return v as VehicleAlert[];
  const o = obj(v);
  const groups: [string, VehicleAlert["group"]][] = [
    ["documents", "documents"],
    ["licences", "licences"],
    ["serviceDue", "service"],
  ];
  const out: VehicleAlert[] = [];
  for (const [key, group] of groups) {
    for (const a of listOf<VehicleAlert>(o[key])) out.push({ ...a, group: a.group ?? group });
  }
  return out;
}

/** A vehicle's alerts carry no list name: documents, else a service (the kind says which). */
const alertGroup = (a: VehicleAlert): VehicleAlert =>
  a.group
    ? a
    : { ...a, group: a.kind.startsWith("service") ? "service" : a.kind === "licence" ? "licences" : "documents" };

export function readDashboard(data: unknown): VehicleDashboard {
  const o = obj(data);
  const c = obj(o.counts);
  const charts = obj(o.charts);
  return {
    date: str(o.date),
    graceMinutes: o.graceMinutes == null ? null : num(o.graceMinutes),
    counts: {
      total: num(c.total),
      available: num(c.available),
      inUse: num(c.inUse ?? c.in_use),
      permanent: num(c.permanent),
      temporaryToday: num(c.temporaryToday ?? c.temporary_today),
      service: num(c.service),
      retired: num(c.retired),
      overdue: num(c.overdue),
    },
    vehicles: listOf<VehicleCard>(o.vehicles).map((v) => ({
      ...v,
      permanent: v.permanent ?? null,
      currentTrip: v.currentTrip ?? null,
      nextTrip: v.nextTrip ?? null,
      openService: v.openService ?? null,
      alerts: (Array.isArray(v.alerts) ? v.alerts : []).map(alertGroup),
    })),
    today: listOf<TodayRow>(o.today).map((r) => ({ ...r, trips: Array.isArray(r.trips) ? r.trips : [] })),
    charts: {
      byStatus: readSlices(charts.byStatus),
      tripsPerDay: listOf<Loose>(charts.tripsPerDay).map((d) => ({
        date: String(d.date ?? d.day ?? ""),
        label: str(d.label) ?? undefined,
        count: num(d.count ?? d.trips),
        hours: d.hours == null ? undefined : num(d.hours),
      })),
    },
    alerts: readAlerts(o.alerts),
  };
}

/** A vehicle with its availability ({status, statusLabel} on the server) read flat. */
export function readVehicle(data: unknown): Vehicle {
  const v = obj(data);
  const av = v.availability;
  const flat = typeof av === "string" ? { status: av, statusLabel: null } : obj(av);
  return {
    ...(v as unknown as Vehicle),
    availability: (str(flat.status) as VehicleCardStatus | null) ?? null,
    availabilityLabel: str(flat.statusLabel) ?? (str(v.availabilityLabel) || null),
    permanent: (v.permanent as VehiclePermanentNow | null | undefined) ?? null,
    currentTrip: (v.currentTrip as VehicleCardTrip | null | undefined) ?? null,
    alerts: listOf<VehicleAlert>(v.alerts).map(alertGroup),
  };
}

export function readVehicleDetail(data: unknown): VehicleDetail {
  const o = obj(data);
  const v = readVehicle(o.vehicle ?? o);
  const history = listOf<VehiclePermanentAssignment>(o.permanentHistory);
  const mini: VehicleRef = {
    id: v.id,
    registrationNo: v.registrationNo,
    name: v.name,
    category: v.category,
    status: v.status,
    branchId: v.branch?.id ?? null,
  };
  return {
    ...v,
    permanentHistory: history,
    // the profile's trips and records come without their vehicle (it is this one): the dialogs read it from them
    trips: listOf<VehicleTrip>(o.trips).map((t) => ({ ...t, vehicle: t.vehicle ?? mini })),
    service: listOf<VehicleServiceRecord>(o.service ?? o.serviceRecords).map((r) => ({
      ...r,
      vehicle: r.vehicle ?? mini,
    })),
    activity: listOf<VehicleActivity>(o.activity),
    alerts: v.alerts ?? [],
    stats: (o.stats as VehicleDetail["stats"]) ?? null,
    // the current holder is the history's open entry when the profile does not send it apart
    permanent:
      v.permanent ??
      (() => {
        const now = history.find((p) => !p.toDate);
        return now
          ? { id: now.id, employee: now.employee, driver: now.driver, since: now.fromDate, reason: now.reason }
          : null;
      })(),
  };
}

/** Every vehicle in the window with `available`; split into the free ones and the busy ones with their reason. */
export function readAvailability(data: unknown): VehicleAvailability {
  const o = obj(data);
  const rows = listOf<AvailabilityRow>(Array.isArray(data) ? data : o.vehicles);
  return {
    vehicles: rows.filter((r) => r.available !== false),
    unavailable: rows
      .filter((r) => r.available === false)
      .map((r) => ({ vehicle: r, reason: r.reasonLabel || r.reason || "Not free", conflict: r.conflict ?? null })),
    employeeConflict: (o.employeeConflict as VehicleTrip | null | undefined) ?? null,
  };
}

export function readReport(kind: ReportKind, data: unknown): VehicleReport {
  const o = obj(data);
  const rows = listOf<Record<string, unknown>>(o.rows ?? o.items ?? data);
  const columns: ReportColumn[] = Array.isArray(o.columns)
    ? (o.columns as unknown[]).map((c) =>
        typeof c === "string" ? { key: c, label: humanKey(c) } : (obj(c) as unknown as ReportColumn),
      )
    : Object.keys(rows[0] ?? {}).map((k) => ({ key: k, label: humanKey(k) }));
  return {
    kind,
    title: str(o.title),
    description: str(o.description),
    columns,
    rows,
    totals: obj(o.totals),
    summary: listOf<VehicleReportSummary>(o.summary),
    notes: listOf<string>(o.notes).filter((n) => typeof n === "string"),
    filters: listOf<{ label: string; value: string }>(o.filters),
  };
}

/** "registrationNo" / "total_cost" -> "Registration no" / "Total cost" (a column the server named without a label). */
export function humanKey(key: string): string {
  const words = key
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

const emailText = (v: unknown) =>
  Array.isArray(v) ? v.filter((e) => typeof e === "string").join(", ") : (str(v) ?? "");

export function readSettings(data: unknown): VehicleSettings {
  const o = obj(obj(data).settings ?? data);
  const max = o.maxTripHours == null || o.maxTripHours === "" ? 0 : num(o.maxTripHours);
  return {
    maxTripHours: max > 0 ? max : null,
    overdueGraceMinutes: num(o.overdueGraceMinutes, 30),
    requirePurpose: o.requirePurpose !== false,
    allowTempOnPermanent: o.allowTempOnPermanent === true,
    oneActivePerEmployee: o.oneActivePerEmployee === true,
    bookingDaysAhead: num(o.bookingDaysAhead, 30),
    documentAlertDays: num(o.documentAlertDays, 30),
    licenceAlertDays: num(o.licenceAlertDays, 30),
    serviceAlertDays: num(o.serviceAlertDays, 15),
    serviceAlertKm: num(o.serviceAlertKm, 500),
    serviceIntervals: listOf<Loose>(o.serviceIntervals).map((i) => ({
      categoryId: num(i.categoryId),
      categoryName: str(i.categoryName) ?? undefined,
      days: i.days == null || i.days === "" ? null : num(i.days),
      km: i.km == null || i.km === "" ? null : num(i.km),
    })),
    notifyOverdueEmail: o.notifyOverdueEmail === true,
    notifyEmails: emailText(o.notifyEmails),
    updatedAt: str(o.updatedAt),
    updatedBy: str(o.updatedBy),
  };
}

/** The PUT body: no limit is 0 on the server, the emails a list. */
export function settingsBody(s: VehicleSettings): Record<string, unknown> {
  return {
    maxTripHours: s.maxTripHours ?? 0,
    overdueGraceMinutes: s.overdueGraceMinutes,
    requirePurpose: s.requirePurpose,
    allowTempOnPermanent: s.allowTempOnPermanent,
    oneActivePerEmployee: s.oneActivePerEmployee,
    bookingDaysAhead: s.bookingDaysAhead,
    documentAlertDays: s.documentAlertDays,
    licenceAlertDays: s.licenceAlertDays,
    serviceAlertDays: s.serviceAlertDays,
    serviceAlertKm: s.serviceAlertKm,
    notifyOverdueEmail: s.notifyOverdueEmail,
    notifyEmails: s.notifyEmails
      .split(/[,;\s]+/)
      .map((e) => e.trim())
      .filter(Boolean),
    serviceIntervals: s.serviceIntervals.map((i) => ({ categoryId: i.categoryId, days: i.days, km: i.km })),
  };
}

export function readLookups(data: unknown): VehicleLookups {
  const o = obj(data);
  const rules = readSettings(o.rules);
  return {
    categories: listOf<VehicleCategory>(o.categories),
    vehicles: listOf<VehicleRef>(o.vehicles),
    drivers: listOf<VehicleDriverRef>(o.drivers),
    branches: listOf<VehicleBranchRef>(o.branches),
    fuelTypes: listOf<KeyLabel>(o.fuelTypes),
    rules: {
      maxTripHours: rules.maxTripHours,
      overdueGraceMinutes: rules.overdueGraceMinutes,
      requirePurpose: rules.requirePurpose,
      allowTempOnPermanent: rules.allowTempOnPermanent,
      oneActivePerEmployee: rules.oneActivePerEmployee,
      bookingDaysAhead: rules.bookingDaysAhead,
    },
    unitScoped: o.unitScoped === true,
  };
}

// ── Errors ──────────────────────────────────────────────────────────────────────

/** The server's own sentence for a refusal ({error} / {detail}), else `fallback`. */
export function vehicleErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; detail?: unknown; message?: unknown } | null;
    for (const v of [data?.error, data?.detail, data?.message]) if (typeof v === "string" && v.trim()) return v.trim();
    if (err.status === 403) return "Your role may not do this.";
  }
  return fallback;
}

/** The refusal's code ({code}: overlap, vehicle_unavailable, duplicate_registration, employee_busy, ...), or null. */
export function vehicleErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const data = (err.data ?? null) as { code?: unknown } | null;
  return data && typeof data.code === "string" ? data.code : null;
}

/** A refusal's extra key ({reason: "permanent_release_required"}, {permanent: ...}). */
export function vehicleErrorExtra<T = unknown>(err: unknown, key: string): T | null {
  if (!(err instanceof ApiError)) return null;
  const v = obj(err.data)[key];
  return v === undefined ? null : (v as T);
}

/** The booking a refused trip collides with (409 overlap / employee_busy {conflict}). */
export function vehicleConflict(err: unknown): VehicleTrip | null {
  const conflict = vehicleErrorExtra<unknown>(err, "conflict");
  return conflict && typeof conflict === "object" && "startAt" in (conflict as Loose)
    ? (conflict as VehicleTrip)
    : null;
}

// ── The fetcher: the HR login, or the vehicle portal's own ─────────────────────

/**
 * How the module's calls reach the server: `customFetch` (the HR login) on the HR pages, the vehicle portal's own
 * client (its token only, never the HR one) inside the portal (pages/vehicle-portal). Same shape as customFetch: a
 * refusal is an ApiError with the server's body in `data`.
 */
export type VehicleFetcher = <T = unknown>(input: string, options?: CustomFetchOptions) => Promise<T>;

export const VehicleFetchContext = createContext<VehicleFetcher>(customFetch as VehicleFetcher);

export const useVehicleFetch = (): VehicleFetcher => useContext(VehicleFetchContext);

type VehicleQueryOptions<T> = Omit<UseQueryOptions<T, Error, T, QueryKey>, "queryFn"> & {
  queryFn: (api: VehicleFetcher) => Promise<T>;
};

/** useQuery with the shell's fetcher handed to the query function. */
function useVehicleQuery<T>({ queryFn, ...options }: VehicleQueryOptions<T>) {
  const api = useVehicleFetch();
  return useQuery<T, Error, T, QueryKey>({ ...options, queryFn: () => queryFn(api) });
}

// ── Queries ───────────────────────────────────────────────────────────────────

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") out.set(k, String(v));
  const s = out.toString();
  return s ? `?${s}` : "";
}

/** Every query of the module starts with its base, so one call refreshes them all after a change. */
export const isVehicleQuery = (q: { queryKey: readonly unknown[] }) =>
  typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(BASE);

export const invalidateVehicles = (client: QueryClient) => client.invalidateQueries({ predicate: isVehicleQuery });

/** The pickers' and filters' lists and the booking rules (the page's own key, so every tab may read it). */
export const useVehicleLookups = (enabled = true) =>
  useVehicleQuery<VehicleLookups>({
    queryKey: [`${BASE}/lookups`],
    queryFn: async (api) => readLookups(await api<unknown>(`${BASE}/lookups`)),
    enabled,
    staleTime: 30_000,
  });

/** Active HRMS employees of the login's unit for the employee pickers (by name / code, or by id). */
export const useVehiclePeople = (search: { q?: string; ids?: number[] }, enabled = true) =>
  useVehicleQuery<VehiclePerson[]>({
    queryKey: [`${BASE}/people`, search.q ?? "", (search.ids ?? []).join(",")],
    queryFn: async (api) =>
      listOf<VehiclePerson>(
        await api<unknown>(
          `${BASE}/people${qs({ q: search.q, ids: search.ids?.length ? search.ids.join(",") : undefined, limit: 30 })}`,
        ),
      ),
    enabled,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });

export const useVehicleDashboard = (date: string | null, enabled = true) =>
  useVehicleQuery<VehicleDashboard>({
    queryKey: [`${BASE}/dashboard`, date ?? ""],
    queryFn: async (api) => readDashboard(await api<unknown>(`${BASE}/dashboard${qs({ date })}`)),
    enabled,
    refetchInterval: 60_000,
    placeholderData: (previous) => previous,
  });

export type VehicleListFilters = {
  q?: string;
  categoryId?: number | null;
  /** availability statuses, comma-separated */
  status?: string;
  operationalStatus?: string;
  branchId?: number | null;
  includeRetired?: boolean;
};

/** The fleet (all of it: the list is small, the page filters it as it is typed). */
export const useVehicles = (filters: VehicleListFilters = {}, enabled = true) =>
  useVehicleQuery<Vehicle[]>({
    queryKey: [`${BASE}/list`, filters],
    queryFn: async (api) =>
      listOf<unknown>(
        await api<unknown>(
          `${BASE}${qs({
            q: filters.q,
            categoryId: filters.categoryId,
            status: filters.status,
            operationalStatus: filters.operationalStatus,
            branchId: filters.branchId,
            includeRetired: filters.includeRetired === false ? "false" : undefined,
            pageSize: 500,
          })}`,
        ),
      ).map(readVehicle),
    enabled,
    placeholderData: (previous) => previous,
  });

export const useVehicle = (id: number | null) =>
  useVehicleQuery<VehicleDetail>({
    queryKey: [`${BASE}/detail`, id],
    queryFn: async (api) => readVehicleDetail(await api<unknown>(`${BASE}/${id}`)),
    enabled: id != null && id > 0,
  });

export type TripFilters = {
  status?: string;
  vehicleId?: number | null;
  employeeId?: number | null;
  from?: string;
  to?: string;
  q?: string;
  page?: number;
  pageSize?: number;
};

export const useVehicleTrips = (filters: TripFilters = {}, enabled = true) =>
  useVehicleQuery<{ items: VehicleTrip[]; total: number; counts: Record<string, number> }>({
    queryKey: [`${BASE}/trips`, filters],
    queryFn: async (api) => {
      const data = await api<unknown>(`${BASE}/trips${qs(filters)}`);
      const items = listOf<VehicleTrip>(data);
      return { items, total: totalOf(data, items.length), counts: obj(obj(data).counts) as Record<string, number> };
    },
    enabled,
    placeholderData: (previous) => previous,
  });

/** Every vehicle in a window, free or not (the booking form): asked once both ends are set and the end is after the
 *  start. `employeeId` lets a permanent holder book their own vehicle (and checks "one vehicle per employee"). */
export const useVehicleAvailability = (
  window: {
    start: string;
    end: string;
    categoryId?: number | null;
    employeeId?: number | null;
    excludeTripId?: number | null;
  },
  enabled = true,
) =>
  useVehicleQuery<VehicleAvailability>({
    queryKey: [`${BASE}/availability`, window.start, window.end, window.categoryId ?? null, window.employeeId ?? null],
    queryFn: async (api) =>
      readAvailability(
        await api<unknown>(
          `${BASE}/availability${qs({
            start: window.start,
            end: window.end,
            categoryId: window.categoryId,
            employeeId: window.employeeId,
            excludeTripId: window.excludeTripId,
          })}`,
        ),
      ),
    enabled: enabled && !!window.start && !!window.end && window.end > window.start,
    staleTime: 0,
    retry: false,
  });

/** Permanent assignments, newest first (GET permanent; `current` = only the ones still running). */
export const usePermanentAssignments = (
  filters: { current?: boolean; vehicleId?: number | null; employeeId?: number | null } = {},
  enabled = true,
) =>
  useVehicleQuery<VehiclePermanentAssignment[]>({
    queryKey: [`${BASE}/permanent`, filters],
    queryFn: async (api) =>
      listOf<VehiclePermanentAssignment>(
        await api<unknown>(
          `${BASE}/permanent${qs({
            current: filters.current ? 1 : undefined,
            vehicleId: filters.vehicleId,
            employeeId: filters.employeeId,
            pageSize: 500,
          })}`,
        ),
      ),
    enabled,
    placeholderData: (previous) => previous,
  });

export type ServiceFilters = { vehicleId?: number | null; status?: string };

export const useServiceRecords = (filters: ServiceFilters = {}, enabled = true) =>
  useVehicleQuery<ServiceList>({
    queryKey: [`${BASE}/service`, filters],
    queryFn: async (api) => {
      const data = await api<unknown>(`${BASE}/service${qs({ ...filters, pageSize: 500 })}`);
      const o = obj(data);
      const items = listOf<VehicleServiceRecord>(data);
      return {
        items,
        total: totalOf(data, items.length),
        counts: obj(o.counts) as Record<string, number>,
        totals: o.totals ? (obj(o.totals) as unknown as ServiceList["totals"]) : null,
        upcomingDue: listOf<ServiceDueRow>(o.upcomingDue).map((r) => ({
          ...r,
          alerts: listOf<VehicleAlert>(r.alerts).map(alertGroup),
        })),
      };
    },
    enabled,
    placeholderData: (previous) => previous,
  });

export const useVehicleDrivers = (enabled = true) =>
  useVehicleQuery<VehicleDriver[]>({
    queryKey: [`${BASE}/drivers`],
    queryFn: async (api) => listOf<VehicleDriver>(await api<unknown>(`${BASE}/drivers`)),
    enabled,
  });

export const useVehicleCategories = (enabled = true) =>
  useVehicleQuery<VehicleCategory[]>({
    queryKey: [`${BASE}/categories`],
    queryFn: async (api) => listOf<VehicleCategory>(await api<unknown>(`${BASE}/categories`)),
    enabled,
  });

export const useVehicleSettings = (enabled = true) =>
  useVehicleQuery<VehicleSettings>({
    queryKey: [`${BASE}/settings`],
    queryFn: async (api) => readSettings(await api<unknown>(`${BASE}/settings`)),
    enabled,
  });

export const useVehicleActivity = (vehicleId: number | null, enabled = true) =>
  useVehicleQuery<VehicleActivity[]>({
    queryKey: [`${BASE}/activity`, vehicleId],
    queryFn: async (api) => listOf<VehicleActivity>(await api<unknown>(`${BASE}/activity${qs({ vehicleId })}`)),
    enabled,
  });

export type ReportFilters = {
  categoryId?: number | null;
  branchId?: number | null;
  vehicleId?: number | null;
  employeeId?: number | null;
  /** availability statuses (the availability report) */
  status?: string;
  from?: string;
  to?: string;
  /** a date-time (the availability report) */
  at?: string;
  assignmentType?: "temporary" | "permanent" | "all" | "";
  maintenanceStatus?: string;
  serviceType?: string;
  groupBy?: "vehicle" | "category" | "month" | "";
};

export const useVehicleReport = (kind: ReportKind, filters: ReportFilters, enabled = true) =>
  useVehicleQuery<VehicleReport>({
    queryKey: [`${BASE}/reports`, kind, filters],
    queryFn: async (api) => readReport(kind, await api<unknown>(`${BASE}/reports/${kind}${qs(filters)}`)),
    enabled,
    placeholderData: (previous) => (previous?.kind === kind ? previous : undefined),
  });

// ── Files ─────────────────────────────────────────────────────────────────────

function save(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** The report as the server builds it (the Report Center's Excel / PDF writers and letterhead), saved by the browser. */
export async function downloadVehicleReport(
  kind: ReportKind,
  fmt: ExportFormat,
  filters: ReportFilters,
  api: VehicleFetcher = customFetch as VehicleFetcher,
) {
  const blob = await api<Blob>(`${BASE}/reports/${kind}/export${qs({ ...filters, fmt })}`, {
    responseType: "blob",
  });
  const stamp = new Date().toISOString().slice(0, 10);
  save(blob, `company-vehicle-${kind.replace(/_/g, "-")}-${stamp}.${fmt}`);
}

/** A file the module serves behind the HR login (an invoice; a photo without its signed link). */
export const fetchVehicleFile = (path: string, api: VehicleFetcher = customFetch as VehicleFetcher) =>
  api<Blob>(path, { responseType: "blob" });

export async function downloadServiceInvoice(
  id: number,
  name = `service-invoice-${id}`,
  api: VehicleFetcher = customFetch as VehicleFetcher,
) {
  const blob = await fetchVehicleFile(`${BASE}/service/${id}/invoice?download=1`, api);
  const ext = blob.type.includes("pdf")
    ? "pdf"
    : blob.type.includes("png")
      ? "png"
      : blob.type.includes("webp")
        ? "webp"
        : "jpg";
  save(blob, `${name}.${ext}`);
}

// ── Writes ────────────────────────────────────────────────────────────────────

/** A body with a file goes as multipart (one key per field, the file by name); without one, as JSON. */
function body(fields: Record<string, unknown>, files: Record<string, File | null | undefined> = {}): BodyInit {
  const withFile = Object.entries(files).filter((e): e is [string, File] => !!e[1]);
  if (withFile.length === 0) return JSON.stringify(fields);
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    form.append(k, v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  for (const [k, f] of withFile) form.append(k, f, f.name);
  return form;
}

/** A write through the shell's fetcher; every query of the module is refreshed after it. */
function useVehicleMutation<TVars, TResult = unknown>(
  make: (api: VehicleFetcher) => (vars: TVars) => Promise<TResult>,
) {
  const client = useQueryClient();
  const api = useVehicleFetch();
  return useMutation({ mutationFn: make(api), onSuccess: () => invalidateVehicles(client) });
}

export type VehicleInput = {
  registrationNo: string;
  name: string;
  make: string;
  model: string;
  categoryId: number | null;
  year: number | null;
  fuelType: string;
  colour: string;
  seatingCapacity: number | null;
  loadCapacity: string;
  chassisNo: string;
  engineNo: string;
  branchId: number | null;
  notes: string;
  currentOdometer: number | null;
  /** The last service before the module (service due = this + the category's interval). */
  lastServiceOn: string | null;
  lastServiceOdometer: number | null;
  insuranceExpiry: string | null;
  fitnessExpiry: string | null;
  pollutionExpiry: string | null;
  permitExpiry: string | null;
  roadTaxExpiry: string | null;
};

export const useCreateVehicle = () =>
  useVehicleMutation(
    (api) =>
      ({ input, photo }: { input: VehicleInput; photo?: File | null }) =>
        api<unknown>(BASE, { method: "POST", body: body(input, { photo }) }).then(readVehicle),
  );

export const useUpdateVehicle = () =>
  useVehicleMutation(
    (api) =>
      ({
        id,
        input,
        photo,
      }: {
        id: number;
        input: Partial<VehicleInput> & { removePhoto?: boolean };
        photo?: File | null;
      }) =>
        api<unknown>(`${BASE}/${id}`, { method: "PATCH", body: body(input, { photo }) }).then(readVehicle),
  );

export const useSetVehicleStatus = () =>
  useVehicleMutation(
    (api) =>
      ({ id, status, reason }: { id: number; status: VehicleOpStatus; reason: string }) =>
        api<unknown>(`${BASE}/${id}/status`, { method: "POST", body: JSON.stringify({ status, reason }) }),
  );

export type PermanentInput = { employeeId: number | null; driverId: number | null; fromDate: string; reason: string };

export const useAssignPermanent = () =>
  useVehicleMutation(
    (api) =>
      ({ vehicleId, input }: { vehicleId: number; input: PermanentInput }) =>
        api<unknown>(`${BASE}/${vehicleId}/permanent`, { method: "POST", body: JSON.stringify(input) }),
  );

export const useEndPermanent = () =>
  useVehicleMutation(
    (api) =>
      ({ vehicleId, toDate, reason }: { vehicleId: number; toDate: string; reason: string }) =>
        api<unknown>(`${BASE}/${vehicleId}/permanent/end`, {
          method: "POST",
          body: JSON.stringify({ toDate, reason }),
        }),
  );

export type TripInput = {
  vehicleId: number;
  employeeId: number;
  driverId: number | null;
  startAt: string;
  expectedReturnAt: string;
  purpose: string;
  destination: string;
  startOdometer: number | null;
  notes: string;
  /** Settings allow a trip on a permanently assigned vehicle only once its holder has released it. */
  holderReleased?: boolean;
};

/** The saved trip, with the server's warnings (a driver's licence expiring before the return...). */
export const useCreateTrip = () =>
  useVehicleMutation(
    (api) => (input: TripInput) =>
      api<VehicleTrip & { warnings?: string[] }>(`${BASE}/trips`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
  );

export const useReturnTrip = () =>
  useVehicleMutation(
    (api) =>
      ({
        id,
        actualReturnAt,
        endOdometer,
        remarks,
      }: {
        id: number;
        actualReturnAt: string;
        endOdometer: number | null;
        remarks: string;
      }) =>
        api<VehicleTrip>(`${BASE}/trips/${id}/return`, {
          method: "POST",
          body: JSON.stringify({ actualReturnAt, endOdometer, remarks }),
        }),
  );

export const useCancelTrip = () =>
  useVehicleMutation(
    (api) =>
      ({ id, reason }: { id: number; reason: string }) =>
        api<VehicleTrip>(`${BASE}/trips/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }),
  );

/** Extends (or shortens) the expected return; the server checks the overlap again (409 overlap). */
export const useUpdateTrip = () =>
  useVehicleMutation(
    (api) =>
      ({ id, expectedReturnAt }: { id: number; expectedReturnAt: string }) =>
        api<VehicleTrip>(`${BASE}/trips/${id}`, { method: "PATCH", body: JSON.stringify({ expectedReturnAt }) }),
  );

export type ServiceInput = {
  vehicleId: number;
  type: ServiceType;
  reason: string;
  providerName: string;
  providerPhone: string;
  startDate: string;
  expectedCompletion: string | null;
  odometer: number | null;
  costParts: number | null;
  costLabour: number | null;
  costTotal: number | null;
  notes: string;
};

/** The saved record, with the trips booked in its window ({conflictingTrips}: they are not cancelled by it). */
export const useCreateService = () =>
  useVehicleMutation(
    (api) =>
      ({ input, invoice }: { input: ServiceInput; invoice?: File | null }) =>
        api<VehicleServiceRecord & { conflictingTrips?: VehicleTrip[] }>(`${BASE}/service`, {
          method: "POST",
          body: body(input, { invoice }),
        }),
  );

export const useUpdateService = () =>
  useVehicleMutation(
    (api) =>
      ({ id, input, invoice }: { id: number; input: Partial<ServiceInput>; invoice?: File | null }) =>
        api<VehicleServiceRecord>(`${BASE}/service/${id}`, { method: "PATCH", body: body(input, { invoice }) }),
  );

export type CompleteServiceInput = {
  completedOn: string;
  costParts: number | null;
  costLabour: number | null;
  costTotal: number | null;
  odometer: number | null;
  notes: string;
};

/** Completes a record (the costs, the date; the invoice goes with a PATCH first when one is attached). */
export const useCompleteService = () => {
  const client = useQueryClient();
  const api = useVehicleFetch();
  return useMutation({
    mutationFn: async ({ id, input, invoice }: { id: number; input: CompleteServiceInput; invoice?: File | null }) => {
      if (invoice) await api<unknown>(`${BASE}/service/${id}`, { method: "PATCH", body: body({}, { invoice }) });
      return api<VehicleServiceRecord>(`${BASE}/service/${id}/complete`, {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    onSettled: () => invalidateVehicles(client),
  });
};

export const useCancelService = () =>
  useVehicleMutation(
    (api) =>
      ({ id, reason }: { id: number; reason: string }) =>
        api<VehicleServiceRecord>(`${BASE}/service/${id}/cancel`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        }),
  );

export type DriverInput = {
  employeeId: number | null;
  name: string;
  phone: string;
  licenceNo: string;
  licenceClass: string;
  licenceExpiry: string | null;
  isActive: boolean;
  notes: string;
};

export const useCreateDriver = () =>
  useVehicleMutation(
    (api) =>
      ({ input, photo }: { input: DriverInput; photo?: File | null }) =>
        api<VehicleDriver>(`${BASE}/drivers`, { method: "POST", body: body(input, { photo }) }),
  );

export const useUpdateDriver = () =>
  useVehicleMutation(
    (api) =>
      ({ id, input, photo }: { id: number; input: Partial<DriverInput>; photo?: File | null }) =>
        api<VehicleDriver>(`${BASE}/drivers/${id}`, { method: "PATCH", body: body(input, { photo }) }),
  );

export type CategoryInput = {
  name: string;
  group: VehicleGroup;
  icon: string;
  isActive?: boolean;
  sort?: number;
  serviceIntervalDays?: number | null;
  serviceIntervalKm?: number | null;
};

export const useCreateCategory = () =>
  useVehicleMutation(
    (api) => (input: CategoryInput) =>
      api<VehicleCategory>(`${BASE}/categories`, { method: "POST", body: JSON.stringify(input) }),
  );

export const useUpdateCategory = () =>
  useVehicleMutation(
    (api) =>
      ({ id, input }: { id: number; input: Partial<CategoryInput> }) =>
        api<VehicleCategory>(`${BASE}/categories/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  );

export const useUpdateVehicleSettings = () =>
  useVehicleMutation(
    (api) => (input: VehicleSettings) =>
      api<unknown>(`${BASE}/settings`, { method: "PUT", body: JSON.stringify(settingsBody(input)) }),
  );
