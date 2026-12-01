// contract-workforce: hooks/types for Employees -> Contractor Employees (/hr/Contracters-emp, owner brief 2026-12-01), see
// ./index.ts.
//
// Contractors, their workers (who are NOT employees: no payroll, attendance engine, leave or apps), the workers' biometric
// enrolment, and HEADCOUNT + daily PRESENT / ABSENT only (any punch that day = present). The server
// (backend/api/contract_workforce*, permission key `employees.contract`, branch-scoped by unit, errors {error, code}) answers:
//
//   GET    /api/contract-workforce/summary?date=        {date, registered, present, absent, notEnrolled,
//                                                        enrolledNeverPunched, byContractor[], byUnit[], contractors, asOf}
//   GET    /api/contract-workforce/contractors          the contractors (workerCount, activeCount, presentToday)
//   POST   /api/contract-workforce/contractors          a new contractor -> the row
//   GET    /api/contract-workforce/contractors/<id>     one contractor
//   PATCH  /api/contract-workforce/contractors/<id>     a change (also {status: "active"} to bring one back)
//   DELETE /api/contract-workforce/contractors/<id>     deactivates (never deletes)
//   GET    /api/contract-workforce/workers?q=&contractorId=&unitId=&status=&enrolled=&today=&page=&pageSize=
//   POST   /api/contract-workforce/workers              a new worker -> the row, with the device user id the SYSTEM gave
//   GET    /api/contract-workforce/workers/<id>         one worker
//   PATCH  /api/contract-workforce/workers/<id>         a change (the device user id never changes)
//   POST   /api/contract-workforce/workers/<id>/leave   {leftOn}
//   POST   /api/contract-workforce/workers/<id>/enrol   {deviceId|null, enrolled}
//   GET    /api/contract-workforce/workers/<id>/presence?month=YYYY-MM   {days: [{date, status, firstPunch, lastPunch, punchCount}]}
//   GET    /api/contract-workforce/presence?date=&unitId=&contractorId=&status=   the day's list + counts
//   GET    /api/contract-workforce/export?date=&...     the day's presence as an Excel file
//   GET    /api/contract-workforce/devices              the devices to pick when enrolling {id, label, unit}
//   GET    /api/contract-workforce/lookups              the pickers: contractors {id, name, status}, units, devices, work
//                                                        types, ID proof types, genders, deviceIdStart (page key only, so a
//                                                        role without the Contractors tab still gets the contractor list)
//
// Each tab has its own permission key (employees.contract.overview / .workers / .contractors / .presence) and API prefix.
//
// The readers below are forgiving about envelopes ({results}, {rows}, {workers}, a bare array...) and about a few names
// (a contractor as {id, name} or as contractorId + contractorName), so a small difference in the backend's first cut does
// not blank the page. ID proof numbers only ever arrive MASKED (last 4 digits).
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";

export const CONTRACT_API = "/api/contract-workforce";

// ── shapes ──

export type ContractRef = { id: number; name: string };

/** A worker's day: present (any punch), absent, not joined yet (before the joining date), or left (after leaving). */
export type ContractDayStatus = "present" | "absent" | "not_joined" | "left";
export type ContractWorkerStatus = "active" | "left";
export type ContractContractorStatus = "active" | "inactive";
export type ContractGender = "male" | "female" | "other";

/** One device a worker is enrolled on (`id` null = enrolled on any device). */
export type ContractEnrolledDevice = {
  id: number | null;
  label: string;
  enrolledAt: string | null;
  firstPunchAt: string | null;
  lastPunchAt: string | null;
};

export type ContractWorker = {
  id: number;
  /** "CW-0001" */
  code: string;
  /** The number the system gave (900001 and up): the user id HR enrols on the biometric device. */
  deviceUserId: string;
  name: string;
  phone: string | null;
  gender: string | null;
  contractor: ContractRef | null;
  unit: ContractRef | null;
  workType: string | null;
  joiningDate: string | null;
  status: ContractWorkerStatus;
  leftOn: string | null;
  idProofType: string | null;
  /** Never the full number: "XXXX XXXX 1234". */
  idProofMasked: string | null;
  notes: string | null;
  /** HR ticked "Enrolled on device", or the first punch from the id marked it. */
  enrolled: boolean;
  enrolledDevices: ContractEnrolledDevice[];
  firstPunchAt: string | null;
  lastPunchAt: string | null;
  today: { status: ContractDayStatus; firstPunch: string | null };
  createdAt: string | null;
};

