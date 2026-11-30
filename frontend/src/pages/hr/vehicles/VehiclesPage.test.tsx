import { cloneElement, type ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import CompanyVehicles from "./VehiclesPage";
import {
  ARUN,
  AVAILABILITY_ROWS,
  CATEGORIES,
  DASHBOARD,
  LOOKUPS,
  MEENA,
  REPORT,
  SERVICE_RECORD,
  SETTINGS,
  day,
  trip,
} from "./fixtures";
import {
  apiError,
  buttonNamed,
  choose,
  click,
  here,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// Company Vehicle: ONE row of tabs (each its own path), the dashboard's tiles and cards in the owner's colours with the
// overdue badge, the booking dialog (free vehicles only, the overlap refusal with its booking), Mark returned, permanent
// assign / change / end, service create / complete (an open record blocks assignment), the reports' exports and Settings.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), user: null as unknown }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: h.user, token: "tok" }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/components/HrLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
// jsdom has no layout, so recharts' ResponsiveContainer would draw nothing: give the charts a fixed size
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) =>
      cloneElement(children, { width: 400, height: 200 }),
  };
});

vi.setConfig({ testTimeout: 20_000 });

type Call = { method: string; url: string; body: Record<string, unknown> | null; options?: RequestInit };
let calls: Call[];
/** Answers that replace the default for a "METHOD /path" (a function may throw a refusal). */
let overrides: Record<string, (call: Call) => unknown>;

const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

beforeAll(() => {
  installBrowserStubs();
  URL.createObjectURL = vi.fn(() => "blob:x") as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
});

