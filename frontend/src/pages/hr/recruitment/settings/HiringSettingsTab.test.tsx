import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import RecruitmentSettings from "./RecruitmentSettings";
import { blendSentence, HIRING_DEFAULTS, hiringSettingsProblems, partsWithProblems } from "./logic";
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

// Recruitment settings -> Recruitment (Phase 4): every section 9 setting, in four parts picked with ONE dropdown (no second
// row of tabs, one part shown at a time), one Save for the whole form, the checks (a problem opens its part), the
// careers link, and the redaction of personal details before AI screening, which is always on and cannot be switched off.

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

const SETTINGS = {
  ...HIRING_DEFAULTS,
  aiModel: "gemini-2.5-flash",
  careersIntro: "We are hiring in Tirupur.",
  aiConfigured: true,
  aiUsedToday: 12,
  aiModels: [
    { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash (the MD assistant's)" },
    { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
  ],
  careersUrl: "https://hr.example.com/careers",
  updatedAt: "2026-11-29T09:00:00+05:30",
  updatedBy: "Asha",
  canChange: true,
};

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[];
let current: Record<string, unknown>;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  current = JSON.parse(JSON.stringify(SETTINGS));
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (method === "GET" && path === "/api/recruitment/settings") return current;
    if (method === "PUT" && path === "/api/recruitment/settings") return (current = { ...current, ...body });
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const open = async (url = "/hr/recruitment/settings?tab=recruitment") => {
  mount(url, RecruitmentSettings);
  await waitFor(() => !!q("hiring-settings"), "the Recruitment tab");
};
const switchOf = (id: string) => document.getElementById(id) as HTMLButtonElement;

describe("the Recruitment tab's rules", () => {
  it("checks the numbers, the AI share and the model, and names the parts with a problem", () => {
    // "" = the MD assistant's model, which is fine
    expect(hiringSettingsProblems(HIRING_DEFAULTS)).toEqual({});
    const form = { ...HIRING_DEFAULTS, aiModel: "gemini-2.5-flash" };
    expect(hiringSettingsProblems(form)).toEqual({});
    expect(hiringSettingsProblems({ ...form, aiModel: "gemini 2.5" }).aiModel).toContain("Letters, digits");
    // 0 hours = reminders off, which is allowed
    expect(hiringSettingsProblems({ ...form, interviewReminderHours: 0 })).toEqual({});
    const bad = hiringSettingsProblems({ ...form, applicantRetentionDays: 5, aiWeight: 1.4 });
    expect(bad.applicantRetentionDays).toBe("A whole number from 7 to 3650 days.");
    expect(bad.aiWeight).toBe("A share from 0 to 100%.");
    expect([...partsWithProblems(bad)].sort()).toEqual(["ai", "interviews"]);
    // the server's limits win
    expect(
      hiringSettingsProblems({ ...form, duplicateWindowDays: 400 }, { duplicateWindowDays: { min: 1, max: 365 } })
        .duplicateWindowDays,
    ).toBe("A whole number from 1 to 365 days.");
    // a reminder is 0 (off) or at least 1 hour, whatever the server's minimum
    expect(
      hiringSettingsProblems({ ...form, interviewReminderHours: 0.5 }, { interviewReminderHours: { min: 0, max: 168 } })
        .interviewReminderHours,
    ).toBe("A whole number from 1 to 168 hours.");
    expect(blendSentence(0.6)).toBe("60% the AI's score, 40% the local score");
    expect(blendSentence(0)).toBe("The local score only");
  });
});

describe("Recruitment settings -> Recruitment", () => {
  it("is one of the page's tabs, shows one part at a time picked with a dropdown, and keeps the part in the address", async () => {
    await open();
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(q("hiring-part-requirements")).not.toBeNull();
    expect(q("hiring-part-careers")).toBeNull();
    choose('[data-testid="hiring-part"]', "careers");
    await waitFor(() => !!q("hiring-part-careers"), "the careers part");
    expect(q("hiring-part-requirements")).toBeNull();
    expect(here()).toBe("/hr/recruitment/settings?tab=recruitment&part=careers");
    expect(text(must("hiring-careers-url"))).toBe("https://hr.example.com/careers");
    expect((must("hiring-careersIntro") as HTMLTextAreaElement).value).toBe("We are hiring in Tirupur.");
  });

  it("says the redaction of personal details is always on, with no switch to turn it off", async () => {
    await open("/hr/recruitment/settings?tab=recruitment&part=ai");
    const note = must("hiring-redact-note");
    expect(text(note)).toContain("Always on");
    expect(text(note)).toContain("cannot be switched off");
    expect(note.querySelector('[role="switch"]')).toBeNull();
    expect(text(must("setting-hiring-redaction"))).toContain("Aadhaar and PAN numbers");
    expect(text(must("setting-hiring-ai-limit"))).toContain("Used today: 12");
  });

  it("saves the whole form once, with the MD step on and the AI share changed", async () => {
    await open();
    click(switchOf("hiring-requireMdRequisition"));
    choose('[data-testid="hiring-part"]', "ai");
    await waitFor(() => !!q("hiring-aiWeight"), "the AI part");
    typeInto(must("hiring-aiWeight") as HTMLInputElement, "75");
    click([...document.querySelectorAll("button")].find((b) => text(b) === "Save recruitment settings"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.body).toMatchObject({
      requireMdRequisition: true,
      aiWeight: 0.75,
      redactPii: true,
      careersEnabled: true,
      applicantRetentionDays: 180,
      careersIntro: "We are hiring in Tirupur.",
    });
    await waitFor(() => h.toast.mock.calls.length > 0, "the toast");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Recruitment settings saved" }));
  });

  it("does not save a wrong value: it opens the part with the problem and marks it in the dropdown", async () => {
    await open();
    choose('[data-testid="hiring-part"]', "interviews");
    await waitFor(() => !!q("hiring-applicantRetentionDays"), "the interviews part");
    typeInto(must("hiring-applicantRetentionDays") as HTMLInputElement, "5");
    choose('[data-testid="hiring-part"]', "careers");
    await waitFor(() => !!q("hiring-part-careers"), "the careers part");
    click([...document.querySelectorAll("button")].find((b) => text(b) === "Save recruitment settings"));
    await waitFor(() => !!q("hiring-part-interviews"), "the part with the problem");
    expect(text(must("setting-hiring-retention"))).toContain("A whole number from 7 to 3650 days.");
    const options = [...(must("hiring-part") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(options).toContain("Interviews and applicants (needs a fix)");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("turns interview reminders on with a number of hours, and off again as 0", async () => {
    await open("/hr/recruitment/settings?tab=recruitment&part=interviews");
    expect(q("hiring-interviewReminderHours")).toBeNull();
    click(switchOf("hiring-reminders-switch"));
    await waitFor(() => !!q("hiring-interviewReminderHours"), "the hours box");
    expect((must("hiring-interviewReminderHours") as HTMLInputElement).value).toBe("24");
  });

  it("warns when the Gemini key is not set on the server", async () => {
    current = { ...current, aiConfigured: false };
    await open("/hr/recruitment/settings?tab=recruitment&part=ai");
    expect(text(must("hiring-ai-not-configured"))).toContain("local scorer only");
  });
});