export type ContractWorkerList = {
  rows: ContractWorker[];
  total: number;
  page: number;
  pageSize: number;
  /** The server's word on whether this login may change the page (null when it does not say). */
  canEdit: boolean | null;
};

export type ContractHeadcount = {
  id: number | null;
  name: string;
  registered: number;
  present: number;
  absent: number;
};

export type ContractSummary = {
  date: string;
  registered: number;
  present: number;
  absent: number;
  notEnrolled: number;
  enrolledNeverPunched: number;
  byContractor: ContractHeadcount[];
  byUnit: ContractHeadcount[];
  /** How many (active) contractors there are. */
  contractors: number;
  asOf: string | null;
};

export type Contractor = {
  id: number;
  name: string;
  firmName: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  address: string | null;
  units: ContractRef[];
  status: ContractContractorStatus;
  notes: string | null;
  workerCount: number;
  activeCount: number;
  presentToday: number;
  createdAt: string | null;
  updatedAt: string | null;
};

export type ContractPresenceDay = {
  date: string;
  /** "upcoming" = a day after today. */
  status: ContractDayStatus | "upcoming";
  firstPunch: string | null;
  lastPunch: string | null;
  punchCount: number;
};

export type ContractPresenceRow = {
  workerId: number;
  code: string;
  deviceUserId: string;
  name: string;
  contractor: ContractRef | null;
  unit: ContractRef | null;
  workType: string | null;
  status: ContractDayStatus;
  firstPunch: string | null;
  lastPunch: string | null;
  punchCount: number;
};

export type ContractPresenceList = {
  date: string;
  rows: ContractPresenceRow[];
  counts: { registered: number; present: number; absent: number };
  asOf: string | null;
};

export type ContractDevice = { id: number; label: string; unit: ContractRef | null };

export type ContractLookups = {
  contractors: { id: number; name: string; status: ContractContractorStatus }[];
  units: ContractRef[];
  devices: ContractDevice[];
  workTypes: string[];
  idProofTypes: string[];
  genders: string[];
  /** The first device user id of the contract workers' range (900001). */
  deviceIdStart: number | null;
};

// ── requests ──

export type ContractWorkerFilters = {
  q?: string;
  contractorId?: number;
  unitId?: number;
  /** active | left; left out = both. */
  status?: ContractWorkerStatus;
  /** yes | no | never_punched; left out = everyone. */
  enrolled?: "yes" | "no" | "never_punched";
  /** present | absent today; left out = everyone. */
  today?: "present" | "absent";
  page: number;
  pageSize: number;
};

export type ContractPresenceFilters = {
  date: string;
  unitId?: number;
  contractorId?: number;
  status?: "present" | "absent";
};

/** What a worker create / edit sends (an edit sends only what changed; `idProofNumber` only when it was retyped). */
export type ContractWorkerInput = {
  name?: string;
  phone?: string;
  gender?: string;
  contractorId?: number;
  unitId?: number;
  workType?: string;
  joiningDate?: string;
  idProofType?: string;
  idProofNumber?: string;
  notes?: string;
  /** "active" re-joins a worker who left (the server clears leftOn). */
  status?: ContractWorkerStatus;
};

export type ContractorInput = {
  name?: string;
  firmName?: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  address?: string;
  unitIds?: number[];
  status?: ContractContractorStatus;
  notes?: string;
};

// ── reading what the server sends, tolerantly ──

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string =>
  typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : fallback;
const strOrNull = (v: unknown): string | null => {
  const s = str(v);
  return s.trim() === "" ? null : s;
};
const num = (v: unknown, fallback = 0): number => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return fallback;
};
const numOrNull = (v: unknown): number | null => {
  const n = num(v, Number.NaN);
  return Number.isNaN(n) ? null : n;
};
const first = (...values: unknown[]): unknown => values.find((v) => v !== undefined && v !== null);
const list = (v: unknown, ...wrappers: string[]): unknown[] => {
  if (Array.isArray(v)) return v;
  if (isObj(v)) for (const key of wrappers) if (Array.isArray(v[key])) return v[key] as unknown[];
  return [];
};
const truthy = (v: unknown): boolean => v === true || v === "true" || v === 1 || v === "yes";

