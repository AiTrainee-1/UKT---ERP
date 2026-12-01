import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TODAY,
  button,
  click,
  installBrowserStubs,
  installWorld,
  mountPage,
  must,
  q,
  refusal,
  text,
  typeInto,
  unmountPage,
  waitFor,
  type World,
} from "./harness";

// Employees -> Contractor Employees in jsdom, with a fake server behind customFetch that answers like
// backend/api/contract_workforce/views.py (2026-12-01): one row of tabs (Overview | Contract Employees | Contractors |
// Daily Presence), the Overview's headcount and where its tiles lead, the house table with its chips and icon actions,
// adding a worker (the device user id shown after save), enrolling, marking as left, the detail drawer with its month,
// the contractors, the day's presence with its Excel file, and the per-tab permission keys.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  download: vi.fn(),
  user: { current: null as Record<string, unknown> | null },
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: h.user.current }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/lib/exportUtils", async (original) => ({
  ...(await original<typeof import("@/lib/exportUtils")>()),
  downloadBlob: h.download,
}));

vi.setConfig({ testTimeout: 20_000 });

const ADMIN = { role: "hr", isSuperAdmin: true, branchId: null, permissions: {} };

let world: World;

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T06:00:00Z`));
  vi.clearAllMocks();
  h.user.current = ADMIN;
  world = installWorld(h.fetch);
});

afterEach(() => {
  expect(world.unexpected).toEqual([]);
  unmountPage();
  vi.useRealTimers();
});

const gets = (path: string) => world.gets.filter((g) => g.split("?")[0] === path);
const lastGet = (path: string) => gets(path).at(-1) ?? "";
const calls = (method: string, path: string) => world.calls.filter((c) => c.method === method && c.url === path);
const API = "/api/contract-workforce";

async function openTab(tab: "overview" | "workers" | "contractors" | "presence") {
  await click(must(`cw-tab-${tab}`));
}

async function openWorkers() {
  mountPage("/hr/Contracters-emp?tab=workers");
  await waitFor(() => !!q("cw-row-CW-0007"), "the workers");
}

describe("the page frame", () => {
  it("has ONE row of four tabs and opens on the Overview with today's headcount", async () => {
    mountPage();
    await waitFor(() => text(q("cw-stat-registered-value")) === "3", "the headcount");
    const tabs = must("cw-tabs");
    expect(["overview", "workers", "contractors", "presence"].map((t) => text(q(`cw-tab-${t}`)))).toEqual([
      "Overview",
      "Contract Employees",
      "Contractors",
      "Daily Presence",
    ]);
    // nothing tab-like anywhere else: never a second row of tabs
    expect(document.body.querySelectorAll('[role="tablist"]').length).toBeLessThanOrEqual(1);
    expect(tabs.querySelectorAll("button").length).toBe(4);
    expect(lastGet(`${API}/summary`)).toBe(`${API}/summary?date=${TODAY}`);
    expect(text(q("cw-stat-present-value"))).toBe("1");
    expect(text(q("cw-stat-absent-value"))).toBe("2");
    expect(text(q("cw-stat-not-enrolled-value"))).toBe("1");
    expect(text(q("cw-never-punched"))).toContain("1 worker ticked as enrolled but no punch");
    // the tables by contractor and by unit, with a total row
    const byContractor = must("cw-by-contractor");
    expect(text(byContractor)).toContain("Sri Balaji Labour");
    expect([...must("cw-by-contractor-total").querySelectorAll("td")].map((td) => text(td))).toEqual([
      "Total",
      "3",
      "1",
      "2",
      "33%",
    ]);
    expect(text(must("cw-by-unit"))).toContain("Unit 2");
    // the other tabs' lists are not asked for
    expect(gets(`${API}/workers`)).toEqual([]);
    expect(gets(`${API}/presence`)).toEqual([]);
  });

  it("leads from a tile to the list it counts", async () => {
    mountPage();
    await waitFor(() => text(q("cw-stat-registered-value")) === "3", "the headcount");
    await click(must("cw-stat-not-enrolled").querySelector("button"));
    await waitFor(() => !!q("cw-row-CW-0009"), "the not-enrolled workers");
    expect(lastGet(`${API}/workers`)).toContain("enrolled=no");
    expect(q("cw-row-CW-0007")).toBeNull();
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("workers");

    await openTab("overview");
    await waitFor(() => !!q("cw-never-punched-show"), "the note");
    await click(q("cw-never-punched-show"));
    await waitFor(() => lastGet(`${API}/workers`).includes("enrolled=never_punched"), "the never-punched list");

    await openTab("overview");
    await waitFor(() => !!q("cw-stat-absent"), "the tiles");
    await click(must("cw-stat-absent").querySelector("button"));
    await waitFor(() => !!q("cw-presence-table"), "Daily Presence");
    expect(lastGet(`${API}/presence`)).toBe(`${API}/presence?date=${TODAY}&status=absent`);
  });
});

describe("Contract Employees", () => {
  it("lists the active workers in the house table with their device id, enrolment and today", async () => {
    await openWorkers();
    expect(lastGet(`${API}/workers`)).toBe(`${API}/workers?status=active&page=1&pageSize=10`);
    expect(q("cw-row-CW-0010")).toBeNull(); // left
    expect(text(q("cw-device-id-CW-0007"))).toBe("900007");
    expect(text(q("cw-enrol-CW-0007"))).toBe("On device");
    expect(text(q("cw-enrol-CW-0008"))).toBe("No punch yet");
    expect(text(q("cw-enrol-CW-0009"))).toBe("Not enrolled");
    expect(text(q("cw-today-CW-0007"))).toBe("Present 08:12");
    expect(text(q("cw-today-CW-0008"))).toBe("Absent");
    expect(text(q("cw-contractor-CW-0009"))).toBe("Arun Agency");
    expect(text(q("cw-worktype-CW-0008"))).toBe("Housekeeping");
    // icon actions, each with its label
    expect(q("cw-view-CW-0007")?.getAttribute("aria-label")).toBe("View MANI K");
    expect(q("cw-unenrol-CW-0007")).not.toBeNull();
    expect(q("cw-enrol-action-CW-0009")).not.toBeNull();
    expect(text(q("cw-workers-showing"))).toBe("Showing 1–3 of 3");
  });

  it("searches on the server", async () => {
    await openWorkers();
    typeInto(must("cw-worker-search"), "900009");
    await waitFor(() => lastGet(`${API}/workers`).includes("q=900009"), "the search");
    await waitFor(() => !q("cw-row-CW-0007"), "the narrowed list");
    expect(q("cw-row-CW-0009")).not.toBeNull();
    await click(q("cw-workers-clear"));
    await waitFor(() => !!q("cw-row-CW-0007"), "everyone again");
  });

  it("adds a worker and shows the device user id the system gave", async () => {
    await openWorkers();
    await click(q("cw-add-worker"));
    await waitFor(() => !!q("cw-worker-dialog"), "the dialog");
    await click(q("cw-worker-save"));
    expect(text(must("cw-worker-dialog"))).toContain("Enter the worker's name.");
    expect(text(must("cw-worker-dialog"))).toContain("Choose the contractor.");
    expect(world.calls).toEqual([]);
    // only the active contractors are offered
    const offered = [...(must("cw-w-contractor") as HTMLSelectElement).options].map((o) => o.text);
    expect(offered).toEqual(["Choose the contractor", "Arun Agency", "Sri Balaji Labour"]);

    typeInto(must("cw-w-name"), "SELVI M");
    typeInto(must("cw-w-phone"), "98765 00011");
    typeInto(must("cw-w-gender"), "female");
    typeInto(must("cw-w-contractor"), "3");
    typeInto(must("cw-w-unit"), "2");
    typeInto(must("cw-w-worktype"), "Tailoring");
    typeInto(must("cw-w-idtype"), "Aadhaar");
    typeInto(must("cw-w-idnumber"), "1234 5678 9012");
    await click(q("cw-worker-save"));
    await waitFor(() => !!q("cw-worker-created"), "the device id");
    expect(calls("POST", `${API}/workers`)[0].body).toEqual({
      name: "SELVI M",
      phone: "98765 00011",
      gender: "female",
      contractorId: 3,
      unitId: 2,
      workType: "Tailoring",
      joiningDate: TODAY,
      idProofType: "Aadhaar",
      idProofNumber: "123456789012",
    });
    expect(text(q("cw-new-device-id"))).toBe("900012");
    expect(text(q("cw-worker-created"))).toContain("Enrol this number on the device:");

    // tick the enrolment right away, on a chosen device
    await click(q("cw-worker-enrol-now"));
    await waitFor(() => !!q("cw-enrol-dialog"), "the enrol dialog");
    expect(text(q("cw-enrol-number"))).toBe("900012");
    typeInto(must("cw-enrol-device"), "4");
    await click(q("cw-enrol-confirm"));
    await waitFor(() => calls("POST", `${API}/workers/12/enrol`).length === 1, "the enrolment");
    expect(calls("POST", `${API}/workers/12/enrol`)[0].body).toEqual({ deviceId: 4, enrolled: true });
  });

  it("shows the server's refusal and keeps the form", async () => {
    await openWorkers();
    world.failNext[`POST ${API}/workers`] = refusal(400, "That contractor is inactive.", "contractor_inactive");
    await click(q("cw-add-worker"));
    typeInto(must("cw-w-name"), "X");
    typeInto(must("cw-w-contractor"), "2");
    typeInto(must("cw-w-unit"), "1");
    await click(q("cw-worker-save"));
    await waitFor(() => !!q("cw-worker-error"), "the refusal");
    expect(text(q("cw-worker-error"))).toContain("That contractor is inactive.");
    expect((must("cw-w-name") as HTMLInputElement).value).toBe("X");
  });

  it("edits only what changed", async () => {
    await openWorkers();
    await click(q("cw-edit-CW-0007"));
    await waitFor(() => !!q("cw-worker-dialog"), "the edit dialog");
    expect((must("cw-w-name") as HTMLInputElement).value).toBe("MANI K");
    expect((must("cw-w-idnumber") as HTMLInputElement).placeholder).toBe("XXXXXXXX1234");
    typeInto(must("cw-w-worktype"), "Packing");
    await click(q("cw-worker-save"));
    await waitFor(() => calls("PATCH", `${API}/workers/7`).length === 1, "the save");
    expect(calls("PATCH", `${API}/workers/7`)[0].body).toEqual({ workType: "Packing" });
  });

  it("enrols, unenrols and marks a worker as left", async () => {
    await openWorkers();
    await click(q("cw-enrol-action-CW-0009"));
    await waitFor(() => !!q("cw-enrol-dialog"), "the enrol dialog");
    expect([...(must("cw-enrol-device") as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      "Any device",
      "Canteen",
      "Gate 1",
    ]);
    await click(q("cw-enrol-confirm"));
    await waitFor(() => calls("POST", `${API}/workers/9/enrol`).length === 1, "the enrolment");
    expect(calls("POST", `${API}/workers/9/enrol`)[0].body).toEqual({ deviceId: null, enrolled: true });
    await waitFor(() => !!q("cw-unenrol-CW-0009"), "the row refreshed");

    await click(q("cw-unenrol-CW-0007"));
    await waitFor(() => text(q("cw-enrol-dialog")).includes("Unenrol MANI K?"), "the unenrol dialog");
    await click(q("cw-enrol-confirm"));
    await waitFor(() => calls("POST", `${API}/workers/7/enrol`).length === 1, "the unenrolment");
    expect(calls("POST", `${API}/workers/7/enrol`)[0].body).toEqual({ deviceId: 3, enrolled: false });

    await click(q("cw-leave-CW-0008"));
    await waitFor(() => !!q("cw-leave-dialog"), "the leave dialog");
    expect((must("cw-leave-date") as HTMLInputElement).value).toBe(TODAY);
    typeInto(must("cw-leave-date"), "2026-11-01");
    await click(q("cw-leave-confirm"));
    expect(text(q("cw-leave-error"))).toContain("cannot be before joining");
    typeInto(must("cw-leave-date"), "2026-11-30");
    await click(q("cw-leave-confirm"));
    await waitFor(() => calls("POST", `${API}/workers/8/leave`).length === 1, "the leave");
    expect(calls("POST", `${API}/workers/8/leave`)[0].body).toEqual({ leftOn: "2026-11-30" });
    await waitFor(() => !q("cw-row-CW-0008"), "gone from the active list");
  });

  it("opens a worker's details with the month of present and absent days", async () => {
    await openWorkers();
    await click(q("cw-name-CW-0007"));
    await waitFor(() => !!q("cw-worker-sheet") && text(q("cw-calendar-counts")) !== "Loading", "the drawer");
    expect(gets(`${API}/workers/7`)).toHaveLength(1);
    expect(lastGet(`${API}/workers/7/presence`)).toBe(`${API}/workers/7/presence?month=2026-12`);
    expect(text(q("cw-calendar-month"))).toBe("December 2026");
    expect(q("cw-day-2026-12-01")?.dataset.status).toBe("present");
    expect(q("cw-day-2026-12-02")?.dataset.status).toBe("future");
    expect(text(q("cw-day-2026-12-01"))).toContain("08:12");
    expect(text(q("cw-sheet-id-proof"))).toBe("ID proofAadhaar XXXXXXXX1234");
    expect(text(q("cw-sheet-device-id"))).toContain("900007");
    expect((q("cw-calendar-next") as HTMLButtonElement).disabled).toBe(true);
    await click(q("cw-calendar-prev"));
    await waitFor(() => lastGet(`${API}/workers/7/presence`).endsWith("month=2026-11"), "November");
    expect(text(q("cw-calendar-month"))).toBe("November 2026");
    // November 2026 starts before joining (2 Nov)
    await waitFor(() => q("cw-day-2026-11-01")?.dataset.status === "not_joined", "before joining");
  });
});

describe("Contractors", () => {
  it("lists them with their workers and today's presence, adds, deactivates and shows their workers", async () => {
    mountPage("/hr/Contracters-emp?tab=contractors");
    await waitFor(() => !!q("cw-contractor-2"), "the contractors");
    expect(q("cw-contractor-5")).toBeNull(); // inactive, under the default "Active"
    expect(text(q("cw-contractor-present-2"))).toBe("1");
    expect(text(q("cw-contractor-2"))).toContain("Sri Balaji Manpower");
    expect(text(q("cw-contractors-count"))).toBe("2 shown · 2 active of 3");

    await click(q("cw-add-contractor"));
    await waitFor(() => !!q("cw-contractor-dialog"), "the dialog");
    typeInto(must("cw-c-name"), "Kumar Services");
    typeInto(must("cw-c-gstin"), "33abc");
    await click(q("cw-contractor-save"));
    expect(text(q("cw-contractor-dialog"))).toContain("A GSTIN is 15 letters and digits");
    typeInto(must("cw-c-gstin"), "33ABCDE1234F1Z5");
    await click(q("cw-c-unit-2"));
    await click(q("cw-contractor-save"));
    await waitFor(() => calls("POST", `${API}/contractors`).length === 1, "the create");
    expect(calls("POST", `${API}/contractors`)[0].body).toMatchObject({
      name: "Kumar Services",
      gstin: "33ABCDE1234F1Z5",
      unitIds: [2],
    });
    await waitFor(() => !!q("cw-contractor-20"), "the new row");

    await click(q("cw-contractor-toggle-3"));
    await waitFor(() => !!q("cw-contractor-status-dialog"), "the confirmation");
    await click(q("cw-contractor-status-confirm"));
    await waitFor(() => calls("DELETE", `${API}/contractors/3`).length === 1, "the deactivation");

    await click(q("cw-contractor-workers-2"));
    await waitFor(() => lastGet(`${API}/workers`).includes("contractorId=2"), "their workers");
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("workers");
    // all of them, those who left too: a leaver can re-join (PATCH status active)
    expect(lastGet(`${API}/workers`)).not.toContain("status=");
    await waitFor(() => !!q("cw-row-CW-0010"), "the leaver");
    expect(q("cw-leave-CW-0010")).toBeNull();
    await click(q("cw-rejoin-CW-0010"));
    await waitFor(() => !!q("cw-rejoin-dialog"), "the re-join confirmation");
    await click(q("cw-rejoin-confirm"));
    await waitFor(() => calls("PATCH", `${API}/workers/10`).length === 1, "the re-join");
    expect(calls("PATCH", `${API}/workers/10`)[0].body).toEqual({ status: "active" });
    await waitFor(() => !!q("cw-leave-CW-0010"), "active again");
  });
});

describe("Daily Presence", () => {
  it("lists the day with first and last punch, searches, and downloads the Excel file", async () => {
    mountPage("/hr/Contracters-emp?tab=presence");
    await waitFor(() => !!q("cw-presence-row-CW-0007"), "the day");
    expect(lastGet(`${API}/presence`)).toBe(`${API}/presence?date=${TODAY}`);
    expect(text(q("cw-presence-counts"))).toBe("1 present · 2 absent of 3 (33%)");
    // present first
    const rows = [...document.body.querySelectorAll('[data-testid^="cw-presence-row-"]')].map((r) =>
      r.getAttribute("data-testid"),
    );
    expect(rows[0]).toBe("cw-presence-row-CW-0007");
    expect(text(q("cw-presence-row-CW-0007"))).toContain("08:12");
    expect(text(q("cw-presence-row-CW-0007"))).toContain("18:02");
    expect(text(q("cw-presence-status-CW-0008"))).toBe("Absent");

    typeInto(must("cw-presence-search"), "latha");
    await waitFor(() => !q("cw-presence-row-CW-0007"), "the search");
    expect(q("cw-presence-row-CW-0008")).not.toBeNull();
    typeInto(must("cw-presence-search"), "");

    typeInto(must("cw-presence-date"), "2026-11-30");
    await waitFor(() => lastGet(`${API}/presence`) === `${API}/presence?date=2026-11-30`, "the other day");
    expect(new URLSearchParams(window.location.search).get("date")).toBe("2026-11-30");

    await click(q("cw-presence-export"));
    await waitFor(() => h.download.mock.calls.length === 1, "the file");
    expect(lastGet(`${API}/export`)).toBe(`${API}/export?date=2026-11-30`);
    expect(h.download.mock.calls[0][1]).toBe("contract-presence-2026-11-30.xlsx");

    // a row opens the worker
    await click(q("cw-presence-row-CW-0008"));
    await waitFor(() => !!q("cw-worker-sheet"), "the drawer");
    expect(gets(`${API}/workers/8`)).toHaveLength(1);
  });
});

describe("permissions (a key per tab)", () => {
  it("shows only the tabs a role may see, never fetches a hidden one, and offers no change it cannot make", async () => {
    h.user.current = {
      role: "hr",
      isSuperAdmin: false,
      branchId: null,
      permissions: { "employees.contract.overview": "view", "employees.contract.presence": "view" },
    };
    mountPage("/hr/Contracters-emp?tab=contractors");
    await waitFor(() => text(q("cw-stat-registered-value")) === "3", "the Overview instead");
    expect(q("cw-tab-workers")).toBeNull();
    expect(q("cw-tab-contractors")).toBeNull();
    expect(must("cw-tabs").querySelectorAll("button").length).toBe(2);
    expect(q("cw-tab-presence")).not.toBeNull();
    expect(q("cw-add-worker")).toBeNull();
    expect(q("cw-add-contractor")).toBeNull();
    expect(gets(`${API}/contractors`)).toEqual([]);
    // a tile that leads to a hidden tab leads nowhere
    await click(must("cw-stat-not-enrolled").querySelector("button"));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("contractors");
    expect(gets(`${API}/workers`)).toEqual([]);

    await openTab("presence");
    await waitFor(() => !!q("cw-presence-row-CW-0007"), "the day");
    await click(q("cw-presence-row-CW-0007"));
    expect(q("cw-worker-sheet")).toBeNull();
    expect(gets(`${API}/workers/7`)).toEqual([]);
  });

  it("lets a View-only role browse the workers but not change them", async () => {
    h.user.current = {
      role: "hr",
      isSuperAdmin: false,
      branchId: null,
      permissions: { "employees.contract": "edit", "employees.contract.workers": "view" },
    };
    await openWorkers();
    expect(q("tab-view-only")).not.toBeNull();
    expect(q("cw-add-worker")).toBeNull();
    expect(q("cw-view-CW-0007")).not.toBeNull();
    expect(q("cw-edit-CW-0007")).toBeNull();
    expect(q("cw-unenrol-CW-0007")).toBeNull();
    expect(q("cw-leave-CW-0007")).toBeNull();
    // the Contractors tab follows the page (Edit)
    expect(q("cw-add-contractor")).not.toBeNull();
  });

  it("says so when nothing is open", async () => {
    h.user.current = { role: "hr", isSuperAdmin: false, branchId: null, permissions: { employees: "hidden" } };
    mountPage();
    await waitFor(() => !!q("cw-nothing-open"), "the note");
    expect(q("cw-tabs")).toBeNull();
    expect(world.gets).toEqual([]);
  });

  it("gives a unit login no unit picker: its own unit is sent", async () => {
    h.user.current = { ...ADMIN, isSuperAdmin: true, branchId: 1 };
    await openWorkers();
    expect(q("cw-filter-unit")).toBeNull();
    await click(q("cw-add-worker"));
    await waitFor(() => !!q("cw-worker-dialog"), "the dialog");
    expect(q("cw-w-unit")).toBeNull();
    typeInto(must("cw-w-name"), "UNIT LOGIN");
    typeInto(must("cw-w-contractor"), "2");
    await click(button("Add and get the device id"));
    await waitFor(() => calls("POST", `${API}/workers`).length === 1, "the create");
    expect(calls("POST", `${API}/workers`)[0].body).toMatchObject({ name: "UNIT LOGIN", unitId: 1 });
  });
});
