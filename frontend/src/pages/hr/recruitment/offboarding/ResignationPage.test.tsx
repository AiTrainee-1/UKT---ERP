import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import StaffOffboarding from "./ResignationPage";
import { SETTINGS, detail, row, settlement } from "./fixtures";
import {
  apiError,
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
import { act } from "react";

// Recruitment -> Resignations (/hr/resignation, Staff Offboarding): ONE row of ten tabs, each its own path segment; the
// Overview's figures; the Requests table; the Clearance board with its one-department view (a dropdown, never a second
// row of tabs); the Settlement list with an overdue wage; and "Register offline resignation" (the employee search, the
// policy's notice shown before saving, the evidence) sending the multipart body the server takes.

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

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let registerRefusal: unknown;

const OVERVIEW = {
  counts: { total: 18, under_review: 3, notice_period: 5, clearance: 4, ready_for_separation: 1, separated: 4 },
  tiles: {
    total: 18,
    approvalPending: 3,
    noticePeriod: 5,
    clearancePending: 4,
    settlementPending: 2,
    readyForSeparation: 1,
    exited: 4,
  },
  pendingActions: [
    {
      resignationId: 12,
      refNo: "RES-2026-0012",
      employeeName: "Arun Kumar",
      employeeCode: "30085",
      stage: "under_review",
      stageLabel: "Under review",
      action: "Approve or reject (HOD / HR)",
      since: "2026-11-28T10:00:00+05:30",
      daysInStage: 1,
    },
  ],
  leavingSoon: [],
  wagesOverdue: [{ resignationId: 14, refNo: "RES-2026-0014", employeeName: "Meena Iyer", wagesDueDate: "2026-11-30" }],
  recentActivity: [],
  upcomingEmails: [],
};

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  registerRefusal = null;
  h.user = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      init?.body instanceof FormData
        ? Object.fromEntries(init.body.entries())
        : typeof init?.body === "string"
          ? JSON.parse(init.body)
          : null;
    calls.push({ method, url, body });
    const [path, query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    if (path === "/api/offboarding/overview") return OVERVIEW;
    if (path === "/api/offboarding/requests" && method === "GET") {
      if (params.get("settlement"))
        return {
          items: [
            row({
              id: 14,
              employeeName: "Meena Iyer",
              employee: { ...row().employee!, id: 90, name: "Meena Iyer", code: "30090" },
              stage: "settlement",
              settlement: {
                exists: true,
                status: "hr_prepared",
                statusLabel: "Prepared by HR",
                wagesDueDate: "2026-11-30",
                wagesOverdue: true,
                gratuityDueDate: null,
                net: null,
                salaryHidden: true,
              },
            }),
          ],
          total: 1,
        };
      return { items: [row()], total: 1, page: 1, pageSize: 25, counts: OVERVIEW.counts };
    }
    if (path === "/api/offboarding/requests" && method === "POST") {
      if (registerRefusal) throw registerRefusal;
      return detail({ request: { ...detail().request, id: 77, refNo: "RES-2026-0077" } });
    }
    if (path === "/api/offboarding/requests/77") return detail();
    if (path === "/api/offboarding/settings") return SETTINGS;
    if (path === "/api/employees")
      return {
        results: [
          {
            id: 85,
            employeeCode: "30085",
            firstName: "Arun",
            lastName: "Kumar",
            departmentName: "IT",
            designationId: 9,
            designationTitle: "Application Developer",
          },
        ],
        count: 1,
        staffCount: 1,
        productionCount: 0,
        page: 1,
        pageSize: 8,
      };
    if (path === "/api/branches") return [{ id: 1, name: "Head Office", isHeadOffice: true, isActive: true }];
    if (path === "/api/departments") return [{ id: 4, name: "IT", category: "staff", branchId: 1 }];
    if (path === "/api/offboarding/requests/12/settlement") return settlement();
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const tabNamed = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (b) => text(b.querySelector(".ptab-label")) === label,
  );

describe("Staff Offboarding: the tabs", () => {
  it("opens the Overview from the bare address, has ONE row of ten tabs, and keeps each tab in the path", async () => {
    mount("/hr/resignation", StaffOffboarding);
    await waitFor(() => !!q("offboarding-overview"), "the overview");
    expect(here()).toBe("/hr/resignation/overview");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    const labels = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    expect(labels).toEqual([
      "Overview",
      "Requests",
      "Notice period",
      "Clearance",
      "Exit interview",
      "Settlement",
      "Exit documents",
      "Final approval",
      "Email automation",
      "History",
    ]);
    await click(tabNamed("Requests"));
    await waitFor(() => !!q("row-12"), "the requests");
    expect(here()).toBe("/hr/resignation/requests");
    expect(text(must("row-12"))).toContain("Arun Kumar");
    expect(text(must("row-12"))).toContain("RES-2026-0012");
    expect(text(must("stage-12"))).toBe("Serving notice");
  });

  it("shows the owner's figures, what is waiting, and the wages past their legal date", async () => {
    mount("/hr/resignation/overview", StaffOffboarding);
    await waitFor(() => text(q("tile-total-value")) === "18", "the figures");
    expect(text(must("tile-approvalPending-value"))).toBe("3");
    expect(text(must("tile-settlementPending-value"))).toBe("2");
    expect(text(must("tile-exited-value"))).toBe("4");
    expect(text(must("pending-12"))).toContain("Approve or reject");
    expect(text(must("pending-12"))).toContain("Arun Kumar");
    expect(text(must("wages-overdue"))).toContain("Meena Iyer");
  });

  it("sends the settings address to Recruitment settings, the Offboarding tab", async () => {
    // mounted alone (no router), the page keeps rendering after the redirect: the history entry it wrote is the proof
    const replace = vi.spyOn(window.history, "replaceState");
    mount("/hr/resignation/settings", StaffOffboarding);
    await waitFor(
      () => replace.mock.calls.some((c) => String(c[2]) === "/hr/recruitment/settings?tab=offboarding"),
      "the redirect",
    );
    replace.mockRestore();
  });
});

describe("the Clearance board and the Settlement list", () => {
  it("shows a chip per department, and one department's answer when it is picked from the dropdown", async () => {
    mount("/hr/resignation/clearance", StaffOffboarding);
    await waitFor(() => !!q("chips-12"), "the board");
    expect(must("chips-12-it").dataset.status).toBe("cleared");
    expect(must("chips-12-accounts").dataset.status).toBe("pending");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    choose('[data-testid="clearance-dept"]', "accounts");
    await waitFor(() => !!q("dept-status-12"), "the department's view");
    expect(text(must("dept-status-12"))).toBe("Pending");
    expect(q("clearance-answer-12")).not.toBeNull();
    expect(q("clearance-resend-12")).not.toBeNull();
  });

  it("highlights wages past their date and hides the amount from a login without salary access", async () => {
    mount("/hr/resignation/settlement", StaffOffboarding);
    await waitFor(() => !!q("row-14"), "the settlements");
    const list = calls.find((c) => c.url.startsWith("/api/offboarding/requests?"))!;
    expect(new URLSearchParams(list.url.split("?")[1]).get("settlement")).toBe("pending");
    expect(text(must("wages-overdue-14"))).toBe("Wages overdue");
    expect(text(must("net-hidden-14"))).toBe("Hidden: needs salary access");
  });
});

describe("Register offline resignation", () => {
  const open = async () => {
    mount("/hr/resignation/requests", StaffOffboarding);
    await waitFor(() => !!q("register-offline"), "the page");
    await click(must("register-offline"));
    await waitFor(() => !!q("offline-dialog"), "the dialog");
  };

  it("checks the form before saving and sends nothing while one is wrong", async () => {
    await open();
    await click(must("off-save"));
    const body = text(must("offline-dialog"));
    expect(body).toContain("Choose the employee who resigned.");
    expect(body).toContain("Write the reason for the resignation.");
    expect(body).toContain("Attach the written resignation (a scan or photo).");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("finds the employee, shows the policy's notice, and saves the multipart body with the evidence", async () => {
    await open();
    await typeInto(must("off-employee-search") as HTMLInputElement, "arun");
    await waitFor(() => !!q("off-employee-85"), "the search results");
    const search = calls.find((c) => c.url.startsWith("/api/employees?"))!;
    const sp = new URLSearchParams(search.url.split("?")[1]);
    expect(sp.get("employmentType")).toBe("staff");
    expect(sp.get("status")).toBe("active");
    expect(sp.get("search")).toBe("arun");
    await click(must("off-employee-85"));
    expect(text(must("off-picked"))).toContain("Arun Kumar");
    await waitFor(() => text(q("off-notice-preview")).includes("45 calendar days"), "the notice preview");
    choose('[data-testid="off-reason"]', "Career growth");
    await typeInto(must("off-submitted") as HTMLInputElement, "2026-11-28");
    await typeInto(must("off-lwd") as HTMLInputElement, "2026-12-31");
    await typeInto(must("off-remarks") as HTMLTextAreaElement, "Handed in at the HR desk");
    const file = new File(["%PDF"], "resignation.pdf", { type: "application/pdf" });
    const input = must("off-evidence") as HTMLInputElement;
    await act(async () => {
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(must("off-save"));
    await waitFor(() => calls.some((c) => c.method === "POST"), "the save");
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe("/api/offboarding/requests");
    expect(post.body).toMatchObject({
      employeeId: "85",
      reason: "Career growth",
      remarks: "Handed in at the HR desk",
      submittedOn: "2026-11-28",
      requestedLwd: "2026-12-31",
    });
    expect((post.body as { evidence: File }).evidence.name).toBe("resignation.pdf");
    await waitFor(() => here() === "/hr/resignation/requests/77/timeline", "the new resignation's page");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Resignation registered: RES-2026-0077" }));
  });

  it("shows the server's sentence when the employee already has a resignation in progress", async () => {
    registerRefusal = apiError(409, {
      error: "This employee already has a resignation in progress.",
      code: "open_resignation",
    });
    await open();
    await typeInto(must("off-employee-search") as HTMLInputElement, "arun");
    await waitFor(() => !!q("off-employee-85"), "the search results");
    await click(must("off-employee-85"));
    choose('[data-testid="off-reason"]', "Career growth");
    const input = must("off-evidence") as HTMLInputElement;
    await act(async () => {
      Object.defineProperty(input, "files", {
        value: [new File(["x"], "a.png", { type: "image/png" })],
        configurable: true,
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(must("off-save"));
    await waitFor(() => !!q("off-error"), "the refusal");
    expect(text(must("off-error"))).toBe("This employee already has a resignation in progress.");
  });
});

describe("a role that may not see a tab", () => {
  it("leaves the tab out and lands on the first tab it may open", async () => {
    h.user = {
      role: "hr",
      permissions: {
        recruitment: "edit",
        "recruitment.resignations": "hidden",
        "recruitment.resignations.history": "view",
      },
    };
    mount("/hr/resignation", StaffOffboarding);
    await waitFor(() => !!q("history-tab"), "the history tab");
    const labels = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    expect(labels).toEqual(["History"]);
    expect(here()).toBe("/hr/resignation/history");
    expect(q("register-offline")).toBeNull();
  });
});
