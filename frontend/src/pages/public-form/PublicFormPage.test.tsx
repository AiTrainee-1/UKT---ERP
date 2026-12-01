import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import PublicFormPage from "./PublicFormPage";
import {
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

// The employee's form (/f/<token>): no login, the brand frame, the identity check (wrong / locked never says which part
// was wrong), the fields by section with Correct / Change on what is on record (masked values never prefilled), the
// review, the multipart submit with the session header, and the closed / complete / waiting / correction / expired cases.

type Seen = { method: string; url: string; headers: Record<string, string>; body: BodyInit | null | undefined };
let seen: Seen[];
let answers: Record<string, (s: Seen) => { status: number; body: unknown }>;

const INFO = {
  title: "Update your details",
  description: "Please check by 15 Dec.",
  open: true,
  company: { name: "UK Textiles" },
};

const IDENTIFIED = {
  session: "sess-1",
  employee: { name: "Arun Kumar", code: "30020", designation: "Tailor", department: "Cutting" },
  mode: "verify_existing",
  fields: [
    {
      id: 1,
      label: "Phone",
      type: "phone",
      section: "Contact",
      existing: "9876543210",
      required: true,
      mapping: "phone",
    },
    { id: 2, label: "Email", type: "email", section: "Contact", existing: null, required: true, mapping: "email" },
    {
      id: 3,
      label: "Account number",
      type: "text",
      section: "Bank",
      existing: "XXXX1234",
      sensitive: true,
      required: true,
      mapping: "bankAccount",
    },
    { id: 4, label: "Passbook", type: "file", section: "Bank", existing: null, required: false },
  ],
  previous: null,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const realFetch = globalThis.fetch;
beforeAll(() => installBrowserStubs());
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  seen = [];
  answers = {
    "GET /api/public/forms/tok1": () => ({ status: 200, body: INFO }),
    "POST /api/public/forms/tok1/identify": () => ({ status: 200, body: IDENTIFIED }),
    "POST /api/public/forms/tok1/submit": () => ({ status: 201, body: { submissionId: 77, message: "" } }),
  };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const s: Seen = { method, url, headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body };
    seen.push(s);
    const own = answers[`${method} ${url.replace(/^https?:\/\/[^/]+/, "")}`];
    if (!own) return json(404, { error: "Not found" });
    const r = own(s);
    return json(r.status, r.body);
  }) as typeof fetch;
});

afterEach(unmount);

async function identify(code = "30020", dob = "1990-05-12") {
  await waitFor(() => !!q("form-identify"), "the identity step");
  await typeInto(must("form-code") as HTMLInputElement, code);
  await typeInto(must("form-dob") as HTMLInputElement, dob);
  await click(must("form-identify-go"));
}

describe("opening the link", () => {
  it("shows the form in the brand frame, with no HR frame and no login", async () => {
    mount("/f/tok1", PublicFormPage);
    await waitFor(() => !!q("form-title"), "the form");
    expect(text(must("form-title"))).toBe("Update your details");
    expect(text(must("form-description"))).toContain("15 Dec");
    expect(text(must("portal-company"))).toBe("UK Textiles");
    expect(q("form-steps")).not.toBeNull();
    // the public call carries no login
    expect(seen[0].headers).not.toHaveProperty("authorization");
  });

  it("says when the form is closed, or the link is wrong", async () => {
    answers["GET /api/public/forms/tok1"] = () => ({
      status: 200,
      body: { ...INFO, open: false, closedMessage: "Closed on 15 Dec." },
    });
    mount("/f/tok1", PublicFormPage);
    await waitFor(() => !!q("form-closed"), "the closed note");
    expect(text(must("form-closed"))).toContain("Closed on 15 Dec.");
    unmount();
    mount("/f/nope", PublicFormPage);
    await waitFor(() => !!q("form-missing"), "the missing note");
    expect(text(must("form-missing"))).toContain("This link does not work");
  });
});

