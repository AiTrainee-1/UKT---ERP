// The Contractor Employees page without React: its tabs and address, who may change it, the dates, the list filters and
// the requests they make, how a worker's device enrolment and day read, the worker and contractor forms (their checks and
// the bodies they send) and the month calendar of the detail drawer. Everything here is unit-tested in logic.test.ts; the
// components only wire it to the hooks and the DOM.
//
// Owner 2026-12-01: contract workers are NOT employees. The page registers contractors and their workers, enrols the
// workers on the biometric devices (the SYSTEM gives the device user id, 900001 and up) and shows headcount and daily
// PRESENT / ABSENT only: any punch that day = present, no punch = absent. No hours, late, shifts, OT or pay.

import type {
  ContractDayStatus,
  ContractPresenceDay,
  ContractPresenceFilters,
  ContractPresenceRow,
  ContractRef,
  ContractWorker,
  ContractWorkerFilters,
  ContractWorkerInput,
  Contractor,
  ContractorInput,
  PermissionLevel,
} from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";

export { errorText } from "../factory-employees/logic";

// ── the page ──

/** The address the owner gave (kept exactly), and the plain one that redirects to it. */
export const PAGE_PATH = "/hr/Contracters-emp";
export const LEGACY_PATH = "/hr/contractor-employees";
/** The permission key (Account Management -> Roles & Permissions -> Employees -> Contractor Employees). */
export const PAGE_KEY = "employees.contract";

/** ONE row of tabs (owner rule): each section on its own tab, nothing stacked or nested. */
export const TABS = ["overview", "workers", "contractors", "presence"] as const;
export type Tab = (typeof TABS)[number];

export const TAB_LABEL: Record<Tab, string> = {
  overview: "Overview",
  workers: "Contract Employees",
  contractors: "Contractors",
  presence: "Daily Presence",
};

/** Each tab's own key (Account Management -> Roles & Permissions -> Employees -> Contractor Employees); an unset tab
 *  follows the page. */
export const TAB_KEY: Record<Tab, string> = {
  overview: "employees.contract.overview",
  workers: "employees.contract.workers",
  contractors: "employees.contract.contractors",
  presence: "employees.contract.presence",
};

export const isTab = (v: unknown): v is Tab => (TABS as readonly unknown[]).includes(v);

/** The tab an address asks for (?tab=presence), else the Overview. */
export const asTab = (v: string | null | undefined): Tab => (isTab(v) ? v : "overview");

/** The address state: the tab and the day the Overview and Daily Presence show ("" = today). */
export const URL_DEFAULTS = { tab: "overview", date: "" };

export type Rights = {
  /** Add and edit workers, enrol / unenrol them, mark them as left (the Contract Employees tab at Edit). */
  editWorkers: boolean;
  /** Add, edit, deactivate and activate contractors (the Contractors tab at Edit). */
  editContractors: boolean;
  /** Open a worker's details and month (they are read through the Contract Employees tab's API). */
  openWorkers: boolean;
};

/** What this login may do, from each tab's own key (an unset tab follows the page, employees.contract). */
export function rightsFor(level: (key: string) => PermissionLevel): Rights {
  return {
    editWorkers: level(TAB_KEY.workers) === "edit",
    editContractors: level(TAB_KEY.contractors) === "edit",
    openWorkers: level(TAB_KEY.workers) !== "hidden",
  };
}

// ── dates (the factory's day: India time) ──

export function todayIst(now: Date = new Date()): string {
  return new Date(now.getTime() + (5 * 60 + 30) * 60_000).toISOString().slice(0, 10);
}

export function isIsoDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** The day the page shows: the address's when it is a real date, else today. */
export const dayOrToday = (asked: string, today: string): string => (isIsoDate(asked) ? asked : today);

