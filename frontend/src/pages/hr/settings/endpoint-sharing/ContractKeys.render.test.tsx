import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { setUnsavedGuard } from "../kit/leaveGuard";
import EndpointSharingTab from "../EndpointSharingTab";
import {
  CATALOG,
  DEPARTMENTS_ENDPOINT,
  all,
  clickId,
  copy,
  css,
  installBrowserStubs,
  installWorld,
  mount,
  q,
  settle,
  text,
  typeAt,
  unmount,
  waitFor,
  type World,
} from "./testing";

// Endpoint Sharing and the contract workers' headcount (2026-12-01): the dataset `contract_headcount` is read ONLY by a key
// of the new "Contract workers" category, and such a key reads nothing else. The catalog says which categories can read a
// dataset (`keyCategories`); the key form offers exactly those, the preview too, and the Data section says so.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  user: { current: null as Record<string, unknown> | null },
}));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ token: "t", user: h.user.current }) }));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

const SUPER = { role: "hr", employeeId: null, isSuperAdmin: true, permissions: {} };
const BASE = "/hr/settings?tab=endpoint_sharing";

/** The dataset as backend/api/shared_datasets.py serves it (keyCategories: ["contract"]). */
const CONTRACT_DATASET = {
  key: "contract_headcount",
  label: "Contract workers headcount",
  description: "Contract workers on one day: registered, present and absent, in total, per contractor and per unit.",
  fields: [
    { key: "date", label: "Date", type: "date", sensitivity: "basic", description: "The day." },
    {
      key: "scope",
      label: "Row kind",
      type: "string",
      sensitivity: "basic",
      description: "total, contractor or unit.",
    },
    {
      key: "registered",
      label: "Registered",
      type: "integer",
      sensitivity: "basic",
      description: "Workers who count.",
    },
    { key: "present", label: "Present", type: "integer", sensitivity: "basic", description: "With a punch." },
    { key: "absent", label: "Absent", type: "integer", sensitivity: "basic", description: "Without a punch." },
  ],
  filters: [
    {
      key: "date",
      label: "Date",
      type: "date",
      required: false,
      description: "The day; today when not sent.",
      values: [],
      default: null,
    },
  ],
  defaultOrdering: [],
  maxPageSize: 500,
  dateRange: null,
  categoryScope: "contract",
  keyCategories: ["contract"],
};

const CONTRACT_ENDPOINT = {
  ...copy(DEPARTMENTS_ENDPOINT),
  id: 9,
  slug: "contract-headcount",
  name: "Contract headcount for the ERP",
  dataset: "contract_headcount",
  datasetLabel: "Contract workers headcount",
  fields: ["date", "scope", "registered", "present", "absent"],
  origins: [],
  liveKeys: 0,
};

let world: World;

beforeAll(installBrowserStubs);
beforeEach(() => {
  vi.clearAllMocks();
  h.user.current = SUPER;
  (CATALOG.datasets as unknown[]).push(copy(CONTRACT_DATASET));
  world = installWorld(h.fetch);
  world.endpoints[9] = copy(CONTRACT_ENDPOINT);
  world.keys[9] = [];
});
afterEach(() => {
  CATALOG.datasets.pop();
  expect(world.unexpected).toEqual([]);
  unmount();
  setUnsavedGuard(null);
});

const openEndpoint = async (id: number, which: "data" | "access") => {
  mount(`${BASE}&sub=endpoints&endpoint=${id}&section=${which}`, EndpointSharingTab);
  await settle();
  await waitFor(() => q("endpoint-editor") !== null, "the editor");
};

describe("the Contract workers key category", () => {
  it("offers only Contract workers on a contract_headcount endpoint, already chosen, and makes a contract key", async () => {
    await openEndpoint(9, "access");
    await waitFor(() => q("key-form") !== null, "the key form");
    expect(q("key-category-staff")).toBeNull();
    expect(q("key-category-production")).toBeNull();
    const radio = q("key-category-contract") as HTMLInputElement;
    expect(radio).not.toBeNull();
    expect(radio.checked).toBe(true);
    expect(text(q("key-category"))).toContain("Contract workers");
    expect(text(q("key-category-note"))).toContain("only a Contract workers key can read");

    await typeAt("#es-key-label", "ERP headcount");
    await clickId("key-expiry-permanent");
    await clickId("key-create");
    await waitFor(() => q("key-reveal") !== null, "the key box");
    const write = world.writes[world.writes.length - 1];
    expect(write).toMatchObject({
      method: "POST",
      url: "/api/shared-endpoints/9/keys",
      body: { label: "ERP headcount", category: "contract", permanent: true },
    });
    await waitFor(() => all("key-row").length === 1, "the new key in the list");
    expect(text(all("key-row")[0])).toContain("Contract workers data only");
    // the form is reset, and the only category stays chosen
    expect((q("key-category-contract") as HTMLInputElement).checked).toBe(true);
  });

  it("never offers Contract workers for an employee dataset", async () => {
    await openEndpoint(3, "access");
    await waitFor(() => q("key-form") !== null, "the key form");
    expect(q("key-category-staff")).not.toBeNull();
    expect(q("key-category-production")).not.toBeNull();
    expect(q("key-category-contract")).toBeNull();
    expect((q("key-category-staff") as HTMLInputElement).checked).toBe(false);
  });

  it("says on the Data section who can read the dataset, and previews only as a Contract workers key", async () => {
    await openEndpoint(9, "data");
    expect(text(q("dataset-contract-note"))).toContain("Only a key of the Contract workers category");
    const options = [...(css("#es-dataset") as HTMLSelectElement).options].map((o) => o.text);
    expect(options).toContain("Contract workers headcount (Contract workers keys only)");
    expect(options).toContain("Departments");
    const previewAs = [...(css("#es-preview-category") as HTMLSelectElement).options].map((o) => o.value);
    expect(previewAs).toEqual(["", "contract"]);
  });

  it("keeps the employee datasets' preview to Staff and Production", async () => {
    await openEndpoint(3, "data");
    expect(q("dataset-contract-note")).toBeNull();
    const previewAs = [...(css("#es-preview-category") as HTMLSelectElement).options].map((o) => o.value);
    expect(previewAs).toEqual(["", "staff", "production"]);
  });
});