describe("the identity check", () => {
  it("asks for both, and a refusal never says which part was wrong", async () => {
    answers["POST /api/public/forms/tok1/identify"] = () => ({
      status: 400,
      body: { error: "Employee 30020 has another DOB" },
    });
    mount("/f/tok1", PublicFormPage);
    await waitFor(() => !!q("form-identify-go"), "the identity step");
    await click(must("form-identify-go"));
    expect(text(must("form-identify"))).toContain("Enter your employee code.");
    expect(text(must("form-identify"))).toContain("Enter your date of birth.");
    expect(seen.filter((s) => s.method === "POST").length).toBe(0);
    await identify();
    await waitFor(() => !!q("form-identify-error"), "the refusal");
    expect(text(must("form-identify-error"))).toContain("could not find you");
    expect(text(must("form-identify-error"))).not.toContain("DOB");
    const body = JSON.parse(seen.find((s) => s.method === "POST")?.body as string);
    expect(body).toEqual({ employeeCode: "30020", dateOfBirth: "1990-05-12" });
  });

  it("explains the 15-minute lock", async () => {
    answers["POST /api/public/forms/tok1/identify"] = () => ({
      status: 429,
      body: {
        error: "Too many wrong tries. Please wait 12 minutes and try again.",
        code: "locked",
        retryAfterSeconds: 700,
      },
    });
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-identify-error"), "the refusal");
    expect(text(must("form-identify-error"))).toContain("Please wait 12 minutes");
  });
});

describe("filling in and sending", () => {
  it("verifies what is on record, sends only changes and new values, with the session", async () => {
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-fields"), "the fields");
    expect(text(must("form-employee"))).toContain("Arun Kumar");
    expect(text(must("form-intro"))).toContain("Tap Correct");
    expect(text(must("form-field-1-existing"))).toBe("9876543210");
    expect(text(must("form-field-3-existing"))).toBe("XXXX1234");
    expect(text(must("form-field-3-record"))).toContain("hidden for your safety");

    // review is refused until every required field has an answer
    await click(must("form-to-review"));
    expect(q("form-review")).toBeNull();
    expect(text(must("form-field-1-error"))).toBe("Tap Correct or Change.");
    expect(text(must("form-field-2-error"))).toBe("This is required.");
    expect(text(must("form-remaining"))).toContain("3 details need your attention");

    await click(must("form-field-1-correct"));
    await typeInto(must("form-field-2-input") as HTMLInputElement, "arun@example.com");
    await click(must("form-field-3-change"));
    // a masked value is never prefilled
    expect((must("form-field-3-input") as HTMLInputElement).value).toBe("");
    await typeInto(must("form-field-3-input") as HTMLInputElement, "123456789012");
    await click(must("form-to-review"));
    await waitFor(() => !!q("form-review"), "the review");
    expect(text(must("form-review-sending"))).toContain("arun@example.com");
    expect(text(must("form-review-sending"))).toContain("123456789012");
    expect(text(must("form-review-confirmed"))).toContain("1 detail confirmed as correct");

    await click(must("form-submit"));
    await waitFor(() => !!q("form-done"), "the thank-you");
    expect(text(must("form-reference"))).toContain("#77");
    const sent = seen.find((s) => s.url.endsWith("/submit"))!;
    expect(sent.headers["X-Form-Session"]).toBe("sess-1");
    const body = sent.body as FormData;
    expect(JSON.parse(body.get("values") as string)).toEqual({ 2: "arun@example.com", 3: "123456789012" });
    expect(JSON.parse(body.get("confirmed") as string)).toEqual([1]);
    expect(body.get("session")).toBe("sess-1");
  });

  it("asks again who you are when the session ran out, and keeps the answers", async () => {
    let tries = 0;
    answers["POST /api/public/forms/tok1/submit"] = () =>
      tries++ === 0 ? { status: 401, body: { code: "session_expired" } } : { status: 201, body: { submissionId: 78 } };
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-fields"), "the fields");
    await click(must("form-field-1-correct"));
    await typeInto(must("form-field-2-input") as HTMLInputElement, "arun@example.com");
    await click(must("form-field-3-correct"));
    await click(must("form-to-review"));
    await waitFor(() => !!q("form-submit"), "the review");
    await click(must("form-submit"));
    await waitFor(() => !!q("form-identify"), "the identity step again");
    expect(text(must("form-identify"))).toContain("Your answers are kept");
    await click(must("form-identify-go"));
    await waitFor(() => !!q("form-fields"), "the fields again");
    expect((must("form-field-2-input") as HTMLInputElement).value).toBe("arun@example.com");
    await click(must("form-to-review"));
    await waitFor(() => !!q("form-submit"), "the review");
    await click(must("form-submit"));
    await waitFor(() => !!q("form-done"), "the thank-you");
  });

  it("shows HR's per-field refusal from the server next to the field", async () => {
    answers["POST /api/public/forms/tok1/submit"] = () => ({
      status: 400,
      body: { error: "Please check the marked details.", errors: { 2: "This email is used by another employee." } },
    });
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-fields"), "the fields");
    await click(must("form-field-1-correct"));
    await typeInto(must("form-field-2-input") as HTMLInputElement, "arun@example.com");
    await click(must("form-field-3-correct"));
    await click(must("form-to-review"));
    await waitFor(() => !!q("form-submit"), "the review");
    await click(must("form-submit"));
    await waitFor(() => !!q("form-field-2-error"), "the field's problem");
    expect(text(must("form-field-2-error"))).toBe("This email is used by another employee.");
  });
});

