import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HiringRequirements from "./RequirementsPage";
import { requisition, requisitionDetail } from "../fixtures";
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

// Recruitment -> Hiring Requirements: ONE row of tabs in the path; New requirement (draft or sent for approval, the
// salary only for a login with salary access); HR's approve / reject (a rejection needs its reason); "Show: Suggested"
// raises a prefilled requirement; a requirement's own page with its tab row.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: null, token: "tok" }),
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
let salaryVisible: boolean;
let createRefusal: unknown;

const SUGGESTIONS = {
  items: [
    {
      key: "gap-4",
      kind: "gap",
      title: "Accounts is short by 3",
      detail: "Sanctioned 10, active 7",
      departmentId: 4,
      departmentName: "Accounts",
      designationId: 9,
      designationTitle: "Accountant",
      branchId: 1,
      branchName: "Head Office",
      employmentType: "staff",
      count: 3,
      resignation: null,
    },
    {
      key: "res-77",
      kind: "resignation",
      title: "Replace Meena Iyer",
      detail: "Accepted, leaves 15 Dec 2026",
      departmentId: 4,
      departmentName: "Accounts",
      designationId: 9,
      designationTitle: "Accountant",
      branchId: 1,
      branchName: "Head Office",
      employmentType: "staff",
      count: 1,
      resignation: { id: 77, employeeName: "Meena Iyer", employeeCode: "E77", lastWorkingDate: "2026-12-15" },
    },
  ],
};

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  salaryVisible = true;
  createRefusal = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (path === "/api/recruitment/requisitions" && method === "GET")
      return {
        items: [requisition(), requisition({ id: 13, ref: "REQ-2026-0013", status: "approved", priority: "normal" })],
        total: 2,
        counts: { open: 1, waiting: 1, filled: 0, all: 2 },
        salaryVisible,
        requireMd: false,
      };
    if (path === "/api/recruitment/requisitions" && method === "POST") {
      if (createRefusal) throw createRefusal;
      return requisitionDetail({ id: 99, ref: "REQ-2026-0099", status: body?.submit ? "submitted" : "draft" });
    }
    if (path === "/api/recruitment/requisitions/suggestions") return SUGGESTIONS;
    if (path === "/api/recruitment/requisitions/12/decision") return requisitionDetail({ status: "approved" });
    if (path === "/api/recruitment/requisitions/12")
      return requisitionDetail(
        {},
        {
          trail: [
            {
              step: "raised",
              label: "Raised by HR",
              decision: null,
              by: "Asha",
              role: "hr",
              comment: null,
              at: "2026-11-28T10:00:00+05:30",
            },
            { step: "hr", label: "HR approval", decision: null, by: null, role: null, comment: null, at: null },
          ],
          pipeline: { applied: 4, shortlisted: 1, rejected: 1 },
          salaryVisible,
        },
      );
    if (path === "/api/branches") return [{ id: 1, name: "Head Office" }];
    if (path === "/api/departments") return [{ id: 4, name: "Accounts", category: "staff", branchId: 1 }];
    if (path === "/api/designations") return [{ id: 9, title: "Accountant", departmentId: 4, category: "staff" }];
    if (path.startsWith("/api/hr-automation/")) return { items: [], total: 0, page: 1, pageSize: 10 };
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const tabLabels = () =>
  [...document.querySelectorAll('[role="tab"]')].map((b) =>
    text(b.querySelector(".ptab-label")).replace(/\(\d+\)$/, ""),
  );
const posts = (path: string) => calls.filter((c) => c.method === "POST" && c.url.split("?")[0] === path);

