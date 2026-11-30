import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Interviews from "@/pages/hr/Interviews";
import { interview } from "../fixtures";
import {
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

// Recruitment -> Interviews (/hr/interviews kept): ONE row of tabs, Schedule (the new Interview model, this week by
// default, Upcoming from a dropdown, the outcome recorded from a row) | Job postings (the old page, still working).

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
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="hr-layout">{children}</div>,
}));

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[];

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (path === "/api/recruitment/interviews") return { items: [interview()] };
    if (path === "/api/recruitment/interviews/51") return interview({ status: "completed" });
    if (path === "/api/jobs")
      return [{ id: 3, title: "Old job", departmentName: "Stores", status: "open", applicantCount: 1 }];
    if (path === "/api/departments") return [];
    if (path === "/api/dashboard/interview-summary")
      return { totalApplicants: 1, attended: 0, selected: 0, rejected: 0 };
    if (path === "/api/applicants") return [];
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

describe("Interviews: the schedule view and the old postings", () => {
  it("opens Schedule from the bare address, filters by a dropdown and records an outcome", async () => {
    mount("/hr/interviews", Interviews);
    await waitFor(() => !!q("schedule-row-51"), "the schedule");
    expect(here()).toBe("/hr/interviews/schedule");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(all("hr-layout")).toBe(1);
    expect(calls.find((c) => c.url.startsWith("/api/recruitment/interviews"))!.url).toBe(
      "/api/recruitment/interviews?range=week",
    );
    expect(text(must("schedule-row-51"))).toContain("Kavya Raman");
    expect(text(must("schedule-status-51"))).toBe("Scheduled");
    await choose('[data-testid="schedule-range"]', "upcoming");
    await waitFor(() => calls.some((c) => c.url === "/api/recruitment/interviews?range=upcoming"), "the upcoming list");

    await click(must("schedule-outcome-51"));
    await waitFor(() => !!q("outcome-dialog"), "the outcome form");
    await click(must("outcome-save"));
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    await click(must("outcome-rating-4"));
    await choose('[data-testid="outcome-rec"]', "yes");
    await typeInto(must("outcome-feedback") as HTMLTextAreaElement, "Knows Tally well");
    await click(must("outcome-save"));
    await waitFor(() => calls.some((c) => c.method === "PATCH"), "the save");
    expect(calls.find((c) => c.method === "PATCH")!).toMatchObject({
      url: "/api/recruitment/interviews/51",
      body: { status: "completed", feedback: "Knows Tally well", rating: 4, recommendation: "yes" },
    });
  });

  it("keeps the old job postings as a tab of the same page (one layout, its own title gone)", async () => {
    mount("/hr/interviews/postings", Interviews);
    await waitFor(() => !!q("job-card-3"), "the old job postings");
    expect(all("hr-layout")).toBe(1);
    expect(q("button-new-job")).not.toBeNull();
    expect(text(document.body)).toContain("Job postings, shareable apply links, and applicant pipeline");
  });
});

function all(id: string) {
  return document.querySelectorAll(`[data-testid="${id}"]`).length;
}
