import type { Tone } from "@/lib/statusTones";
import type {
  ReportColumn,
  ReportKind,
  ServiceStatus,
  ServiceType,
  TripStatus,
  Vehicle,
  VehicleAlert,
  VehicleCard,
  VehicleCardStatus,
  VehicleGroup,
  VehicleOpStatus,
  VehiclePerson,
  VehicleRules,
  VehicleSettings,
} from "@/lib/api-client/custom-hooks";

// The words, colours and sums of Company Vehicle, kept apart from React so they are tested on their own (logic.test.ts).

// ── Status colours (owner, firm): Green available, Blue in use, Purple permanently assigned, Orange service /
// maintenance, Red overdue, Grey inactive / retired. A colour is never shown without its label. ──

type StatusMeta = {
  label: string;
  tone: Tone;
  /** The card's left edge. */
  edge: string;
  /** A tile / soft surface in the colour. */
  tile: string;
  /** A solid dot. */
  dot: string;
  /** For the charts (recharts needs a colour value). */
  hex: string;
};

export const CARD_STATUS_META: Record<VehicleCardStatus, StatusMeta> = {
  available: {
    label: "Available",
    tone: "success",
    edge: "border-l-green-500",
    tile: "bg-green-50 text-green-800",
    dot: "bg-green-500",
    hex: "#16a34a",
  },
  in_use: {
    label: "In use",
    tone: "info",
    edge: "border-l-blue-500",
    tile: "bg-blue-50 text-blue-800",
    dot: "bg-blue-500",
    hex: "#2563eb",
  },
  permanent: {
    label: "Permanently assigned",
    tone: "accent",
    edge: "border-l-purple-500",
    tile: "bg-purple-50 text-purple-800",
    dot: "bg-purple-500",
    hex: "#9333ea",
  },
  service: {
    label: "Under service",
    tone: "caution",
    edge: "border-l-orange-500",
    tile: "bg-orange-50 text-orange-800",
    dot: "bg-orange-500",
    hex: "#ea580c",
  },
  overdue: {
    label: "Overdue",
    tone: "danger",
    edge: "border-l-red-500",
    tile: "bg-red-50 text-red-800",
    dot: "bg-red-500",
    hex: "#dc2626",
  },
  retired: {
    label: "Retired",
    tone: "neutral",
    edge: "border-l-slate-400",
    tile: "bg-slate-100 text-slate-700",
    dot: "bg-slate-400",
    hex: "#64748b",
  },
  inactive: {
    label: "Inactive",
    tone: "neutral",
    edge: "border-l-slate-400",
    tile: "bg-slate-100 text-slate-700",
    dot: "bg-slate-400",
    hex: "#94a3b8",
  },
};

export const CARD_STATUSES = Object.keys(CARD_STATUS_META) as VehicleCardStatus[];

/** The status label a card shows: the server's own words for it when it sends them ("Under maintenance"), else ours. */
export const cardStatusLabel = (status: VehicleCardStatus, serverLabel?: string | null) =>
  serverLabel?.trim() || CARD_STATUS_META[status]?.label || status;

export const OP_STATUS_LABEL: Record<VehicleOpStatus, string> = {
  active: "Active",
  under_service: "Under service",
  under_maintenance: "Under maintenance",
  retired: "Retired",
  inactive: "Inactive",
};

export const OP_STATUS_TONE: Record<VehicleOpStatus, Tone> = {
  active: "success",
  under_service: "caution",
  under_maintenance: "caution",
  retired: "neutral",
  inactive: "neutral",
};

export const TRIP_STATUS_LABEL: Record<TripStatus, string> = {
  scheduled: "Scheduled",
  active: "Out now",
  returned: "Returned",
  cancelled: "Cancelled",
  overdue: "Overdue",
};

export const TRIP_STATUS_TONE: Record<TripStatus, Tone> = {
  scheduled: "info",
  active: "info",
  returned: "success",
  cancelled: "neutral",
  overdue: "danger",
};

export const SERVICE_TYPE_LABEL: Record<ServiceType, string> = {
  service: "Service",
  maintenance: "Maintenance",
  repair: "Repair",
  accident: "Accident",
  inspection: "Inspection",
};
export const SERVICE_TYPES = Object.keys(SERVICE_TYPE_LABEL) as ServiceType[];

