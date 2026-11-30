import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import StaffOffboarding from "../ResignationPage";
import { checks, detail, settlement } from "../fixtures";
import type { ResignationDetail, SeparationValidation } from "@/lib/api-client/custom-hooks";
import {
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

// One resignation's page: the header's figures, ONE row of eight tabs (each a path segment), the actions the server
// allows (Approve / Reject at HR's turn with the reason rule, the withdrawal), the settlement editor (a suggested recovery
// confirmed, an amount changed, the reason, the body the server takes) and its amounts hidden from a login without salary
// access, and Confirm Employee Separation staying off until every check passes (the clearance reason read live).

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
let current: ResignationDetail;
let validation: (note: string) => SeparationValidation;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  current = detail();
  validation = () => ({
    checks: checks(),
    ok: true,
    stage: "ready_for_separation",
    employee: { status: "active", newStatus: "inactive" },
    effectiveDate: "2026-12-28",
    attendanceLink: "/hr/attendance?employeeId=85",
    separated: false,
    canConfirm: true,
  });
  h.user = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path, query = ""] = url.split("?");
    const base = "/api/offboarding/requests/12";
    if (path === base && method === "GET") return current;
    if (path === `${base}/decision`) {
      current = { ...current, request: { ...current.request, stage: "accepted" } };
      return current;
    }
    if (path === `${base}/withdrawal`) {
      current = { ...current, request: { ...current.request, stage: "withdrawn" } };
      return current;
    }
    if (path === `${base}/settlement/items`) {
      current = { ...current, settlement: { ...current.settlement, unconfirmedCount: 0 } };
      return current.settlement;
    }
    if (path === `${base}/separation/validation`)
      return validation(new URLSearchParams(query).get("clearanceNote") ?? "");
    if (path === `${base}/separation`) {
      current = {
        ...current,
        request: { ...current.request, stage: "separated", separatedAt: "2026-12-28T18:00:00+05:30" },
      };
      return { ...current, alreadySeparated: false };
    }
    if (path === "/api/offboarding/settings") return {};
    if (path === "/api/hr-automation/letter-templates") return [];
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const open = async (tab = "timeline") => {
  mount(`/hr/resignation/requests/12/${tab}`, StaffOffboarding);
  await waitFor(() => !!q("request-header"), "the resignation");
};
const tabLabels = () => [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));

describe("the resignation's page", () => {
  it("shows who resigned, the figures and ONE row of eight tabs kept in the path", async () => {
    mount("/hr/resignation/requests/12", StaffOffboarding);
    await waitFor(() => !!q("request-header"), "the resignation");
    expect(here()).toBe("/hr/resignation/requests/12/timeline");
    expect(text(must("request-name"))).toBe("Arun Kumar");
    expect(text(must("request-ref"))).toBe("RES-2026-0012");
    expect(text(must("request-stage"))).toBe("Serving notice");
    expect(text(must("fig-notice-value"))).toBe("60%");
    expect(text(must("fig-clearance-value"))).toBe("1/2");
    expect(text(must("fig-documents-value"))).toBe("1/4");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual([
      "Timeline",
      "Approval",
      "Notice & handover",
      "Clearance",
      "Exit interview",
      "Settlement",
      "Documents",
      "Email logs",
    ]);
    expect(must("stage-notice_period").dataset.state).toBe("current");
    expect(must("stage-accepted").dataset.state).toBe("done");
  });

  it("offers Approve / Reject only when the server allows them, and a rejection needs its reason", async () => {
    await open("approval");
    expect(q("approval-actions")).toBeNull();
    unmount();

    current = detail({
      request: { ...detail().request, stage: "under_review", acceptedAt: null },
      allowedActions: { ...detail().allowedActions, approve: true, reject: true },
    });
    await open("approval");
    expect(text(must("request-next"))).toBe("Approve");
    await click(must("reject"));
    await waitFor(() => !!q("decision-dialog"), "the dialog");
    await click(must("decision-confirm"));
    expect(text(must("decision-dialog"))).toContain("Write the reason for rejecting");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await typeInto(must("decision-comment") as HTMLTextAreaElement, "Retention discussion pending");
    await click(must("decision-confirm"));
    await waitFor(() => calls.some((c) => c.method === "POST"), "the decision");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("/api/offboarding/requests/12/decision");
    expect(post.body).toEqual({ decision: "reject", comment: "Retention discussion pending" });
  });

  it("approves with a confirmed last working date", async () => {
    current = detail({
      request: { ...detail().request, stage: "under_review", acceptedAt: null },
      allowedActions: { ...detail().allowedActions, approve: true, reject: true },
    });
    await open("approval");
    await click(must("request-next"));
    await waitFor(() => !!q("decision-dialog"), "the dialog");
    expect((must("decision-lwd") as HTMLInputElement).value).toBe("2026-12-28");
    await typeInto(must("decision-lwd") as HTMLInputElement, "2026-12-31");
    await click(must("decision-confirm"));
    await waitFor(() => calls.some((c) => c.method === "POST"), "the decision");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      decision: "approve",
      comment: "",
      lastWorkingDate: "2026-12-31",
    });
  });

  it("decides a waiting withdrawal", async () => {
    current = detail({
      request: {
        ...detail().request,
        stage: "withdrawal_requested",
        withdrawal: {
          ...detail().request.withdrawal,
          requestedAt: "2026-12-05T10:00:00+05:30",
          reason: "Counter offer",
        },
      },
      allowedActions: { ...detail().allowedActions, decideWithdrawal: true },
    });
    await open("approval");
    expect(text(must("withdrawal-box"))).toContain("Counter offer");
    await click(must("request-next"));
    await waitFor(() => !!q("withdrawal-dialog"), "the dialog");
    await click(must("withdrawal-confirm"));
    await waitFor(() => calls.some((c) => c.method === "POST"), "the decision");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ action: "approve", reason: "" });
  });
});

