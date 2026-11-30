import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import StaffOnboarding from "../OnboardingPage";
import { EditRegistrationDialog } from "../dialogs";
import { checks, detail, doc } from "../fixtures";
import type { OnboardingCandidateDetail } from "@/lib/api-client/custom-hooks";
import {
  apiError,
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

// One candidate's page: the header's figures, ONE row of six tabs (each a path segment), the per-section and per-document
// verdicts (Verify / Needs correction with a reason / Waive) and Request corrections, Reveal of a hidden number, and the
// Final employee approval: Approve & insert stays off until every check passes, and the server's reasons are shown.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn(), user: null as unknown }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: h.user, token: "tok" }),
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
let current: OnboardingCandidateDetail;
let insertRefusal: unknown;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  current = detail();
  insertRefusal = null;
  h.user = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (path === "/api/onboarding/candidates/7" && method === "GET") return current;
    if (path === "/api/onboarding/candidates/7/review") {
      const item = body.items[0];
      if (item.kind === "section")
        current = {
          ...current,
          sections: current.sections.map((s) =>
            s.key === item.key ? { ...s, status: item.decision, remark: item.reason ?? "" } : s,
          ),
          allowedActions: { ...current.allowedActions, requestCorrections: item.decision === "correction" },
        };
      else
        current = {
          ...current,
          documents: current.documents.map((d) =>
            d.id === item.id ? { ...d, status: item.decision, remark: item.reason ?? "" } : d,
          ),
          allowedActions: { ...current.allowedActions, requestCorrections: item.decision === "correction" },
        };
      return current;
    }
    if (path === "/api/onboarding/candidates/7/request-corrections") {
      current = { ...current, candidate: { ...current.candidate, status: "correction_required" } };
      return current;
    }
    if (path === "/api/onboarding/candidates/7" && method === "PATCH") return current;
    if (path === "/api/onboarding/candidates/7/reveal") return { field: body.field, value: "1234 5678 9012" };
    if (path === "/api/onboarding/candidates/7/insert") {
      if (insertRefusal) throw insertRefusal;
      return {
        ...current,
        candidate: { ...current.candidate, status: "inserted", employeeId: 501 },
        employee: { id: 501, employeeCode: "30085", name: "Arun Kumar" },
        alreadyInserted: false,
      };
    }
    if (
      [
        "/api/departments",
        "/api/designations",
        "/api/branches",
        "/api/shifts",
        "/api/onboarding/department-heads",
      ].includes(path)
    )
      return [];
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const open = async (tab = "timeline") => {
  mount(`/hr/recruitment/onboarding/candidates/7/${tab}`, StaffOnboarding);
  await waitFor(() => !!q("candidate-header"), "the candidate");
};

describe("the candidate page", () => {
  it("shows who the candidate is, the progress figures and ONE row of six tabs kept in the path", async () => {
    mount("/hr/recruitment/onboarding/candidates/7", StaffOnboarding);
    await waitFor(() => !!q("candidate-header"), "the candidate");
    expect(here()).toBe("/hr/recruitment/onboarding/candidates/7/timeline");
    expect(text(must("candidate-name"))).toBe("Arun Kumar");
    expect(text(must("candidate-header"))).toContain("ONB-2026-0012");
    expect(text(must("candidate-header"))).toContain("IT · Application Developer");
    expect(text(must("candidate-status"))).toBe("Under verification");
    expect(text(must("fig-profile-value"))).toBe("100%");
    expect(text(must("fig-documents-value"))).toBe("8/10");
    expect(text(must("fig-letters-value"))).toBe("2/3");
    expect(text(must("fig-days-value"))).toBe("2 days");
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    const labels = [...document.querySelectorAll('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));
    expect(labels).toEqual(["Timeline", "Personal details", "Documents", "Letters", "Employment", "Email logs"]);
    expect(must("stage-under_verification").dataset.state).toBe("current");
    expect(text(must("activity-timeline"))).toContain("Candidate registered");
  });

  it("verifies a section, and asks for a correction only with a reason", async () => {
    await open("personal");
    await waitFor(() => !!q("section-personal"), "the sections");
    // Experience is not needed for a fresher: no card
    expect(q("section-experience")).toBeNull();
    await click(must("section-personal-verify"));
    await waitFor(() => calls.some((c) => c.url.endsWith("/review")), "the verdict");
    expect(calls.find((c) => c.url.endsWith("/review"))!.body).toEqual({
      items: [{ kind: "section", key: "personal", decision: "verified" }],
    });

    await click(must("section-bank-correction"));
    await waitFor(() => !!q("correction-dialog"), "the reason box");
    await click(must("correction-save"));
    expect(text(must("correction-dialog"))).toContain("Write what the candidate has to correct.");
    typeInto(must("correction-reason") as HTMLTextAreaElement, "The IFSC does not match the passbook.");
    await click(must("correction-save"));
    await waitFor(() => calls.filter((c) => c.url.endsWith("/review")).length === 2, "the correction verdict");
    expect(calls.filter((c) => c.url.endsWith("/review"))[1].body).toEqual({
      items: [
        { kind: "section", key: "bank", decision: "correction", reason: "The IFSC does not match the passbook." },
      ],
    });
    await waitFor(() => text(q("section-status-bank")) === "Needs correction", "the new status");
    expect(text(must("section-remark-bank"))).toBe("The IFSC does not match the passbook.");
  });

  it("sends the marked items back with Request corrections", async () => {
    current = detail({
      sections: detail().sections.map((s) =>
        s.key === "bank" ? { ...s, status: "correction", remark: "Wrong IFSC" } : s,
      ),
      allowedActions: { ...detail().allowedActions, requestCorrections: true },
    });
    await open("personal");
    await waitFor(() => !!q("personal-request-corrections"), "the button");
    expect(text(must("personal-request-corrections"))).toBe("Request corrections (1)");
    await click(must("personal-request-corrections"));
    await waitFor(() => !!q("corrections-items"), "the dialog");
    expect(text(must("corrections-items"))).toContain("Bank details");
    expect(text(must("corrections-items"))).toContain("Wrong IFSC");
    typeInto(must("corr-days") as HTMLInputElement, "3");
    typeInto(must("corr-message") as HTMLTextAreaElement, "Please fix the bank details.");
    await click(must("corrections-send"));
    await waitFor(() => calls.some((c) => c.url.endsWith("/request-corrections")), "the request");
    expect(calls.find((c) => c.url.endsWith("/request-corrections"))!.body).toEqual({
      deadlineDays: 3,
      message: "Please fix the bank details.",
    });
  });

  it("verifies, sends back and waives documents, and keeps Verify off for one without a file", async () => {
    current = detail({
      documents: [
        doc(),
        doc({ id: 33, key: "pan", label: "PAN card", requirement: "optional", status: "missing", file: null }),
      ],
    });
    await open("documents");
    await waitFor(() => !!q("doc-bank_proof"), "the documents");
    expect(text(must("documents-summary"))).toBe("0 of 1 documents verified");
    expect((must("doc-pan-verify") as HTMLButtonElement).disabled).toBe(true);
    await click(must("doc-pan-waive"));
    await waitFor(() => calls.some((c) => c.url.endsWith("/review")), "the waive");
    expect(calls.find((c) => c.url.endsWith("/review"))!.body).toEqual({
      items: [{ kind: "document", id: 33, decision: "waived" }],
    });
  });

  it("shows a hidden number in full only after Reveal", async () => {
    await open("personal");
    await waitFor(() => !!q("value-aadhaar"), "the statutory card");
    expect(text(must("value-aadhaar"))).toBe("XXXX XXXX 9012");
    await click(must("value-aadhaar-reveal"));
    await waitFor(() => text(q("value-aadhaar")) === "1234 5678 9012", "the full number");
    expect(calls.find((c) => c.url.endsWith("/reveal"))!.body).toEqual({ field: "aadhaar" });
    await click(must("value-aadhaar-hide"));
    expect(text(must("value-aadhaar"))).toBe("XXXX XXXX 9012");
  });
});

describe("Final employee approval", () => {
  const openApproval = async () => {
    mount("/hr/recruitment/onboarding/approval", StaffOnboarding);
    // the approval tab lists the candidate; the row action opens the checklist
    await waitFor(() => !!q("approve-7"), "the approval list");
    await click(must("approve-7"));
    await waitFor(() => !!q("checklist"), "the checklist");
  };

  beforeEach(() => {
    const base = h.fetch.getMockImplementation()!;
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/onboarding/candidates?"))
        return { items: [current.candidate], total: 1, page: 1, pageSize: 25, counts: {} };
      return base(url, init);
    });
  });

  it("keeps Approve & insert off while a check fails, with the house words", async () => {
    await openApproval();
    expect(text(must("checks-count"))).toBe("6/10 completed");
    expect(must("check-salary_confirmed").dataset.ok).toBe("false");
    expect(text(must("check-department_hod"))).toContain("Department and Department Head assigned");
    expect(text(must("check-department_hod"))).not.toContain("HOD");
    expect((must("insert-confirm") as HTMLButtonElement).disabled).toBe(true);
    expect(q("insert-blocked")).not.toBeNull();
    expect(calls.some((c) => c.url.endsWith("/insert"))).toBe(false);
  });

  it("inserts when every check passes, and shows the server's reasons when it refuses", async () => {
    current = detail({
      candidate: { ...detail().candidate, status: "ready_for_approval" },
      validation: checks([]),
      allowedActions: { ...detail().allowedActions, insert: true },
    });
    insertRefusal = apiError(409, {
      error: "A check failed again.",
      code: "validation_failed",
      checks: [
        { key: "code_available", label: "Employee code availability confirmed", ok: false, detail: "30085 is taken" },
      ],
    });
    await openApproval();
    expect(text(must("checks-count"))).toBe("10/10 completed");
    const button = must("insert-confirm") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await click(button);
    await waitFor(() => !!q("insert-error"), "the refusal");
    expect(text(must("insert-error"))).toContain("A check failed again.");
    expect(text(must("insert-error"))).toContain("Employee code availability confirmed");

    insertRefusal = null;
    await click(must("insert-confirm"));
    await waitFor(() => !!q("insert-done"), "the employee");
    expect(text(must("insert-done"))).toContain("Arun Kumar is now an employee (30085)");
  });

  it("is off for an account without the approval right", async () => {
    h.user = {
      role: "hr",
      permissions: { recruitment: "edit" },
      approvalMode: "explicit",
      approvals: { onboarding_insert: false },
    };
    current = detail({ candidate: { ...detail().candidate, status: "ready_for_approval" }, validation: checks([]) });
    await openApproval();
    expect((must("insert-confirm") as HTMLButtonElement).disabled).toBe(true);
    expect(q("insert-no-right")).not.toBeNull();
  });
});

describe("Edit registration", () => {
  it("sends only what changed (a new deadline re-plans the reminders on the server)", async () => {
    const onClose = vi.fn();
    mount("/hr/recruitment/onboarding/candidates/7/timeline", () => (
      <EditRegistrationDialog open onClose={onClose} detail={detail()} />
    ));
    await waitFor(() => !!q("er-deadline"), "the dialog");
    expect((must("er-save") as HTMLButtonElement).disabled).toBe(true);
    typeInto(must("er-deadline") as HTMLInputElement, "2099-01-05");
    typeInto(must("er-phone") as HTMLInputElement, "123");
    await click(must("er-save"));
    expect(text(must("edit-registration-dialog"))).toContain("Write a 10-digit mobile number.");
    typeInto(must("er-phone") as HTMLInputElement, "98765 43210");
    await click(must("er-save"));
    await waitFor(() => calls.some((c) => c.method === "PATCH"), "the save");
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ submissionDeadline: "2099-01-05" });
    await waitFor(() => onClose.mock.calls.length > 0, "the dialog to close");
  });
});
