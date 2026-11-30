import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EmailLogPanel } from "./EmailLogPanel";
import {
  apiError,
  choose,
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// The email log of a record: the list with its filters, one email in full (the HTML as sent in a sandboxed frame, its
// attachments, the resends), and Resend with the addresses changed or not.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), level: "edit" as "edit" | "view" }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: null, token: "tok" }),
}));
vi.mock("@/lib/tab-access", async (original) => ({
  ...(await original<typeof import("@/lib/tab-access")>()),
  useLevel: () => () => h.level,
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

const row = (over: Record<string, unknown>) => ({
  id: 11,
  emailType: "hr_manual_email",
  emailTypeLabel: "Email from HR",
  module: "recruitment",
  refType: "resignation",
  refId: 21,
  to: ["meena@example.com"],
  cc: ["hr@example.com"],
  bcc: [],
  recipientName: "Meena Iyer",
  subject: "Your resignation",
  status: "sent",
  error: "",
  isManual: true,
  automatic: false,
  attachmentCount: 1,
  attachmentNames: ["acceptance.pdf"],
  sentBy: "Asha",
  createdAt: "2026-11-28T10:00:00+05:30",
  resendOf: null,
  ...over,
});

const ROWS = [
  row({}),
  row({
    id: 12,
    emailType: "resignation_reminder",
    emailTypeLabel: "Resignation reminder",
    subject: "Please hand over your ID card",
    status: "failed",
    error: "SMTP said no",
    isManual: false,
    automatic: true,
    attachmentCount: 0,
    attachmentNames: [],
    sentBy: null,
  }),
];

const DETAIL = {
  ...ROWS[0],
  text: "Dear Meena",
  html: "<html><body><p>Dear Meena, about your resignation</p></body></html>",
  attachments: [{ id: 5, filename: "acceptance.pdf", contentType: "application/pdf", size: 20480 }],
  resends: [{ id: 30, status: "sent", createdAt: "2026-11-28T11:00:00+05:30" }],
};

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let refuseResend: unknown;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  refuseResend = null;
  h.level = "edit";
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const [path, query = ""] = url.split("?");
    if (method === "GET" && path === "/api/hr-automation/emails") {
      const status = new URLSearchParams(query).get("status");
      const items = status ? ROWS.filter((r) => r.status === status) : ROWS;
      return {
        items,
        page: 1,
        pageSize: 10,
        total: items.length,
        summary: { sent: 1, failed: 1, blocked: 0, total: 2 },
      };
    }
    if (method === "GET" && path === "/api/hr-automation/emails/11") return DETAIL;
    if (method === "POST" && path === "/api/hr-automation/emails/11/resend") {
      if (refuseResend) throw refuseResend;
      return { log: row({ id: 31, resendOf: 11 }) };
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

function Harness() {
  return <EmailLogPanel module="all" refType="resignation" refId={21} title="Emails" />;
}

const open = async () => {
  mount("/hr/recruitment/resignations", Harness);
  await waitFor(() => !!q("email-row-11"), "the email rows");
};
const listCalls = () => calls.filter((c) => c.url.startsWith("/api/hr-automation/emails?"));

describe("EmailLogPanel", () => {
  it("lists the record's emails with their status, kind and attachments", async () => {
    await open();
    const first = new URLSearchParams(listCalls()[0].url.split("?")[1]);
    // a record's log asks for the record only (no module), first page
    expect(Object.fromEntries(first)).toEqual({ refType: "resignation", refId: "21", page: "1", pageSize: "10" });
    expect(text(must("email-log-count"))).toBe("2 emails: 1 sent, 1 failed, 0 not sent");
    expect(text(must("email-row-11"))).toContain("Your resignation");
    expect(text(must("email-status-11"))).toBe("Sent");
    expect(text(must("email-status-12"))).toBe("Failed");
    expect(text(must("email-row-11").querySelector('[data-testid="email-kind"]'))).toBe("Manual");
    expect(text(must("email-row-12").querySelector('[data-testid="email-kind"]'))).toBe("Automatic");
    expect(must("email-row-11").querySelector('[data-testid="email-attachments"]')?.getAttribute("title")).toBe(
      "acceptance.pdf",
    );
  });

  it("filters by status on the server", async () => {
    await open();
    choose('[data-testid="email-log-status"]', "failed");
    await waitFor(() => !q("email-row-11"), "the filtered list");
    expect(listCalls().at(-1)!.url).toContain("status=failed");
    expect(q("email-row-12")).not.toBeNull();
  });

  it("opens an email in full: headers, the HTML as sent in a sandboxed frame, attachments and resends", async () => {
    await open();
    click(must("email-row-11"));
    await waitFor(() => !!q("email-detail-frame"), "the email");
    expect(text(must("email-detail-subject"))).toBe("Your resignation");
    expect(text(must("email-detail-to"))).toBe("Meena Iyer · meena@example.com");
    const frame = must("email-detail-frame") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toContain("about your resignation");
    expect(text(must("email-detail-attachments"))).toContain("acceptance.pdf");
    expect(text(must("email-detail-attachments"))).toContain("20 KB");
    expect(text(must("email-detail-resends"))).toContain("Sent");
  });

  it("sends an email again to the addresses shown (changed or not)", async () => {
    await open();
    click(must("email-resend-11"));
    await waitFor(() => !!q("email-resend-form"), "the resend form");
    expect(text(must("resend-to"))).toContain("meena@example.com");
    expect(text(must("resend-cc"))).toContain("hr@example.com");
    click(must("resend-send"));
    await waitFor(() => calls.some((c) => c.url === "/api/hr-automation/emails/11/resend"), "the resend");
    const resend = calls.find((c) => c.url === "/api/hr-automation/emails/11/resend")!;
    expect(resend.body).toEqual({ to: "meena@example.com", cc: "hr@example.com" });
    await waitFor(() => !q("email-resend-form"), "the form to close");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Email sent again" }));
  });

  it("keeps the resend form open with the server's sentence when it is refused", async () => {
    refuseResend = apiError(502, { error: "Not sent: the mail server refused the login.", code: "email_failed" });
    await open();
    click(must("email-resend-11"));
    await waitFor(() => !!q("email-resend-form"), "the resend form");
    click(must("resend-send"));
    await waitFor(() => !!q("resend-error"), "the refusal");
    expect(text(must("resend-error"))).toBe("Not sent: the mail server refused the login.");
    expect(q("email-resend-form")).not.toBeNull();
  });

  it("offers no Resend to a role that may only view the emails", async () => {
    h.level = "view";
    await open();
    expect(q("email-resend-11")).toBeNull();
    click(must("email-open-11"));
    await waitFor(() => !!q("email-detail-frame"), "the email");
    expect(q("email-detail-resend")).toBeNull();
  });
});