beforeEach(() => {
  calls = [];
  overrides = {};
  h.user = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const call: Call = { method, url, body, options: init };
    calls.push(call);
    const [path] = url.split("?");
    const own = overrides[`${method} ${path}`];
    if (own) return own(call);
    if (method === "GET") {
      if (path === "/api/vehicles/dashboard") return copy(DASHBOARD);
      if (path === "/api/vehicles/lookups") return copy(LOOKUPS);
      if (path === "/api/vehicles/people") return [ARUN, MEENA];
      if (path === "/api/vehicles/settings") return copy(SETTINGS);
      if (path === "/api/vehicles/categories") return copy(CATEGORIES);
      if (path === "/api/vehicles/availability")
        return { start: "", end: "", vehicles: copy(AVAILABILITY_ROWS), availableCount: 1, employeeConflict: null };
      if (path === "/api/vehicles/trips")
        return {
          items: [
            trip(21, 2),
            trip(23, 1, { status: "scheduled", startAt: new Date(Date.now() + 86_400_000).toISOString() }),
          ],
          total: 2,
          page: 1,
          pageSize: 25,
          counts: { scheduled: 1, active: 1, overdue: 0, returned: 0, cancelled: 0 },
        };
      if (path === "/api/vehicles/permanent")
        return {
          items: [
            {
              id: 41,
              vehicleId: 4,
              vehicle: LOOKUPS.vehicles[3],
              employee: MEENA,
              driver: null,
              fromDate: day(-30),
              toDate: null,
              isCurrent: true,
              reason: "MD's car",
              assignedBy: "Asha",
              endedBy: null,
              endReason: null,
            },
          ],
          total: 1,
          page: 1,
          pageSize: 500,
        };
      if (path === "/api/vehicles/service")
        return {
          items: [copy(SERVICE_RECORD)],
          total: 1,
          page: 1,
          pageSize: 500,
          counts: { open: 1, completed: 0, cancelled: 0 },
          totals: { costParts: 1200, costLabour: 300, costTotal: 1500 },
          upcomingDue: [],
        };
      if (path.startsWith("/api/vehicles/reports/") && path.endsWith("/export")) return new Blob(["x"]);
      if (path.startsWith("/api/vehicles/reports/")) return { ...copy(REPORT), kind: path.split("/").pop() };
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const tabLabels = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
const writes = () => calls.filter((c) => c.method !== "GET");
const toneOf = (id: string) => must(id).getAttribute("data-tone");

/** Opens a PersonPicker and picks the employee. */
async function pickPerson(testId: string, id: number) {
  await click(must(testId));
  await waitFor(() => !!q(`${testId}-option-${id}`), "the employee list");
  await click(must(`${testId}-option-${id}`));
}

describe("Company Vehicle: the page and its tabs", () => {
  it("opens the Dashboard from the bare address, with ONE row of seven tabs, each tab in the path", async () => {
    mount("/hr/vehicles", CompanyVehicles);
    await waitFor(() => !!q("vehicle-dashboard"), "the dashboard");
    expect(here()).toBe("/hr/vehicles/dashboard");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual([
      "Dashboard",
      "Vehicles",
      "Assignments",
      "Service & maintenance",
      "Drivers",
      "Reports",
      "Settings",
    ]);
    const service = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) =>
      text(b).includes("Service & maintenance"),
    );
    await click(service);
    await waitFor(() => !!q("service-row-31"), "the service records");
    expect(here()).toBe("/hr/vehicles/service");
  });
});

describe("the dashboard", () => {
  it("shows the count tiles and every vehicle in the owner's colour, with its words", async () => {
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("vehicle-card-1"), "the cards");
    expect(text(must("tile-total-value"))).toBe("5");
    expect(text(must("tile-available-value"))).toBe("1");
    expect(text(must("tile-inUse-value"))).toBe("2");
    expect(text(must("tile-permanent-value"))).toBe("1");
    expect(text(must("tile-service-value"))).toBe("1");
    expect(text(must("tile-overdue-value"))).toBe("1");

    // Green available, Blue in use, Purple permanent, Orange service, Red overdue: colour AND words
    const expected: [number, string, string, string][] = [
      [1, "available", "success", "border-l-green-500"],
      [2, "in_use", "info", "border-l-blue-500"],
      [3, "overdue", "danger", "border-l-red-500"],
      [4, "permanent", "accent", "border-l-purple-500"],
      [5, "service", "caution", "border-l-orange-500"],
    ];
    for (const [id, status, tone, edge] of expected) {
      const card = must(`vehicle-card-${id}`);
      expect(card.getAttribute("data-status")).toBe(status);
      expect(card.className).toContain(edge);
      expect(toneOf(`card-status-${id}`)).toBe(tone);
      expect(text(must(`card-status-${id}`)).length).toBeGreaterThan(0);
    }
    expect(text(must("card-status-1"))).toBe("Available");
    expect(text(must("card-status-3"))).toBe("Overdue return");
    // the plate, the holder and the driver
    expect(text(must("card-plate-1"))).toContain("TN 38 AB 1234");
    expect(text(must("vehicle-card-2"))).toContain("Arun Kumar");
    expect(text(must("card-driver-2"))).toContain("Driver: Murugan");
    expect(text(must("vehicle-card-4"))).toContain("Meena Devi");
    expect(text(must("vehicle-card-4"))).toContain("Permanently assigned since");
    expect(text(must("card-alerts-1"))).toContain("Insurance expires in 12 days");
  });

  it("marks an overdue return in red with how late it is, and the tile filters the cards", async () => {
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("card-overdue-3"), "the overdue badge");
    expect(text(must("card-overdue-3"))).toBe("Overdue · 1 h 20 min late");
    expect(must("card-overdue-3").className).toContain("bg-red-600");
    expect(text(must("vehicle-card-3"))).toContain("Was due");

    await click(must("tile-overdue"));
    await waitFor(() => !q("vehicle-card-1"), "the filter");
    expect(q("vehicle-card-3")).not.toBeNull();
    expect(new URLSearchParams(window.location.search).get("status")).toBe("overdue");

    // "In use" counts the overdue ones too
    await click(must("tile-inUse"));
    await waitFor(() => !!q("vehicle-card-2"), "in use");
    expect(q("vehicle-card-3")).not.toBeNull();
    expect(q("vehicle-card-1")).toBeNull();
  });

  it("draws today's timeline, the charts and the alerts", async () => {
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("today-row-2"), "the timeline");
    const bar = must("today-bar-2-0");
    expect(bar.getAttribute("data-status")).toBe("active");
    expect(bar.getAttribute("aria-label")).toContain("Arun Kumar");
    expect(text(must("chart-status-legend"))).toContain("Overdue return");
    expect(must("chart-week").querySelectorAll(".recharts-bar-rectangle").length).toBeGreaterThan(0);
    expect(text(must("vehicle-alerts"))).toContain("Insurance expires in 12 days");
    expect(text(must("vehicle-alerts"))).toContain("Driving licence expires in 20 days");
  });

  it("blocks booking a vehicle that is under service or permanently assigned, and says why", async () => {
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("card-assign-5"), "the cards");
    expect((must("card-assign-5") as HTMLButtonElement).disabled).toBe(true);
    expect((must("card-service-5") as HTMLButtonElement).disabled).toBe(true);
    expect((must("card-assign-4") as HTMLButtonElement).disabled).toBe(true);
    expect((must("card-assign-1") as HTMLButtonElement).disabled).toBe(false);
    // only a vehicle that is out can be marked returned
    expect(q("card-return-2")).not.toBeNull();
    expect(q("card-return-3")).not.toBeNull();
    expect(q("card-return-1")).toBeNull();
  });
});

