import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposeEmailDialog } from "./ComposeEmailDialog";
import {
  all,
  apiError,
  choose,
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// Writing an email by hand from a record (Phase 1 of the HR Automation Engine): the addresses are checked before
// anything is sent, the preview comes from the server in a sandboxed frame, a send goes out as multipart with the files,
// and a send the server refuses (blocked / failed) keeps the dialog open with the server's sentence.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), onClose: vi.fn(), onSent: vi.fn() }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: null, token: "tok" }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

const TEMPLATES = [
  {
    emailType: "interview_invite",
    label: "Interview invitation",
    category: "recruitment",
    subject: "",
    messageBody: "",
    defaultSubject: "Interview at {{company_name}}",
    defaultMessage: "Dear {{candidate_name}}, please come for an interview.",
  },
  {
    emailType: "salary_slip",
    label: "Salary slip",
    category: "documents",
    subject: "",
    messageBody: "",
    defaultSubject: "Your salary slip",
    defaultMessage: "Attached.",
  },
];

const SENT_LOG = {
  id: 91,
  emailType: "hr_manual_email",
  emailTypeLabel: "Email from HR",
  module: "recruitment",
  refType: "employee",
  refId: 7,
  to: ["meena@example.com"],
  cc: [],
  bcc: [],
  recipientName: "Meena Iyer",
  subject: "Welcome",
  status: "sent",
  error: "",
  isManual: true,
  automatic: false,
  attachmentCount: 1,
  attachmentNames: ["joining.pdf"],
  sentBy: "Asha",
  createdAt: "2026-11-28T10:00:00+05:30",
  resendOf: null,
};

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let refuse: unknown;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  refuse = null;
  h.toast.mockReset();
  h.onClose.mockReset();
  h.onSent.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, body });
    if (method === "GET" && url === "/api/gmail-control/templates") return TEMPLATES;
    if (method === "GET" && url.startsWith("/api/hr-automation/variables")) {
      return [
        { name: "employee_name", label: "Employee name", sample: "Meena Iyer" },
        { name: "company_name", label: "Company name", sample: "UK Textiles" },
      ];
    }
    if (method === "POST" && url === "/api/hr-automation/emails/preview") {
      return {
        subject: "Welcome Meena Iyer",
        text: "Dear Meena Iyer",
        html: "<html><body><p>Dear Meena Iyer</p></body></html>",
        variablesUsed: ["employee_name"],
        unknownVariables: ["joining_date"],
      };
    }
    if (method === "POST" && url === "/api/hr-automation/emails/compose") {
      if (refuse) throw refuse;
      return { log: SENT_LOG };
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

function Harness() {
  return (
    <ComposeEmailDialog
      module="recruitment"
      refType="employee"
      refId={7}
      employeeId={7}
      defaultTo={["meena@example.com"]}
      defaultSubject="Welcome"
      defaultBody="Dear Meena,"
      context="Meena Iyer (E7)"
      onClose={h.onClose}
      onSent={h.onSent}
    />
  );
}

const open = async () => {
  mount("/hr/recruitment/new-joinees", Harness);
  await waitFor(() => !!q("compose-email-dialog"), "the compose dialog");
};
const composeCalls = () => calls.filter((c) => c.url === "/api/hr-automation/emails/compose");

function addFiles(files: File[]) {
  const input = must("compose-file-input") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  act(() => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("ComposeEmailDialog", () => {
  it("starts with the record's address, subject and text", async () => {
    await open();
    expect(all("compose-to-chip").map(text)).toEqual(["meena@example.com"]);
    expect((must("compose-subject") as HTMLInputElement).value).toBe("Welcome");
    expect((must("compose-body") as HTMLTextAreaElement).value).toBe("Dear Meena,");
    expect(text(must("compose-email-dialog"))).toContain("Meena Iyer (E7)");
  });

  it("checks the addresses, the subject and the text before sending anything", async () => {
    await open();
    click(document.querySelector('[aria-label="Take off meena@example.com"]'));
    typeInto(must("compose-to-input") as HTMLInputElement, "not-an-email");
    typeInto(must("compose-subject") as HTMLInputElement, "   ");
    typeInto(must("compose-body") as HTMLTextAreaElement, "");
    click(must("compose-send"));
    expect(text(must("compose-to-error"))).toBe("Not a valid email address: not-an-email");
    expect(text(must("compose-subject-error"))).toBe("Write a subject.");
    expect(text(must("compose-body-error"))).toBe("Write the email.");
    expect(composeCalls()).toEqual([]);
  });

  it("asks for at least one address", async () => {
    await open();
    click(document.querySelector('[aria-label="Take off meena@example.com"]'));
    click(must("compose-send"));
    expect(text(must("compose-to-error"))).toBe("Add at least one address to send to.");
    expect(composeCalls()).toEqual([]);
  });

  it("previews the email from the server in a sandboxed frame and says when it is out of date", async () => {
    await open();
    click(must("compose-preview"));
    await waitFor(() => !!q("compose-preview-frame"), "the preview");
    const preview = calls.find((c) => c.url === "/api/hr-automation/emails/preview")!;
    expect(preview.body).toEqual({
      module: "recruitment",
      refType: "employee",
      refId: 7,
      subject: "Welcome",
      body: "Dear Meena,",
    });
    const frame = must("compose-preview-frame") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toContain("Dear Meena Iyer");
    expect(text(must("compose-preview-subject"))).toBe("Subject: Welcome Meena Iyer");
    expect(text(must("compose-unknown-variables"))).toContain("{{joining_date}}");
    expect(q("compose-preview-stale")).toBeNull();
    typeInto(must("compose-subject") as HTMLInputElement, "Welcome aboard");
    expect(q("compose-preview-stale")).not.toBeNull();
  });

  it("starts from one of the module's email types and inserts a value where the cursor is", async () => {
    await open();
    await waitFor(() => !!q("compose-variables"), "the value chips");
    const options = [...(must("compose-template") as HTMLSelectElement).options].map((o) => o.textContent);
    // only the recruitment types (and Blank): another module's types are not offered
    expect(options).toEqual(["Blank email", "Interview invitation"]);
    choose('[data-testid="compose-template"]', "interview_invite");
    expect((must("compose-subject") as HTMLInputElement).value).toBe("Interview at {{company_name}}");
    expect((must("compose-body") as HTMLTextAreaElement).value).toBe(
      "Dear {{candidate_name}}, please come for an interview.",
    );
    click(must("compose-variable-employee_name"));
    expect((must("compose-body") as HTMLTextAreaElement).value).toContain("{{employee_name}}");
  });

  it("refuses files it cannot attach and lists the ones it will", async () => {
    await open();
    addFiles([
      new File(["%PDF"], "joining.pdf", { type: "application/pdf" }),
      new File(["MZ"], "setup.exe", { type: "application/octet-stream" }),
    ]);
    expect(text(must("compose-files"))).toContain("joining.pdf");
    expect(text(must("compose-file-problems"))).toBe("setup.exe: this kind of file cannot be attached.");
  });

  it("sends as multipart with the files, tells the page and closes", async () => {
    await open();
    typeInto(must("compose-to-input") as HTMLInputElement, "hr@example.com");
    addFiles([new File(["%PDF"], "joining.pdf", { type: "application/pdf" })]);
    click(must("compose-send"));
    await waitFor(() => h.onClose.mock.calls.length > 0, "the dialog to close");
    const sent = composeCalls()[0].body as FormData;
    expect(sent).toBeInstanceOf(FormData);
    expect(sent.get("to")).toBe("meena@example.com, hr@example.com");
    expect(sent.get("cc")).toBe("");
    expect(sent.get("subject")).toBe("Welcome");
    expect(sent.get("body")).toBe("Dear Meena,");
    expect(sent.get("module")).toBe("recruitment");
    expect(sent.get("refType")).toBe("employee");
    expect(sent.get("refId")).toBe("7");
    expect(sent.get("employeeId")).toBe("7");
    expect((sent.getAll("files") as File[]).map((f) => f.name)).toEqual(["joining.pdf"]);
    expect(h.onSent).toHaveBeenCalledWith(SENT_LOG);
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Email sent", description: "To meena@example.com, hr@example.com" }),
    );
  });

  it("keeps the dialog open with the server's sentence when the send is blocked", async () => {
    refuse = apiError(400, {
      error: "Not sent: Recruitment emails are switched off in Gmail Control.",
      code: "email_blocked",
      log: { ...SENT_LOG, status: "blocked" },
    });
    await open();
    click(must("compose-send"));
    await waitFor(() => !!q("compose-error"), "the refusal");
    expect(text(must("compose-error"))).toBe("Not sent: Recruitment emails are switched off in Gmail Control.");
    expect(q("compose-email-dialog")).not.toBeNull();
    expect(h.onClose).not.toHaveBeenCalled();
    expect(h.onSent).not.toHaveBeenCalled();
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Email not sent", variant: "destructive" }));
  });
});
