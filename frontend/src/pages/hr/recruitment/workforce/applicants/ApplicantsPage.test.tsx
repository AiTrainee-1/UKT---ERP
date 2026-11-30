import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Applicants from "./ApplicantsPage";
import { applicant, applicantDetail, interview } from "../fixtures";
import {
  click,
  here,
  installBrowserStubs,
  mount,
  must,
  press,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// Recruitment -> Applicants: the Board (a column per stage, a card dragged to another column asks first) and the List;
// reject with the reason and the regret email; an applicant's page with ONE row of tabs (Profile | Resume | Screening |
// Interviews | Emails | Activity), the AI screening with its engine, scheduling an interview and Start onboarding.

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
let detail: ReturnType<typeof applicantDetail>;

const ROWS = [
  applicant(),
  applicant({ id: 42, name: "Mohan Das", stage: "shortlisted", aiScore: 52, engine: "local", email: "" }),
  applicant({ id: 43, name: "Priya S", stage: "interview", aiScore: null, engine: null }),
];

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  detail = applicantDetail();
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit & { responseType?: string }) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (path === "/api/recruitment/applicants" && method === "GET")
      return {
        items: ROWS,
        total: ROWS.length,
        counts: { applied: 1, shortlisted: 1, interview: 1, rejected: 4 },
        salaryVisible: true,
      };
    if (path === "/api/recruitment/openings")
      return { items: [{ id: 31, title: "Accountant", ref: "JOB-2026-0031" }], total: 1, salaryVisible: true };
    if (/^\/api\/recruitment\/applicants\/\d+\/stage$/.test(path)) return detail;
    if (path === "/api/recruitment/applicants/41") return detail;
    if (path === "/api/recruitment/applicants/41/resume") return new Blob(["%PDF"], { type: "application/pdf" });
    if (path === "/api/recruitment/applicants/41/interviews" && method === "POST") return interview();
    if (path === "/api/recruitment/applicants/41/screen") return detail;
    if (path === "/api/recruitment/applicants/41/start-onboarding")
      return { onboardingCandidateId: 88, refNo: "ONB-2026-0088" };
    if (path === "/api/onboarding/candidates/check-code") return { available: true };
    if (path === "/api/recruitment/settings") return { defaultInterviewMinutes: 45 };
    if (path.startsWith("/api/hr-automation/")) return { items: [], total: 0, page: 1, pageSize: 10 };
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const posts = (path: string) => calls.filter((c) => c.method === "POST" && c.url.split("?")[0] === path);
const tabLabels = () =>
  [...document.querySelectorAll('[role="tab"]')].map((b) =>
    text(b.querySelector(".ptab-label")).replace(/\(\d+\)$/, ""),
  );
const fire = (el: Element, type: string) =>
  act(() => {
    el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  });