describe("booking a vehicle", () => {
  it("offers only the free vehicles, explains the busy ones, and shows an overlap refusal with its booking", async () => {
    overrides["POST /api/vehicles/trips"] = () => {
      throw apiError(409, {
        error: "The vehicle is already booked for Ravi Shankar from 28-11-2026 15:00 to 28-11-2026 18:00.",
        code: "overlap",
        conflict: trip(24, 1, { employee: { ...ARUN, name: "Ravi Shankar" } }),
      });
    };
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("card-assign-1"), "the cards");
    await click(must("card-assign-1"));
    await waitFor(() => !!q("free-1"), "the free vehicles");
    expect(text(must("trip-free-count"))).toBe("1 free in this window");
    expect(q("free-2")).toBeNull();
    expect(text(must("trip-busy"))).toContain("Booked for Ravi Shankar");
    const availability = calls.find((c) => c.url.startsWith("/api/vehicles/availability"))!;
    const params = new URLSearchParams(availability.url.split("?")[1]);
    expect(params.get("start")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(params.get("end")! > params.get("start")!).toBe(true);
    // the card's vehicle is picked already
    expect(must("free-1").getAttribute("aria-checked")).toBe("true");

    // nothing is sent while the form has problems
    await click(must("trip-save"));
    expect(text(must("book-dialog"))).toContain("Choose the employee.");
    expect(text(must("book-dialog"))).toContain("Enter the purpose.");
    expect(writes()).toHaveLength(0);

    await pickPerson("trip-employee", 7);
    await waitFor(() => text(must("trip-employee")).includes("Arun Kumar"), "the employee");
    await typeInto(must("trip-purpose") as HTMLInputElement, "Client delivery");
    await click(must("trip-save"));
    await waitFor(() => !!q("trip-error"), "the refusal");
    expect(text(must("trip-error"))).toContain("already booked for Ravi Shankar");
    expect(text(must("trip-conflict"))).toContain("Ravi Shankar");
    const sent = writes()[0];
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe("/api/vehicles/trips");
    expect(sent.body).toMatchObject({ vehicleId: 1, employeeId: 7, purpose: "Client delivery", driverId: null });
    expect(sent.body).not.toHaveProperty("holderReleased");
  });

  it("books and closes, telling the server's warnings", async () => {
    overrides["POST /api/vehicles/trips"] = () => ({
      ...trip(30, 1),
      warnings: ["The driver's licence expires before the return."],
    });
    mount("/hr/vehicles/assignments", CompanyVehicles);
    await waitFor(() => !!q("trips-book"), "the trips");
    await click(must("trips-book"));
    await waitFor(() => !!q("free-1"), "the free vehicles");
    await click(must("free-1"));
    await pickPerson("trip-employee", 7);
    await typeInto(must("trip-purpose") as HTMLInputElement, "Bank visit");
    await choose('[data-testid="trip-driver"]', "5");
    await click(must("trip-save"));
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast.mock.calls[0][0].title).toBe("Vehicle booked");
    expect(h.toast.mock.calls[0][0].description).toContain("licence expires before the return");
    expect(writes()[0].body).toMatchObject({ vehicleId: 1, employeeId: 7, driverId: 5 });
    await waitFor(() => !q("book-dialog"), "the dialog to close");
  });
});

