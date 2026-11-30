import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ExitClearancePortal from "./ExitClearancePortal";
import OffboardingPortal from "./OffboardingPortal";
import SettlementReviewPortal from "./SettlementReviewPortal";
import { EXIT_STRINGS } from "./i18n";
import { interviewProblems, EMPTY_INTERVIEW } from "./sections";
import type { ClearancePortalState, ExitPortalState } from "@/lib/api-client/custom-hooks";
import { settlement } from "@/pages/hr/recruitment/offboarding/fixtures";
import {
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

// The public offboarding portals, behind the phase 1 code gate and without the HR login (credentials "omit", no
// Authorization, the session in X-Portal-Session): the employee's exit portal (the menu, the handover, the confidential
// exit interview, the personal email verified by a code, the documents, a query, the Tamil switch), a department's
// clearance (an answer with remarks, an issue needing them) and an outside settlement reviewer (send back needs a reason).

type Seen = { method: string; url: string; headers: Record<string, string>; credentials?: string; body: unknown };
let seen: Seen[];
let exit: ExitPortalState;
let clearance: ClearancePortalState;
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function exitState(over: Partial<ExitPortalState> = {}): ExitPortalState {
  return {
    employee: {
      name: "Arun Kumar",
      firstName: "Arun",
      code: "30085",
      designation: "Application Developer",
      department: "IT",
      unit: "HO",
    },
    resignation: {
      refNo: "RES-2026-0012",
      submittedOn: "2026-11-28",
      reason: "Career growth",
      status: "approved",
      stage: "notice_period",
      stageLabel: "Serving notice",
      approvals: [
        { label: "HOD", state: "approved", at: "2026-11-28T11:30:00+05:30" },
        { label: "HR", state: "approved", at: "2026-11-29T11:00:00+05:30" },
      ],
      accepted: true,
      acceptedAt: "2026-11-29T11:00:00+05:30",
      requestedLwd: null,
      lastWorkingDate: "2026-12-28",
      lwdConfirmed: true,
      noticeDays: 30,
      separated: false,
      separatedAt: null,
      withdrawalRequested: false,
      canRequestWithdrawal: true,
    },
    handover: {
      summary: "",
      items: [],
      submittedAt: null,
      hodAcknowledged: false,
      hodAcknowledgedAt: null,
      editable: true,
      itemStatuses: ["pending", "handed_over", "not_applicable"],
    },
    clearance: {
      total: 2,
      cleared: 1,
      pending: 1,
      percent: 50,
      items: [
        { label: "IT / EDP", status: "cleared", statusLabel: "Cleared" },
        { label: "Accounts", status: "pending", statusLabel: "Pending" },
      ],
    },
    interview: {
      enabled: true,
      available: true,
      submitted: false,
      submittedAt: null,
      ratings: [
        { key: "overall", label: "Overall experience" },
        { key: "environment", label: "Work environment" },
        { key: "manager", label: "Relationship with reporting manager" },
        { key: "salary", label: "Salary and benefits" },
        { key: "growth", label: "Career growth opportunities" },
        { key: "balance", label: "Work-life balance" },
        { key: "support", label: "HR and management support" },
      ],
      reasons: [
        { key: "career_growth", label: "Career growth" },
        { key: "higher_salary", label: "Better salary" },
        { key: "relocation", label: "Relocation" },
      ],
      confidentialNote: "Your answers are confidential.",
    },
    contact: {
      personalEmail: "",
      personalPhone: "",
      verified: false,
      verifiedAt: null,
      pendingEmail: null,
    },
    settlement: { status: "hr_prepared", statusLabel: "Prepared by HR", visible: false, wagesDueDate: "2026-12-30" },
    documents: [
      { id: 91, title: "Resignation acceptance letter", refNo: "UKT/HR/RAC/2026/0012", issuedAt: "2026-11-29" },
    ],
    queries: [],
    hrContact: "Asha, 9000000000, hr@uktextiles.in",
    ...over,
  };
}

function clearanceState(over: Partial<ClearancePortalState> = {}): ClearancePortalState {
  return {
    employee: {
      name: "Arun Kumar",
      firstName: "Arun",
      code: "30085",
      designation: "Application Developer",
      department: "IT",
      unit: "HO",
      lastWorkingDate: "2026-12-28",
      refNo: "RES-2026-0012",
      separated: false,
    },
    department: { key: "accounts", label: "Accounts", contact: "Latha" },
    tasks: [
      {
        id: 502,
        deptKey: "accounts",
        label: "Accounts",
        instructions: "Outstanding loans, advances and expenses.",
        status: "pending",
        statusLabel: "Pending",
        remarks: "",
        decidedBy: null,
        decidedAt: null,
        file: null,
      },
    ],
    statuses: [
      { key: "pending", label: "Pending" },
      { key: "cleared", label: "Cleared" },
      { key: "issue_found", label: "Issue found" },
      { key: "not_applicable", label: "Not applicable" },
    ],
    canDecide: true,
    ...over,
  };
}

const gate = (purpose: string, base: string, method: string, url: string, headers: Record<string, string>) => {
  if (method === "GET" && url === base)
    return json(200, {
      purpose,
      email: "a***n@example.com",
      expiresAt: "2027-02-27T10:00:00+05:30",
      otpRequired: true,
      verified: headers["X-Portal-Session"] === "sess-1",
      company: { name: "UK Textiles", logoUrl: null },
    });
  if (method === "POST" && url === `${base}/otp`)
    return json(200, { sent: true, resendInSeconds: 60, expiresInMinutes: 10 });
  if (method === "POST" && url === `${base}/verify`) return json(200, { session: "sess-1", expiresAt: null });
  return null;
};

beforeAll(installBrowserStubs);
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  seen = [];
  exit = exitState();
  clearance = clearanceState();
  sessionStorage.clear();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = { ...(init?.headers as Record<string, string>) };
    const body =
      init?.body instanceof FormData
        ? Object.fromEntries(init.body.entries())
        : typeof init?.body === "string"
          ? JSON.parse(init.body)
          : null;
    seen.push({ method, url, headers, credentials: init?.credentials, body });
    const e = "/api/portal/offboarding/tok1";
    const opened = gate("offboarding", e, method, url, headers);
    if (opened) return opened;
    if (method === "GET" && url === `${e}/state`) return json(200, exit);
    if (method === "PUT" && url === `${e}/handover`) {
      exit = { ...exit, handover: { ...exit.handover, ...body, submittedAt: "2026-12-10T10:00:00+05:30" } };
      return json(200, exit);
    }
    if (method === "POST" && url === `${e}/interview`) {
      exit = {
        ...exit,
        interview: { ...exit.interview, available: false, submitted: true, submittedAt: "2026-12-20T10:00:00" },
      };
      return json(200, exit);
    }
    if (method === "PUT" && url === `${e}/contact`) {
      if (body.code) {
        exit = {
          ...exit,
          contact: { ...exit.contact, personalEmail: "arun@gmail.com", verified: true, pendingEmail: null },
        };
        return json(200, { ...exit, contactResult: { verified: true } });
      }
      exit = {
        ...exit,
        contact: { ...exit.contact, personalPhone: body.personalPhone ?? "", pendingEmail: "a***n@gmail.com" },
      };
      return json(200, { ...exit, contactResult: { codeSent: true, email: "a***n@gmail.com", expiresInMinutes: 10 } });
    }
    if (method === "GET" && url === `${e}/documents/91/pdf`) return new Response(new Blob(["%PDF"]), { status: 200 });
    const c = "/api/portal/exit_clearance/tokc";
    const cOpened = gate("exit_clearance", c, method, url, headers);
    if (cOpened) return cOpened;
    if (method === "GET" && url === "/api/portal/exit-clearance/tokc/state") return json(200, clearance);
    if (method === "POST" && url === "/api/portal/exit-clearance/tokc/decide") {
      clearance = {
        ...clearance,
        tasks: clearance.tasks.map((t) => ({
          ...t,
          status: body.status,
          remarks: body.remarks,
          decidedBy: body.name,
          decidedAt: "2026-12-20T10:00:00",
        })),
      };
      return json(200, clearance);
    }
    const r = "/api/portal/settlement_review/tokr";
    const rOpened = gate("settlement_review", r, method, url, headers);
    if (rOpened) return rOpened;
    if (method === "GET" && url === "/api/portal/settlement-review/tokr/state")
      return json(200, {
        employee: clearanceState().employee,
        settlement: settlement({
          status: "hr_prepared",
          nextStep: { key: "accounts", label: "Accounts verifies", external: true },
        }),
        step: { key: "accounts", label: "Accounts verifies" },
        canDecide: true,
      });
    if (method === "POST" && url === "/api/portal/settlement-review/tokr/decide")
      return json(200, {
        employee: clearanceState().employee,
        settlement: settlement({ status: "accounts_verified" }),
        step: null,
        canDecide: false,
      });
    return json(404, { error: "nope" });
  }) as typeof fetch;
});