/** {id, name}, or an id with its name beside it (contractorId + contractorName), or a bare name. */
export function readContractRef(value: unknown, id?: unknown, name?: unknown): ContractRef | null {
  if (isObj(value)) {
    const refId = numOrNull(first(value.id, value.pk));
    const refName = str(first(value.name, value.label, value.title));
    if (refId === null && refName === "") return null;
    return { id: refId ?? 0, name: refName };
  }
  const refId = numOrNull(first(id, typeof value === "number" ? value : undefined));
  const refName = str(first(name, typeof value === "string" ? value : undefined));
  if (refId === null && refName === "") return null;
  return { id: refId ?? 0, name: refName };
}

const DAY_STATUSES: readonly ContractDayStatus[] = ["present", "absent", "not_joined", "left"];

export function readContractDayStatus(v: unknown): ContractDayStatus {
  const s = str(v)
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if ((DAY_STATUSES as readonly string[]).includes(s)) return s as ContractDayStatus;
  if (s === "notjoined" || s === "not_yet_joined") return "not_joined";
  return "absent";
}

function readContractEnrolledDevice(raw: unknown): ContractEnrolledDevice | null {
  if (typeof raw === "string" || typeof raw === "number") {
    return { id: null, label: String(raw), enrolledAt: null, firstPunchAt: null, lastPunchAt: null };
  }
  if (!isObj(raw)) return null;
  const device = isObj(raw.device) ? raw.device : null;
  return {
    id: numOrNull(first(raw.deviceId, device?.id, raw.id)),
    label: str(first(raw.label, raw.deviceLabel, raw.deviceName, device?.label, device?.name, raw.name), "Any device"),
    enrolledAt: strOrNull(raw.enrolledAt),
    firstPunchAt: strOrNull(raw.firstPunchAt),
    lastPunchAt: strOrNull(raw.lastPunchAt),
  };
}

export function readContractWorker(raw: unknown): ContractWorker {
  const r = isObj(raw) ? (isObj(raw.worker) ? raw.worker : raw) : {};
  const today = isObj(r.today) ? r.today : {};
  const status = str(r.status).toLowerCase() === "left" ? "left" : "active";
  const devices = list(first(r.enrolledDevices, r.devices), "devices")
    .map(readContractEnrolledDevice)
    .filter((d): d is ContractEnrolledDevice => d !== null);
  return {
    id: num(r.id),
    code: str(r.code),
    deviceUserId: str(first(r.deviceUserId, r.deviceId, r.userId)),
    name: str(first(r.name, r.fullName)),
    phone: strOrNull(r.phone),
    gender: strOrNull(r.gender),
    contractor: readContractRef(r.contractor, r.contractorId, r.contractorName),
    unit: readContractRef(first(r.unit, r.branch), first(r.unitId, r.branchId), first(r.unitName, r.branchName)),
    workType: strOrNull(r.workType),
    joiningDate: strOrNull(first(r.joiningDate, r.joinDate)),
    status,
    leftOn: strOrNull(r.leftOn),
    idProofType: strOrNull(r.idProofType),
    idProofMasked: strOrNull(first(r.idProofMasked, r.idProofNumber)),
    notes: strOrNull(r.notes),
    enrolled: truthy(r.enrolled) || devices.length > 0,
    enrolledDevices: devices,
    firstPunchAt: strOrNull(r.firstPunchAt),
    lastPunchAt: strOrNull(r.lastPunchAt),
    today: {
      status: readContractDayStatus(first(today.status, r.todayStatus, status === "left" ? "left" : undefined)),
      firstPunch: strOrNull(first(today.firstPunch, r.todayFirstPunch)),
    },
    createdAt: strOrNull(r.createdAt),
  };
}

export function readContractWorkerList(raw: unknown, asked?: { page: number; pageSize: number }): ContractWorkerList {
  const r = isObj(raw) ? raw : {};
  const rows = list(raw, "results", "workers", "rows", "items", "data").map(readContractWorker);
  const total = num(first(r.count, r.total, r.totalCount), rows.length);
  return {
    rows,
    total,
    page: num(r.page, asked?.page ?? 1),
    pageSize: num(r.pageSize, asked?.pageSize ?? Math.max(rows.length, 1)),
    canEdit: typeof r.canEdit === "boolean" ? r.canEdit : null,
  };
}