describe("returning a vehicle", () => {
  it("marks it returned with the time, the end odometer and the remarks", async () => {
    overrides["POST /api/vehicles/trips/21/return"] = () => trip(21, 2, { status: "returned" });
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("card-return-2"), "the cards");
    await click(must("card-return-2"));
    await waitFor(() => !!q("return-dialog"), "the return dialog");
    expect(text(must("return-dialog"))).toContain("Arun Kumar");
    await typeInto(must("return-odometer") as HTMLInputElement, "12345");
    await typeInto(must("return-remarks") as HTMLTextAreaElement, "Full tank, no scratches");
    await click(must("return-save"));
    await waitFor(() => writes().length > 0, "the return");
    const sent = writes()[0];
    expect(sent.url).toBe("/api/vehicles/trips/21/return");
    expect(sent.body).toMatchObject({ endOdometer: 12345, remarks: "Full tank, no scratches" });
    expect(String(sent.body!.actualReturnAt)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast.mock.calls[0][0].title).toBe("Marked returned");
  });

  it("refuses an end odometer below the start reading before sending", async () => {
    mount("/hr/vehicles/assignments", CompanyVehicles);
    await waitFor(() => !!q("trip-return-21"), "the trips");
    await click(must("trip-return-21"));
    await waitFor(() => !!q("return-dialog"), "the return dialog");
    await typeInto(must("return-odometer") as HTMLInputElement, "100");
    await click(must("return-save"));
    expect(text(must("return-dialog"))).toContain("Less than the start reading (12000 km).");
    expect(writes()).toHaveLength(0);
  });
});

describe("permanent assignments", () => {
  it("assigns, shows the current holder when changing, and ends an assignment", async () => {
    overrides["POST /api/vehicles/1/permanent"] = () => ({ id: 50 });
    overrides["POST /api/vehicles/4/permanent"] = () => ({ id: 51 });
    overrides["POST /api/vehicles/4/permanent/end"] = () => ({ id: 41 });
    mount("/hr/vehicles/assignments?view=permanent", CompanyVehicles);
    await waitFor(() => !!q("permanent-row-4"), "the permanent list");
    expect((must("assignments-view") as HTMLSelectElement).value).toBe("permanent");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(text(must("permanent-row-4"))).toContain("Meena Devi");
    expect(text(must("permanent-none-1"))).toBe("Not assigned");

    // assign: both problems shown, nothing sent, then sent
    await click(must("permanent-assign-1"));
    await waitFor(() => !!q("permanent-dialog"), "the dialog");
    await click(must("permanent-save"));
    expect(text(must("permanent-dialog"))).toContain("Choose the employee, the driver, or both.");
    expect(text(must("permanent-dialog"))).toContain("Enter the reason.");
    expect(writes()).toHaveLength(0);
    await pickPerson("permanent-employee", 7);
    await typeInto(must("permanent-reason") as HTMLTextAreaElement, "Sales rounds");
    await click(must("permanent-save"));
    await waitFor(() => writes().length === 1, "the assignment");
    expect(writes()[0]).toMatchObject({ url: "/api/vehicles/1/permanent" });
    expect(writes()[0].body).toMatchObject({ employeeId: 7, driverId: null, fromDate: day(), reason: "Sales rounds" });
    await waitFor(() => !q("permanent-dialog"), "the dialog to close");

    // change: the dialog names who has it now
    await click(must("permanent-assign-4"));
    await waitFor(() => !!q("permanent-current"), "the current holder");
    expect(text(must("permanent-current"))).toContain("Now with Meena Devi");
    await choose('[data-testid="permanent-driver"]', "5");
    await typeInto(must("permanent-reason") as HTMLTextAreaElement, "New driver only");
    await click(must("permanent-save"));
    await waitFor(() => writes().length === 2, "the change");
    expect(writes()[1].body).toMatchObject({ employeeId: null, driverId: 5 });
    await waitFor(() => !q("permanent-dialog"), "the dialog to close");

    // end
    await click(must("permanent-end-4"));
    await waitFor(() => !!q("permanent-end-dialog"), "the end dialog");
    await typeInto(must("end-reason") as HTMLTextAreaElement, "MD changed car");
    await click(must("end-save"));
    await waitFor(() => writes().length === 3, "the end");
    expect(writes()[2]).toMatchObject({ url: "/api/vehicles/4/permanent/end" });
    expect(writes()[2].body).toEqual({ toDate: day(), reason: "MD changed car" });
  });
});

