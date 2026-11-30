import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ResumeScreening from "../ResumeScreening";
import { aiNote, aiPageNote, aiStateOf, recommendationLabel } from "./ai";
import type { ScreeningAiStatus, ScreeningCandidateWithAi } from "@/lib/api-client/custom-hooks";
import {
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  unmount,
  waitFor,
} from "../../settings/endpoint-sharing/testing";

// Resume Screening's AI additions (Phase 4): the engine badge (Gemini AI / Local scorer), the AI's summary on the
// pipeline cards, its score, strengths and gaps in the Reason dialog, "Re-screen with AI", and a clear note when AI
// screening is off or a resume fell back to the local scorer. Every current tab stays.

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

const candidate = (over: Partial<ScreeningCandidateWithAi>): ScreeningCandidateWithAi => ({
  id: 1,
  ruleSetId: 3,
  ruleSetName: "Merchandiser",
  departmentId: 4,
  departmentName: "Merchandising",
  originalFilename: "resume.pdf",
  hasResume: true,
  source: "single",
  candidateName: "Anitha M",
  email: "anitha@example.com",
  phone: "9876543210",
  city: "Tirupur",
  extractedSkills: ["Costing"],
  extractedSoftSkills: [],
  extractedExperienceYears: 4,
  extractedEducation: "B.Tech",
  matchScore: 81,
  scoreBreakdown: null,
  rankInBatch: 1,
  status: "shortlisted",
  screenedAt: "2026-11-29T10:00:00+05:30",
  interviewInvitedAt: null,
  interviewDatetime: null,
  rejectionEmailedAt: null,
  notes: null,
  createdAt: "2026-11-29T10:00:00+05:30",
  resumeUrl: "/api/recruitment/resume-screening/candidates/1/resume",
  ...over,
});

const GEMINI = candidate({
  engine: "gemini",
  model: "gemini-2.5-flash",
  aiScore: 86,
  aiSummary: "Four years of knitwear merchandising with buyer costing and sampling follow-up.",
  aiStrengths: ["Costing for export buyers", "Sampling follow-up"],
  aiGaps: ["No ERP experience mentioned"],
  aiRecommendation: "shortlist",
  screenedWithAiAt: "2026-11-29T10:00:00+05:30",
  redacted: true,
});
const FELL_BACK = candidate({
  id: 2,
  candidateName: "Bala K",
  matchScore: 58,
  engine: "local",
  aiFallbackReason: "Gemini took too long to answer, so the local score was used.",
  aiSummary: "Matches 2 of 4 required skills. 3 years of experience.",
  aiStrengths: ["Has: Costing, Sampling"],
  aiGaps: ["Missing: ERP, Excel"],
  aiRecommendation: "consider",
  localScore: 58,
});
const OLDER = candidate({ id: 3, candidateName: "Charu V", matchScore: 44, hasResume: false });

const STATUS_ON: ScreeningAiStatus = {
  enabled: true,
  configured: true,
  model: "gemini-2.5-flash",
  weight: 0.6,
  dailyLimit: 200,
  usedToday: 12,
};

let aiStatus: ScreeningAiStatus;
let calls: string[];

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  aiStatus = { ...STATUS_ON };
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const [path] = url.split("?");
    // the AI status Resume Screening reads (recruitment_plus/views.py ai_status_view)
    if (path === "/api/recruitment/resume-screening/ai-status") return aiStatus;
    if (path === "/api/recruitment/resume-screening/rule-sets") return [];
    if (path === "/api/recruitment/resume-screening/candidates") return [GEMINI, FELL_BACK, OLDER];
    if (method === "POST" && path === "/api/recruitment/resume-screening/candidates/2/rescreen")
      return { ...FELL_BACK, engine: "gemini", aiScore: 70, matchScore: 66, aiSummary: "Now read by the AI." };
    if (path === "/api/departments") return [];
    return [];
  });
});

afterEach(unmount);

const tabNamed = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (b) => text(b.querySelector(".ptab-label")) === label,
  );

const openPipeline = async () => {
  mount("/hr/recruitment/resume-screening", ResumeScreening);
  await waitFor(() => !!tabNamed("Candidate Pipeline"), "the tabs");
  click(tabNamed("Candidate Pipeline"));
  await waitFor(() => !!q("engine-badge-1"), "the pipeline cards");
};

