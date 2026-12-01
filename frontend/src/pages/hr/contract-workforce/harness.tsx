import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Mock } from "vitest";
import { ApiError } from "@/lib/api-client/custom-fetch";
import ContractorEmployees from "../ContractorEmployees";

// Shared by the render tests of Contractor Employees: a fake server behind `customFetch` that answers the way
// backend/api/contract_workforce/views.py does (2026-12-01): lookups, the summary, contractors (list / create / change /
// deactivate), workers (the paged list with its filters, create with the next device user id, change, leave, enrol, one
// worker, the month), the day's presence and its Excel file. The `vi.mock` calls stay in the test file.

export type Call = { method: string; url: string; body: Record<string, unknown> };

/** A refusal the way the server sends one: {error, code}. */
export const refusal = (status: number, error: string, code: string) =>
  new ApiError(
    new Response(JSON.stringify({ error, code }), { status }),
    { error, code },
    { method: "POST", url: "/x" },
  );

export const TODAY = "2026-12-01";

type Worker = {
  id: number;
  code: string;
  deviceUserId: string;
  name: string;
  phone: string;
  gender: string;
  contractorId: number;
  unitId: number;
  workType: string;
  joiningDate: string;
  status: "active" | "left";
  leftOn: string | null;
  idProofType: string;
  idProofNumber: string;
  enrolledOn: (number | null)[];
  firstPunchAt: string | null;
  presentToday: string | null;
};

type ContractorRow = {
  id: number;
  name: string;
  firmName: string;
  contactPerson: string;
  phone: string;
  status: "active" | "inactive";
  unitIds: number[];
};

const UNITS = [
  { id: 1, name: "Unit 1", code: "U1" },
  { id: 2, name: "Unit 2", code: "U2" },
];

const DEVICES = [
  { id: 3, label: "Gate 1", unit: null, isActive: true },
  { id: 4, label: "Canteen", unit: null, isActive: true },
];

const worker = (over: Partial<Worker> & Pick<Worker, "id" | "name">): Worker => ({
  code: `CW-${String(over.id).padStart(4, "0")}`,
  deviceUserId: String(900000 + over.id),
  phone: "9876543210",
  gender: "male",
  contractorId: 2,
  unitId: 1,
  workType: "Loading",
  joiningDate: "2026-11-02",
  status: "active",
  leftOn: null,
  idProofType: "Aadhaar",
  idProofNumber: "123456781234",
  enrolledOn: [3],
  firstPunchAt: "2026-11-03T08:12:40+05:30",
  presentToday: "08:12:40",
  ...over,
});

export type World = {
  contractors: ContractorRow[];
  workers: Worker[];
  nextWorker: number;
  calls: Call[];
  gets: string[];
  unexpected: string[];
  /** The next request whose "METHOD /path" is a key here is answered with that error (once). */
  failNext: Record<string, Error>;
};

const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const mask = (n: string) => (n ? `${"X".repeat(Math.max(0, n.length - 4))}${n.slice(-4)}` : null);