export const SERVICE_STATUS_LABEL: Record<ServiceStatus, string> = {
  open: "Open",
  completed: "Completed",
  cancelled: "Cancelled",
};

export const SERVICE_STATUS_TONE: Record<ServiceStatus, Tone> = {
  open: "caution",
  completed: "success",
  cancelled: "neutral",
};

export const GROUP_LABEL: Record<VehicleGroup, string> = {
  two_wheeler: "Two-wheeler",
  four_wheeler_other: "Four-wheeler / other",
};

/** The fuel types the server takes (lookups.fuelTypes sends the same; this is the fallback while it loads). */
export const FUEL_TYPES: { key: string; label: string }[] = [
  { key: "petrol", label: "Petrol" },
  { key: "diesel", label: "Diesel" },
  { key: "cng", label: "CNG" },
  { key: "electric", label: "Electric" },
  { key: "lpg", label: "LPG" },
  { key: "hybrid", label: "Hybrid" },
  { key: "other", label: "Other" },
];

/** The document dates of a vehicle, in the order the form and the profile show them. */
export const DOCUMENTS = [
  { key: "insuranceExpiry", kind: "insurance", label: "Insurance" },
  { key: "fitnessExpiry", kind: "fitness", label: "FC / fitness" },
  { key: "pollutionExpiry", kind: "pollution", label: "Pollution (PUC)" },
  { key: "permitExpiry", kind: "permit", label: "Permit" },
  { key: "roadTaxExpiry", kind: "road_tax", label: "Road tax" },
] as const;
export type DocumentKey = (typeof DOCUMENTS)[number]["key"];

// ── Registration numbers ──

/** As the server keeps it: upper case, no spaces or dashes ("tn 38-ab 1234" -> "TN38AB1234"). */
export function normaliseRegNo(raw: string): string {
  return raw.toUpperCase().replace(/[\s\-.]+/g, "");
}

/** Spaced like a number plate when it has the Indian shape ("TN38AB1234" -> "TN 38 AB 1234"), else as written. */
export function plateText(regNo: string | null | undefined): string {
  const n = normaliseRegNo(regNo ?? "");
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(n);
  if (m) return [m[1], m[2], m[3], m[4]].filter(Boolean).join(" ");
  const bh = /^(\d{2})(BH)(\d{4})([A-Z]{1,2})$/.exec(n);
  if (bh) return [bh[1], bh[2], bh[3], bh[4]].join(" ");
  // any other shape as it was written (upper case, single spaces)
  return (regNo ?? "").trim().toUpperCase().replace(/\s+/g, " ") || "—";
}

/** What is sent and shown: the plate's spacing when it has the Indian shape, else upper case with single spaces (the
 *  server keeps it as shown and compares it without spaces). */
export function displayRegNo(raw: string): string {
  return plateText(raw.replace(/[-.]+/g, " "));
}

/** A registration number the server will take: 4 to 15 letters and digits once spaces are taken out. */
export const regNoProblem = (raw: string): string | null => {
  const n = normaliseRegNo(raw);
  if (!n) return "Enter the registration number.";
  if (!/^[A-Z0-9]{4,15}$/.test(n)) return "Use letters and digits only (for example TN 38 AB 1234).";
  return null;
};

// ── People ──

export const personName = (p: VehiclePerson | { name?: string | null } | null | undefined) => p?.name?.trim() || "—";
export const personCode = (p: VehiclePerson | null | undefined) => p?.code ?? p?.employeeCode ?? "";

// ── Dates and times ──

const pad = (n: number) => String(n).padStart(2, "0");