const utc = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
};
const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const WEEKDAY = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** "1 Dec 2026" for "2026-12-01" (as written, never shifted by the browser's zone); "" for nothing. */
export const longDate = (iso: string | null | undefined): string => (iso && isIsoDate(iso) ? DAY.format(utc(iso)) : "");

/** "Tue, 1 Dec 2026". */
export const dayTitle = (iso: string): string =>
  isIsoDate(iso) ? `${WEEKDAY.format(utc(iso))}, ${DAY.format(utc(iso))}` : iso;

/** "2026-12" of "2026-12-01". */
export const monthOf = (iso: string): string => iso.slice(0, 7);

/** "December 2026" of "2026-12". */
export const monthTitle = (month: string): string =>
  /^\d{4}-\d{2}$/.test(month) ? MONTH.format(utc(`${month}-01`)) : month;

/** The month `delta` months from `month` ("2026-12", 1 -> "2027-01"). */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "08:12" of a punch: "08:12:40", "8:12" or a date-time ("2026-12-01T08:12:40+05:30", read as written). "" for none. */
export function timeText(value: string | null | undefined): string {
  if (!value) return "";
  const m = /(?:T|\s|^)(\d{1,2}):(\d{2})/.exec(value);
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : "";
}

/** "1 Dec 2026, 08:12" of a date-time; the date alone when it has no time. */
export function stampText(value: string | null | undefined): string {
  if (!value) return "";
  const day = longDate(value.slice(0, 10));
  const time = value.length > 10 ? timeText(value.slice(10)) : "";
  return [day, time].filter(Boolean).join(", ");
}

// ── chips: the device and the day ──

export type Chip = { label: string; tone: Tone; title?: string };

export type Enrolment = "on_device" | "waiting" | "not_enrolled";

/** On the device and punching / ticked as enrolled but no punch yet / not enrolled at all. */
export function enrolmentOf(w: Pick<ContractWorker, "enrolled" | "firstPunchAt">): Enrolment {
  if (w.firstPunchAt) return "on_device";
  return w.enrolled ? "waiting" : "not_enrolled";
}

export function enrolmentChip(w: Pick<ContractWorker, "enrolled" | "firstPunchAt" | "status">): Chip {
  switch (enrolmentOf(w)) {
    case "on_device":
      return { label: "On device", tone: "success", title: `First punch ${stampText(w.firstPunchAt)}` };
    case "waiting":
      return {
        label: "No punch yet",
        tone: "warning",
        title: "Ticked as enrolled, but no punch has come from this number yet",
      };
    default:
      return {
        label: "Not enrolled",
        tone: w.status === "left" ? "neutral" : "caution",
        title: "Enrol the device user id on a biometric device, then tick it here",
      };
  }
}

export const DAY_LABEL: Record<ContractDayStatus, string> = {
  present: "Present",
  absent: "Absent",
  not_joined: "Not joined",
  left: "Left",
};

export const DAY_TONE: Record<ContractDayStatus, Tone> = {
  present: "success",
  absent: "danger",
  not_joined: "neutral",
  left: "neutral",
};

/** "Present 08:12" / "Absent" / "Not joined" / "Left". */
export function dayChip(day: { status: ContractDayStatus; firstPunch: string | null }): Chip {
  const time = day.status === "present" ? timeText(day.firstPunch) : "";
  return {
    label: time ? `${DAY_LABEL[day.status]} ${time}` : DAY_LABEL[day.status],
    tone: DAY_TONE[day.status],
    title: time ? `First punch at ${time}` : undefined,
  };
}

/** The words HR is shown after adding a worker (owner 2026-12-01). */
export const enrolMessage = (deviceUserId: string): string => `Enrol this number on the device: ${deviceUserId}`;

/** "62%" of present out of registered; "—" when nobody is registered. */
export function presentRate(present: number, registered: number): string {
  if (registered <= 0) return "—";
  return `${Math.round((present / registered) * 100)}%`;
}

// ── the worker list's filters ──

export const ALL = "all";

export type WorkerStatusFilter = "active" | "left" | "all";
export type EnrolFilter = "all" | "yes" | "no" | "never_punched";
export type TodayFilter = "all" | "present" | "absent";

export type WorkerFilters = {
  search: string;
  /** A contractor's id as text, or "all". */
  contractorId: string;
  unitId: string;
  status: WorkerStatusFilter;
  enrolled: EnrolFilter;
  today: TodayFilter;
};

/** Active workers by default: the working roster (leavers stay one dropdown away). */
export const NO_WORKER_FILTERS: WorkerFilters = {
  search: "",
  contractorId: ALL,
  unitId: ALL,
  status: "active",
  enrolled: ALL,
  today: ALL,
};

export const ENROL_FILTER_LABEL: Record<EnrolFilter, string> = {
  all: "Any enrolment",
  yes: "Enrolled",
  no: "Not enrolled",
  never_punched: "Enrolled, no punch yet",
};

export const TODAY_FILTER_LABEL: Record<TodayFilter, string> = {
  all: "Present or absent",
  present: "Present today",
  absent: "Absent today",
};

export const STATUS_FILTER_LABEL: Record<WorkerStatusFilter, string> = {
  active: "Active",
  left: "Left",
  all: "Active and left",
};

export const isWorkerStatusFilter = (v: unknown): v is WorkerStatusFilter =>
  v === "active" || v === "left" || v === "all";
export const isEnrolFilter = (v: unknown): v is EnrolFilter =>
  v === "all" || v === "yes" || v === "no" || v === "never_punched";
export const isTodayFilter = (v: unknown): v is TodayFilter => v === "all" || v === "present" || v === "absent";

const idOf = (v: string): number | undefined => (v !== ALL && /^\d+$/.test(v) ? Number(v) : undefined);

/** The worker list's request: "all" filters and a blank search are left out. `search` is the debounced text. */
export function workerRequest(f: WorkerFilters, search: string, page: number, pageSize: number): ContractWorkerFilters {
  return {
    ...(search.trim() ? { q: search.trim() } : {}),
    ...(idOf(f.contractorId) ? { contractorId: idOf(f.contractorId) } : {}),
    ...(idOf(f.unitId) ? { unitId: idOf(f.unitId) } : {}),
    ...(f.status !== "all" ? { status: f.status } : {}),
    ...(f.enrolled !== "all" ? { enrolled: f.enrolled } : {}),
    ...(f.today !== "all" ? { today: f.today } : {}),
    page,
    pageSize,
  };
}

/** Anything narrowed beyond the default (active, everyone)? */
export function workerFiltersActive(f: WorkerFilters): boolean {
  return (
    f.search.trim() !== "" ||
    f.contractorId !== ALL ||
    f.unitId !== ALL ||
    f.status !== "active" ||
    f.enrolled !== ALL ||
    f.today !== ALL
  );
}

// ── the Daily Presence filters ──

export type PresenceStatusFilter = "all" | "present" | "absent";

export type PresenceFilters = {
  search: string;
  contractorId: string;
  unitId: string;
  status: PresenceStatusFilter;
};

export const NO_PRESENCE_FILTERS: PresenceFilters = { search: "", contractorId: ALL, unitId: ALL, status: ALL };

export const isPresenceStatus = (v: unknown): v is PresenceStatusFilter =>
  v === "all" || v === "present" || v === "absent";

export function presenceRequest(date: string, f: PresenceFilters): ContractPresenceFilters {
  return {
    date,
    ...(idOf(f.unitId) ? { unitId: idOf(f.unitId) } : {}),
    ...(idOf(f.contractorId) ? { contractorId: idOf(f.contractorId) } : {}),
    ...(f.status !== "all" ? { status: f.status } : {}),
  };
}

/** The day's rows matching the search (name, code or device id) and the status (also when the server sent them all). */
export function filterPresence(rows: readonly ContractPresenceRow[], f: PresenceFilters): ContractPresenceRow[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter((r) => {
    if (f.status !== "all" && r.status !== f.status) return false;
    if (!q) return true;
    return [r.name, r.code, r.deviceUserId].some((v) => v.toLowerCase().includes(q));
  });
}

/** Present first (earliest punch first), then absent, then the rest, each by name. */
export function sortPresence(rows: readonly ContractPresenceRow[]): ContractPresenceRow[] {
  const rank: Record<ContractDayStatus, number> = { present: 0, absent: 1, not_joined: 2, left: 3 };
  return [...rows].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (a.status === "present" ? timeText(a.firstPunch).localeCompare(timeText(b.firstPunch)) : 0) ||
      a.name.localeCompare(b.name),
  );
}