export function installWorld(fetchMock: Mock): World {
  const world: World = {
    contractors: [
      {
        id: 2,
        name: "Sri Balaji Labour",
        firmName: "Sri Balaji Manpower",
        contactPerson: "Balaji",
        phone: "9000000001",
        status: "active",
        unitIds: [1],
      },
      { id: 3, name: "Arun Agency", firmName: "", contactPerson: "", phone: "", status: "active", unitIds: [1, 2] },
      { id: 5, name: "Old Co", firmName: "", contactPerson: "", phone: "", status: "inactive", unitIds: [] },
    ],
    workers: [
      worker({ id: 7, name: "MANI K" }),
      // enrolled, never punched, absent today
      worker({
        id: 8,
        name: "LATHA S",
        gender: "female",
        firstPunchAt: null,
        presentToday: null,
        workType: "Housekeeping",
      }),
      // not enrolled
      worker({
        id: 9,
        name: "RAVI P",
        contractorId: 3,
        unitId: 2,
        enrolledOn: [],
        firstPunchAt: null,
        presentToday: null,
      }),
      worker({ id: 10, name: "GONE R", status: "left", leftOn: "2026-11-20", presentToday: null }),
    ],
    nextWorker: 12,
    calls: [],
    gets: [],
    unexpected: [],
    failNext: {},
  };

  const contractorName = (id: number) => world.contractors.find((c) => c.id === id)?.name ?? "";
  const unitName = (id: number) => UNITS.find((u) => u.id === id)?.name ?? "";
  const todayOf = (w: Worker) =>
    w.presentToday
      ? { status: "present", firstPunch: w.presentToday }
      : w.status === "left"
        ? { status: "left", firstPunch: null }
        : w.joiningDate > TODAY
          ? { status: "not_joined", firstPunch: null }
          : { status: "absent", firstPunch: null };
  const workerJson = (w: Worker) => ({
    id: w.id,
    code: w.code,
    deviceUserId: w.deviceUserId,
    name: w.name,
    phone: w.phone,
    gender: w.gender,
    contractor: { id: w.contractorId, name: contractorName(w.contractorId) },
    unit: { id: w.unitId, name: unitName(w.unitId) },
    workType: w.workType,
    joiningDate: w.joiningDate,
    status: w.status,
    leftOn: w.leftOn,
    idProofType: w.idProofType,
    idProofMasked: mask(w.idProofNumber),
    notes: "",
    enrolled: w.enrolledOn.length > 0,
    enrolledDevices: w.enrolledOn.map((d) => ({
      id: d,
      name: d === null ? "Any device" : (DEVICES.find((x) => x.id === d)?.label ?? ""),
      enrolled: true,
      enrolledAt: "2026-11-02T10:00:00+05:30",
      firstPunchAt: w.firstPunchAt,
      lastPunchAt: w.firstPunchAt,
    })),
    firstPunchAt: w.firstPunchAt,
    lastPunchAt: w.firstPunchAt,
    today: todayOf(w),
  });
  const counting = () => world.workers.filter((w) => !(w.status === "left" && (w.leftOn ?? "") < TODAY));
  const dayRow = (w: Worker) => ({
    id: w.id,
    code: w.code,
    deviceUserId: w.deviceUserId,
    name: w.name,
    workType: w.workType,
    unit: { id: w.unitId, name: unitName(w.unitId) },
    contractor: { id: w.contractorId, name: contractorName(w.contractorId) },
    status: w.presentToday ? "present" : "absent",
    firstPunch: w.presentToday,
    lastPunch: w.presentToday ? "18:02:00" : null,
    punchCount: w.presentToday ? 2 : 0,
    enrolled: w.enrolledOn.length > 0,
  });
  const contractorJson = (c: ContractorRow) => {
    const mine = world.workers.filter((w) => w.contractorId === c.id);
    return {
      ...copy(c),
      email: "",
      gstin: "",
      address: "",
      notes: "",
      units: c.unitIds.map((id) => ({ id, name: unitName(id) })),
      workerCount: mine.length,
      activeCount: mine.filter((w) => w.status === "active").length,
      presentToday: mine.filter((w) => w.presentToday).length,
    };
  };

  fetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
    const method = (options?.method ?? "GET").toUpperCase();
    const [path, query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    const body = options?.body ? (JSON.parse(String(options.body)) as Record<string, unknown>) : {};
    if (method === "GET") world.gets.push(url);
    else world.calls.push({ method, url, body });
    const failing = world.failNext[`${method} ${path}`];
    if (failing) {
      delete world.failNext[`${method} ${path}`];
      throw failing;
    }
    const base = "/api/contract-workforce";

    if (method === "GET" && path === `${base}/lookups`) {
      return {
        contractors: world.contractors.map((c) => ({ id: c.id, name: c.name, status: c.status })),
        units: UNITS,
        devices: DEVICES,
        workTypes: ["Housekeeping", "Loading"],
        idProofTypes: ["Aadhaar", "Voter ID", "PAN", "Driving Licence", "Ration Card", "Passport", "Other"],
        genders: ["male", "female", "other"],
        deviceIdStart: 900001,
      };
    }
    if (method === "GET" && path === `${base}/devices`) return { results: DEVICES };
    if (method === "GET" && path === `${base}/summary`) {
      const rows = counting();
      const present = rows.filter((w) => w.presentToday).length;
      const group = (key: "contractorId" | "unitId", name: (id: number) => string) =>
        [...new Set(rows.map((w) => w[key]))].map((id) => {
          const mine = rows.filter((w) => w[key] === id);
          const p = mine.filter((w) => w.presentToday).length;
          return { id, name: name(id), registered: mine.length, present: p, absent: mine.length - p };
        });
      return {
        date: params.get("date") ?? TODAY,
        registered: rows.length,
        present,
        absent: rows.length - present,
        notEnrolled: rows.filter((w) => !w.enrolledOn.length).length,
        enrolledNeverPunched: rows.filter((w) => w.enrolledOn.length && !w.firstPunchAt).length,
        byContractor: group("contractorId", contractorName),
        byUnit: group("unitId", unitName),
        contractors: world.contractors.filter((c) => c.status === "active").length,
        asOf: `${TODAY}T10:42:00+05:30`,
      };
    }
    if (path === `${base}/contractors`) {
      if (method === "GET") {
        return { results: world.contractors.map(contractorJson), total: world.contractors.length };
      }
      if (method === "POST") {
        const made: ContractorRow = {
          id: 20,
          name: String(body.name),
          firmName: String(body.firmName ?? ""),
          contactPerson: String(body.contactPerson ?? ""),
          phone: String(body.phone ?? ""),
          status: "active",
          unitIds: (body.unitIds as number[]) ?? [],
        };
        world.contractors.push(made);
        return contractorJson(made);
      }
    }
    const oneContractor = new RegExp(`^${base}/contractors/(\\d+)$`).exec(path);
    if (oneContractor) {
      const c = world.contractors.find((x) => x.id === Number(oneContractor[1]))!;
      if (method === "DELETE") c.status = "inactive";
      if (method === "PATCH") Object.assign(c, body);
      return contractorJson(c);
    }
    if (path === `${base}/workers`) {
      if (method === "POST") {
        const id = world.nextWorker++;
        const made = worker({
          id,
          name: String(body.name),
          phone: String(body.phone ?? ""),
          gender: String(body.gender ?? ""),
          contractorId: Number(body.contractorId),
          unitId: Number(body.unitId ?? 1),
          workType: String(body.workType ?? ""),
          joiningDate: String(body.joiningDate ?? TODAY),
          idProofType: String(body.idProofType ?? ""),
          idProofNumber: String(body.idProofNumber ?? ""),
          enrolledOn: [],
          firstPunchAt: null,
          presentToday: null,
        });
        world.workers.push(made);
        return { ...workerJson(made), enrolMessage: `Enrol this number on the device: ${made.deviceUserId}` };
      }
      let rows = world.workers;
      const q = (params.get("q") ?? "").toLowerCase();
      if (q) rows = rows.filter((w) => [w.name, w.code, w.deviceUserId].some((v) => v.toLowerCase().includes(q)));
      if (params.get("contractorId")) rows = rows.filter((w) => w.contractorId === Number(params.get("contractorId")));
      if (params.get("unitId")) rows = rows.filter((w) => w.unitId === Number(params.get("unitId")));
      if (params.get("status")) rows = rows.filter((w) => w.status === params.get("status"));
      const enrolled = params.get("enrolled");
      if (enrolled === "yes") rows = rows.filter((w) => w.enrolledOn.length);
      if (enrolled === "no") rows = rows.filter((w) => !w.enrolledOn.length);
      if (enrolled === "never_punched") rows = rows.filter((w) => w.enrolledOn.length && !w.firstPunchAt);
      if (params.get("today") === "present") rows = rows.filter((w) => w.presentToday);
      if (params.get("today") === "absent") rows = rows.filter((w) => !w.presentToday && w.status === "active");
      const page = Number(params.get("page") ?? 1);
      const size = Number(params.get("pageSize") ?? 50);
      return {
        results: rows.slice((page - 1) * size, page * size).map(workerJson),
        total: rows.length,
        page,
        pageSize: size,
      };
    }
    const oneWorker = new RegExp(`^${base}/workers/(\\d+)(/[a-z]+)?$`).exec(path);
    if (oneWorker) {
      const w = world.workers.find((x) => x.id === Number(oneWorker[1]))!;
      const sub = oneWorker[2] ?? "";
      if (sub === "" && method === "GET") return workerJson(w);
      if (sub === "" && method === "PATCH") {
        for (const k of ["name", "phone", "gender", "workType", "joiningDate", "idProofType", "idProofNumber"] as const)
          if (k in body) (w as Record<string, unknown>)[k] = body[k];
        if ("contractorId" in body) w.contractorId = Number(body.contractorId);
        if (body.status === "active") {
          w.status = "active";
          w.leftOn = null;
        }
        return workerJson(w);
      }
      if (sub === "/leave" && method === "POST") {
        w.status = "left";
        w.leftOn = String(body.leftOn);
        return workerJson(w);
      }
      if (sub === "/enrol" && method === "POST") {
        const device = (body.deviceId as number | null) ?? null;
        w.enrolledOn = body.enrolled
          ? [...new Set([...w.enrolledOn, device])]
          : w.enrolledOn.filter((d) => d !== device);
        return workerJson(w);
      }
      if (sub === "/presence" && method === "GET") {
        const month = params.get("month") ?? TODAY.slice(0, 7);
        return {
          workerId: w.id,
          month,
          days: [
            { date: `${month}-01`, status: "present", firstPunch: "08:12:40", lastPunch: "18:02:00", punchCount: 4 },
            { date: `${month}-02`, status: "upcoming", firstPunch: null, lastPunch: null, punchCount: 0 },
          ],
          totals: { present: 1, absent: 0 },
        };
      }
    }
    if (method === "GET" && path === `${base}/presence`) {
      let rows = counting().map(dayRow);
      if (params.get("contractorId")) rows = rows.filter((r) => r.contractor.id === Number(params.get("contractorId")));
      if (params.get("unitId")) rows = rows.filter((r) => r.unit.id === Number(params.get("unitId")));
      const present = rows.filter((r) => r.status === "present").length;
      const counts = { registered: rows.length, present, absent: rows.length - present };
      if (params.get("status")) rows = rows.filter((r) => r.status === params.get("status"));
      return { date: params.get("date") ?? TODAY, counts, results: rows };
    }
    if (method === "GET" && path === `${base}/export`) return new Blob(["xlsx"]);

    world.unexpected.push(`${method} ${url}`);
    throw new Error(`unexpected request ${method} ${url}`);
  });
  return world;
}

