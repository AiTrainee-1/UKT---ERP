import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import StaffOnboarding from "./OnboardingPage";
import { SETTINGS, row } from "./fixtures";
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

// Recruitment -> Staff Onboarding: ONE row of tabs, each its own path segment (as the Compensation pages); the Overview
// tiles; the New candidate form's checks (live code check, the document list switching with fresher / experienced) and
// "Save & start onboarding" with the body the server takes.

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
let codeTaken: string | null;
let createRefusal: unknown;

const OVERVIEW = {
  counts: { submitted: 2, under_verification: 3, total: 24, overdue: 1 },
  tiles: {
    total: 24,
    overdue: 1,
    awaitingSubmission: 6,
    underVerification: 5,
    correctionRequired: 2,
    readyToInsert: 3,
    onboarded: 8,
  },
  pendingActions: [
    {
      candidateId: 7,
      refNo: "ONB-2026-0012",
      name: "Arun Kumar",
      status: "submitted",
      statusLabel: "Submitted",
      action: "Verify the submitted details",
      since: "2026-11-28T11:30:00+05:30",
      daysInStage: 1,
      overdue: false,
    },
  ],
  recentActivity: [],
  upcomingEmails: [],
};

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  codeTaken = null;
  createRefusal = null;
  h.user = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path, query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    if (path === "/api/onboarding/overview") return OVERVIEW;
    if (path === "/api/onboarding/candidates" && method === "GET")
      return { items: [row()], total: 1, page: 1, pageSize: 25, counts: OVERVIEW.counts };
    if (path === "/api/onboarding/candidates/check-code")
      return params.get("code") === "30001"
        ? { available: false, reason: codeTaken ?? "Employee 30001 already has this code." }
        : { available: true, reason: "" };
    if (path === "/api/onboarding/candidates" && method === "POST") {
      if (createRefusal) throw createRefusal;
      return { candidate: { ...row({ id: 99, refNo: "ONB-2026-0099" }) } };
    }
    if (path === "/api/onboarding/candidates/99") throw apiError(404, { error: "gone", code: "not_found" });
    if (path === "/api/onboarding/settings") return SETTINGS;
    if (path === "/api/branches") return [{ id: 1, name: "Head Office", isHeadOffice: true, isActive: true }];
    if (path === "/api/departments") return [{ id: 4, name: "IT", category: "staff", branchId: 1 }];
    if (path === "/api/designations")
      return [{ id: 9, title: "Application Developer", departmentId: 4, category: "staff" }];
    if (path === "/api/onboarding/history") return { items: [], total: 0, page: 1, pageSize: 25, counts: {} };
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const tabNamed = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (b) => text(b.querySelector(".ptab-label")) === label,
  );

describe("Staff Onboarding: the tabs", () => {
  it("opens the Overview from the bare address, has ONE row of seven tabs, and keeps each tab in the path", async () => {
    mount("/hr/recruitment/onboarding", StaffOnboarding);
    await waitFor(() => !!q("onboarding-overview"), "the overview");
    expect(here()).toBe("/hr/recruitment/onboarding/overview");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    const labels = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    expect(labels).toEqual([
      "Overview",
      "Candidates",
      "Verification",
      "Company letters",
      "Final approval",
      "Email automation",
      "History",
    ]);
    await click(tabNamed("Candidates"));
    await waitFor(() => !!q("row-7"), "the candidates");
    expect(here()).toBe("/hr/recruitment/onboarding/candidates");
    expect(text(must("row-7"))).toContain("Arun Kumar");
    expect(text(must("row-7"))).toContain("30085");
    expect(text(must("status-7"))).toBe("Under verification");
  });

  it("shows the seven figures and what is waiting", async () => {
    mount("/hr/recruitment/onboarding/overview", StaffOnboarding);
    await waitFor(() => text(q("tile-total-value")) === "24", "the figures");
    expect(text(must("tile-readyToInsert-value"))).toBe("3");
    expect(text(must("tile-overdue-value"))).toBe("1");
    expect(text(must("pending-7"))).toContain("Verify the submitted details");
  });

  it("asks the verification queue for the submitted, under-verification and resubmitted candidates", async () => {
    mount("/hr/recruitment/onboarding/verification", StaffOnboarding);
    await waitFor(() => !!q("row-7"), "the queue");
    const list = calls.find((c) => c.url.startsWith("/api/onboarding/candidates?"))!;
    expect(new URLSearchParams(list.url.split("?")[1]).get("status")).toBe("submitted,under_verification,resubmitted");
  });
});