// ── units and contractors as choices ──

export type Option = { value: string; label: string };

/** The units to choose from: the branch list when this login may read it, else the units the data names. */
export function unitOptions(
  branches: readonly { id: number; name: string }[] | undefined,
  fromData: readonly (ContractRef | null)[],
): Option[] {
  const seen = new Map<number, string>();
  for (const b of branches ?? []) seen.set(b.id, b.name);
  for (const u of fromData) if (u && u.id && !seen.has(u.id)) seen.set(u.id, u.name || `Unit ${u.id}`);
  return [...seen.entries()]
    .map(([id, name]) => ({ value: String(id), label: name }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Active contractors (by name), for a form; `keep` (a worker's own contractor) stays even when inactive. */
export function contractorOptions(
  rows: readonly Pick<Contractor, "id" | "name" | "status">[],
  keep?: number | null,
): Option[] {
  return [...rows]
    .filter((c) => c.status === "active" || c.id === keep)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ value: String(c.id), label: c.status === "active" ? c.name : `${c.name} (inactive)` }));
}

export type ContractorStatusFilter = "active" | "inactive" | "all";

export const isContractorStatus = (v: unknown): v is ContractorStatusFilter =>
  v === "active" || v === "inactive" || v === "all";

/** The contractors matching the search (name, firm, contact, phone, GSTIN) and the status, by name. */
export function filterContractors(
  rows: readonly Contractor[],
  search: string,
  status: ContractorStatusFilter,
): Contractor[] {
  const q = search.trim().toLowerCase();
  return rows
    .filter((c) => status === "all" || c.status === status)
    .filter(
      (c) =>
        !q || [c.name, c.firmName, c.contactPerson, c.phone, c.gstin].some((v) => (v ?? "").toLowerCase().includes(q)),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** "HO, Unit 2" of a contractor's units (names looked up when the server sent only ids). */
export function unitsText(units: readonly ContractRef[], names?: ReadonlyMap<number, string>): string {
  return units.map((u) => u.name || names?.get(u.id) || `Unit ${u.id}`).join(", ");
}

// ── the worker form ──

export const GENDERS: readonly Option[] = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "other", label: "Other" },
];

/** The server's own list (lookups.idProofTypes): the type is stored as written. */
export const ID_PROOF_TYPES: readonly string[] = [
  "Aadhaar",
  "Voter ID",
  "PAN",
  "Driving Licence",
  "Ration Card",
  "Passport",
  "Other",
];

/** The ID proof types to offer: the server's, else the known list; a worker's own (older) type always stays. */
export function idProofOptions(fromServer: readonly string[] | undefined, keep?: string | null): string[] {
  const list = fromServer && fromServer.length ? [...fromServer] : [...ID_PROOF_TYPES];
  if (keep && !list.some((t) => t.toLowerCase() === keep.toLowerCase())) list.push(keep);
  return list;
}

export const genderLabel = (v: string | null | undefined): string =>
  GENDERS.find((g) => g.value === (v ?? "").toLowerCase())?.label ?? (v || "");

export type WorkerForm = {
  name: string;
  phone: string;
  gender: string;
  contractorId: string;
  unitId: string;
  workType: string;
  joiningDate: string;
  idProofType: string;
  /** Typed only: the server never sends the number back unmasked, so an edit leaves this blank unless it is retyped. */
  idProofNumber: string;
  notes: string;
};

export type WorkerField = keyof WorkerForm;

export function emptyWorkerForm(defaults: { contractorId?: string; unitId?: string; today: string }): WorkerForm {
  return {
    name: "",
    phone: "",
    gender: "",
    contractorId: defaults.contractorId && defaults.contractorId !== ALL ? defaults.contractorId : "",
    unitId: defaults.unitId && defaults.unitId !== ALL ? defaults.unitId : "",
    workType: "",
    joiningDate: defaults.today,
    idProofType: "",
    idProofNumber: "",
    notes: "",
  };
}

export function workerFormFrom(w: ContractWorker): WorkerForm {
  return {
    name: w.name,
    phone: w.phone ?? "",
    gender: (w.gender ?? "").toLowerCase(),
    contractorId: w.contractor?.id ? String(w.contractor.id) : "",
    unitId: w.unit?.id ? String(w.unit.id) : "",
    workType: w.workType ?? "",
    joiningDate: w.joiningDate ?? "",
    idProofType: w.idProofType ?? "",
    idProofNumber: "",
    notes: w.notes ?? "",
  };
}

const digits = (s: string) => s.replace(/\D/g, "");

/** A phone number as the server takes it: 6 to 15 digits, written with digits, +, -, spaces and brackets only. */
export function phoneProblem(phone: string): string | null {
  const text = phone.trim();
  if (!text) return null;
  const n = digits(text).length;
  return n >= 6 && n <= 15 && !/[^0-9+\-\s()]/.test(text) ? null : "Enter a valid phone number.";
}

/** The ID proof number for its type: Aadhaar 12 digits, PAN ABCDE1234F; others as written (4 characters at least). */
export function idProofProblem(type: string, number: string): string | null {
  const n = number.replace(/\s+/g, "").toUpperCase();
  const t = type.toLowerCase();
  if (!n) return null;
  if (n.length > 40) return "The number is too long.";
  if (t === "aadhaar") return /^\d{12}$/.test(n) ? null : "An Aadhaar number has 12 digits.";
  if (t === "pan") return /^[A-Z]{5}\d{4}[A-Z]$/.test(n) ? null : "A PAN looks like ABCDE1234F.";
  return n.length >= 4 ? null : "Enter the whole number.";
}

/** What is wrong with the form, one sentence per field (empty when it can be saved). */
export function workerProblems(
  f: WorkerForm,
  opts: { needsUnit: boolean; editing: boolean; hadIdProof?: boolean },
): Partial<Record<WorkerField, string>> {
  const out: Partial<Record<WorkerField, string>> = {};
  if (!f.name.trim()) out.name = "Enter the worker's name.";
  else if (f.name.trim().length > 120) out.name = "The name is too long: 120 characters at most.";
  const phone = phoneProblem(f.phone);
  if (phone) out.phone = phone;
  if (!f.contractorId) out.contractorId = "Choose the contractor.";
  if (opts.needsUnit && !f.unitId) out.unitId = "Choose the unit.";
  if (!f.joiningDate) out.joiningDate = "Enter the joining date.";
  else if (!isIsoDate(f.joiningDate)) out.joiningDate = "Enter a real date.";
  if (f.idProofNumber.trim() && !f.idProofType) out.idProofType = "Choose what the ID proof is.";
  else if (f.idProofType && !f.idProofNumber.trim() && !(opts.editing && opts.hadIdProof))
    out.idProofNumber = "Enter the ID proof number, or clear the type.";
  else {
    const id = idProofProblem(f.idProofType, f.idProofNumber);
    if (id) out.idProofNumber = id;
  }
  return out;
}

export const WORKER_FIELD_ORDER: readonly WorkerField[] = [
  "name",
  "phone",
  "gender",
  "contractorId",
  "unitId",
  "workType",
  "joiningDate",
  "idProofType",
  "idProofNumber",
  "notes",
];

export const firstProblemField = <F extends string>(
  problems: Partial<Record<F, string>>,
  order: readonly F[],
): F | null => order.find((f) => problems[f]) ?? null;

const cleanId = (n: string) => n.replace(/\s+/g, "").toUpperCase();

/** The create body. A branch login's own unit is used when the form has none (the picker is not shown to it). */
export function workerCreateBody(f: WorkerForm, ownUnitId: number | null): ContractWorkerInput {
  const unit = f.unitId ? Number(f.unitId) : ownUnitId;
  return {
    name: f.name.trim(),
    ...(f.phone.trim() ? { phone: f.phone.trim() } : {}),
    ...(f.gender ? { gender: f.gender } : {}),
    contractorId: Number(f.contractorId),
    ...(unit ? { unitId: unit } : {}),
    ...(f.workType.trim() ? { workType: f.workType.trim() } : {}),
    joiningDate: f.joiningDate,
    ...(f.idProofType && f.idProofNumber.trim()
      ? { idProofType: f.idProofType, idProofNumber: cleanId(f.idProofNumber) }
      : {}),
    ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
  };
}

/** Only what changed (null = nothing changed). The ID proof is sent when its number was retyped, or its type cleared. */
export function workerPatchBody(f: WorkerForm, original: ContractWorker): ContractWorkerInput | null {
  const was = workerFormFrom(original);
  const body: ContractWorkerInput = {};
  if (f.name.trim() !== was.name.trim()) body.name = f.name.trim();
  if (f.phone.trim() !== was.phone.trim()) body.phone = f.phone.trim();
  if (f.gender !== was.gender) body.gender = f.gender;
  if (f.contractorId !== was.contractorId && f.contractorId) body.contractorId = Number(f.contractorId);
  if (f.unitId !== was.unitId && f.unitId) body.unitId = Number(f.unitId);
  if (f.workType.trim() !== was.workType.trim()) body.workType = f.workType.trim();
  if (f.joiningDate !== was.joiningDate) body.joiningDate = f.joiningDate;
  if (f.idProofNumber.trim()) {
    body.idProofType = f.idProofType;
    body.idProofNumber = cleanId(f.idProofNumber);
  } else if (f.idProofType !== was.idProofType) {
    body.idProofType = f.idProofType;
    if (!f.idProofType) body.idProofNumber = "";
  }
  if (f.notes.trim() !== was.notes.trim()) body.notes = f.notes.trim();
  return Object.keys(body).length ? body : null;
}

// ── the contractor form ──

export type ContractorForm = {
  name: string;
  firmName: string;
  contactPerson: string;
  phone: string;
  email: string;
  gstin: string;
  address: string;
  unitIds: number[];
  notes: string;
};

export type ContractorField = keyof ContractorForm;

export const CONTRACTOR_FIELD_ORDER: readonly ContractorField[] = [
  "name",
  "firmName",
  "contactPerson",
  "phone",
  "email",
  "gstin",
  "address",
  "unitIds",
  "notes",
];

export function emptyContractorForm(ownUnitId: number | null): ContractorForm {
  return {
    name: "",
    firmName: "",
    contactPerson: "",
    phone: "",
    email: "",
    gstin: "",
    address: "",
    unitIds: ownUnitId ? [ownUnitId] : [],
    notes: "",
  };
}

export function contractorFormFrom(c: Contractor): ContractorForm {
  return {
    name: c.name,
    firmName: c.firmName ?? "",
    contactPerson: c.contactPerson ?? "",
    phone: c.phone ?? "",
    email: c.email ?? "",
    gstin: c.gstin ?? "",
    address: c.address ?? "",
    unitIds: c.units.map((u) => u.id).filter((id) => id > 0),
    notes: c.notes ?? "",
  };
}

/** A GSTIN as the server takes it: 15 letters and digits, starting with the 2-digit state code. */
export const isGstin = (v: string): boolean => /^\d{2}[A-Z0-9]{13}$/.test(v.replace(/\s+/g, "").toUpperCase());

export function contractorProblems(f: ContractorForm): Partial<Record<ContractorField, string>> {
  const out: Partial<Record<ContractorField, string>> = {};
  if (!f.name.trim()) out.name = "Enter the contractor's name.";
  else if (f.name.trim().length > 120) out.name = "The name is too long: 120 characters at most.";
  const phone = phoneProblem(f.phone);
  if (phone) out.phone = phone;
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) out.email = "Enter a valid email address.";
  if (f.gstin.trim() && !isGstin(f.gstin))
    out.gstin = "A GSTIN is 15 letters and digits, starting with the 2-digit state code.";
  return out;
}