describe("Applicants: the board", () => {
  it("opens the Board from the bare address: a column per stage with its count, and the stages off the board", async () => {
    mount("/hr/recruitment/applicants", Applicants);
    await waitFor(() => !!q("card-41"), "the cards");
    expect(here()).toBe("/hr/recruitment/applicants/board");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual(["Board", "List"]);
    expect(must("column-applied").contains(must("card-41"))).toBe(true);
    expect(must("column-shortlisted").contains(must("card-42"))).toBe(true);
    expect(text(must("column-count-interview"))).toBe("1");
    expect(text(must("closed-counts"))).toContain("Rejected 4");
    // the board asks for the road's stages only
    expect(calls.find((c) => c.url.startsWith("/api/recruitment/applicants?"))!.url).toContain(
      "stage=applied%2Cscreening%2Cshortlisted%2Cinterview%2Cselected%2Coffered%2Chired",
    );
  });

  it("moves a card dragged to another column only after the confirmation", async () => {
    mount("/hr/recruitment/applicants/board", Applicants);
    await waitFor(() => !!q("card-41"), "the cards");
    await fire(must("card-41"), "dragstart");
    await fire(must("column-shortlisted"), "dragover");
    await fire(must("column-shortlisted"), "drop");
    await waitFor(() => !!q("move-dialog"), "the confirmation");
    expect(text(must("move-summary"))).toContain("Applied");
    expect(text(must("move-summary"))).toContain("Shortlisted");
    expect(posts("/api/recruitment/applicants/41/stage")).toHaveLength(0);
    await typeInto(must("move-reason") as HTMLTextAreaElement, "Good Tally skills");
    await click(must("move-confirm"));
    await waitFor(() => posts("/api/recruitment/applicants/41/stage").length === 1, "the move");
    expect(posts("/api/recruitment/applicants/41/stage")[0].body).toEqual({
      stage: "shortlisted",
      reason: "Good Tally skills",
    });
    await waitFor(() => !q("move-dialog"), "the dialog to close");
  });

  it("rejects from a card's menu: the reason is required and the regret email goes by default", async () => {
    mount("/hr/recruitment/applicants/board", Applicants);
    await waitFor(() => !!q("card-menu-41"), "the card menu");
    await press(must("card-menu-41"), "Enter");
    await waitFor(() => !!q("card-reject-41"), "the menu");
    await click(must("card-reject-41"));
    await waitFor(() => !!q("reject-dialog"), "the reject dialog");
    expect((must("reject-email") as HTMLInputElement).checked).toBe(true);
    await click(must("reject-confirm"));
    expect(text(must("reject-dialog"))).toContain("Write why the applicant is rejected.");
    await typeInto(must("reject-reason") as HTMLTextAreaElement, "Not enough GST work");
    await click(must("reject-confirm"));
    await waitFor(() => posts("/api/recruitment/applicants/41/stage").length === 1, "the rejection");
    expect(posts("/api/recruitment/applicants/41/stage")[0].body).toEqual({
      stage: "rejected",
      reason: "Not enough GST work",
      sendEmail: true,
    });
  });
});

describe("Applicants: the list", () => {
  it("lists the applicants with the AI score and selects rows for the bulk actions", async () => {
    mount("/hr/recruitment/applicants/list", Applicants);
    await waitFor(() => !!q("applicant-row-41"), "the rows");
    expect(text(must("score-41"))).toBe("78");
    expect(text(must("score-43"))).toBe("Not screened");
    expect(text(must("stage-42"))).toBe("Shortlisted");
    // no email: no Compose email action
    expect(q("ap-email-42")).toBeNull();
    expect(q("bulk-actions")).toBeNull();
    await click(must("select-41"));
    expect(text(must("bulk-actions"))).toContain("1 selected");
  });
});