describe("the other answers of the identity check", () => {
  it("thanks an employee whose record is complete", async () => {
    answers["POST /api/public/forms/tok1/identify"] = () => ({
      status: 200,
      body: { ...IDENTIFIED, mode: "missing_only", fields: [] },
    });
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-complete"), "the complete note");
    expect(text(must("form-complete"))).toContain("Your details are complete, thank you");
  });

  it("tells an employee whose details are with HR that they cannot send again yet", async () => {
    answers["POST /api/public/forms/tok1/identify"] = () => ({
      status: 200,
      body: { ...IDENTIFIED, canSubmit: false, previous: { status: "pending", submittedAt: "2026-12-01" } },
    });
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-cannot-submit"), "the waiting note");
    expect(text(must("form-cannot-submit"))).toContain("Your details are with HR");
    expect(q("form-to-review")).toBeNull();
  });

  it("shows HR's correction remarks and only the fields sent back", async () => {
    answers["POST /api/public/forms/tok1/identify"] = () => ({
      status: 200,
      body: {
        ...IDENTIFIED,
        previous: {
          status: "correction_requested",
          remark: "The account number does not match the passbook.",
          correctionFieldIds: [3],
          fieldRemarks: { 3: "Type all 12 digits" },
        },
      },
    });
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-correction"), "the correction note");
    expect(text(must("form-correction"))).toContain("does not match the passbook");
    expect(q("form-field-1")).toBeNull();
    expect(text(must("form-field-3-remark"))).toContain("Type all 12 digits");
  });

  it("shows a shown-only field read-only, an unverified record as a hint, and starts a correction from last time", async () => {
    answers["POST /api/public/forms/tok1/identify"] = () => ({
      status: 200,
      body: {
        ...IDENTIFIED,
        mode: "custom_fields",
        fields: [
          {
            id: 5,
            label: "Designation",
            section: "Job",
            existing: "Tailor",
            readOnly: true,
            verify: false,
            hasExisting: true,
          },
          {
            id: 6,
            label: "Account number",
            section: "Bank",
            existing: "XXXX9012",
            sensitive: true,
            verify: false,
            hasExisting: true,
            required: true,
          },
          {
            id: 7,
            label: "Spouse's name",
            section: "Family",
            previousValue: "Ravi",
            correctionRemark: "Write the full name",
          },
        ],
        previous: { status: "correction_requested", remark: "Write the full name", correctionFieldIds: [] },
      },
    });
    mount("/f/tok1", PublicFormPage);
    await identify();
    await waitFor(() => !!q("form-fields"), "the fields");
    expect(text(must("form-field-5-readonly"))).toContain("Tailor");
    expect(text(must("form-field-5-readonly"))).toContain("Kept by HR");
    expect(q("form-field-5-input")).toBeNull();
    expect(text(must("form-field-6-hint"))).toContain("XXXX9012");
    expect(q("form-field-6-correct")).toBeNull();
    expect((must("form-field-7-input") as HTMLInputElement).value).toBe("Ravi");
    expect(text(must("form-field-7-remark"))).toContain("Write the full name");
    await typeInto(must("form-field-7-input") as HTMLInputElement, "Ravi Kumar");
    // the account on record answers its required field: it may stay empty
    await click(must("form-to-review"));
    await waitFor(() => !!q("form-submit"), "the review");
    await click(must("form-submit"));
    await waitFor(() => !!q("form-done"), "the thank-you");
    const body = seen.find((x) => x.url.endsWith("/submit"))!.body as FormData;
    expect(JSON.parse(body.get("values") as string)).toEqual({ 7: "Ravi Kumar" });
    expect(JSON.parse(body.get("confirmed") as string)).toEqual([]);
  });
});