export function contractorBody(f: ContractorForm): ContractorInput {
  return {
    name: f.name.trim(),
    firmName: f.firmName.trim(),
    contactPerson: f.contactPerson.trim(),
    phone: f.phone.trim(),
    email: f.email.trim(),
    gstin: f.gstin.replace(/\s+/g, "").toUpperCase(),
    address: f.address.trim(),
    unitIds: [...f.unitIds].sort((a, b) => a - b),
    notes: f.notes.trim(),
  };
}

/** Only what changed (null = nothing). */
export function contractorPatchBody(f: ContractorForm, original: Contractor): ContractorInput | null {
  const now = contractorBody(f);
  const was = contractorBody(contractorFormFrom(original));
  const body: ContractorInput = {};
  for (const key of Object.keys(now) as (keyof ContractorInput)[]) {
    if (JSON.stringify(now[key]) !== JSON.stringify(was[key])) (body as Record<string, unknown>)[key] = now[key];
  }
  return Object.keys(body).length ? body : null;
}

export const toggleUnit = (ids: readonly number[], id: number): number[] =>
  ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];

// ── the month calendar of the detail drawer ──

/** future: after today; none: the server has no row (a day before the nightly job ran). */
export type CellStatus = ContractDayStatus | "future" | "none";

export type CalendarCell =
  | { kind: "blank"; key: string }
  | {
      kind: "day";
      key: string;
      date: string;
      day: number;
      status: CellStatus;
      firstPunch: string | null;
      lastPunch: string | null;
      punchCount: number;
      today: boolean;
    };