function readContractHeadcount(raw: unknown): ContractHeadcount | null {
  if (!isObj(raw)) return null;
  return {
    id: numOrNull(raw.id),
    name: str(first(raw.name, raw.label), "Unnamed"),
    registered: num(raw.registered),
    present: num(raw.present),
    absent: num(raw.absent),
  };
}

export function readContractSummary(raw: unknown, askedDate = ""): ContractSummary {
  const r = isObj(raw) ? raw : {};
  const heads = (v: unknown) =>
    list(v, "rows", "items")
      .map(readContractHeadcount)
      .filter((h): h is ContractHeadcount => h !== null);
  return {
    date: str(r.date, askedDate),
    registered: num(r.registered),
    present: num(r.present),
    absent: num(r.absent),
    notEnrolled: num(r.notEnrolled),
    enrolledNeverPunched: num(r.enrolledNeverPunched),
    byContractor: heads(r.byContractor),
    byUnit: heads(r.byUnit),
    contractors: Array.isArray(r.contractors) ? r.contractors.length : num(r.contractors),
    asOf: strOrNull(r.asOf),
  };
}

export function readContractor(raw: unknown): Contractor {
  const r = isObj(raw) ? (isObj(raw.contractor) ? raw.contractor : raw) : {};
  const units = list(first(r.units, r.unitIds, r.branches), "units")
    .map((u) => (isObj(u) ? readContractRef(u) : readContractRef(undefined, u)))
    .filter((u): u is ContractRef => u !== null);
  return {
    id: num(r.id),
    name: str(r.name),
    firmName: strOrNull(r.firmName),
    contactPerson: strOrNull(r.contactPerson),
    phone: strOrNull(r.phone),
    email: strOrNull(r.email),
    gstin: strOrNull(r.gstin),
    address: strOrNull(r.address),
    units,
    status: str(r.status).toLowerCase() === "inactive" ? "inactive" : "active",
    notes: strOrNull(r.notes),
    workerCount: num(first(r.workerCount, r.workers)),
    activeCount: num(first(r.activeCount, r.activeWorkers)),
    presentToday: num(r.presentToday),
    createdAt: strOrNull(r.createdAt),
    updatedAt: strOrNull(r.updatedAt),
  };
}

export function readContractors(raw: unknown): { rows: Contractor[]; canEdit: boolean | null } {
  const r = isObj(raw) ? raw : {};
  return {
    rows: list(raw, "results", "contractors", "rows", "items", "data").map(readContractor),
    canEdit: typeof r.canEdit === "boolean" ? r.canEdit : null,
  };
}

export function readContractPresenceDays(raw: unknown): ContractPresenceDay[] {
  return list(raw, "days", "results", "rows", "items")
    .filter(isObj)
    .map((d) => ({
      date: str(d.date),
      status: str(d.status).toLowerCase() === "upcoming" ? ("upcoming" as const) : readContractDayStatus(d.status),
      firstPunch: strOrNull(d.firstPunch),
      lastPunch: strOrNull(d.lastPunch),
      punchCount: num(d.punchCount),
    }))
    .filter((d) => d.date !== "");
}

function readContractPresenceRow(raw: unknown): ContractPresenceRow {
  const r = isObj(raw) ? raw : {};
  const w = isObj(r.worker) ? r.worker : r;
  return {
    workerId: num(first(r.workerId, w.id)),
    code: str(w.code),
    deviceUserId: str(first(w.deviceUserId, w.deviceId)),
    name: str(first(w.name, w.fullName)),
    contractor: readContractRef(w.contractor, w.contractorId, w.contractorName),
    unit: readContractRef(first(w.unit, w.branch), first(w.unitId, w.branchId), first(w.unitName, w.branchName)),
    workType: strOrNull(w.workType),
    status: readContractDayStatus(first(r.status, isObj(r.today) ? r.today.status : undefined)),
    firstPunch: strOrNull(first(r.firstPunch, isObj(r.today) ? r.today.firstPunch : undefined)),
    lastPunch: strOrNull(r.lastPunch),
    punchCount: num(r.punchCount),
  };
}

export function readContractPresenceList(raw: unknown, askedDate = ""): ContractPresenceList {
  const r = isObj(raw) ? raw : {};
  const rows = list(raw, "rows", "results", "workers", "items", "data").map(readContractPresenceRow);
  const counts = isObj(r.counts) ? r.counts : r;
  return {
    date: str(r.date, askedDate),
    rows,
    counts: {
      registered: num(counts.registered, rows.length),
      present: num(counts.present, rows.filter((x) => x.status === "present").length),
      absent: num(counts.absent, rows.filter((x) => x.status === "absent").length),
    },
    asOf: strOrNull(r.asOf),
  };
}