describe("Applicants: one applicant's page", () => {
  it("has ONE row of six tabs in the path, with the AI score and its engine in the header", async () => {
    mount("/hr/recruitment/applicants/41", Applicants);
    await waitFor(() => !!q("applicant-header"), "the header");
    expect(here()).toBe("/hr/recruitment/applicants/41/profile");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual(["Profile", "Resume", "Screening", "Interviews", "Emails", "Activity"]);
    expect(text(must("applicant-ai"))).toContain("78");
    expect(text(must("applicant-ai"))).toContain("Gemini AI");
    expect(text(must("profile-expected-ctc"))).toContain("₹28,000");

    const tab = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) =>
        text(b.querySelector(".ptab-label")).startsWith(label),
      );
    await click(tab("Screening"));
    await waitFor(() => !!q("screening-tab"), "the screening");
    expect(here()).toBe("/hr/recruitment/applicants/41/screening");
    expect(text(must("screening-summary"))).toContain("three years of Tally");
    expect(text(must("screening-strengths"))).toContain("GST returns");
    expect(text(must("screening-gaps"))).toContain("No team lead experience");
    expect(q("screening-redacted")).not.toBeNull();
    expect(q("screening-local-note")).toBeNull();
    await click(must("rescreen"));
    await waitFor(() => posts("/api/recruitment/applicants/41/screen").length === 1, "the re-screen");

    await click(tab("Resume"));
    await waitFor(() => !!q("resume-tab"), "the resume");
    expect(calls.some((c) => c.url === "/api/recruitment/applicants/41/resume")).toBe(true);
  });

  it("says plainly when the local engine scored it alone, and hides the CTC without salary access", async () => {
    detail = applicantDetail(
      { salaryHidden: true, currentCtc: null, expectedCtc: null },
      {
        salaryVisible: false,
        screening: {
          ...applicantDetail().screening!,
          engine: "local",
          model: null,
          redacted: false,
          note: "AI is switched off in Settings.",
        },
      },
    );
    mount("/hr/recruitment/applicants/41/screening", Applicants);
    await waitFor(() => !!q("screening-tab"), "the screening");
    expect(text(must("screening-engine"))).toBe("Local engine");
    expect(text(must("screening-local-note"))).toBe("AI is switched off in Settings.");
    unmount();
    mount("/hr/recruitment/applicants/41/profile", Applicants);
    await waitFor(() => !!q("profile-tab"), "the profile");
    expect(text(must("profile-expected-ctc"))).toContain("Hidden: needs salary access");
  });

  it("schedules an interview with the body the server takes", async () => {
    detail = applicantDetail({ stage: "shortlisted" });
    mount("/hr/recruitment/applicants/41/interviews", Applicants);
    await waitFor(() => !!q("interviews-empty"), "the interviews");
    await click(must("ap-next-schedule"));
    await waitFor(() => !!q("schedule-dialog"), "the form");
    await waitFor(() => (must("iv-duration") as HTMLInputElement).value === "45", "the Settings default duration");
    await click(must("iv-save"));
    expect(text(must("schedule-dialog"))).toContain("Where is it?");
    await typeInto(must("iv-place") as HTMLInputElement, "Head Office, room 2");
    await typeInto(must("iv-person-0") as HTMLInputElement, "Ravi");
    await typeInto(must("iv-person-email-0") as HTMLInputElement, "ravi@example.com");
    await typeInto(must("iv-at") as HTMLInputElement, "2030-01-15T11:00");
    await click(must("iv-save"));
    await waitFor(() => posts("/api/recruitment/applicants/41/interviews").length === 1, "the schedule");
    expect(posts("/api/recruitment/applicants/41/interviews")[0].body).toEqual({
      round: 1,
      title: "Round 1 interview",
      scheduledAt: "2030-01-15T11:00",
      durationMin: 45,
      mode: "in_person",
      locationOrLink: "Head Office, room 2",
      interviewers: [{ name: "Ravi", email: "ravi@example.com" }],
      sendInvite: true,
    });
  });

  it("starts onboarding for a selected staff applicant and opens the new candidate", async () => {
    detail = applicantDetail({ stage: "selected" });
    const pushed = vi.spyOn(window.history, "pushState");
    mount("/hr/recruitment/applicants/41/profile", Applicants);
    await waitFor(() => !!q("ap-next-onboard"), "Start onboarding");
    await click(must("ap-next-onboard"));
    await waitFor(() => !!q("start-onboarding-dialog"), "the form");
    expect(text(must("start-onboarding-prefill"))).toContain("Kavya · Raman");
    await click(must("so-confirm"));
    expect(text(must("start-onboarding-dialog"))).toContain("Give the proposed employee code.");
    expect(posts("/api/recruitment/applicants/41/start-onboarding")).toHaveLength(0);
    await typeInto(must("so-code") as HTMLInputElement, "30123");
    await typeInto(must("so-joining") as HTMLInputElement, "2030-01-02");
    await click(must("so-confirm"));
    await waitFor(() => posts("/api/recruitment/applicants/41/start-onboarding").length === 1, "the hand-off");
    expect(posts("/api/recruitment/applicants/41/start-onboarding")[0].body).toEqual({
      proposedEmployeeCode: "30123",
      expectedJoiningDate: "2030-01-02",
    });
    // the candidate's page (in the app the router shows Staff Onboarding there; this test mounts Applicants only)
    await waitFor(
      () => pushed.mock.calls.some((c) => String(c[2]).endsWith("/hr/recruitment/onboarding/candidates/88/timeline")),
      "the candidate's page",
    );
    pushed.mockRestore();
  });

  it("offers no Start onboarding for a production opening", async () => {
    detail = applicantDetail({
      stage: "selected",
      opening: { id: 31, title: "Tailor", employmentType: "production" },
    });
    mount("/hr/recruitment/applicants/41/profile", Applicants);
    await waitFor(() => !!q("applicant-header"), "the header");
    expect(q("ap-next-onboard")).toBeNull();
    expect(q("ap-next-offer")).not.toBeNull();
  });
});