afterEach(unmount);

const signIn = async (url: string, component: ComponentType, ready: string) => {
  mount(url, component);
  await waitFor(() => !!q("otp-send"), "the gate");
  await click(must("otp-send"));
  await waitFor(() => !!q("otp-code"), "the code box");
  typeInto(must("otp-code") as HTMLInputElement, "123456");
  await click(must("otp-verify"));
  await waitFor(() => !!q(ready), "the portal");
};

describe("the employee exit portal", () => {
  it("opens behind the code with the employee, the menu of nine parts and the HR contact; never with the HR login", async () => {
    await signIn("/offboarding/tok1", OffboardingPortal, "exit-portal");
    expect(text(must("exit-hello"))).toBe("Hello, Arun Kumar");
    expect([...must("exit-menu").querySelectorAll("li")].length).toBe(9);
    expect(text(must("menu-clearance"))).toContain("1/2");
    await click(must("menu-status"));
    expect(text(must("status-stage"))).toBe("Serving notice");
    expect(text(must("status-approvals"))).toContain("Department Head");
    expect(text(must("status-approvals"))).not.toContain("HOD");
    await click(must("exit-back"));
    await click(must("menu-notice"));
    expect(text(must("notice-lwd"))).toBe("28 Dec 2026");
    for (const call of seen) {
      expect(call.credentials).toBe("omit");
      expect(Object.keys(call.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    }
    expect(seen.filter((s) => s.url.endsWith("/state")).every((s) => s.headers["X-Portal-Session"] === "sess-1")).toBe(
      true,
    );
  });

  it("saves the handover with its items", async () => {
    await signIn("/offboarding/tok1", OffboardingPortal, "exit-portal");
    await click(must("menu-handover"));
    await click(must("ho-save"));
    expect(text(must("ho-error"))).toBe("Write a summary or add at least one item.");
    typeInto(must("ho-summary") as HTMLTextAreaElement, "Payroll module notes are on the shared drive");
    await click(must("ho-add"));
    typeInto(must("ho-item-0").querySelector("input") as HTMLInputElement, "Laptop");
    await click(must("ho-save"));
    await waitFor(() => !!q("ho-saved"), "the save");
    const put = seen.find((s) => s.method === "PUT")!;
    expect(put.url).toBe("/api/portal/offboarding/tok1/handover");
    expect(put.body).toEqual({
      summary: "Payroll module notes are on the shared drive",
      items: [{ item: "Laptop", handedTo: "", status: "pending" }],
    });
  });

  it("asks every rating and the main reason before sending the confidential exit interview", async () => {
    await signIn("/offboarding/tok1", OffboardingPortal, "exit-portal");
    await click(must("menu-interview"));
    expect(text(must("interview-confidential"))).toContain("confidential");
    await click(must("iv-submit"));
    expect(text(must("section-interview"))).toContain("Please rate every question from 1 to 5.");
    expect(seen.some((s) => s.method === "POST" && s.url.endsWith("/interview"))).toBe(false);
    for (const key of ["overall", "environment", "manager", "salary", "growth", "balance", "support"])
      await click(must(`rate-${key}-4`));
    choose('[data-testid="iv-primary"]', "career_growth");
    await click(must("iv-reason-relocation"));
    typeInto(must("iv-suggestions") as HTMLTextAreaElement, "More training");
    await click(must("iv-rejoin-yes"));
    await click(must("iv-submit"));
    await waitFor(() => !!q("interview-done"), "the thank-you");
    expect(seen.find((s) => s.method === "POST" && s.url.endsWith("/interview"))!.body).toEqual({
      ratings: { overall: 4, environment: 4, manager: 4, salary: 4, growth: 4, balance: 4, support: 4 },
      primaryReason: "career_growth",
      reasons: ["relocation"],
      suggestions: "More training",
      wouldRejoin: true,
      wouldRecommend: null,
    });
  });

  it("verifies a personal email with the code sent to it", async () => {
    await signIn("/offboarding/tok1", OffboardingPortal, "exit-portal");
    await click(must("menu-contact"));
    typeInto(must("ct-email") as HTMLInputElement, "arun@gmail.com");
    typeInto(must("ct-phone") as HTMLInputElement, "9876500000");
    await click(must("ct-save"));
    await waitFor(() => !!q("ct-code-box"), "the code box");
    expect(seen.find((s) => s.method === "PUT")!.body).toEqual({
      personalEmail: "arun@gmail.com",
      personalPhone: "9876500000",
    });
    typeInto(must("ct-code") as HTMLInputElement, "654321");
    await click(must("ct-verify"));
    await waitFor(() => text(q("ct-verified")) === "Verified", "the verified email");
    expect(seen.filter((s) => s.method === "PUT")[1].body).toEqual({ code: "654321" });
  });

  it("downloads a document and switches to Tamil", async () => {
    const created = vi.fn(() => "blob:doc");
    URL.createObjectURL = created as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    await signIn("/offboarding/tok1", OffboardingPortal, "exit-portal");
    await click(must("lang-ta"));
    expect(must("exit-portal").dataset.lang).toBe("ta");
    expect(text(must("exit-hello"))).toBe("வணக்கம், Arun Kumar");
    await click(must("menu-documents"));
    await act(async () => {
      must("doc-download-91").click();
    });
    await waitFor(() => created.mock.calls.length > 0, "the download");
    const get = seen.find((s) => s.url.endsWith("/documents/91/pdf"))!;
    expect(get.credentials).toBe("omit");
    expect((get as Seen & { headers: Record<string, string> }).headers["X-Portal-Session"]).toBe("sess-1");
  });

  it("keeps the same words in English and Tamil, and checks the interview form", () => {
    expect(Object.keys(EXIT_STRINGS.ta).sort()).toEqual(Object.keys(EXIT_STRINGS.en).sort());
    expect(interviewProblems(EMPTY_INTERVIEW, ["overall"])).toEqual({ ratings: true, reason: true });
    expect(
      interviewProblems({ ...EMPTY_INTERVIEW, ratings: { overall: 5 }, primaryReason: "other" }, ["overall"]),
    ).toEqual({});
  });
});

describe("a department's clearance portal", () => {
  it("records the department's answer; an issue needs its remarks", async () => {
    await signIn("/exit-clearance/tokc", ExitClearancePortal, "clearance-portal");
    expect(text(must("clearance-for"))).toBe("Clearance for Arun Kumar");
    expect(text(must("task-status-502"))).toBe("Pending");
    await click(must("task-502-issue_found"));
    await click(must("task-submit-502"));
    expect(text(must("task-502"))).toContain("Describe the issue found.");
    expect(seen.some((s) => s.method === "POST" && s.url.endsWith("/decide"))).toBe(false);
    typeInto(must("task-remarks-502") as HTMLTextAreaElement, "Advance of ₹8,800 outstanding");
    typeInto(must("task-name-502") as HTMLInputElement, "Latha");
    await click(must("task-submit-502"));
    await waitFor(() => !!q("task-saved-502"), "the answer");
    const post = seen.find((s) => s.method === "POST" && s.url.endsWith("/decide"))!;
    expect(post.url).toBe("/api/portal/exit-clearance/tokc/decide");
    expect(post.body).toEqual({
      taskId: 502,
      status: "issue_found",
      remarks: "Advance of ₹8,800 outstanding",
      name: "Latha",
    });
    expect(text(must("task-status-502"))).toBe("Issue found");
  });
});

describe("an outside settlement reviewer", () => {
  it("shows the settlement and needs a reason to send it back", async () => {
    await signIn("/settlement-review/tokr", SettlementReviewPortal, "review-portal");
    expect(text(must("review-net"))).toBe("₹30,000");
    await click(must("review-reject"));
    expect(text(must("review-portal"))).toContain("Write why it goes back.");
    await click(must("review-approve"));
    await waitFor(() => !!q("review-done"), "the decision");
    expect(seen.find((s) => s.method === "POST" && s.url.endsWith("/decide"))!.body).toEqual({
      decision: "approve",
      comment: "",
    });
  });
});