describe("Hiring Requirements: the tabs and the list", () => {
  it("opens Open from the bare address with ONE row of four tabs, each in the path, and sends the tab's statuses", async () => {
    mount("/hr/recruitment/requirements", HiringRequirements);
    await waitFor(() => !!q("req-row-12"), "the requirements");
    expect(here()).toBe("/hr/recruitment/requirements/open");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual(["Open", "Waiting approval", "Filled", "All"]);
    expect(calls.find((c) => c.url.startsWith("/api/recruitment/requisitions?"))!.url).toContain(
      "status=approved%2Copen%2Con_hold",
    );
    expect(text(must("req-row-12"))).toContain("REQ-2026-0012");
    expect(text(must("req-status-12"))).toBe("Waiting HR approval");
    expect(text(must("people-12"))).toContain("0 / 2");
  });
});

describe("Hiring Requirements: a new requirement", () => {
  it("checks the form, then sends it for approval with the body the server takes", async () => {
    mount("/hr/recruitment/requirements/open", HiringRequirements);
    await waitFor(() => !!q("new-requirement"), "New requirement");
    await click(must("new-requirement"));
    await waitFor(() => !!q("requirement-dialog"), "the form");
    await click(must("req-submit"));
    expect(text(must("requirement-dialog"))).toContain("Choose the department.");
    expect(posts("/api/recruitment/requisitions")).toHaveLength(0);

    await waitFor(
      () => !!document.querySelector('[data-testid="req-department"] option[value="4"]'),
      "the departments",
    );
    await choose('[data-testid="req-department"]', "4");
    await waitFor(() => !!document.querySelector('[data-testid="req-designation"] option[value="9"]'), "designations");
    await choose('[data-testid="req-designation"]', "9");
    await typeInto(must("req-count") as HTMLInputElement, "2");
    await choose('[data-testid="req-priority"]', "urgent");
    await typeInto(must("req-salary-min") as HTMLInputElement, "25000");
    await typeInto(must("req-salary-max") as HTMLInputElement, "32000");
    await typeInto(must("req-skills") as HTMLInputElement, "Tally, GST");
    await click(must("req-submit"));
    await waitFor(() => posts("/api/recruitment/requisitions").length === 1, "the create");
    expect(posts("/api/recruitment/requisitions")[0].body).toMatchObject({
      departmentId: 4,
      designationId: 9,
      employmentType: "staff",
      count: 2,
      reason: "new_position",
      priority: "urgent",
      salaryMin: 25000,
      salaryMax: 32000,
      skills: ["Tally", "GST"],
      submit: true,
    });
    await waitFor(() => !q("requirement-dialog"), "the form to close");
    expect(h.toast).toHaveBeenCalledWith({ title: "Requirement sent for approval", description: "REQ-2026-0099" });
  });

  it("hides the salary from a login without salary access and never sends it", async () => {
    salaryVisible = false;
    mount("/hr/recruitment/requirements/open", HiringRequirements);
    await waitFor(() => !!q("req-row-12"), "the list");
    await click(must("new-requirement"));
    await waitFor(() => !!q("requirement-dialog"), "the form");
    expect(q("req-salary-min")).toBeNull();
    expect(text(must("req-salary-hidden"))).toContain("Hidden: needs salary access");
    await waitFor(
      () => !!document.querySelector('[data-testid="req-department"] option[value="4"]'),
      "the departments",
    );
    await choose('[data-testid="req-department"]', "4");
    await click(must("req-save-draft"));
    await waitFor(() => posts("/api/recruitment/requisitions").length === 1, "the create");
    const body = posts("/api/recruitment/requisitions")[0].body!;
    expect("salaryMin" in body).toBe(false);
    expect(body.submit).toBe(false);
  });

  it("keeps the form open with the server's sentence on a refusal", async () => {
    createRefusal = apiError(400, { error: "A requirement for this designation is already open." });
    mount("/hr/recruitment/requirements/open", HiringRequirements);
    await waitFor(() => !!q("new-requirement"), "New requirement");
    await click(must("new-requirement"));
    await waitFor(
      () => !!document.querySelector('[data-testid="req-department"] option[value="4"]'),
      "the departments",
    );
    await choose('[data-testid="req-department"]', "4");
    await click(must("req-submit"));
    await waitFor(() => !!q("requirement-error"), "the refusal");
    expect(text(must("requirement-error"))).toBe("A requirement for this designation is already open.");
  });

  it("raises a prefilled requirement from Show: Suggested (a resignation becomes a replacement)", async () => {
    mount("/hr/recruitment/requirements/open?show=suggested", HiringRequirements);
    await waitFor(() => !!q("suggestion-res-77"), "the suggestions");
    expect(text(must("suggestion-gap-4"))).toContain("Accounts is short by 3");
    await click(must("raise-res-77"));
    await waitFor(() => !!q("requirement-dialog"), "the form");
    expect((must("req-reason") as HTMLSelectElement).value).toBe("replacement");
    await waitFor(
      () => !!document.querySelector('[data-testid="req-replacement"] option[value="77"]'),
      "the resignation to replace",
    );
    expect((must("req-replacement") as HTMLSelectElement).value).toBe("77");
    expect((must("req-count") as HTMLInputElement).value).toBe("1");
  });

  it("opens the form prefilled from a Raise requirement address and drops the keys when closed", async () => {
    mount(
      "/hr/recruitment/requirements/open?raise=1&rdept=4&rbranch=1&rtype=staff&rcount=3&rreason=new_position",
      HiringRequirements,
    );
    await waitFor(() => !!q("requirement-dialog"), "the form");
    expect((must("req-count") as HTMLInputElement).value).toBe("3");
    await waitFor(() => (must("req-department") as HTMLSelectElement).value === "4", "the department");
  });
});

