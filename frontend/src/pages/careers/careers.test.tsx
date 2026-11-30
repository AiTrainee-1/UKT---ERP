import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import CareersPage from "./CareersPage";
import CareerOpeningPage from "./CareerOpeningPage";
import JobApply from "@/pages/JobApply";
import {
  applyProblems,
  closingText,
  EMPTY_APPLICATION,
  experienceText,
  filterOpenings,
  filterOptions,
  MAX_RESUME_BYTES,
  NO_FILTERS,
  resumeProblem,
  salaryText,
} from "./logic";
import { richTextNodes } from "./RichText";
import type { CareerOpening } from "@/lib/api-client/custom-hooks";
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

// The public careers pages (/careers and /careers/:slug, Phase 4): the list with the company's intro, the search and the
// three dropdowns (kept in the address), the opening's page with its apply form (required fields, the resume's kind and
// size, the consent, the honeypot), the success screen with the reference, and every call made WITHOUT the HR login
// (credentials "omit", no Authorization header). Nothing is ever sent to a real server here.

const realFetch = globalThis.fetch;

type Seen = { method: string; url: string; headers: Record<string, string>; credentials?: string; body: unknown };
let seen: Seen[];
let listing: unknown;
let detail: unknown;
let applyReply: { status: number; body: unknown };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const opening = (over: Partial<CareerOpening> & Record<string, unknown>) => ({
  slug: "sewing-operator-unit-1",
  title: "Sewing Operator",
  department: "Stitching",
  location: "Tirupur",
  employmentType: "production",
  experienceMin: 1,
  experienceMax: 3,
  showSalary: true,
  salaryMin: 14000,
  salaryMax: 18000,
  closingDate: "2099-12-31",
  publishedAt: "2026-11-29T10:00:00+05:30",
  summary: "Single needle and overlock machines for knitwear.",
  openings: 6,
  ...over,
});

const LISTING = {
  enabled: true,
  company: { name: "UK Textiles", logoUrl: null },
  intro: "We are hiring for our units in Tirupur.",
  blurb: "Knitwear exporters since 1998.",
  openings: [
    opening({}),
    opening({
      slug: "accounts-executive",
      title: "Accounts Executive",
      department: "Accounts",
      location: "Head Office",
      employmentType: "staff",
      experienceMin: 2,
      experienceMax: null,
      showSalary: false,
      salaryMin: null,
      salaryMax: null,
      summary: "Tally, GST returns and payables.",
      openings: 1,
    }),
    opening({
      slug: "cutting-master",
      title: "Cutting Master",
      department: "Cutting",
      location: "Tirupur",
      summary: "Marker planning and fabric cutting.",
      openings: 1,
    }),
  ],
};

const DETAIL = {
  ...opening({}),
  description:
    "<p>Run <strong>single needle</strong> machines.</p><script>alert(1)</script><ul><li>Day shift</li></ul>",
  qualification: "8th pass",
  skills: ["Single needle", "Overlock"],
  employmentTerms: "Permanent, ESI and PF",
  acceptingApplications: true,
  company: { name: "UK Textiles", logoUrl: null },
};

beforeAll(installBrowserStubs);
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  seen = [];
  listing = JSON.parse(JSON.stringify(LISTING));
  detail = JSON.parse(JSON.stringify(DETAIL));
  applyReply = { status: 201, body: { ref: "APP-2026-0042" } };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : init?.body;
    seen.push({ method, url, headers, credentials: init?.credentials, body });
    const path = new URL(url, "http://x").pathname;
    if (method === "GET" && path === "/api/careers") return json(200, listing);
    if (method === "GET" && path === "/api/careers/sewing-operator-unit-1") return json(200, detail);
    if (method === "GET" && path === "/api/careers/gone") return json(404, { error: "Not found" });
    // the old job board's address (/apply/job/:id): a published opening has a slug, an old job does not
    if (method === "GET" && path === "/api/jobs/5")
      return json(200, {
        id: 5,
        title: "Sewing Operator",
        departmentId: 1,
        status: "published",
        slug: "sewing-operator-unit-1",
        createdAt: "2026-11-29",
      });
    if (method === "GET" && path === "/api/jobs/6")
      return json(200, { id: 6, title: "Helper", departmentId: 1, status: "open", createdAt: "2026-10-01" });
    if (method === "POST" && path === "/api/careers/sewing-operator-unit-1/apply")
      return json(applyReply.status, applyReply.body);
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof fetch;
});