describe("service & maintenance", () => {
  it("sends a vehicle to service (it then cannot be assigned) and tells of bookings in that time", async () => {
    overrides["POST /api/vehicles/service"] = () => ({ ...SERVICE_RECORD, id: 32, conflictingTrips: [trip(23, 1)] });
    mount("/hr/vehicles/dashboard", CompanyVehicles);
    await waitFor(() => !!q("card-service-1"), "the cards");
    await click(must("card-service-1"));
    await waitFor(() => !!q("service-dialog"), "the service dialog");
    expect(text(must("service-blocks"))).toContain("cannot be assigned");
    await click(must("service-save"));
    expect(text(must("service-dialog"))).toContain("Enter the reason.");
    expect(writes()).toHaveLength(0);
    await typeInto(must("service-reason") as HTMLInputElement, "Periodic service");
    await typeInto(must("service-parts") as HTMLInputElement, "1000");
    await typeInto(must("service-labour") as HTMLInputElement, "500");
    expect(text(must("service-dialog"))).toContain("Parts + labour = ₹1,500");
    expect((must("service-total") as HTMLInputElement).value).toBe("1500");
    await click(must("service-save"));
    await waitFor(() => writes().length === 1, "the record");
    expect(writes()[0].url).toBe("/api/vehicles/service");
    expect(writes()[0].body).toMatchObject({
      vehicleId: 1,
      type: "service",
      reason: "Periodic service",
      costParts: 1000,
      costLabour: 500,
      costTotal: 1500,
      startDate: day(),
    });
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast.mock.calls[0][0].description).toContain("1 booking falls in this time");
  });

  it("lists the open records and completes one with its costs", async () => {
    overrides["POST /api/vehicles/service/31/complete"] = () => ({ ...SERVICE_RECORD, status: "completed" });
    mount("/hr/vehicles/service", CompanyVehicles);
    await waitFor(() => !!q("service-row-31"), "the records");
    expect(text(must("service-row-31"))).toContain("Brake noise");
    expect(toneOf("service-status-31")).toBe("caution");
    expect(text(must("service-spent"))).toContain("₹1,500");
    expect(calls.some((c) => c.url.startsWith("/api/vehicles/service?") && c.url.includes("status=open"))).toBe(true);
    await click(must("service-complete-31"));
    await waitFor(() => !!q("complete-dialog"), "the complete dialog");
    expect((must("complete-parts") as HTMLInputElement).value).toBe("1200");
    await typeInto(must("complete-labour") as HTMLInputElement, "400");
    await click(must("complete-save"));
    await waitFor(() => writes().length === 1, "the completion");
    expect(writes()[0].url).toBe("/api/vehicles/service/31/complete");
    expect(writes()[0].body).toMatchObject({ completedOn: day(), costParts: 1200, costLabour: 400, costTotal: 1600 });
  });

  it("cancels an open record with a reason", async () => {
    overrides["POST /api/vehicles/service/31/cancel"] = () => ({ ...SERVICE_RECORD, status: "cancelled" });
    mount("/hr/vehicles/service", CompanyVehicles);
    await waitFor(() => !!q("service-cancel-31"), "the records");
    await click(must("service-cancel-31"));
    await waitFor(() => !!q("cancel-service-dialog"), "the cancel dialog");
    await typeInto(must("cancel-service-reason") as HTMLTextAreaElement, "Entered twice");
    await click(must("cancel-service-save"));
    await waitFor(() => writes().length === 1, "the cancel");
    expect(writes()[0]).toMatchObject({ url: "/api/vehicles/service/31/cancel", body: { reason: "Entered twice" } });
  });
});

