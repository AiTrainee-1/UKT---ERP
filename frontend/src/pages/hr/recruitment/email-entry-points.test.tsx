import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import NewJoinees from "./NewJoinees";
import Resignations from "./Resignations";
import {
  all,
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  unmount,
  waitFor,
} from "../settings/endpoint-sharing/testing";

// "Write an email" and the email history on the recruitment pages (Phase 1 of the HR Automation Engine): each opens the
// shared ComposeEmailDialog for its record (module recruitment, the record's refType) with the address filled in, and the
// record's EmailLogPanel lists only that record's emails.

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
vi.mock("@/components/PageRefreshBar", () => ({ RefreshButton: () => null }));
vi.mock("@/components/ApprovalTrail", async (original) => ({
  ...(await original<typeof import("@/components/ApprovalTrail")>()),
  PipelineNote: () => null,
}));

const RESIGNATION = {
  id: 21,
  employeeId: 7,
  employeeName: "Meena Iyer",
  employeeCode: "E7",
  departmentName: "Sales",
  reason: "Moving",
  lastWorkingDate: "2026-11-30",
  status: "pending",
  createdAt: "2026-11-02T10:15:00",
};

const JOINEE = {
  id: 9,
  employeeCode: "E9",
  name: "Ravi Kumar",
  email: "ravi@example.com",
  phone: "",
  department: "Stitching",
  designation: "Tailor",
  branchName: "Unit 1",
  employmentType: "staff",
  joinDate: "2026-11-20",
  photoUrl: null,
};

let requests: string[];

beforeAll(installBrowserStubs);

beforeEach(() => {
  requests = [];
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url}`);
    const [path] = url.split("?");
    if (path === "/api/recruitment/resignations") return [RESIGNATION];
    if (path.startsWith("/api/recruitment/new-joinees")) return [JOINEE];
    if (path === "/api/employees/7")
      return { id: 7, employeeCode: "E7", firstName: "Meena", lastName: "Iyer", email: "meena@example.com" };
    if (path === "/api/hr-automation/emails")
      return { items: [], page: 1, pageSize: 5, total: 0, summary: { sent: 0, failed: 0, blocked: 0, total: 0 } };
    return [];
  });
});

afterEach(unmount);

// Since Staff Offboarding (2026-11-28) /hr/recruitment/resignations redirects to /hr/resignation/requests and this page
// (Resignations.tsx) is no longer routed; it is kept, and tested here directly, until it is retired.
describe("Resignations", () => {
  it("writes to the employee: the address is looked up, the record is the resignation", async () => {
    mount("/hr/recruitment/resignations", Resignations);
    await waitFor(() => !!q("resignation-compose-21"), "the row's Write an email");
    click(must("resignation-compose-21"));
    await waitFor(() => all("compose-to-chip").length > 0, "the address");
    expect(all("compose-to-chip").map(text)).toEqual(["meena@example.com"]);
    expect((must("compose-subject") as HTMLInputElement).value).toBe("Your resignation");
    expect((must("compose-body") as HTMLTextAreaElement).value.startsWith("Dear Meena Iyer,")).toBe(true);
    expect(requests).toContain("GET /api/employees/7");
    expect(
      requests.some((r) => r.startsWith("GET /api/hr-automation/variables?module=recruitment&refType=resignation")),
    ).toBe(true);
  });

  it("lists the resignation's own emails in its details", async () => {
    mount("/hr/recruitment/resignations", Resignations);
    await waitFor(() => !!q("resignation-21"), "the row");
    const view = [...must("resignation-21").querySelectorAll("button")].find((b) => text(b) === "View")!;
    click(view);
    await waitFor(() => !!q("email-log-empty"), "the email list");
    expect(q("resignation-detail-compose")).not.toBeNull();
    const list = requests.find((r) => r.startsWith("GET /api/hr-automation/emails?"))!;
    expect(list).toContain("refType=resignation");
    expect(list).toContain("refId=21");
  });
});

describe("New Joinees", () => {
  it("writes to the new joiner with their address and a welcome subject", async () => {
    mount("/hr/recruitment/new-joinees", NewJoinees);
    await waitFor(() => !!q("joinee-compose-9"), "the row's Write an email");
    // the offer letter actions are still there, as icons
    for (const id of ["joinee-view-9", "joinee-download-9", "joinee-email-9", "joinee-whatsapp-9"])
      expect(q(id), id).not.toBeNull();
    click(must("joinee-compose-9"));
    await waitFor(() => !!q("compose-email-dialog"), "the compose dialog");
    expect(all("compose-to-chip").map(text)).toEqual(["ravi@example.com"]);
    expect((must("compose-subject") as HTMLInputElement).value).toBe("Welcome to {{company_name}}");
  });

  it("shows the employee's email history", async () => {
    mount("/hr/recruitment/new-joinees", NewJoinees);
    await waitFor(() => !!q("joinee-history-9"), "the row's Email history");
    click(must("joinee-history-9"));
    await waitFor(() => !!q("email-log-empty"), "the email list");
    expect(text(must("email-history-dialog"))).toContain("Emails to Ravi Kumar");
    const list = requests.find((r) => r.startsWith("GET /api/hr-automation/emails?"))!;
    expect(list).toContain("refType=employee");
    expect(list).toContain("refId=9");
  });
});