export function readContractDevices(raw: unknown): ContractDevice[] {
  return list(raw, "devices", "results", "rows", "items")
    .filter(isObj)
    .map((d) => ({
      id: num(d.id),
      label: str(first(d.label, d.name, d.serial, d.serialNumber), `Device ${str(d.id)}`),
      unit: readContractRef(first(d.unit, d.branch), first(d.unitId, d.branchId), first(d.unitName, d.branchName)),
    }));
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];

export function readContractLookups(raw: unknown): ContractLookups {
  const r = isObj(raw) ? raw : {};
  return {
    contractors: list(r.contractors)
      .filter(isObj)
      .map((c) => ({
        id: num(c.id),
        name: str(c.name),
        status: str(c.status).toLowerCase() === "inactive" ? ("inactive" as const) : ("active" as const),
      }))
      .filter((c) => c.id > 0),
    units: list(r.units)
      .map((u) => readContractRef(u))
      .filter((u): u is ContractRef => u !== null && u.id > 0),
    devices: readContractDevices(r.devices),
    workTypes: strings(r.workTypes),
    idProofTypes: strings(r.idProofTypes),
    genders: strings(r.genders),
    deviceIdStart: numOrNull(r.deviceIdStart),
  };
}

// ── query strings and keys ──

/** The worker list's query string: blank and "everyone" filters are left out. */
export function contractWorkerQueryString(f: ContractWorkerFilters): string {
  const qs = new URLSearchParams();
  const q = f.q?.trim();
  if (q) qs.set("q", q);
  if (f.contractorId) qs.set("contractorId", String(f.contractorId));
  if (f.unitId) qs.set("unitId", String(f.unitId));
  if (f.status) qs.set("status", f.status);
  if (f.enrolled) qs.set("enrolled", f.enrolled);
  if (f.today) qs.set("today", f.today);
  qs.set("page", String(f.page));
  qs.set("pageSize", String(f.pageSize));
  return qs.toString();
}

export function contractPresenceQueryString(f: ContractPresenceFilters): string {
  const qs = new URLSearchParams();
  if (f.date) qs.set("date", f.date);
  if (f.unitId) qs.set("unitId", String(f.unitId));
  if (f.contractorId) qs.set("contractorId", String(f.contractorId));
  if (f.status) qs.set("status", f.status);
  return qs.toString();
}

export const getContractSummaryQueryKey = (date: string) => [`${CONTRACT_API}/summary`, date] as const;
export const getContractorsQueryKey = () => [`${CONTRACT_API}/contractors`] as const;
export const getContractWorkersQueryKey = (f?: ContractWorkerFilters) =>
  [`${CONTRACT_API}/workers`, f ?? null] as const;
export const getContractWorkerQueryKey = (id: number) => [`${CONTRACT_API}/workers/${id}`] as const;
export const getContractWorkerPresenceQueryKey = (id: number, month: string) =>
  [`${CONTRACT_API}/workers/presence`, id, month] as const;
export const getContractPresenceQueryKey = (f: ContractPresenceFilters) => [`${CONTRACT_API}/presence`, f] as const;
export const getContractDevicesQueryKey = () => [`${CONTRACT_API}/devices`] as const;
export const getContractLookupsQueryKey = () => [`${CONTRACT_API}/lookups`] as const;

/** Every read of this module (summary, lists, presence): one change can move any of them. */
export const invalidateContractWorkforce = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(CONTRACT_API),
  });

// ── reads ──

export const useContractSummary = (date: string, options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: getContractSummaryQueryKey(date),
    queryFn: async () =>
      readContractSummary(
        await customFetch<unknown>(`${CONTRACT_API}/summary${date ? `?${new URLSearchParams({ date })}` : ""}`),
        date,
      ),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });

export const useContractors = (options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: getContractorsQueryKey(),
    queryFn: async () => readContractors(await customFetch<unknown>(`${CONTRACT_API}/contractors`)),
    enabled: options?.enabled ?? true,
  });