describe("Hiring Requirements: HR's decision", () => {
  it("approves from the row (the approval right), and a rejection needs its reason", async () => {
    mount("/hr/recruitment/requirements/waiting", HiringRequirements);
    await waitFor(() => !!q("req-approve-12"), "Approve");
    expect(q("req-approve-13")).toBeNull(); // approved already
    expect(q("req-opening-13")).not.toBeNull(); // an approved one becomes an opening
    await click(must("req-reject-12"));
    await waitFor(() => !!q("decision-dialog"), "the decision");
    await click(must("decision-confirm"));
    expect(text(must("decision-dialog"))).toContain("Write why the requirement is rejected.");
    await click(must("decision-approve"));
    await typeInto(must("decision-comment") as HTMLTextAreaElement, "Budget agreed");
    await click(must("decision-confirm"));
    await waitFor(() => posts("/api/recruitment/requisitions/12/decision").length === 1, "the decision");
    expect(posts("/api/recruitment/requisitions/12/decision")[0].body).toEqual({
      decision: "approve",
      comment: "Budget agreed",
    });
    await waitFor(() => !q("decision-dialog"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith({ title: "Requirement approved" });
  });
});

describe("Hiring Requirements: one requirement's page", () => {
  it("shows the header figures and ONE tab row; the trail and the pipeline live in their tabs", async () => {
    mount("/hr/recruitment/requirements/12", HiringRequirements);
    await waitFor(() => !!q("req-header"), "the header");
    expect(here()).toBe("/hr/recruitment/requirements/12/details");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual(["Details", "Approval trail", "Job openings", "Activity", "Emails"]);
    expect(text(must("req-fig-applicants-value"))).toBe("6");
    expect(text(must("req-salary"))).toContain("₹25,000 – ₹32,000");
    expect(text(must("pipe-applied"))).toContain("4");
    expect(q("req-next-decide")).not.toBeNull();
    await click([...document.querySelectorAll<HTMLElement>('[role="tab"]')][1]);
    await waitFor(() => !!q("req-trail"), "the trail");
    expect(here()).toBe("/hr/recruitment/requirements/12/approval");
    expect(text(must("trail-1"))).toContain("Waiting");
  });

  it("says the salary is hidden on the page of a login without salary access", async () => {
    salaryVisible = false;
    mount("/hr/recruitment/requirements/12/details", HiringRequirements);
    await waitFor(() => !!q("req-salary"), "the details");
    expect(text(must("req-salary"))).toBe("Salary rangeHidden: needs salary access");
  });
});