describe("New candidate", () => {
  const open = async () => {
    mount("/hr/recruitment/onboarding/candidates", StaffOnboarding);
    await waitFor(() => !!q("new-candidate"), "the page");
    await click(must("new-candidate"));
    await waitFor(() => !!q("nc-doc-photo"), "the form and its document list");
  };
  const fill = (id: string, value: string) => typeInto(must(id) as HTMLInputElement, value);

  it("checks the fields before saving and sends nothing while one is wrong", async () => {
    await open();
    await click(must("nc-save"));
    const body = text(must("new-candidate-dialog"));
    expect(body).toContain("Write the candidate's name.");
    expect(body).toContain("Write a valid email address: the invitation goes there.");
    expect(body).toContain("Write a 10-digit mobile number.");
    expect(body).toContain("2 to 20 letters, digits or dashes.");
    expect(body).toContain("Choose the department.");
    expect(body).toContain("Choose the expected joining date.");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("says at once when the proposed code is taken", async () => {
    await open();
    await fill("nc-code", "30001");
    await waitFor(() => !!q("code-taken"), "the code check");
    expect(text(must("code-taken"))).toBe("Employee 30001 already has this code.");
    await fill("nc-code", "30085");
    await waitFor(() => !!q("code-available"), "a free code");
  });

  it("switches the document list between fresher and experienced, with a change for this candidate", async () => {
    await open();
    expect(must("nc-doc-experience_certificate").dataset.requirement).toBe("not_applicable");
    await click(must("nc-experience-experienced"));
    expect(must("nc-doc-experience_certificate").dataset.requirement).toBe("mandatory");
    choose('[data-testid="nc-doc-req-resume"]', "optional");
    expect(text(must("nc-doc-resume"))).toContain("changed");
  });

  it("saves and starts onboarding with the body the server takes, then opens the candidate", async () => {
    await open();
    await fill("nc-name", "Arun Kumar");
    await fill("nc-email", "arun@example.com");
    await fill("nc-phone", "+91 98765 43210");
    await fill("nc-code", "30085");
    await waitFor(() => (must("nc-branch") as HTMLSelectElement).value === "1", "the head office picked");
    choose('[data-testid="nc-department"]', "4");
    choose('[data-testid="nc-designation"]', "9");
    choose('[data-testid="nc-source"]', "referral");
    await fill("nc-source-detail", "Ravi (20001)");
    await click(must("nc-experience-experienced"));
    choose('[data-testid="nc-doc-req-resume"]', "optional");
    await fill("nc-joining", "2099-12-01");
    expect(text(must("nc-invitation-note"))).toContain("arun@example.com");
    await click(must("nc-save"));
    await waitFor(() => calls.some((c) => c.method === "POST"), "the save");
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({
      firstName: "Arun",
      lastName: "Kumar",
      email: "arun@example.com",
      phone: "9876543210",
      proposedEmployeeCode: "30085",
      branchId: 1,
      departmentId: 4,
      designationId: 9,
      recruitmentSource: "referral",
      sourceDetail: "Ravi (20001)",
      experienceType: "experienced",
      expectedJoiningDate: "2099-12-01",
      documents: [{ key: "resume", requirement: "optional" }],
      notes: "",
    });
    await waitFor(() => here() === "/hr/recruitment/onboarding/candidates/99/timeline", "the candidate's page");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Onboarding started: ONB-2026-0099" }));
  });

  it("shows the server's sentence for a duplicate candidate", async () => {
    createRefusal = apiError(409, { error: "Arun Kumar is already in onboarding (ONB-2026-0012).", code: "duplicate" });
    await open();
    await fill("nc-name", "Arun Kumar");
    await fill("nc-email", "arun@example.com");
    await fill("nc-phone", "9876543210");
    await fill("nc-code", "30085");
    await waitFor(() => (must("nc-branch") as HTMLSelectElement).value === "1", "the head office picked");
    choose('[data-testid="nc-department"]', "4");
    choose('[data-testid="nc-designation"]', "9");
    await fill("nc-joining", "2099-12-01");
    await click(must("nc-save"));
    await waitFor(() => !!q("nc-error"), "the refusal");
    expect(text(must("nc-error"))).toBe("Arun Kumar is already in onboarding (ONB-2026-0012).");
  });
});

describe("a role that may not see a tab", () => {
  it("leaves the tab out and lands on the first tab it may open", async () => {
    h.user = {
      role: "hr",
      permissions: {
        recruitment: "edit",
        "recruitment.onboarding": "hidden",
        "recruitment.onboarding.history": "view",
      },
    };
    mount("/hr/recruitment/onboarding", StaffOnboarding);
    await waitFor(() => !!q("history-tab"), "the history tab");
    const labels = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    expect(labels).toEqual(["History"]);
    expect(here()).toBe("/hr/recruitment/onboarding/history");
  });
});