afterEach(unmount);

const file = (name: string, bytes: number, type = "application/pdf") =>
  new File([new Uint8Array(bytes)], name, { type });

/** Puts a file in the hidden resume input (as the browser does after the file picker). */
const attach = (f: File) =>
  act(() => {
    const input = must("apply-resume") as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [f], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

// ── The rules ──

describe("the careers rules", () => {
  const all = LISTING.openings as unknown as CareerOpening[];

  it("filters by words, department, location and type, and offers only the values in use", () => {
    expect(filterOptions(all).departments).toEqual(["Accounts", "Cutting", "Stitching"]);
    expect(filterOptions(all).locations).toEqual(["Head Office", "Tirupur"]);
    expect(filterOptions(all).types).toEqual([
      { value: "production", label: "Production" },
      { value: "staff", label: "Staff" },
    ]);
    expect(filterOpenings(all, { ...NO_FILTERS, q: "tally" }).map((o) => o.slug)).toEqual(["accounts-executive"]);
    expect(filterOpenings(all, { ...NO_FILTERS, loc: "Tirupur", type: "production" })).toHaveLength(2);
    expect(filterOpenings(all, { ...NO_FILTERS, dept: "Cutting", q: "marker" }).map((o) => o.title)).toEqual([
      "Cutting Master",
    ]);
  });

  it("words the experience, the salary (only when shown) and the closing date", () => {
    expect(experienceText(0, null)).toBe("Freshers welcome");
    expect(experienceText(2, null)).toBe("2+ years");
    expect(experienceText(1, 3)).toBe("1–3 years");
    expect(experienceText(null, null)).toBeNull();
    expect(salaryText({ showSalary: true, salaryMin: 14000, salaryMax: 18000 })).toBe("₹14,000 – ₹18,000");
    expect(salaryText({ showSalary: false, salaryMin: 14000, salaryMax: 18000 })).toBeNull();
    const today = new Date(2026, 10, 30);
    expect(closingText("2026-12-15", today)).toBe("Apply by 15 Dec 2026");
    expect(closingText("2026-11-30", today)).toBe("Last day to apply: today");
    expect(closingText("2026-11-29", today)).toBe("Closed");
  });

  it("checks the form: the required fields, the mobile number, the resume's kind and size, the consent", () => {
    const empty = applyProblems(EMPTY_APPLICATION);
    expect(Object.keys(empty).sort()).toEqual(["consent", "email", "name", "phone", "resume"]);
    const filled = {
      ...EMPTY_APPLICATION,
      name: "Priya S",
      email: "priya@example.com",
      phone: "+91 98765 43210",
      resume: file("priya.pdf", 2000),
      consent: true,
    };
    expect(applyProblems(filled)).toEqual({});
    expect(applyProblems({ ...filled, phone: "12345" }).phone).toBe("Write a 10-digit mobile number.");
    expect(applyProblems({ ...filled, email: "priya@" }).email).toContain("does not look like");
    expect(applyProblems({ ...filled, noticeDays: "2.5" }).noticeDays).toContain("whole days");
    expect(resumeProblem(file("photo.jpg", 2000, "image/jpeg"))).toContain("PDF or a Word .docx");
    expect(resumeProblem(file("big.pdf", MAX_RESUME_BYTES + 1))).toContain("larger than 5 MB");
    expect(resumeProblem(file("ok.docx", MAX_RESUME_BYTES))).toBeNull();
  });

  it("shows a rich description without any of its scripts or attributes", () => {
    const html = renderToStaticMarkup(
      <div>{richTextNodes('<p onclick="x()">Hi <b>there</b></p><script>alert(1)</script><img src=x onerror=y>')}</div>,
    );
    expect(html).toContain("<strong");
    expect(html).toContain("there");
    expect(html).not.toContain("script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<img");
    expect(renderToStaticMarkup(<div>{richTextNodes("Line one\n\nLine two")}</div>)).toContain("<p");
  });
});

// ── /careers ──

describe("the careers list", () => {
  it("lists the published openings under the company's intro, without the HR login", async () => {
    mount("/careers", CareersPage);
    await waitFor(() => !!q("careers-list"), "the openings");
    expect(text(must("careers-intro"))).toContain("Work with UK Textiles");
    expect(text(must("careers-intro"))).toContain("We are hiring for our units in Tirupur.");
    expect(text(must("careers-count"))).toBe("3 open positions");
    const card = must("career-card-sewing-operator-unit-1");
    expect(card.getAttribute("href")).toBe("/careers/sewing-operator-unit-1");
    expect(text(card)).toContain("Stitching");
    expect(text(card)).toContain("14,000 – 18,000");
    // the opening that hides its salary shows none
    expect(must("career-card-accounts-executive").querySelector('[data-testid="career-salary"]')).toBeNull();
    const call = seen.find((s) => s.url.endsWith("/api/careers"))!;
    expect(call.credentials).toBe("omit");
    expect(Object.keys(call.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  });

  it("narrows the list with the search box and the dropdowns, keeps them in the address, and clears them", async () => {
    mount("/careers", CareersPage);
    await waitFor(() => !!q("careers-list"), "the openings");
    choose('[data-testid="careers-filter-loc"]', "Tirupur");
    await waitFor(() => !q("career-card-accounts-executive"), "the filter");
    expect(here()).toBe("/careers?loc=Tirupur");
    expect(text(must("careers-shown"))).toBe("Showing 2 of 3");
    typeInto(must("careers-search") as HTMLInputElement, "marker");
    await waitFor(() => !q("career-card-sewing-operator-unit-1"), "the search");
    expect(q("career-card-cutting-master")).not.toBeNull();
    choose('[data-testid="careers-filter-dept"]', "Stitching");
    await waitFor(() => !!q("careers-no-match"), "no match");
    click(must("careers-no-match").querySelector("button"));
    await waitFor(() => !!q("career-card-accounts-executive"), "every opening again");
    expect(here()).toBe("/careers");
  });

  it("says so when the careers page is switched off", async () => {
    listing = { ...LISTING, enabled: false, openings: [] };
    mount("/careers", CareersPage);
    await waitFor(() => !!q("careers-off"), "the closed page");
    expect(q("careers-list")).toBeNull();
  });
});

// ── /careers/:slug ──

describe("an opening and its apply form", () => {
  const open = async () => {
    mount("/careers/sewing-operator-unit-1", CareerOpeningPage);
    await waitFor(() => !!q("career-apply-form"), "the form");
  };

  it("shows the opening, its safe description and skills", async () => {
    await open();
    expect(text(must("career-title"))).toBe("Sewing Operator");
    const description = must("career-description");
    expect(description.querySelector("strong")?.textContent).toBe("single needle");
    expect(description.querySelector("script")).toBeNull();
    expect(text(description)).not.toContain("alert");
    expect(text(must("career-details"))).toContain("Overlock");
  });

  it("checks the form before sending: nothing goes out until the required fields, the resume and the consent are right", async () => {
    await open();
    click(must("apply-send"));
    expect(text(must("career-apply-form"))).toContain("Write your full name.");
    expect(text(must("career-apply-form"))).toContain("Attach your resume");
    expect(text(must("career-apply-form"))).toContain("Please agree");
    typeInto(must("apply-name") as HTMLInputElement, "Priya S");
    typeInto(must("apply-email") as HTMLInputElement, "priya@example.com");
    typeInto(must("apply-phone") as HTMLInputElement, "98765 43210");
    attach(file("priya.png", 1000, "image/png"));
    click(must("apply-send"));
    expect(text(must("career-apply-form"))).toContain("Only a PDF or a Word .docx file can be sent.");
    attach(file("priya.pdf", MAX_RESUME_BYTES + 10));
    expect(text(must("career-apply-form"))).toContain("larger than 5 MB");
    expect(seen.filter((s) => s.method === "POST")).toHaveLength(0);
  });

  it("sends the application with the resume, consent and honeypot, then shows the reference", async () => {
    await open();
    typeInto(must("apply-name") as HTMLInputElement, "Priya S");
    typeInto(must("apply-email") as HTMLInputElement, "priya@example.com");
    typeInto(must("apply-phone") as HTMLInputElement, "98765 43210");
    typeInto(must("apply-city") as HTMLInputElement, "Tirupur");
    typeInto(must("apply-experience") as HTMLInputElement, "2");
    typeInto(must("apply-notice") as HTMLInputElement, "15");
    attach(file("priya.pdf", 4000));
    expect(text(must("apply-resume-file"))).toContain("priya.pdf");
    click(must("apply-consent"));
    click(must("apply-send"));
    await waitFor(() => !!q("career-sent"), "the success screen");
    expect(text(must("career-sent-ref"))).toBe("APP-2026-0042");
    expect(text(must("career-sent"))).toContain("Thank you, Priya");
    const post = seen.find((s) => s.method === "POST")!;
    expect(post.url).toContain("/api/careers/sewing-operator-unit-1/apply");
    expect(post.credentials).toBe("omit");
    expect(Object.keys(post.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    const body = post.body as Record<string, unknown>;
    expect(body).toMatchObject({
      name: "Priya S",
      email: "priya@example.com",
      phone: "98765 43210",
      city: "Tirupur",
      experience_years: "2",
      notice_days: "15",
      consent: "true",
      website: "",
    });
    expect((body.resume as File).name).toBe("priya.pdf");
  });

  it("shows the server's own field problem and a closed opening's refusal", async () => {
    // the server refuses one field at a time: {error, code, field} (recruitment_plus/common.refusal)
    applyReply = { status: 400, body: { error: "Use a working email.", code: "email", field: "email" } };
    await open();
    typeInto(must("apply-name") as HTMLInputElement, "Priya S");
    typeInto(must("apply-email") as HTMLInputElement, "priya@example.com");
    typeInto(must("apply-phone") as HTMLInputElement, "9876543210");
    attach(file("priya.docx", 4000, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
    click(must("apply-consent"));
    click(must("apply-send"));
    await waitFor(() => !!q("apply-refusal"), "the refusal");
    expect(text(must("career-apply-form"))).toContain("Use a working email.");
    applyReply = { status: 410, body: { error: "This opening is closed.", code: "closed" } };
    click(must("apply-send"));
    await waitFor(() => text(q("apply-refusal")).includes("has just closed"), "the closed refusal");
  });

  it("does not show the form on a closed opening, and says when the opening is not published", async () => {
    detail = { ...DETAIL, acceptingApplications: false };
    mount("/careers/sewing-operator-unit-1", CareerOpeningPage);
    await waitFor(() => !!q("career-closed"), "the closed note");
    expect(q("career-apply-form")).toBeNull();
    unmount();
    mount("/careers/gone", CareerOpeningPage);
    await waitFor(() => !!q("career-not-found"), "the missing opening");
  });
});

// ── The old address ──

describe("the old /apply/job/:id link", () => {
  it("leads to the careers page of an opening that has one, and keeps the old form for a job without", async () => {
    mount("/apply/job/5", JobApply);
    await waitFor(() => here() === "/careers/sewing-operator-unit-1", "the redirect");
    unmount();
    mount("/apply/job/6", JobApply);
    await waitFor(() => !!q("button-submit-application"), "the old form");
    expect(here()).toBe("/apply/job/6");
  });
});