describe("the AI's words", () => {
  it("tells how each candidate was scored", () => {
    expect(aiStateOf(GEMINI, STATUS_ON)).toBe("gemini");
    expect(aiStateOf(FELL_BACK, STATUS_ON)).toBe("fallback");
    expect(aiStateOf(candidate({ engine: "local" }), { ...STATUS_ON, enabled: false })).toBe("off");
    expect(aiStateOf(candidate({ engine: "local" }), STATUS_ON)).toBe("fallback");
    expect(aiStateOf(candidate({ engine: "local" }), undefined)).toBe("local");
    expect(aiStateOf(OLDER, STATUS_ON)).toBe("before");
    expect(aiNote(GEMINI, STATUS_ON)).toBeNull();
    expect(aiNote(FELL_BACK, STATUS_ON)).toBe(
      "Gemini took too long to answer, so the local score was used. Re-screen with AI to try again.",
    );
    // the server's sentence for a screening made while AI was switched off
    const off = candidate({
      engine: "local",
      aiFallbackReason: "AI screening is switched off in Recruitment settings, so the local score was used.",
    });
    expect(aiStateOf(off, STATUS_ON)).toBe("off");
    expect(aiNote(off, STATUS_ON)).toBe(off.aiFallbackReason);
    expect(recommendationLabel("reject")).toBe("Not a fit");
  });

  it("has a page note only when AI is off, cannot run or is used up today", () => {
    expect(aiPageNote(STATUS_ON)).toBeNull();
    expect(aiPageNote(undefined)).toBeNull();
    expect(aiPageNote({ ...STATUS_ON, enabled: false })?.text).toContain("AI screening is off");
    expect(aiPageNote({ ...STATUS_ON, configured: false })?.text).toContain("Gemini key is not set");
    expect(aiPageNote({ ...STATUS_ON, usedToday: 200 })?.text).toContain("used up");
  });
});

describe("Resume Screening with AI", () => {
  it("keeps every tab and shows the engine and the AI's summary on the pipeline cards", async () => {
    await openPipeline();
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    for (const t of ["Upload Resume", "Bulk Resume Upload", "Company Rules & Expectations", "Candidate Pipeline"])
      expect(tabs).toContain(t);
    expect(text(must("engine-badge-1"))).toBe("Gemini AI");
    expect(text(must("engine-badge-2"))).toBe("Local scorer");
    expect(q("engine-badge-3")).toBeNull();
    expect(text(must("ai-line-1"))).toContain("Four years of knitwear merchandising");
    expect(text(must("ai-line-2"))).toContain("Gemini took too long to answer");
    expect(text(must("ai-line-3"))).toContain("Screened before AI screening was added");
    // AI is on and running: no page note
    expect(q("ai-page-note")).toBeNull();
  });

  it("shows the AI score, suggestion, strengths and gaps in the Reason dialog", async () => {
    await openPipeline();
    const card = must("engine-badge-1").closest(".space-y-2") as HTMLElement;
    const reason = [...card.querySelectorAll("button")].find((b) => text(b) === "Reason")!;
    click(reason);
    await waitFor(() => !!q("reason-ai-insights"), "the dialog");
    const insights = must("reason-ai-insights");
    expect(text(insights)).toContain("AI 86/100");
    expect(text(insights)).toContain("AI suggests: Shortlist");
    expect(text(must("ai-strengths"))).toContain("Costing for export buyers");
    expect(text(must("ai-gaps"))).toContain("No ERP experience mentioned");
    expect(text(insights)).toContain("removed before the resume was sent");
  });

  it("shows the local scorer's own summary, and why the AI was not used, for a resume that fell back", async () => {
    await openPipeline();
    const card = must("engine-badge-2").closest(".space-y-2") as HTMLElement;
    click([...card.querySelectorAll("button")].find((b) => text(b) === "Reason")!);
    await waitFor(() => !!q("reason-ai-insights"), "the dialog");
    const insights = must("reason-ai-insights");
    expect(text(insights)).toContain("Screening summary");
    expect(text(insights)).toContain("Local scorer");
    expect(text(insights)).toContain("Suggests: Consider");
    expect(text(insights)).not.toContain("AI suggests");
    expect(text(insights)).toContain("Matches 2 of 4 required skills.");
    expect(text(must("ai-note"))).toContain("Gemini took too long to answer");
    expect(q("ai-score")).toBeNull();
  });

  it("re-screens one candidate with AI and refreshes the list", async () => {
    await openPipeline();
    const before = calls.filter((c) => c.startsWith("GET /api/recruitment/resume-screening/candidates")).length;
    click(must("rescreen-2"));
    await waitFor(() => calls.includes("POST /api/recruitment/resume-screening/candidates/2/rescreen"), "the call");
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Bala K re-screened" }));
    expect(h.toast.mock.calls[0][0].description).toContain("Scored with Gemini AI: 66/100");
    await waitFor(
      () => calls.filter((c) => c.startsWith("GET /api/recruitment/resume-screening/candidates")).length > before,
      "the list to refresh",
    );
    // a candidate whose resume file was removed cannot be re-screened
    expect((must("rescreen-3") as HTMLButtonElement).disabled).toBe(true);
    expect((must("rescreen-1") as HTMLButtonElement).disabled).toBe(false);
  });

  it("says clearly when AI screening is off", async () => {
    aiStatus = { ...STATUS_ON, enabled: false };
    mount("/hr/recruitment/resume-screening", ResumeScreening);
    await waitFor(() => !!q("ai-page-note"), "the note");
    expect(text(must("ai-page-note"))).toContain("AI screening is off");
    expect(text(must("ai-page-note"))).toContain("local scorer only");
  });
});
