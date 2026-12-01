import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import FormsCreationPage from "./FormsCreationPage";
import {
  apiError,
  buttonNamed,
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

// Forms (/hr/Forms-creation): ONE row of tabs, the six tiles, the forms table with icon actions, the Submissions and
// Not responded lists with the form picker, a submission's review (decide per field, reject with a reason, apply after
// the dry run's old -> new list), the builder (checks, payload, live preview), and a View-only role.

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

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[];
let overrides: Record<string, (call: Call) => unknown>;

const STATS = {
  audience: 140,
  submitted: 12,
  pending: 3,
  approved: 6,
  rejected: 1,
  partiallyApproved: 2,
  correctionRequested: 0,
  applied: 4,
  notResponded: 128,
};

const FORMS = [
  {
    id: 1,
    title: "Employee Master Data",
    kind: "master_data",
    mode: "missing_only",
    status: "open",
    enabled: true,
    token: "tok1",
    audience: { mode: "all" },
    fieldCount: 24,
    stats: STATS,
    updatedAt: "2026-12-01T09:00:00",
  },
  {
    id: 2,
    title: "T-shirt sizes",
    kind: "custom",
    mode: "custom_fields",
    status: "draft",
    enabled: true,
    token: "tok2",
    audience: { mode: "selected", employeeIds: [5, 6] },
    fieldCount: 2,
    stats: { submitted: 0, pending: 0 },
  },
];

const SUBMISSIONS = {
  results: [
    {
      id: 50,
      formId: 1,
      employee: { id: 7, name: "Arun Kumar", code: "30020", department: "Cutting" },
      status: "pending",
      submittedAt: "2026-12-01T10:15:00",
      version: 2,
      changedCount: 3,
    },
    {
      id: 51,
      formId: 1,
      employee: { id: 8, name: "Meena Devi", code: "30021", department: "Sewing" },
      status: "applied",
      submittedAt: "2026-11-30T10:15:00",
      reviewedAt: "2026-11-30T12:00:00",
      reviewedBy: { name: "Asha" },
      changedCount: 1,
      approvedCount: 1,
      rejectedCount: 0,
    },
  ],
  count: 2,
};

const DETAIL = {
  id: 50,
  formId: 1,
  formTitle: "Employee Master Data",
  employee: { id: 7, name: "Arun Kumar", code: "30020", department: "Cutting", designation: "Tailor" },
  status: "pending",
  submittedAt: "2026-12-01T10:15:00",
  version: 2,
  values: [
    {
      fieldId: 10,
      label: "Phone",
      section: "Contact",
      mapping: "phone",
      existing: "",
      new: "9876543210",
      changeKind: "added",
    },
    {
      fieldId: 11,
      label: "IFSC",
      section: "Bank",
      mapping: "ifsc",
      existing: "SBIN0001",
      new: "SBIN0002",
      changeKind: "modified",
      decision: "approved",
    },
    {
      fieldId: 12,
      label: "Account number",
      section: "Bank",
      mapping: "bankAccount",
      existing: "XXXX1234",
      new: "XXXX9876",
      newFull: "123456789876",
      changeKind: "modified",
      sensitive: true,
    },
    {
      fieldId: 13,
      label: "City",
      section: "Address",
      mapping: "city",
      existing: "Tiruppur",
      new: "Tiruppur",
      changeKind: "same",
    },
    { fieldId: 14, label: "T-shirt", section: "Other", mapping: null, new: "L", changeKind: "custom" },
  ],
  history: [{ at: "2026-12-01T10:15:00", by: "Arun Kumar", action: "Submitted", detail: "Version 2" }],
};

const CATALOG = {
  sections: [{ key: "bank", label: "Bank" }],
  fields: [
    { key: "ifsc", label: "IFSC", section: "bank", type: "text" },
    { key: "bankAccount", label: "Account number", section: "bank", type: "text", sensitive: true },
  ],
};

const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const writes = () => calls.filter((c) => c.method !== "GET");
const clipboard = vi.fn(async () => {});

beforeAll(() => {
  installBrowserStubs();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
});

beforeEach(() => {
  calls = [];
  overrides = {};
  h.user = null;
  h.toast.mockReset();
  clipboard.mockClear();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const call: Call = { method, url, body };
    calls.push(call);
    const [path] = url.split("?");
    const own = overrides[`${method} ${path}`];
    if (own) return own(call);
    if (method === "GET") {
      if (path === "/api/forms") return copy(FORMS);
      if (path === "/api/forms/1/stats") return copy(STATS);
      if (path === "/api/forms/1/submissions") return copy(SUBMISSIONS);
      if (path === "/api/forms/1/not-responded")
        return {
          results: [{ id: 9, name: "Ravi S", code: "30030", designation: "Helper", branch: "Unit 2" }],
          count: 1,
        };
      if (path === "/api/forms/submissions/50") return copy(DETAIL);
      if (path === "/api/forms/field-catalog") return copy(CATALOG);
      if (path === "/api/branches") return [{ id: 1, name: "Unit 1", isHeadOffice: true }];
      if (path === "/api/departments") return [{ id: 4, name: "Cutting", category: "production" }];
    }
    if (method === "POST" && path.endsWith("/status")) return {};
    if (method === "POST" && path === "/api/forms/submissions/50/decide") return {};
    if (method === "POST" && path === "/api/forms/submissions/50/apply") {
      return call.body?.dryRun
        ? { items: [{ fieldId: 11, label: "IFSC", old: "SBIN0001", new: "SBIN0002" }] }
        : { applied: 1, status: "partially_applied", items: [{ fieldId: 11, label: "IFSC" }] };
    }
    if (method === "POST" && path === "/api/forms")
      return { ...copy(call.body), id: 9, token: "tok9", status: "draft" };
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

/** A tab's words without its count ("Forms(2)" -> "Forms"). */
const tabWords = (b: Element) => text(b.querySelector(".ptab-label")).replace(/\(\d+\)$/, "");
const tabLabels = () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map(tabWords);
const tab = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => tabWords(b) === label);

describe("the page", () => {
  it("has ONE row of three tabs, the six tiles and the forms in the house table", async () => {
    mount("/hr/Forms-creation", FormsCreationPage);
    await waitFor(() => !!q("form-row-1"), "the forms");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual(["Forms", "Submissions", "Not responded"]);
    expect(text(must("tile-submitted-value"))).toBe("12");
    expect(text(must("tile-notResponded-value"))).toBe("128");
    expect(text(must("form-responses-1"))).toBe("12 / 140");
    expect(text(must("form-status-1"))).toBe("Open");
    expect(text(must("form-status-2"))).toBe("Draft");
    expect(text(must("form-row-2"))).toContain("2 selected employees");
    expect(q("forms-new")).not.toBeNull();
    // the master form cannot be deleted; actions are icons with labels
    expect(must("form-edit-1").getAttribute("aria-label")).toBe("Edit the form");
    expect(q("form-close-1")).not.toBeNull();
    expect(q("form-open-2")).not.toBeNull();
  });

  it("copies the employees' link and opens a draft form", async () => {
    mount("/hr/Forms-creation", FormsCreationPage);
    await waitFor(() => !!q("form-row-2"), "the forms");
    await click(must("form-copy-1"));
    await waitFor(() => clipboard.mock.calls.length > 0, "the copy");
    expect(clipboard).toHaveBeenCalledWith(`${window.location.origin}/f/tok1`);
    await click(must("form-open-2"));
    await waitFor(() => writes().length > 0, "the status call");
    expect(writes()[0]).toMatchObject({
      method: "POST",
      url: "/api/forms/2/status",
      body: { status: "open", action: "open", enabled: true },
    });
  });

  it("lists the submissions of the open form, and a tile filters them", async () => {
    mount("/hr/Forms-creation", FormsCreationPage);
    await waitFor(() => !!q("form-row-1"), "the forms");
    await click(tab("Submissions"));
    await waitFor(() => !!q("submission-row-50"), "the submissions");
    expect(here()).toBe("/hr/Forms-creation?tab=submissions");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(text(must("submission-status-50"))).toBe("To review");
    expect(text(must("submission-row-50"))).toContain("v2");
    expect(text(must("submission-row-51"))).toContain("by Asha");
    expect(text(must("tile-pending-value"))).toBe("3");
    await click(must("tile-pending"));
    await waitFor(() => calls.some((c) => c.url.includes("submissions?status=pending")), "the filtered list");
    expect(here()).toBe("/hr/Forms-creation?tab=submissions&status=pending");
    await click(must("submission-review-50"));
    expect(here()).toBe("/hr/Forms-creation/submissions/50");
  });

  it("lists who has not responded, and the tile opens that tab", async () => {
    mount("/hr/Forms-creation?tab=submissions&form=1", FormsCreationPage);
    await waitFor(() => !!q("tile-notResponded"), "the tiles");
    await click(must("tile-notResponded"));
    await waitFor(() => !!q("not-responded-row-9"), "the list");
    expect(here()).toBe("/hr/Forms-creation?tab=not-responded&form=1");
    expect(text(must("not-responded-row-9"))).toContain("Ravi S");
    expect(text(must("not-responded-row-9"))).toContain("Unit 2");
  });
});

describe("a submission's review", () => {
  it("shows on record vs sent, coloured by the change, masked values as they came", async () => {
    mount("/hr/Forms-creation/submissions/50", FormsCreationPage);
    await waitFor(() => !!q("value-row-10"), "the values");
    expect(must("value-row-10").getAttribute("data-change")).toBe("added");
    expect(must("value-row-11").getAttribute("data-change")).toBe("modified");
    expect(must("value-row-13").getAttribute("data-change")).toBe("same");
    expect(text(must("value-change-10"))).toBe("Added");
    expect(text(must("value-change-11"))).toBe("Changed");
    expect(text(must("value-change-13"))).toBe("Unchanged");
    expect(text(must("value-existing-12"))).toBe("XXXX1234");
    expect(text(must("value-new-12"))).toBe("XXXX9876");
    // the verifier may show the full sensitive value to compare it with the proof
    await click(must("value-reveal-12"));
    expect(text(must("value-new-12"))).toBe("123456789876");
    // an unchanged value is only shown: nothing to decide
    expect(q("value-approve-13")).toBeNull();
    expect(text(must("review-summary"))).toContain("4 new values · 3 to decide · 1 approved");
    expect(text(must("review-apply"))).toContain("Apply to profile (1)");
  });

  it("approves one value, and rejects one only with a reason", async () => {
    mount("/hr/Forms-creation/submissions/50", FormsCreationPage);
    await waitFor(() => !!q("value-approve-10"), "the values");
    await click(must("value-approve-10"));
    await waitFor(() => writes().length === 1, "the decision");
    expect(writes()[0]).toMatchObject({
      url: "/api/forms/submissions/50/decide",
      body: { fields: [{ fieldId: 10, decision: "approved" }] },
    });
    await click(must("value-reject-12"));
    await waitFor(() => !!q("review-reject-dialog"), "the reason dialog");
    await click(must("review-reject-confirm"));
    expect(writes().length).toBe(1);
    expect(text(must("review-reject-dialog"))).toContain("at least 3 characters");
    await typeInto(must("review-reject-text") as HTMLTextAreaElement, "Number does not match the passbook");
    await click(must("review-reject-confirm"));
    await waitFor(() => writes().length === 2, "the rejection");
    expect(writes()[1].body).toEqual({
      fields: [{ fieldId: 12, decision: "rejected", remark: "Number does not match the passbook" }],
    });
  });

  it("applies only after the dry run's old -> new list", async () => {
    mount("/hr/Forms-creation/submissions/50", FormsCreationPage);
    await waitFor(() => !!q("review-apply"), "the actions");
    await click(must("review-apply"));
    await waitFor(() => !!q("apply-item-11"), "the dry run");
    expect(writes()[0].body).toEqual({ dryRun: true });
    expect(text(must("apply-item-11"))).toContain("SBIN0001");
    expect(text(must("apply-item-11"))).toContain("SBIN0002");
    expect(text(must("apply-confirm"))).toBe("Apply 1 change");
    await click(must("apply-confirm"));
    await waitFor(() => writes().length === 2, "the apply");
    expect(writes()[1].body).toEqual({ dryRun: false });
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast.mock.calls[0][0].title).toBe("1 change applied to the profile");
  });

  it("says why a refused correction request was refused", async () => {
    overrides["POST /api/forms/submissions/50/request-correction"] = () => {
      throw apiError(400, { error: "This submission was already applied." });
    };
    mount("/hr/Forms-creation/submissions/50", FormsCreationPage);
    await waitFor(() => !!q("review-request-correction"), "the actions");
    await click(must("review-request-correction"));
    await waitFor(() => !!q("correction-dialog"), "the dialog");
    // the rejected values are picked already; the remark is required
    await click(must("correction-send"));
    expect(writes().length).toBe(0);
    await typeInto(must("correction-remark") as HTMLTextAreaElement, "Please check the IFSC");
    await click(must("correction-field-10"));
    await click(must("correction-send"));
    await waitFor(() => text(must("correction-dialog")).includes("already applied"), "the refusal");
    expect(writes()[0].body).toEqual({ remark: "Please check the IFSC", fieldIds: [10] });
  });

  it("keeps an older version as history, with the way to the newer one", async () => {
    overrides["GET /api/forms/submissions/50"] = () => ({
      ...copy(DETAIL),
      superseded: true,
      canDecide: false,
      canApply: false,
      versions: [
        { id: 50, version: 2, status: "pending", superseded: true },
        { id: 52, version: 3, status: "pending", superseded: false },
      ],
    });
    mount("/hr/Forms-creation/submissions/50", FormsCreationPage);
    await waitFor(() => !!q("review-superseded"), "the note");
    expect(text(must("review-latest"))).toBe("Open version 3");
    expect((must("review-approve-all") as HTMLButtonElement).disabled).toBe(true);
    expect((must("review-apply") as HTMLButtonElement).disabled).toBe(true);
    expect((must("value-approve-10") as HTMLButtonElement).disabled).toBe(true);
    await click(must("review-latest"));
    expect(here()).toBe("/hr/Forms-creation/submissions/52");
  });

  it("is read-only without the Forms verification right", async () => {
    h.user = {
      role: "hr",
      employeeId: null,
      permissions: { reports: "edit" },
      approvalMode: "explicit",
      approvals: {},
    };
    mount("/hr/Forms-creation/submissions/50", FormsCreationPage);
    await waitFor(() => !!q("value-row-10"), "the values");
    expect(q("review-view-only")).not.toBeNull();
    expect(q("value-approve-10")).toBeNull();
    expect(q("review-apply")).toBeNull();
  });
});

describe("the builder", () => {
  it("checks before saving, then sends the form with its fields in order", async () => {
    mount("/hr/Forms-creation/new", FormsCreationPage);
    await waitFor(() => !!q("form-builder"), "the builder");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    await click(must("builder-save"));
    await waitFor(() => !!q("builder-problems"), "the problems");
    expect(text(must("builder-problems"))).toContain("Give the form a title.");
    expect(text(must("builder-problems"))).toContain("Add at least one field.");
    expect(writes().length).toBe(0);

    await typeInto(must("builder-title") as HTMLInputElement, "T-shirt sizes");
    await click(tab("Fields"));
    await waitFor(() => !!q("section-add-question-0"), "the fields tab");
    await click(must("section-add-question-0"));
    await waitFor(() => !!q("field-0-0-label"), "the field editor");
    await typeInto(must("field-0-0-label") as HTMLInputElement, "Your size");
    // the live preview draws it with the employee page's parts
    await waitFor(() => text(must("builder-preview")).includes("Your size"), "the preview");
    await click(must("section-add-question-0"));
    await waitFor(() => !!q("field-0-1-label"), "the second field");
    await typeInto(must("field-0-1-label") as HTMLInputElement, "Remarks");
    // the second field moves above the first
    await click(must("field-0-1-up"));
    await click(must("builder-save"));
    await waitFor(() => writes().length === 1, "the save");
    const body = writes()[0].body as {
      title: string;
      kind: string;
      mode: string;
      audience: unknown;
      sections: { order: number; fields: { label: string; order: number; mapping: null }[] }[];
    };
    expect(writes()[0]).toMatchObject({ method: "POST", url: "/api/forms" });
    expect(body.title).toBe("T-shirt sizes");
    expect(body.kind).toBe("custom");
    expect(body.mode).toBe("custom_fields");
    expect(body.audience).toEqual({
      mode: "all",
      employmentType: "",
      branchIds: [],
      departmentIds: [],
      employeeIds: [],
    });
    expect(body.sections[0].fields.map((f) => [f.label, f.order, f.mapping])).toEqual([
      ["Remarks", 0, null],
      ["Your size", 1, null],
    ]);
    await waitFor(() => here() === "/hr/Forms-creation/9/edit", "the edit address");
  });

  it("adds profile fields from the catalog", async () => {
    mount("/hr/Forms-creation/new", FormsCreationPage);
    await waitFor(() => !!q("form-builder"), "the builder");
    await click(tab("Fields"));
    await waitFor(() => !!q("section-add-profile-0"), "the fields tab");
    await waitFor(() => !(must("section-add-profile-0") as HTMLButtonElement).disabled, "the catalog");
    await click(must("section-add-profile-0"));
    await waitFor(() => !!q("catalog-ifsc"), "the picker");
    await click(must("catalog-ifsc"));
    await click(must("catalog-bankAccount"));
    await click(must("catalog-add"));
    await waitFor(() => !!q("field-row-0-1"), "the fields");
    expect(text(must("field-row-0-0"))).toContain("Profile: IFSC");
    expect(text(must("field-row-0-1"))).toContain("Profile: Account number");
  });
});

describe("a View-only role", () => {
  it("sees the forms without New / Edit / Open", async () => {
    h.user = { role: "hr", employeeId: null, permissions: { reports: "view" } };
    mount("/hr/Forms-creation", FormsCreationPage);
    await waitFor(() => !!q("form-row-1"), "the forms");
    expect(q("forms-new")).toBeNull();
    expect(q("form-edit-1")).toBeNull();
    expect(q("form-close-1")).toBeNull();
    expect(q("form-copy-1")).not.toBeNull();
    expect(buttonNamed(/New form/)).toBeUndefined();
  });

  it("is sent from the builder's new address back to the page", async () => {
    h.user = { role: "hr", employeeId: null, permissions: { reports: "view" } };
    mount("/hr/Forms-creation/new", FormsCreationPage);
    await waitFor(() => here() === "/hr/Forms-creation", "the redirect");
  });
});