/** Today as YYYY-MM-DD in the browser's own time. */
export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** A Date as a datetime-local value (YYYY-MM-DDTHH:mm). */
export function toLocalInput(d: Date): string {
  return `${todayIso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A datetime-local value as an ISO time with the zone (what the server stores), or "" when empty or not a time. */
export function fromLocalInput(value: string): string {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** An ISO time as a datetime-local value (for a field that starts from a saved time). */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : toLocalInput(d);
}

/** The next quarter hour from now (where a new booking starts). */
export function nextQuarter(now = new Date()): Date {
  const d = new Date(now);
  d.setSeconds(0, 0);
  d.setMinutes(Math.ceil((d.getMinutes() + 1) / 15) * 15);
  return d;
}

const asDate = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  // a bare date is a day in the browser's own time, not midnight UTC
  const d = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
};

export function formatDate(iso: string | null | undefined): string {
  const d = asDate(iso);
  return d ? d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
}

export function formatTime(iso: string | null | undefined): string {
  const d = asDate(iso);
  return d ? d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—";
}

/** "28 Nov, 9:30 am" (the year only when it is not this year). */
export function formatWhen(iso: string | null | undefined, now = new Date()): string {
  const d = asDate(iso);
  if (!d) return "—";
  const sameYear = d.getFullYear() === now.getFullYear();
  const day = d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  return `${day}, ${formatTime(iso)}`;
}

/** "Today, 9:30 am" / "Tomorrow, 9:30 am" / "28 Nov, 9:30 am". */
export function formatWhenNear(iso: string | null | undefined, now = new Date()): string {
  const d = asDate(iso);
  if (!d) return "—";
  const day = todayIso(d);
  if (day === todayIso(now)) return `Today, ${formatTime(iso)}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (day === todayIso(tomorrow)) return `Tomorrow, ${formatTime(iso)}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day === todayIso(yesterday)) return `Yesterday, ${formatTime(iso)}`;
  return formatWhen(iso, now);
}

/** 45 -> "45 min", 80 -> "1 h 20 min", 1500 -> "1 day 1 h". */
export function durationText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const days = Math.floor(m / 1440);
  const hours = Math.floor((m % 1440) / 60);
  const mins = m % 60;
  if (days > 0) return [`${days} day${days === 1 ? "" : "s"}`, hours ? `${hours} h` : ""].filter(Boolean).join(" ");
  return [`${hours} h`, mins ? `${mins} min` : ""].filter(Boolean).join(" ");
}

/** "1 h 20 min late" (the overdue badge). */
export const lateText = (minutes: number) => `${durationText(minutes)} late`;

/** How late a trip is: the server's own figure, else from its expected return (0 when it is not late). */
export function overdueMinutesOf(
  trip: { overdueMinutes?: number | null; expectedReturnAt?: string | null } | null | undefined,
  now = new Date(),
): number {
  if (!trip) return 0;
  if (typeof trip.overdueMinutes === "number") return Math.max(0, trip.overdueMinutes);
  const due = asDate(trip.expectedReturnAt);
  return due ? Math.max(0, Math.floor((now.getTime() - due.getTime()) / 60_000)) : 0;
}

/** A document / licence / service date: "Expired 3 days ago", "Due today", "In 12 days". */
export function daysLeftText(daysLeft: number | null | undefined): string {
  if (daysLeft == null) return "";
  if (daysLeft < 0) return `Expired ${-daysLeft} day${daysLeft === -1 ? "" : "s"} ago`;
  if (daysLeft === 0) return "Due today";
  return `In ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;
}