/**
 * The month as weeks starting on Monday: the days the server sent with their status, days after today as "future", and
 * the worker's days before joining / after leaving as such even when the server sent nothing for them.
 */
export function monthGrid(
  month: string,
  days: readonly ContractPresenceDay[],
  opts: { today: string; joiningDate?: string | null; leftOn?: string | null },
): CalendarCell[] {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7; // Monday = 0
  const byDate = new Map(days.map((d) => [d.date, d]));
  const cells: CalendarCell[] = [];
  for (let i = 0; i < lead; i++) cells.push({ kind: "blank", key: `lead-${i}` });
  for (let d = 1; d <= length; d++) {
    const date = `${month}-${String(d).padStart(2, "0")}`;
    const row = byDate.get(date);
    let status: CellStatus;
    if (date > opts.today || row?.status === "upcoming") status = "future";
    else if (opts.joiningDate && date < opts.joiningDate) status = "not_joined";
    else if (opts.leftOn && date > opts.leftOn) status = "left";
    else if (row) status = row.status as ContractDayStatus;
    else status = "none";
    cells.push({
      kind: "day",
      key: date,
      date,
      day: d,
      status,
      firstPunch: row?.firstPunch ?? null,
      lastPunch: row?.lastPunch ?? null,
      punchCount: row?.punchCount ?? 0,
      today: date === opts.today,
    });
  }
  while (cells.length % 7 !== 0) cells.push({ kind: "blank", key: `tail-${cells.length}` });
  return cells;
}

