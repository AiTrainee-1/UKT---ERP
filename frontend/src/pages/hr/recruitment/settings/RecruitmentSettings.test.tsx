import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import RecruitmentSettings from "./RecruitmentSettings";
import {
  automationProblems,
  groupTemplates,
  offboardingSettingsProblems,
  OFFBOARDING_DEFAULTS,
  letterFormProblems,
  onboardingSettingsProblems,
  refNoExample,
  slugKey,
  windowSentence,
} from "./logic";
import { SETTINGS as ONBOARDING_SETTINGS } from "@/pages/hr/recruitment/onboarding/fixtures";
import { SETTINGS as OFFBOARDING_SETTINGS } from "@/pages/hr/recruitment/offboarding/fixtures";
import {
  apiError,
  buttonNamed,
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

// Recruitment -> Settings (Phase 1 of the HR Automation Engine): ONE row of tabs, kept in the address as ?tab=: Letter
// templates (grouped by module, a module filter, the editor saving a new version), Email templates (Gmail Control's
// editor showing only onboarding / offboarding / recruitment emails), Automation (the engine's settings with their checks)
// and Email log (every email).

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

const template = (over: Record<string, unknown>) => ({
  id: 1,
  module: "onboarding",
  key: "offer_letter",
  name: "Offer letter",
  description: "Sent with the joining date",
  title: "OFFER LETTER",
  refPrefix: "OFR",
  requiresAck: false,
  salaryRelated: true,
  isActive: true,
  version: 2,
  updatedBy: "Asha",
  updatedAt: "2026-11-28T09:00:00+05:30",
  ...over,
});

const TEMPLATES = [
  template({}),
  template({ id: 2, key: "policy_handbook", name: "Policy handbook", refPrefix: "POL", requiresAck: true }),
  template({ id: 3, module: "offboarding", key: "relieving_letter", name: "Relieving letter", refPrefix: "REL" }),
];

const GMAIL_TEMPLATES = ["onboarding", "recruitment", "documents"].map((category) => ({
  emailType: `${category}_mail`,
  label: `${category} mail`,
  description: "",
  category,
  categoryLabel: category,
  attachment: "",
  subject: "",
  messageBody: "",
  defaultSubject: "Hello",
  defaultMessage: "Hello",
  placeholders: "",
  variables: [],
  details: [],
  previewSubject: "Hello",
  preview: "Hello",
  previewHtml: "<p>Hello</p>",
  isEnabled: true,
  moduleEnabled: true,
  customised: false,
  updatedAt: null,
  total: 0,
  failed: 0,
  lastSentAt: null,
}));

const SETTINGS = {
  queueEnabled: true,
  retryMinutes: 15,
  maxAttempts: 3,
  sendingHoursStart: null,
  sendingHoursEnd: null,
  portalLinkDays: 7,
  otpMinutes: 10,
  otpMaxAttempts: 5,
  sessionHours: 12,
  defaultCc: "",
  hrNotifyEmails: "",
  updatedBy: "Asha",
  updatedAt: "2026-11-28T09:00:00+05:30",
  onboardingEmailsEnabled: true,
  offboardingEmailsEnabled: true,
  limits: { otpMinutes: { min: 2, max: 60 }, otpMaxAttempts: { min: 3, max: 10 } },
  canChange: true,
};

const ONBOARDING = JSON.parse(JSON.stringify(ONBOARDING_SETTINGS));
const OFFBOARDING = JSON.parse(JSON.stringify(OFFBOARDING_SETTINGS));

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let refuseDelete: unknown;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  refuseDelete = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (method === "GET" && path === "/api/hr-automation/letter-templates") return TEMPLATES;
    if (method === "GET" && path === "/api/hr-automation/letter-templates/1")
      return { ...TEMPLATES[0], body: "Dear {{employee_name}},\n\nWelcome." };
    if (method === "PUT" && path === "/api/hr-automation/letter-templates/1")
      return { ...TEMPLATES[0], ...body, version: 3 };
    if (method === "DELETE" && path === "/api/hr-automation/letter-templates/2") {
      if (refuseDelete) throw refuseDelete;
      return null;
    }
    if (method === "POST" && path === "/api/hr-automation/letter-templates/1/preview") return new Blob(["%PDF"]);
    if (method === "GET" && path === "/api/hr-automation/variables")
      return [{ name: "employee_name", label: "Employee name", sample: "Meena" }];
    if (method === "GET" && path === "/api/gmail-control/templates") return GMAIL_TEMPLATES;
    if (method === "GET" && path === "/api/hr-automation/settings") return SETTINGS;
    if (method === "GET" && path === "/api/onboarding/settings") return ONBOARDING;
    if (method === "PUT" && path === "/api/onboarding/settings") return { ...ONBOARDING, ...body };
    if (method === "GET" && path === "/api/offboarding/settings") return OFFBOARDING;
    if (method === "PUT" && path === "/api/offboarding/settings") return { ...OFFBOARDING, ...body };
    if (method === "GET" && path === "/api/designations")
      return [
        { id: 9, title: "Application Developer", departmentId: 4, category: "staff" },
        { id: 11, title: "Accountant", departmentId: 5, category: "staff" },
      ];
    if (method === "PUT" && path === "/api/hr-automation/settings") return { ...SETTINGS, ...body };
    if (method === "GET" && path === "/api/hr-automation/emails")
      return { items: [], page: 1, pageSize: 25, total: 0, summary: { sent: 0, failed: 0, blocked: 0, total: 0 } };
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const open = async (url = "/hr/recruitment/settings") => {
  mount(url, RecruitmentSettings);
  await waitFor(() => !!q("recruitment-settings"), "the page");
};
/** The page's tab with this name (the tab draws its label twice, for its hover animation). */
const tabNamed = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (b) => text(b.querySelector(".ptab-label")) === label,
  );