/** Days from today to a date (negative when it has passed); null without a date. */
export function daysUntil(iso: string | null | undefined, now = new Date()): number | null {
  const d = asDate(iso);
  if (!d) return null;
  const a = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const b = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** An alert's colour: red once passed, orange within a week, amber before that. */
export function alertTone(daysLeft: number | null | undefined, severity?: string | null): Tone {
  if (daysLeft == null) return severity === "expired" ? "danger" : "warning";
  if (daysLeft < 0) return "danger";
  if (daysLeft <= 7) return "caution";
  return "warning";
}

/** A licence / document date as a chip: its tone and words, or null when it is far off (or not set). */
export function expiryChip(
  iso: string | null | undefined,
  alertDays: number,
  now = new Date(),
): { tone: Tone; text: string } | null {
  const left = daysUntil(iso, now);
  if (left == null) return null;
  if (left > alertDays) return { tone: "success", text: `Valid till ${formatDate(iso)}` };
  return { tone: alertTone(left), text: left < 0 ? daysLeftText(left) : `Expires ${daysLeftText(left).toLowerCase()}` };
}

/**
 * A vehicle's document as a chip: the server's alert for it when it is due or expired (the Settings' alert days decide,
 * on the server), else "Valid till …"; null when no date is entered.
 */
export function documentChip(
  date: string | null | undefined,
  kind: string,
  alerts: VehicleAlert[] | null | undefined,
): { tone: Tone; text: string } | null {
  if (!date) return null;
  const alert = (alerts ?? []).find((a) => a.kind === kind);
  if (alert) return { tone: alertTone(alert.daysLeft, alert.severity), text: alert.label };
  return { tone: "success", text: `Valid till ${formatDate(date)}` };
}

/** A driver's licence as a chip, from the server's licenceStatus / licenceDaysLeft (else from the date). */
export function licenceChip(
  d: { licenceExpiry: string | null; licenceStatus?: string; licenceDaysLeft?: number | null },
  now = new Date(),
): { tone: Tone; text: string } | null {
  if (!d.licenceExpiry) return null;
  const left = d.licenceDaysLeft ?? daysUntil(d.licenceExpiry, now);
  const status = d.licenceStatus ?? (left == null ? "none" : left < 0 ? "expired" : "valid");
  if (status === "expired") return { tone: "danger", text: `Expired ${formatDate(d.licenceExpiry)}` };
  if (status === "expiring")
    return {
      tone: alertTone(left),
      text: `Expires ${daysLeftText(left).toLowerCase()} (${formatDate(d.licenceExpiry)})`,
    };
  return { tone: "success", text: `Valid till ${formatDate(d.licenceExpiry)}` };
}

// ── Money ──

export function rupees(v: unknown): string {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  if (!Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

/** The total of a service record: parts + labour when either is given, else the total typed (the server's rule). */
export function costTotal(parts: number | null, labour: number | null, total: number | null): number | null {
  // as the server: parts + labour when either is given (and not both zero), else the total typed
  const sum = Math.round(((parts ?? 0) + (labour ?? 0)) * 100) / 100;
  if ((parts != null || labour != null) && sum > 0) return sum;
  return total ?? (parts != null || labour != null ? sum : null);
}

/** A number field's value: null when empty, NaN when not a number (the forms show the problem). */
export const numberOrNull = (raw: string): number | null => (raw.trim() === "" ? null : Number(raw));

// ── The dashboard ──

export type CardFilters = { q: string; categoryId: string; status: string; branchId: string };
export const NO_CARD_FILTERS: CardFilters = { q: "", categoryId: "", status: "", branchId: "" };

/** The cards a filter keeps: search by number, name, model, holder or driver; one category, status and branch. */
export function filterCards(cards: VehicleCard[], f: CardFilters): VehicleCard[] {
  const q = f.q.trim().toLowerCase();
  const qPlate = normaliseRegNo(f.q).toLowerCase();
  return cards.filter((c) => {
    if (f.categoryId && String(c.category?.id ?? "") !== f.categoryId) return false;
    if (f.status) {
      // "Inactive / retired" is one choice, as one tile; "In use" counts the overdue ones too (they are out as well)
      const matches =
        f.status === "retired"
          ? c.status === "retired" || c.status === "inactive"
          : f.status === "in_use"
            ? c.status === "in_use" || c.status === "overdue"
            : c.status === f.status;
      if (!matches) return false;
    }
    if (f.branchId && String(c.branch?.id ?? "") !== f.branchId) return false;
    if (!q) return true;
    const hay = [
      c.name,
      c.model,
      c.make,
      c.category?.name,
      c.permanent?.employee?.name,
      c.permanent?.driver?.name,
      c.currentTrip?.employee?.name,
      c.currentTrip?.driver?.name,
      personCode(c.currentTrip?.employee),
      personCode(c.permanent?.employee),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q) || (!!qPlate && normaliseRegNo(c.registrationNo).toLowerCase().includes(qPlate));
  });
}

/** Overdue first, then in use, permanently assigned, available, service, and the grey ones last; by number within. */
const ORDER: Record<VehicleCardStatus, number> = {
  overdue: 0,
  in_use: 1,
  permanent: 2,
  available: 3,
  service: 4,
  inactive: 5,
  retired: 6,
};
export function sortCards(cards: VehicleCard[]): VehicleCard[] {
  return [...cards].sort(
    (a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || a.registrationNo.localeCompare(b.registrationNo),
  );
}

/** A vehicle's dashboard status: the server's own (`availability`) when the list sends it, else from what it knows. */
export function availabilityOf(
  v: Pick<Vehicle, "availability" | "status" | "currentTrip" | "permanent">,
  now = new Date(),
): VehicleCardStatus {
  if (v.availability) return v.availability;
  if (v.status === "retired") return "retired";
  if (v.status === "inactive") return "inactive";
  if (v.status === "under_service" || v.status === "under_maintenance") return "service";
  if (v.currentTrip) return overdueMinutesOf(v.currentTrip, now) > 0 ? "overdue" : "in_use";
  if (v.permanent) return "permanent";
  return "available";
}

/** What a card's quick actions may do now. */
export function cardActions(card: VehicleCard, settings?: Pick<VehicleRules, "allowTempOnPermanent"> | null) {
  const grey = card.status === "retired" || card.status === "inactive";
  const blockedWhy =
    card.status === "service"
      ? "Under service or maintenance: it can be assigned again once the work is completed."
      : grey
        ? "Retired or inactive vehicles cannot be assigned."
        : card.status === "permanent" && !settings?.allowTempOnPermanent
          ? "Permanently assigned: Settings do not allow a temporary booking on top."
          : null;
  return {
    canAssign: !blockedWhy,
    assignWhy: blockedWhy,
    canReturn: !!card.currentTrip && (card.status === "in_use" || card.status === "overdue"),
    canService: !grey && card.status !== "service",
  };
}

// ── The Today timeline (06:00 - 22:00) ──

export const DAY_START_HOUR = 6;
export const DAY_END_HOUR = 22;

/** Where a trip sits on the day's band, in % of the band (clipped to 06:00-22:00); null when it falls outside. */
export function barOf(
  startAt: string,
  endAt: string,
  dayIso: string,
): { left: number; width: number; cutStart: boolean; cutEnd: boolean } | null {
  const day = new Date(`${dayIso}T00:00:00`);
  if (Number.isNaN(day.getTime())) return null;
  const from = new Date(day);
  from.setHours(DAY_START_HOUR, 0, 0, 0);
  const to = new Date(day);
  to.setHours(DAY_END_HOUR, 0, 0, 0);
  const s = asDate(startAt);
  const e = asDate(endAt);
  if (!s || !e) return null;
  const a = Math.max(s.getTime(), from.getTime());
  const b = Math.min(e.getTime(), to.getTime());
  if (b <= a) return null;
  const span = to.getTime() - from.getTime();
  const left = ((a - from.getTime()) / span) * 100;
  // at least a sliver, so a 5-minute errand is still visible
  const width = Math.max(((b - a) / span) * 100, 1.2);
  return {
    left: Math.round(left * 100) / 100,
    width: Math.round(Math.min(width, 100 - left) * 100) / 100,
    cutStart: s.getTime() < from.getTime(),
    cutEnd: e.getTime() > to.getTime(),
  };
}

/** "Now" on the band, in % (null when the day shown is not today or it is outside 06:00-22:00). */
export function nowMark(dayIso: string, now = new Date()): number | null {
  if (todayIso(now) !== dayIso) return null;
  const h = now.getHours() + now.getMinutes() / 60;
  if (h < DAY_START_HOUR || h > DAY_END_HOUR) return null;
  return Math.round(((h - DAY_START_HOUR) / (DAY_END_HOUR - DAY_START_HOUR)) * 10_000) / 100;
}

export const HOURS = Array.from({ length: DAY_END_HOUR - DAY_START_HOUR + 1 }, (_, i) => DAY_START_HOUR + i);
export const hourLabel = (h: number) => `${pad(h)}:00`;

// ── Alerts ──

const ALERT_GROUP_LABEL = { documents: "Document", licences: "Driver licence", service: "Service due" } as const;

/** The alerts list: the most urgent first. */
export function sortAlerts(alerts: VehicleAlert[]): VehicleAlert[] {
  return [...alerts].sort((a, b) => (a.daysLeft ?? 9_999) - (b.daysLeft ?? 9_999));
}

export const alertGroupLabel = (a: VehicleAlert) =>
  a.group
    ? ALERT_GROUP_LABEL[a.group]
    : a.kind.includes("licen")
      ? "Driver licence"
      : a.kind.includes("service")
        ? "Service due"
        : "Document";

// ── The booking form ──

export type TripForm = {
  vehicleId: string;
  employeeId: string;
  driverId: string;
  start: string;
  end: string;
  purpose: string;
  destination: string;
  startOdometer: string;
  notes: string;
};

/** The booking form's problems (keyed by field); empty when it can be sent. The server checks the overlap itself. */
export function tripProblems(
  f: TripForm,
  settings: Pick<VehicleRules, "maxTripHours" | "requirePurpose" | "bookingDaysAhead"> | null | undefined,
  now = new Date(),
): Partial<Record<keyof TripForm, string>> {
  const out: Partial<Record<keyof TripForm, string>> = {};
  if (!f.employeeId) out.employeeId = "Choose the employee.";
  const s = f.start ? new Date(f.start) : null;
  const e = f.end ? new Date(f.end) : null;
  if (!s || Number.isNaN(s.getTime())) out.start = "Enter when it starts.";
  if (!e || Number.isNaN(e.getTime())) out.end = "Enter the expected return.";
  if (s && e && !out.start && !out.end) {
    if (e <= s) out.end = "The return must be after the start.";
    else if (settings?.maxTripHours && (e.getTime() - s.getTime()) / 3_600_000 > settings.maxTripHours)
      out.end = `A booking may last at most ${settings.maxTripHours} hours (Settings).`;
    if (settings?.bookingDaysAhead != null && !out.start) {
      const limit = new Date(now);
      limit.setDate(limit.getDate() + settings.bookingDaysAhead);
      limit.setHours(23, 59, 59, 999);
      if (s > limit) out.start = `Bookings may start at most ${settings.bookingDaysAhead} days ahead (Settings).`;
    }
  }
  if (!f.vehicleId) out.vehicleId = "Choose a free vehicle.";
  if ((settings?.requirePurpose ?? true) && !f.purpose.trim()) out.purpose = "Enter the purpose.";
  if (f.startOdometer.trim() && !(Number(f.startOdometer) >= 0)) out.startOdometer = "Enter a reading in km.";
  return out;
}

// ── Reports ──

export type ReportFilterKey =
  | "at"
  | "date"
  | "range"
  | "category"
  | "status"
  | "employee"
  | "assignmentType"
  | "maintenanceStatus"
  | "branch"
  | "groupBy";

export const REPORTS: { kind: ReportKind; label: string; hint: string; filters: ReportFilterKey[] }[] = [
  {
    kind: "availability",
    label: "Vehicle availability",
    hint: "Every vehicle and where it was at a moment you choose.",
    filters: ["at", "category", "status", "branch"],
  },
  {
    kind: "daily_usage",
    label: "Daily usage",
    hint: "Trips day by day: how many, how long, how far.",
    filters: ["range", "category", "branch"],
  },
  {
    kind: "employee_usage",
    label: "Employee-wise usage",
    hint: "Who used the vehicles, how often and for how long.",
    filters: ["range", "employee", "category", "branch"],
  },
  {
    kind: "assignment_history",
    label: "Assignment history",
    hint: "Temporary trips and permanent assignments with their dates.",
    filters: ["range", "assignmentType", "employee", "category", "branch"],
  },
  {
    kind: "service_history",
    label: "Service history",
    hint: "Every service, repair and inspection with its cost.",
    filters: ["range", "maintenanceStatus", "category", "branch"],
  },
  {
    kind: "maintenance_expenses",
    label: "Maintenance expenses",
    hint: "What the upkeep cost, by vehicle, category or month.",
    filters: ["range", "groupBy", "maintenanceStatus", "category", "branch"],
  },
];

export const reportMeta = (kind: string) => REPORTS.find((r) => r.kind === kind) ?? REPORTS[0];

/** The first day a report covers when none is chosen (as the server: today for daily usage, 1 January for the service
 *  reports, the 1st of the month for the rest). */
export function defaultReportFrom(kind: ReportKind, now = new Date()): string {
  const today = todayIso(now);
  if (kind === "daily_usage") return today;
  if (kind === "service_history" || kind === "maintenance_expenses") return `${today.slice(0, 4)}-01-01`;
  return `${today.slice(0, 8)}01`;
}

const NUMERIC_TYPES = new Set(["integer", "number", "currency", "money", "percent", "hours", "minutes", "duration"]);

/** The type a column reads as: the server's (reporting/types.py), else by its name (…Cost / …At / …Date). */
function columnType(column: ReportColumn, value: unknown): string {
  if (column.type) return column.type;
  const key = column.key.toLowerCase();
  if (/(cost|amount|expense|total)$/.test(key) && !/count|trips|km|hours/.test(key)) return "currency";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(value)) return "datetime";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return "date";
  return typeof value === "number" ? "number" : "text";
}

/** How a report cell reads, in the HRMS way (₹ with Indian grouping, 28 Nov 2026, "2 h 5 min"). */
export function cellText(column: ReportColumn, value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    return String(o.label ?? o.name ?? o.registrationNo ?? JSON.stringify(value));
  }
  const n = typeof value === "number" ? value : Number(value);
  switch (columnType(column, value)) {
    case "currency":
    case "money":
      return rupees(value);
    case "datetime":
      return formatWhen(String(value).replace(" ", "T"));
    case "date":
      return formatDate(String(value));
    case "integer":
      return Number.isFinite(n) ? Math.round(n).toLocaleString("en-IN") : String(value);
    case "number":
    case "hours":
      return Number.isFinite(n) ? n.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : String(value);
    case "percent":
      return Number.isFinite(n) ? `${n.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%` : String(value);
    case "minutes":
    case "duration":
      return Number.isFinite(n) ? durationText(n) : String(value);
    default:
      return String(value);
  }
}

export const isNumericColumn = (column: ReportColumn, sample: unknown) => NUMERIC_TYPES.has(columnType(column, sample));

// ── Settings ──

export const SETTINGS_SECTIONS = [
  { value: "categories", label: "Categories" },
  { value: "rules", label: "Assignment rules" },
  { value: "alerts", label: "Alerts" },
  { value: "intervals", label: "Service intervals" },
  { value: "notifications", label: "Notifications" },
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["value"];

/** The settings form's problems (keyed by field). */
export function settingsProblems(s: VehicleSettings): Partial<Record<keyof VehicleSettings, string>> {
  const out: Partial<Record<keyof VehicleSettings, string>> = {};
  const whole = (n: number | null, min: number, max: number) =>
    n != null && Number.isInteger(n) && n >= min && n <= max;
  if (s.maxTripHours != null && !whole(s.maxTripHours, 1, 24 * 366))
    out.maxTripHours = "Between 1 and 8,784 hours, or empty for no limit.";
  if (!whole(s.overdueGraceMinutes, 0, 1440)) out.overdueGraceMinutes = "Between 0 and 1,440 minutes.";
  if (!whole(s.bookingDaysAhead, 0, 366)) out.bookingDaysAhead = "Between 0 and 366 days.";
  if (!whole(s.documentAlertDays, 0, 366)) out.documentAlertDays = "Between 0 and 366 days.";
  if (!whole(s.licenceAlertDays, 0, 366)) out.licenceAlertDays = "Between 0 and 366 days.";
  if (!whole(s.serviceAlertDays, 0, 366)) out.serviceAlertDays = "Between 0 and 366 days.";
  if (!whole(s.serviceAlertKm, 0, 100_000)) out.serviceAlertKm = "Between 0 and 1,00,000 km.";
  const emails = s.notifyEmails.split(/[,;\s]+/).filter(Boolean);
  if (s.notifyOverdueEmail && emails.length === 0) out.notifyEmails = "Enter at least one email address.";
  else if (emails.some((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))
    out.notifyEmails = "One or more addresses do not look like email addresses.";
  else if (emails.length > 20) out.notifyEmails = "At most 20 addresses.";
  return out;
}
