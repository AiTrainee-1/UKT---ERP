import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast, useToast: () => ({ toast }) }));

import { preloadMdShell } from "@/components/md/shell/loader";
import type { MdRequisitionsResponse } from "@/lib/api-client/custom-hooks/recruitment-careers";
import { experienceRange, requisitionTitle, salaryRange } from "./approvals/RequisitionCard";
import MdApprovals from "./MdApprovals";
import MdRequisitions from "./MdRequisitions";
import { renderMdPage, type RenderedPage } from "./testing/renderMdPage";

// The MD's hiring requirements waiting for management (Recruitment & Workforce, Settings -> Recruitment "the MD approves
// hiring requirements after HR"): the list with HR's decision in the house words, Approve and Reject (the reason
// required), no second row of tabs, and the way there from the HOD Approvals page while it is on. The server lists only
// the ones waiting (md_portal/routes/recruitment.py requisitions).

let page: RenderedPage | undefined;
beforeAll(() => preloadMdShell(), 60_000);
afterEach(() => {
  page?.unmount();
  page = undefined;
  toast.mockClear();
});

const ITEM: MdRequisitionsResponse["items"][number] = {
  id: 7,
  ref: "REQ-2026-0007",
  title: "Sewing Operator",
  department: "Stitching",
  designation: "Sewing Operator",
  branch: "Unit 1",
  employmentType: "production",
  count: 4,
  reason: "replacement",
  replacementFor: { name: "Kavitha R", code: "40112" },
  priority: "urgent",
  requiredBy: "2026-12-20",
  salaryMin: 14000,
  salaryMax: 18000,
  experienceMin: 1,
  experienceMax: 3,
  qualification: "10th",
  skills: ["Single needle"],
  jobDescription: "Operators for the new export order line.",
  notes: null,
  status: "md_review",
  statusLabel: "Waiting for management",
  raisedBy: "Ravi Shankar",
  raisedRole: "hod",
  createdAt: "2026-11-29T10:00:00+05:30",
  approvalTrail: [
    { step: "raised", role: "hod", decision: null, by: "Ravi Shankar", at: "2026-11-29T10:00:00+05:30" },
    { step: "hr", role: "hr", decision: "approved", by: "Asha", at: "2026-11-29T12:00:00+05:30" },
  ],
  mdStatus: "pending",
  headcount: { sanctioned: 40, active: 35, gap: 5 },
};

const WAITING: MdRequisitionsResponse = {
  requireMdRequisition: true,
  items: [ITEM],
};

const byTestId = (p: RenderedPage, id: string) => p.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("the requirement card's words", () => {
  it("reads the count, the ranges and the salary only when sent", () => {
    expect(requisitionTitle(ITEM)).toBe("4 × Sewing Operator");
    expect(requisitionTitle({ ...ITEM, designation: null, title: "", count: 1 })).toBe("1 × Any designation");
    expect(requisitionTitle({ ...ITEM, designation: null, title: "Stitching position", count: 2 })).toBe(
      "2 × Stitching position",
    );
    expect(salaryRange(14000, 18000)).toBe("₹14,000 – ₹18,000");
    expect(salaryRange(null, null)).toBeNull();
    expect(salaryRange(20000, null)).toBe("From ₹20,000");
    expect(experienceRange(0, null)).toBe("Fresher");
    expect(experienceRange(2, null)).toBe("2+ years");
    expect(experienceRange(1, 3)).toBe("1–3 years");
  });
});