// ── mounting ──

let root: Root | null = null;
let host: HTMLElement | null = null;

/** Opens `url` (the address bar) and renders the Contractor Employees page. */
export function mountPage(url = "/hr/Contracters-emp") {
  window.history.replaceState(null, "", url);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0, staleTime: Infinity, gcTime: Infinity } },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(ContractorEmployees))));
  return { client, host };
}

export function unmountPage() {
  act(() => root?.unmount());
  host?.remove();
  document.body.innerHTML = "";
  root = null;
  host = null;
  window.history.replaceState(null, "", "/");
}

// ── DOM helpers ──

export const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
export const must = (id: string): HTMLElement => {
  const el = q(id);
  if (!el) throw new Error(`no [data-testid="${id}"]; the page shows: ${text(document.body).slice(0, 600)}`);
  return el;
};
export const click = (el: Element | null | undefined) =>
  act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
export const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** Types into a controlled input / picks in a native select the way a user does (React tracks the value itself). */
export function typeInto(el: HTMLElement, value: string) {
  const proto =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

/** Keeps the page turning (inside act) until `check` holds. */
export async function waitFor(check: () => boolean, what: string, timeoutMs = 4000) {
  const t0 = performance.now();
  while (!check()) {
    if (performance.now() - t0 > timeoutMs)
      throw new Error(`timed out waiting for ${what}: ${text(document.body).slice(0, 700)}`);
    await settle(8);
  }
}

export const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    typeof name === "string" ? text(b) === name : name.test(text(b)),
  );

export function installBrowserStubs() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}