describe("the settlement", () => {
  it("edits the draft: confirms the suggested recovery, changes an amount and sends the items with the reason", async () => {
    current = detail({
      settlement: settlement(),
      allowedActions: { ...detail().allowedActions, editSettlement: true, submitSettlement: true },
    });
    await open("settlement");
    expect(text(must("net-value"))).toBe("₹30,000");
    expect(text(must("settlement-unconfirmed"))).toContain("1 suggested recovery waits");
    expect((must("settlement-submit") as HTMLButtonElement).disabled).toBe(true);
    await click(must("settlement-edit"));
    await click(must("item-confirm-1"));
    await typeInto(must("item-amount-0") as HTMLInputElement, "31000");
    expect(text(must("draft-net"))).toContain("₹22,200");
    await click(must("settlement-save"));
    expect(text(must("settlement-editor"))).toContain("Say why the settlement changed");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await typeInto(must("settlement-note") as HTMLTextAreaElement, "Advance agreed with Accounts");
    await click(must("settlement-save"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/offboarding/requests/12/settlement/items");
    expect(put.body).toEqual({
      items: [
        {
          id: 1,
          kind: "earning",
          code: "earned_salary",
          label: "Pending earned salary",
          amount: 31000,
          confirmed: true,
        },
        {
          id: 2,
          kind: "deduction",
          code: "advance_recovery",
          label: "Outstanding salary advance",
          amount: 8800,
          confirmed: true,
        },
      ],
      note: "Advance agreed with Accounts",
    });
  });

  it("confirms a suggested recovery as it is, from outside the editor", async () => {
    current = detail({
      settlement: settlement(),
      allowedActions: { ...detail().allowedActions, editSettlement: true, submitSettlement: true },
    });
    await open("settlement");
    expect(text(must("item-suggested-1"))).toBe("Suggested: HR confirms");
    expect(q("item-confirm-now-0")).toBeNull();
    await click(must("item-confirm-now-1"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the confirmation");
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      items: [
        {
          id: 2,
          kind: "deduction",
          code: "advance_recovery",
          label: "Outstanding salary advance",
          amount: 8800,
          confirmed: true,
        },
      ],
      note: "Outstanding salary advance: confirmed against the recovery rules",
    });
  });

  it("hides the amounts from a login without salary access, and offers no editing", async () => {
    current = detail({
      settlement: settlement({
        salaryHidden: true,
        totals: null,
        items: settlement().items!.map((i) => ({ ...i, amount: null, basis: null })),
      }),
      allowedActions: {
        ...detail().allowedActions,
        prepareSettlement: false,
        editSettlement: false,
        salaryVisible: false,
      },
    });
    await open("settlement");
    expect(text(must("total-net"))).toContain("Hidden: needs salary access");
    expect(text(must("item-value-0"))).toBe("Hidden: needs salary access");
    expect(q("settlement-hidden-note")).not.toBeNull();
    expect(q("settlement-edit")).toBeNull();
    expect(q("settlement-bank-file")).toBeNull();
    // the wages' legal date still shows
    expect(text(must("wages-due"))).toContain("30 Dec 2026");
  });
});

describe("Confirm Employee Separation", () => {
  const ready = () =>
    detail({
      request: { ...detail().request, stage: "ready_for_separation" },
      allowedActions: { ...detail().allowedActions, confirmSeparation: true },
      validation: checks(["clearance_recorded"]),
    });

  it("stays off until every check passes; the clearance reason is read live, then the body goes", async () => {
    current = ready();
    validation = (note) => ({
      checks: checks(note ? [] : ["clearance_recorded"]),
      ok: !!note,
      stage: "ready_for_separation",
      employee: { status: "active", newStatus: "inactive" },
      effectiveDate: "2026-12-28",
      attendanceLink: "/hr/attendance?employeeId=85",
      separated: false,
      canConfirm: true,
    });
    await open();
    expect(text(must("request-next"))).toBe("Confirm separation");
    await click(must("request-next"));
    await waitFor(() => !!q("separation-count"), "the checks");
    expect(text(must("separation-count"))).toBe("9/10 completed");
    expect(must("check-clearance_recorded").dataset.ok).toBe("false");
    expect((must("separation-confirm") as HTMLButtonElement).disabled).toBe(true);
    expect(text(must("separation-current"))).toBe("active");
    await typeInto(must("separation-reason") as HTMLTextAreaElement, "Accounts dispute on the canteen dues");
    await waitFor(() => !(must("separation-confirm") as HTMLButtonElement).disabled, "the checks to pass");
    expect(text(must("separation-count"))).toBe("10/10 completed");
    await click(must("separation-confirm"));
    await waitFor(() => calls.some((c) => c.url.endsWith("/separation") && c.method === "POST"), "the separation");
    expect(calls.find((c) => c.url.endsWith("/separation"))!.body).toEqual({
      clearanceNote: "Accounts dispute on the canteen dues",
      attendanceReviewed: true,
    });
    await waitFor(() => !!q("separation-done"), "the confirmation");
  });

  it("says so when the account lacks the approval right", async () => {
    current = { ...ready(), allowedActions: { ...ready().allowedActions, canConfirmSeparation: false } };
    validation = () => ({
      checks: checks(),
      ok: true,
      stage: "ready_for_separation",
      employee: { status: "active", newStatus: "inactive" },
      effectiveDate: "2026-12-28",
      attendanceLink: "",
      separated: false,
      canConfirm: false,
    });
    await open();
    await click(must("request-next"));
    await waitFor(() => !!q("separation-no-right"), "the note");
    expect((must("separation-confirm") as HTMLButtonElement).disabled).toBe(true);
  });
});
