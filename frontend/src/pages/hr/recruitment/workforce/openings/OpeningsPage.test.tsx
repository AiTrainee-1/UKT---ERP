import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import JobOpenings from "./OpeningsPage";
import { opening, requisitionDetail } from "../fixtures";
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

// Recruitment -> Job Openings: ONE row of tabs in the path (Published | Drafts | Closed); publish / pause / close /
// Copy careers link from a row; the editor started from a hiring requirement (prefilled) publishing with the body the
// server takes, and refusing to publish without a description.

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

const PUBLISHED = opening({
  id: 32,
  ref: "JOB-2026-0032",
  title: "Store keeper",
  status: "published",
  slug: "store-keeper-32",
  careersUrl: "https://hr.example.com/careers/store-keeper-32",
  publishedAt: "2026-11-25T10:00:00+05:30",
  stageCounts: { applied: 5, interview: 2 },
  applicantsCount: 7,
});

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path, query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    if (path === "/api/recruitment/openings" && method === "GET") {
      const status = params.get("status") ?? "";
      const items = status.includes("draft") && !status.includes("published") ? [opening()] : [PUBLISHED];
      return {
        items,
        total: items.length,
        counts: { published: 1, drafts: 1, closed: 0 },
        salaryVisible: true,
        careersEnabled: true,
      };
    }
    if (path === "/api/recruitment/openings" && method === "POST")
      return { ...opening({ id: 77, ref: "JOB-2026-0077" }), ...body };
    if (path === "/api/recruitment/openings/31/publish") return opening({ status: "published" });
    if (path === "/api/recruitment/openings/32/pause") return { ...PUBLISHED, status: "paused" };
    if (path === "/api/recruitment/openings/32/close") return { ...PUBLISHED, status: "closed" };
    if (path === "/api/recruitment/openings/77") return opening({ id: 77, ref: "JOB-2026-0077" });
    if (path === "/api/recruitment/requisitions/12") return requisitionDetail({ status: "approved" });
    if (path === "/api/recruitment/requisitions") return { items: [], total: 0, salaryVisible: true };
    if (path === "/api/recruitment/resume-screening/rule-sets")
      return [{ id: 5, name: "Accounts rules", departmentId: 4, departmentName: "Accounts", isActive: true }];
    if (path === "/api/branches") return [{ id: 1, name: "Head Office" }];
    if (path === "/api/departments") return [{ id: 4, name: "Accounts", category: "staff", branchId: 1 }];
    if (path === "/api/designations") return [{ id: 9, title: "Accountant", departmentId: 4, category: "staff" }];
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const posts = (path: string) => calls.filter((c) => c.method === "POST" && c.url.split("?")[0] === path);

describe("Job Openings: the list", () => {
  it("opens Published from the bare address with ONE row of three tabs and the applicants per stage", async () => {
    mount("/hr/recruitment/openings", JobOpenings);
    await waitFor(() => !!q("opening-row-32"), "the openings");
    expect(here()).toBe("/hr/recruitment/openings/published");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(text(must("opening-status-32"))).toBe("Published");
    expect(text(must("opening-stages-32"))).toContain("7 applicants");
    expect(text(must("opening-stages-32"))).toContain("Interview 2");
    // a published opening pauses and closes, it does not publish again
    expect(q("opening-publish-32")).toBeNull();
    expect(q("opening-pause-32")).not.toBeNull();
  });

  it("copies the careers link, pauses, and closes after a confirmation", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    mount("/hr/recruitment/openings/published", JobOpenings);
    await waitFor(() => !!q("opening-copy-32"), "Copy careers link");
    await click(must("opening-copy-32"));
    await waitFor(() => writeText.mock.calls.length === 1, "the copy");
    expect(writeText).toHaveBeenCalledWith("https://hr.example.com/careers/store-keeper-32");
    await click(must("opening-pause-32"));
    await waitFor(() => posts("/api/recruitment/openings/32/pause").length === 1, "the pause");
    await click(must("opening-close-32"));
    await waitFor(() => !!q("close-opening-dialog"), "the confirmation");
    expect(posts("/api/recruitment/openings/32/close")).toHaveLength(0);
    await click(must("close-opening-confirm"));
    await waitFor(() => posts("/api/recruitment/openings/32/close").length === 1, "the close");
  });

  it("publishes a draft from its row", async () => {
    mount("/hr/recruitment/openings/drafts", JobOpenings);
    await waitFor(() => !!q("opening-publish-31"), "Publish");
    await click(must("opening-publish-31"));
    await waitFor(() => posts("/api/recruitment/openings/31/publish").length === 1, "the publish");
    await waitFor(() => h.toast.mock.calls.some((c) => c[0]?.title === "Opening published"), "the toast");
  });
});

describe("Job Openings: the editor", () => {
  it("starts from an approved requirement, refuses to publish without a description, then publishes", async () => {
    mount("/hr/recruitment/openings/new?requirement=12", JobOpenings);
    await waitFor(() => (q("op-title") as HTMLInputElement | null)?.value === "Accountant", "the prefilled form");
    expect((must("op-openings") as HTMLInputElement).value).toBe("2");
    expect((must("op-skills") as HTMLInputElement).value).toBe("Tally, GST");
    await waitFor(() => (must("op-department") as HTMLSelectElement).value === "4", "the department");
    await typeInto(must("op-description") as HTMLTextAreaElement, "Short");
    await click(must("op-publish"));
    expect(text(must("opening-editor"))).toContain("Describe the job (a few lines) before publishing.");
    expect(posts("/api/recruitment/openings")).toHaveLength(0);

    await typeInto(
      must("op-description") as HTMLTextAreaElement,
      "Keeps the books.\n\n# Duties\n- File the **GST** returns\n- Pay the vendors",
    );
    await click(must("op-preview-toggle"));
    expect(text(must("op-preview"))).toContain("Duties");
    expect(must("op-preview").querySelector("strong")?.textContent).toBe("GST");
    await waitFor(() => !!document.querySelector('[data-testid="op-rules"] option[value="5"]'), "the rule sets");
    await click(must("op-publish"));
    await waitFor(() => posts("/api/recruitment/openings").length === 1, "the create");
    expect(posts("/api/recruitment/openings")[0].body).toMatchObject({
      title: "Accountant",
      requisitionId: 12,
      departmentId: 4,
      designationId: 9,
      openings: 2,
      salaryMin: 25000,
      salaryMax: 32000,
      showSalary: false,
      skills: ["Tally", "GST"],
      channels: ["careers"],
      publish: true,
    });
    await waitFor(() => here() === "/hr/recruitment/openings/77/edit", "the saved opening's address");
  });
});