describe("reports", () => {
  it("previews a report with its totals and exports it as Excel and PDF with the same filters", async () => {
    mount("/hr/vehicles/reports", CompanyVehicles);
    await waitFor(() => !!q("report-row-1"), "the preview");
    expect(text(must("report-row-1"))).toContain("₹2,500.5");
    expect(text(must("report-totals"))).toContain("Total");
    expect(text(must("report-totals"))).toContain("₹4,000.5");
    expect(text(must("report-summary"))).toContain("Vehicles");

    await click(must("report-export-xlsx"));
    await waitFor(() => calls.some((c) => c.url.includes("/export")), "the Excel export");
    const xlsx = calls.find((c) => c.url.includes("/export"))!;
    expect(xlsx.url).toMatch(/^\/api\/vehicles\/reports\/availability\/export\?/);
    expect(new URLSearchParams(xlsx.url.split("?")[1]).get("fmt")).toBe("xlsx");
    expect((xlsx.options as { responseType?: string }).responseType).toBe("blob");

    await click(must("report-export-pdf"));
    await waitFor(() => calls.filter((c) => c.url.includes("/export")).length === 2, "the PDF export");
    const pdf = calls.filter((c) => c.url.includes("/export"))[1];
    expect(new URLSearchParams(pdf.url.split("?")[1]).get("fmt")).toBe("pdf");
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it("asks a service report with its own filters", async () => {
    mount("/hr/vehicles/reports?report=service_history", CompanyVehicles);
    await waitFor(() => !!q("report-service-status"), "the maintenance status filter");
    await choose('[data-testid="report-service-status"]', "open");
    await waitFor(
      () =>
        calls.some(
          (c) => c.url.startsWith("/api/vehicles/reports/service_history?") && c.url.includes("maintenanceStatus=open"),
        ),
      "the filtered report",
    );
    const last = calls.filter((c) => c.url.startsWith("/api/vehicles/reports/service_history?")).pop()!;
    const params = new URLSearchParams(last.url.split("?")[1]);
    expect(params.get("from")).toBe(`${day().slice(0, 4)}-01-01`);
    expect(params.get("to")).toBe(day());
    await click(must("report-export-pdf"));
    await waitFor(() => calls.some((c) => c.url.includes("/service_history/export")), "the export");
    expect(calls.find((c) => c.url.includes("/service_history/export"))!.url).toContain("maintenanceStatus=open");
  });

  it("tells when an export is refused", async () => {
    overrides["GET /api/vehicles/reports/availability/export"] = () => {
      throw apiError(413, { error: "Too many rows for a PDF.", code: "too_many_rows" });
    };
    mount("/hr/vehicles/reports", CompanyVehicles);
    await waitFor(() => !!q("report-row-0"), "the preview");
    await click(must("report-export-pdf"));
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast.mock.calls[0][0]).toMatchObject({ title: "Could not export the PDF", variant: "destructive" });
    expect(h.toast.mock.calls[0][0].description).toBe("Too many rows for a PDF.");
  });
});

describe("settings", () => {
  it("shows one section at a time from a dropdown and saves the rules", async () => {
    overrides["PUT /api/vehicles/settings"] = (c) => ({ ...SETTINGS, ...c.body });
    mount("/hr/vehicles/settings", CompanyVehicles);
    await waitFor(() => !!q("category-row-1"), "the categories");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(text(must("category-row-3"))).toContain("Switched off");
    await choose('[data-testid="settings-section"]', "rules");
    await waitFor(() => !!q("set-overdueGraceMinutes"), "the rules");
    expect(q("category-row-1")).toBeNull();
    expect((must("set-overdueGraceMinutes") as HTMLInputElement).value).toBe("30");
    await typeInto(must("set-overdueGraceMinutes") as HTMLInputElement, "45");
    await typeInto(must("set-maxTripHours") as HTMLInputElement, "");
    await click(buttonNamed("Save vehicle settings"));
    await waitFor(() => writes().length === 1, "the save");
    expect(writes()[0].url).toBe("/api/vehicles/settings");
    expect(writes()[0].body).toMatchObject({
      overdueGraceMinutes: 45,
      maxTripHours: 0,
      bookingDaysAhead: 30,
      notifyOverdueEmail: false,
      notifyEmails: [],
    });
    expect((writes()[0].body!.serviceIntervals as unknown[]).length).toBe(3);
  });

  it("will not switch the overdue email on without an address", async () => {
    mount("/hr/vehicles/settings?section=notifications", CompanyVehicles);
    await waitFor(() => !!q("settings-notifications"), "the notifications");
    await click(document.getElementById("set-notifyOverdueEmail"));
    await click(buttonNamed("Save vehicle settings"));
    expect(text(must("settings-notifications"))).toContain("Enter at least one email address.");
    expect(writes()).toHaveLength(0);
    await typeInto(must("set-notifyEmails") as HTMLInputElement, "hr@uktextiles.in, admin@uktextiles.in");
    overrides["PUT /api/vehicles/settings"] = (c) => ({ ...SETTINGS, ...c.body });
    await click(buttonNamed("Save vehicle settings"));
    await waitFor(() => writes().length === 1, "the save");
    expect(writes()[0].body).toMatchObject({
      notifyOverdueEmail: true,
      notifyEmails: ["hr@uktextiles.in", "admin@uktextiles.in"],
    });
  });
});

describe("the fleet", () => {
  it("lists the vehicles in the house table and shows a duplicate registration on its field", async () => {
    overrides["GET /api/vehicles"] = () => ({
      items: CARDS_AS_VEHICLES(),
      total: 2,
      page: 1,
      pageSize: 500,
      counts: {},
    });
    overrides["POST /api/vehicles"] = () => {
      throw apiError(409, {
        error: "A vehicle with registration number TN 38 AB 1234 already exists.",
        code: "duplicate_registration",
        conflict: { id: 1, registrationNo: "TN 38 AB 1234" },
      });
    };
    mount("/hr/vehicles/fleet", CompanyVehicles);
    await waitFor(() => !!q("fleet-row-1"), "the fleet");
    expect(text(must("fleet-row-1"))).toContain("Sales car 1");
    expect(toneOf("fleet-status-1")).toBe("success");
    expect(toneOf("fleet-status-2")).toBe("info");
    await click(must("add-vehicle"));
    await waitFor(() => !!q("vehicle-dialog"), "the dialog");
    await typeInto(must("veh-registrationNo") as HTMLInputElement, "tn 38-ab 1234");
    expect(text(must("veh-plate-preview"))).toContain("TN 38 AB 1234");
    await typeInto(must("veh-name") as HTMLInputElement, "Sales car 3");
    await choose('[data-testid="veh-categoryId"]', "2");
    await typeInto(must("veh-insuranceExpiry") as HTMLInputElement, day(200));
    await click(must("vehicle-save"));
    await waitFor(() => writes().length === 1, "the save");
    expect(writes()[0].body).toMatchObject({
      registrationNo: "TN 38 AB 1234",
      name: "Sales car 3",
      categoryId: 2,
      insuranceExpiry: day(200),
    });
    await waitFor(() => text(must("vehicle-dialog")).includes("already exists"), "the refusal");
  });
});

/** Two vehicles as GET vehicles sends them (availability as an object). */
function CARDS_AS_VEHICLES() {
  const base = {
    make: "Maruti",
    model: "Ertiga",
    year: 2022,
    fuelType: "petrol",
    fuelTypeLabel: "Petrol",
    colour: "White",
    seatingCapacity: 7,
    loadCapacity: "",
    chassisNo: "",
    engineNo: "",
    branch: null,
    notes: "",
    insuranceExpiry: day(12),
    fitnessExpiry: null,
    pollutionExpiry: null,
    permitExpiry: null,
    roadTaxExpiry: null,
    currentOdometer: 12000,
    status: "active",
    statusLabel: "Active",
    isReadOnly: false,
    photoUrl: null,
    nextTrip: null,
    openService: null,
  };
  return [
    {
      ...base,
      id: 1,
      registrationNo: "TN 38 AB 1234",
      name: "Sales car 1",
      category: CATEGORIES[1],
      availability: { status: "available", statusLabel: "Available", colour: "green" },
      permanent: null,
      currentTrip: null,
      alerts: [
        { kind: "insurance", label: "Insurance expires in 12 days", dueDate: day(12), daysLeft: 12, severity: "due" },
      ],
    },
    {
      ...base,
      id: 2,
      registrationNo: "TN 38 CD 5678",
      name: "Sales car 2",
      category: CATEGORIES[1],
      availability: { status: "in_use", statusLabel: "In use", colour: "blue" },
      permanent: null,
      currentTrip: {
        id: 21,
        employee: ARUN,
        driver: null,
        startAt: day(),
        expectedReturnAt: day(1),
        overdueMinutes: 0,
      },
      alerts: [],
    },
  ];
}