const tab = (label: string) => click(tabNamed(label));

describe("Recruitment settings: the tabs", () => {
  // Phase 3 (2026-11-28) added the Offboarding tab after Onboarding, Phase 4 (2026-11-30) Recruitment before Onboarding:
  // seven tabs now.
  it("has one row of seven tabs, opens on Letter templates and keeps the tab in the address", async () => {
    await open();
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    expect(tabs).toEqual([
      "Letter templates",
      "Email templates",
      "Automation",
      "Recruitment",
      "Onboarding",
      "Offboarding",
      "Email log",
    ]);
    expect(tabNamed("Letter templates")!.getAttribute("aria-selected")).toBe("true");
    await waitFor(() => !!q("letter-row-1"), "the letter templates");
    tab("Automation");
    await waitFor(() => !!q("automation-tab"), "the automation tab");
    expect(here()).toBe("/hr/recruitment/settings?tab=automation");
  });

  it("opens the tab named in the address", async () => {
    await open("/hr/recruitment/settings?tab=email-log");
    await waitFor(() => !!q("email-log-empty"), "the email log");
    const list = calls.find((c) => c.url.startsWith("/api/hr-automation/emails?"))!;
    // the log of every module: no module is sent
    expect(list.url).not.toContain("module=");
  });
});

describe("Letter templates", () => {
  it("groups the templates by module, and the module filter narrows them", async () => {
    await open();
    await waitFor(() => !!q("letter-row-1"), "the letter templates");
    expect(q("letter-group-onboarding")).not.toBeNull();
    expect(q("letter-group-offboarding")).not.toBeNull();
    expect(text(must("letter-row-2"))).toContain("Needs acceptance");
    choose('[data-testid="letter-module-filter"]', "offboarding");
    expect(q("letter-row-1")).toBeNull();
    expect(q("letter-row-3")).not.toBeNull();
  });

  it("edits the wording and saves it (a new version)", async () => {
    await open();
    await waitFor(() => !!q("letter-row-1"), "the letter templates");
    click(must("letter-edit-1"));
    await waitFor(() => !!q("letter-body"), "the editor");
    expect((must("letter-body") as HTMLTextAreaElement).value).toBe("Dear {{employee_name}},\n\nWelcome.");
    typeInto(must("letter-body") as HTMLTextAreaElement, "Dear {{employee_name}},\n\nWelcome aboard.");
    click(must("letter-save"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/hr-automation/letter-templates/1");
    expect(put.body).toMatchObject({
      body: "Dear {{employee_name}},\n\nWelcome aboard.",
      refPrefix: "OFR",
      isActive: true,
    });
    await waitFor(() => !q("letter-editor"), "the editor to close");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Offer letter, version 3" }));
  });

  it("switches a template off without opening it", async () => {
    await open();
    await waitFor(() => !!q("letter-row-1"), "the letter templates");
    click(must("letter-toggle-1"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the change");
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({ isActive: false });
  });

  it("shows the server's sentence when a template that was issued cannot be deleted", async () => {
    refuseDelete = apiError(409, { error: "This template was used: switch it off instead.", code: "in_use" });
    await open();
    await waitFor(() => !!q("letter-row-2"), "the letter templates");
    click(must("letter-delete-2"));
    await waitFor(() => !!q("letter-delete-confirm"), "the confirmation");
    click(must("letter-delete-confirm"));
    await waitFor(() => !!q("letter-delete-error"), "the refusal");
    expect(text(must("letter-delete-error"))).toBe("This template was used: switch it off instead.");
  });
});

describe("Email templates", () => {
  it("shows only the onboarding, offboarding and recruitment emails", async () => {
    await open("/hr/recruitment/settings?tab=email-templates");
    await waitFor(() => !!q("template-onboarding_mail"), "the email templates");
    expect(q("template-recruitment_mail")).not.toBeNull();
    expect(q("template-documents_mail")).toBeNull();
  });
});

describe("Automation", () => {
  it("checks the values before saving, then saves the whole form", async () => {
    await open("/hr/recruitment/settings?tab=automation");
    await waitFor(() => !!q("auto-retryMinutes"), "the form");
    typeInto(must("auto-retryMinutes") as HTMLInputElement, "0");
    typeInto(must("auto-start") as HTMLInputElement, "09:00");
    typeInto(must("auto-defaultCc") as HTMLInputElement, "hr@example.com, nope");
    click(buttonNamed("Save automation settings"));
    expect(text(document.body)).toContain("A whole number from 1 to 1440 minutes.");
    expect(text(document.body)).toContain("Give both times, or neither (any time).");
    expect(text(document.body)).toContain("Not a valid email address: nope");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    typeInto(must("auto-retryMinutes") as HTMLInputElement, "30");
    typeInto(must("auto-end") as HTMLInputElement, "18:00");
    typeInto(must("auto-defaultCc") as HTMLInputElement, "hr@example.com;  boss@example.com");
    expect(text(must("auto-window"))).toBe("Between 09:00 and 18:00");
    click(buttonNamed("Save automation settings"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      queueEnabled: true,
      retryMinutes: 30,
      maxAttempts: 3,
      sendingHoursStart: "09:00",
      sendingHoursEnd: "18:00",
      portalLinkDays: 7,
      otpMinutes: 10,
      otpMaxAttempts: 5,
      sessionHours: 12,
      defaultCc: "hr@example.com, boss@example.com",
      hrNotifyEmails: "",
      onboardingEmailsEnabled: true,
      offboardingEmailsEnabled: true,
    });
  });

  it("is read-only when the server says this login may not change it", async () => {
    SETTINGS.canChange = false;
    try {
      await open("/hr/recruitment/settings?tab=automation");
      await waitFor(() => !!q("auto-retryMinutes"), "the form");
      expect((must("auto-retryMinutes") as HTMLInputElement).disabled).toBe(true);
      expect(buttonNamed("Save automation settings")!.disabled).toBe(true);
    } finally {
      SETTINGS.canChange = true;
    }
  });
});

describe("Onboarding", () => {
  it("edits the timeline, the documents (with a custom one) and the letters, then saves the whole form", async () => {
    await open("/hr/recruitment/settings?tab=onboarding");
    await waitFor(() => !!q("onb-submissionDays"), "the onboarding form");
    expect(text(must("onb-doc-experience_certificate"))).toContain("Previous experience certificate");
    expect((must("onb-hrContactName") as HTMLInputElement).placeholder).toBe("Asha");

    typeInto(must("onb-submissionDays") as HTMLInputElement, "40");
    click(buttonNamed("Save onboarding settings"));
    expect(text(document.body)).toContain("A whole number from 1 to 30 days.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    typeInto(must("onb-submissionDays") as HTMLInputElement, "5");
    choose('[data-testid="onb-doc-fresher-resume"]', "optional");
    typeInto(must("onb-doc-new") as HTMLInputElement, "Typing certificate");
    click(must("onb-doc-add"));
    expect(q("onb-doc-custom_typing_certificate")).not.toBeNull();
    click(must("onb-letters-after-verification-salary_structure"));
    click(buttonNamed("Save onboarding settings"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/onboarding/settings");
    expect(put.body).toMatchObject({
      submissionDays: 5,
      lettersAfterVerification: ["offer_letter"],
      languages: ["en", "ta"],
      requireOtp: true,
    });
    const docs = (put.body as { documentRequirements: { key: string; fresher: string }[] }).documentRequirements;
    expect(docs.find((d) => d.key === "resume")!.fresher).toBe("optional");
    expect(docs.find((d) => d.key === "custom_typing_certificate")).toMatchObject({
      label: "Typing certificate",
      fresher: "optional",
      experienced: "optional",
    });
  });
});

describe("Offboarding", () => {
  it("edits the notice, a designation's own notice, the departments, the chain and the letters, then saves", async () => {
    await open("/hr/recruitment/settings?tab=offboarding");
    await waitFor(() => !!q("off-defaultNoticeDays"), "the offboarding form");
    expect((must("off-defaultNoticeDays") as HTMLInputElement).value).toBe("30");
    expect(text(must("off-nd-9"))).toContain("Application Developer");
    expect(text(must("off-dept-hod"))).toContain("Department Head (User Management)");

    typeInto(must("off-defaultNoticeDays") as HTMLInputElement, "200");
    click(buttonNamed("Save offboarding settings"));
    expect(text(document.body)).toContain("A whole number from 0 to 180 days.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    typeInto(must("off-defaultNoticeDays") as HTMLInputElement, "45");
    choose('[data-testid="off-noticeBasis"]', "working");
    choose('[data-testid="off-nd-add"]', "11");
    typeInto(must("off-nd-days-11") as HTMLInputElement, "60");
    typeInto(must("off-dept-email-it") as HTMLInputElement, "it@uktextiles.in, edp@uktextiles.in");
    typeInto(must("off-dept-new") as HTMLInputElement, "Canteen");
    click(must("off-dept-add"));
    expect(q("off-dept-custom_canteen")).not.toBeNull();
    click(must("off-chain-enabled-auditor"));
    typeInto(must("off-chain-email-auditor") as HTMLInputElement, "auditor@firm.in");
    typeInto(must("off-rem-exitInterview") as HTMLInputElement, "6");
    click(must("off-letters-separation-relieving_letter"));
    click(buttonNamed("Save offboarding settings"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/offboarding/settings");
    expect(put.body).toMatchObject({
      defaultNoticeDays: 45,
      noticeBasis: "working",
      noticeByDesignation: [
        { designationId: 9, days: 45 },
        { designationId: 11, days: 60 },
      ],
      reminderOffsets: { handover: 15, clearance: 7, exitInterview: 6, pendingClearance: 3, finalDay: 1 },
      lettersOnSeparation: ["experience_certificate"],
    });
    const body = put.body as {
      clearanceDepartments: { key: string; email: string; required: boolean }[];
      settlementChain: { key: string; enabled: boolean; email: string }[];
    };
    expect(body.clearanceDepartments.map((d) => d.key)).toEqual(["hod", "it", "custom_canteen"]);
    expect(body.clearanceDepartments[1].email).toBe("it@uktextiles.in, edp@uktextiles.in");
    expect(body.settlementChain.find((c) => c.key === "auditor")).toMatchObject({
      enabled: true,
      email: "auditor@firm.in",
    });
  });

  it("checks the departments' and the chain's emails", () => {
    const form = {
      ...OFFBOARDING_DEFAULTS,
      clearanceDepartments: [
        { key: "it", label: "IT", email: "it@", auto: false, required: true, instructions: "" },
        { key: "it2", label: "it", email: "", auto: false, required: true, instructions: "" },
      ],
      settlementChain: [{ key: "auditor", label: "Auditor", enabled: true, email: "nope" }],
    };
    expect(offboardingSettingsProblems(form)).toEqual({
      "deptEmail.it": "Not a valid email address: it@",
      "dept.it2": "Another department has this name.",
      "chain.auditor": "Not a valid email address: nope",
    });
  });
});

describe("the page's rules", () => {
  it("makes a key from a name and shows how reference numbers read", () => {
    expect(slugKey("Offer letter (staff)")).toBe("offer_letter_staff");
    expect(refNoExample("ofr", 2026)).toBe("UKT/HR/OFR/2026/0001");
  });

  it("checks a letter template", () => {
    const form = {
      module: "onboarding",
      key: "x",
      name: "",
      title: "",
      body: " ",
      refPrefix: "o",
      requiresAck: false,
      salaryRelated: false,
      description: "",
      isActive: true,
    };
    expect(Object.keys(letterFormProblems(form, true)).sort()).toEqual(["body", "key", "name", "refPrefix", "title"]);
    expect(
      letterFormProblems({ ...form, name: "A", title: "B", body: "C", refPrefix: "OFR", key: "ab" }, true),
    ).toEqual({});
  });

  it("groups modules in the owner's order", () => {
    expect(groupTemplates(TEMPLATES).map((g) => g.module)).toEqual(["onboarding", "offboarding"]);
  });

  it("uses the server's limits for the numbers", () => {
    const form = { ...SETTINGS, otpMinutes: 1 };
    expect(automationProblems(form).otpMinutes).toBe("A whole number from 2 to 60 minutes.");
    expect(automationProblems(form, { otpMinutes: { min: 1, max: 5 } }).otpMinutes).toBeUndefined();
  });

  it("checks the onboarding settings", () => {
    const form = { ...ONBOARDING_SETTINGS, finalReminderHoursBefore: 0, hrContactEmail: "nope" };
    const problems = onboardingSettingsProblems(form, ONBOARDING_SETTINGS.limits);
    expect(problems.finalReminderHoursBefore).toBeUndefined();
    expect(problems.hrContactEmail).toBe("Not a valid email address.");
    const twice = {
      ...form,
      hrContactEmail: "",
      documentRequirements: [...form.documentRequirements, { ...form.documentRequirements[0], key: "x" }],
    };
    expect(onboardingSettingsProblems(twice)["doc.x"]).toBe("Another document has this name.");
  });

  it("says the sending window in words", () => {
    expect(windowSentence(null, null)).toBe("At any time of day");
    expect(windowSentence("22:00:00", "06:00")).toBe("From 22:00 overnight until 06:00");
  });
});