export const useContractWorkers = (filters: ContractWorkerFilters, options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: getContractWorkersQueryKey(filters),
    queryFn: async () =>
      readContractWorkerList(
        await customFetch<unknown>(`${CONTRACT_API}/workers?${contractWorkerQueryString(filters)}`),
        filters,
      ),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });

/** One worker, fresh (the detail drawer; also opened from Daily Presence, whose rows are not whole workers). */
export const useContractWorker = (id: number | null) =>
  useQuery({
    queryKey: getContractWorkerQueryKey(id ?? 0),
    queryFn: async () => readContractWorker(await customFetch<unknown>(`${CONTRACT_API}/workers/${id}`)),
    enabled: id !== null,
  });

/** A worker's month (YYYY-MM): one row per day the server knows. */
export const useContractWorkerPresence = (id: number | null, month: string) =>
  useQuery({
    queryKey: getContractWorkerPresenceQueryKey(id ?? 0, month),
    queryFn: async () =>
      readContractPresenceDays(
        await customFetch<unknown>(`${CONTRACT_API}/workers/${id}/presence?${new URLSearchParams({ month })}`),
      ),
    enabled: id !== null && /^\d{4}-\d{2}$/.test(month),
    placeholderData: keepPreviousData,
  });

export const useContractPresence = (filters: ContractPresenceFilters, options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: getContractPresenceQueryKey(filters),
    queryFn: async () =>
      readContractPresenceList(
        await customFetch<unknown>(`${CONTRACT_API}/presence?${contractPresenceQueryString(filters)}`),
        filters.date,
      ),
    placeholderData: keepPreviousData,
    enabled: options?.enabled ?? true,
  });

export const useContractDevices = (options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: getContractDevicesQueryKey(),
    queryFn: async () => readContractDevices(await customFetch<unknown>(`${CONTRACT_API}/devices`)),
    enabled: options?.enabled ?? true,
    staleTime: 5 * 60_000,
  });

/** The pickers' lists (contractors, units, devices, work types, ID proof types). */
export const useContractLookups = (options?: { enabled?: boolean }) =>
  useQuery({
    queryKey: getContractLookupsQueryKey(),
    queryFn: async () => readContractLookups(await customFetch<unknown>(`${CONTRACT_API}/lookups`)),
    enabled: options?.enabled ?? true,
  });

// ── writes ──

const send = (url: string, body: unknown, method = "POST") =>
  customFetch<unknown>(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });

function useWrite<V, R>(run: (v: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => void invalidateContractWorkforce(queryClient),
  });
}

export const useCreateContractor = () =>
  useWrite(async (body: ContractorInput) => readContractor(await send(`${CONTRACT_API}/contractors`, body)));

export const useUpdateContractor = () =>
  useWrite(async ({ id, body }: { id: number; body: ContractorInput }) =>
    readContractor(await send(`${CONTRACT_API}/contractors/${id}`, body, "PATCH")),
  );

/** DELETE = deactivate: the contractor stays on record with their workers. */
export const useDeactivateContractor = () =>
  useWrite((id: number) => send(`${CONTRACT_API}/contractors/${id}`, undefined, "DELETE"));

export const useCreateContractWorker = () =>
  useWrite(async (body: ContractWorkerInput) => readContractWorker(await send(`${CONTRACT_API}/workers`, body)));

export const useUpdateContractWorker = () =>
  useWrite(async ({ id, body }: { id: number; body: ContractWorkerInput }) =>
    readContractWorker(await send(`${CONTRACT_API}/workers/${id}`, body, "PATCH")),
  );

export const useMarkContractWorkerLeft = () =>
  useWrite(({ id, leftOn }: { id: number; leftOn: string }) => send(`${CONTRACT_API}/workers/${id}/leave`, { leftOn }));

/** Ticks (or unticks) "Enrolled on device" for one device (`deviceId` null = any device). */
export const useEnrolContractWorker = () =>
  useWrite(({ id, deviceId, enrolled }: { id: number; deviceId: number | null; enrolled: boolean }) =>
    send(`${CONTRACT_API}/workers/${id}/enrol`, { deviceId, enrolled }),
  );

/** The day's presence as Excel (the same filters as the list on screen). */
export async function downloadContractPresenceExcel(filters: ContractPresenceFilters): Promise<Blob> {
  return customFetch<Blob>(`${CONTRACT_API}/export?${contractPresenceQueryString(filters)}`, { responseType: "blob" });
}