/** The month's present and absent days (as the calendar shows them). */
export function monthCounts(cells: readonly CalendarCell[]): { present: number; absent: number } {
  let present = 0;
  let absent = 0;
  for (const c of cells) {
    if (c.kind !== "day") continue;
    if (c.status === "present") present++;
    else if (c.status === "absent") absent++;
  }
  return { present, absent };
}

/** One sentence for a calendar day (its hover text and accessible name). */
export function cellTitle(c: Extract<CalendarCell, { kind: "day" }>): string {
  const day = dayTitle(c.date);
  switch (c.status) {
    case "present": {
      const from = timeText(c.firstPunch);
      const to = timeText(c.lastPunch);
      const span = from && to && to !== from ? `, ${from} to ${to}` : from ? `, first punch ${from}` : "";
      const n = c.punchCount ? ` (${c.punchCount} punch${c.punchCount === 1 ? "" : "es"})` : "";
      return `${day}: present${span}${n}`;
    }
    case "absent":
      return `${day}: absent, no punch`;
    case "not_joined":
      return `${day}: before joining`;
    case "left":
      return `${day}: after leaving`;
    case "future":
      return `${day}: not yet`;
    default:
      return `${day}: nothing recorded`;
  }
}

/** "3 workers" / "1 worker". */
export const workers = (n: number): string => `${n} worker${n === 1 ? "" : "s"}`;

/** "Showing 1–10 of 42". */
export function showingText(page: number, pageSize: number, total: number): string {
  if (total === 0) return "Nobody to show";
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return `Showing ${from}–${to} of ${total}`;
}