describe("Hiring requirements waiting for management", () => {
  it("lists the waiting ones with HR's decision, and rejects only with a reason", async () => {
    const posts: unknown[] = [];
    page = await renderMdPage(
      MdRequisitions,
      {
        "/api/md/recruitment/requisitions": WAITING,
        "/api/md/recruitment/requisitions/7/decide": (_params, init) => {
          posts.push(JSON.parse(String(init?.body)));
          return { item: { ...ITEM, mdStatus: "rejected" }, decision: "rejected" };
        },
      },
      { path: "/md/approvals/requisitions" },
    );
    const card = byTestId(page, "md-requisition-7")!;
    expect(card.textContent).toContain("4 × Sewing Operator");
    expect(card.textContent).toContain("Raised by Ravi Shankar");
    expect(card.textContent).toContain("HR approved by Asha");
    expect(card.textContent).toContain("Replacement for Kavitha R");
    expect(card.textContent).toContain("Ravi Shankar (Department Head)");
    expect(card.textContent).not.toContain("HOD");
    expect(byTestId(page, "md-requisition-salary")?.textContent).toBe("₹14,000 – ₹18,000");
    expect(byTestId(page, "md-requisition-headcount")?.textContent).toContain("35 of 40 sanctioned, 5 short");
    expect(byTestId(page, "md-requisitions-count")?.textContent).toBe("1 waiting for your decision");
    expect(page.container.querySelectorAll('[role="tablist"]').length).toBe(0);

    await page.click('[data-testid="md-requisition-reject"]');
    await page.click('[data-testid="md-requisition-send"]');
    expect(byTestId(page, "md-requisition-problem")?.textContent).toContain("Write the reason for rejecting");
    expect(posts).toHaveLength(0);
    await page.type('[data-testid="md-requisition-comment"]', "Use the spare operators of Unit 2 first");
    await page.click('[data-testid="md-requisition-send"]');
    expect(posts).toEqual([{ decision: "reject", comment: "Use the spare operators of Unit 2 first" }]);
  });

  it("approves after the confirm step and says what happens next", async () => {
    const posts: unknown[] = [];
    page = await renderMdPage(
      MdRequisitions,
      {
        "/api/md/recruitment/requisitions": WAITING,
        "/api/md/recruitment/requisitions/7/decide": (_params, init) => {
          posts.push(JSON.parse(String(init?.body)));
          return { item: { ...ITEM, mdStatus: "approved" }, decision: "approved" };
        },
      },
      { path: "/md/approvals/requisitions" },
    );
    await page.click('[data-testid="md-requisition-approve"]');
    await page.click('[data-testid="md-requisition-send"]');
    expect(posts).toEqual([{ decision: "approve" }]);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Approved: REQ-2026-0007",
        description: "HR is told and can open it as a job opening.",
      }),
    );
  });

  it("reads the HR side's row shape too (objects for the department, `trail`, `requireMd`)", async () => {
    page = await renderMdPage(
      MdRequisitions,
      {
        "/api/md/recruitment/requisitions": {
          requireMd: true,
          items: [
            {
              id: 9,
              refNo: "REQ-2026-0009",
              title: "Cutting Master",
              department: { id: 11, name: "Cutting" },
              designation: { id: 5, title: "Cutting Master" },
              branch: { id: 1, name: "Unit 1" },
              employmentType: "staff",
              count: 1,
              reason: "replacement",
              reasonLabel: "Replacement",
              replacementFor: { id: 3, refNo: "RES-2026-0003", employeeName: "Murugan P", employeeCode: "30044" },
              priority: "high",
              requiredBy: "2027-01-05",
              salaryMin: null,
              salaryMax: null,
              salaryHidden: true,
              status: "md_review",
              mdStatus: "pending",
              raisedBy: "Asha",
              raisedRole: "hr",
              createdAt: "2026-11-28T09:00:00+05:30",
              trail: [
                { step: "raised", label: "Raised", decision: null, by: "Asha", role: "hr" },
                { step: "hr", label: "HR", decision: "approved", by: "Kumar", role: "hr" },
              ],
            },
          ],
        },
      },
      { path: "/md/approvals/requisitions" },
    );
    const card = byTestId(page, "md-requisition-9")!;
    expect(card.textContent).toContain("1 × Cutting Master · Cutting");
    expect(card.textContent).toContain("REQ-2026-0009");
    expect(card.textContent).toContain("Replacement for Murugan P");
    expect(card.textContent).toContain("Raised by Asha");
    expect(card.textContent).toContain("HR approved by Kumar");
    // salary hidden from this login: no salary line at all
    expect(byTestId(page, "md-requisition-salary")).toBeNull();
    expect(byTestId(page, "md-requisitions-off")).toBeNull();
  });

  it("says when nothing waits and the MD's step is off", async () => {
    page = await renderMdPage(MdRequisitions, {}, { path: "/md/approvals/requisitions" });
    expect(byTestId(page, "md-requisitions-off")).not.toBeNull();
    expect(page.text()).toContain("No hiring requirement is waiting for you.");
  });

  it("shows the way there on the HOD Approvals page while the MD's step is on", async () => {
    page = await renderMdPage(MdApprovals, { "/api/md/recruitment/requisitions": WAITING }, { path: "/md/approvals" });
    const banner = byTestId(page, "md-requisitions-banner")!;
    expect(banner.getAttribute("href")).toBe("/md/approvals/requisitions");
    expect(byTestId(page, "md-requisitions-waiting")?.textContent).toBe("1");
    page.unmount();
    page = await renderMdPage(MdApprovals, {}, { path: "/md/approvals" });
    expect(byTestId(page, "md-requisitions-banner")).toBeNull();
  });
});
