import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ toast, useToast: () => ({ toast }) }));

import { preloadMdShell } from "@/components/md/shell/loader";
import type { MdResignationsResponse } from "./approvals/resignations";
import MdApprovals from "./MdApprovals";
import MdResignations from "./MdResignations";
import { renderMdPage, type RenderedPage } from "./testing/renderMdPage";

// The MD's resignations waiting for management (Staff Offboarding, Settings "Management approves every resignation
// after HR"): the list with the Department Head's and HR's decisions, Approve (with the last working date) and Reject
// (the reason required), and the way there from the HOD Approvals page while the setting is on.

let page: RenderedPage | undefined;
beforeAll(() => preloadMdShell(), 60_000);
afterEach(() => {
  page?.unmount();
  page = undefined;
  toast.mockClear();
});

const WAITING: MdResignationsResponse = {
  requireMdApproval: true,
  items: [
    {
      id: 12,
      refNo: "RES-2026-0012",
      employee: { id: 85, code: "30085", name: "Arun Kumar", department: "IT", designation: "Application Developer" },
      reason: "Career growth",
      submittedOn: "2026-11-28",
      noticeDays: 30,
      requestedLwd: null,
      computedLwd: "2026-12-28",
      lastWorkingDate: "2026-12-28",
      stage: "md_review",
      stageLabel: "Management review",
      mdStatus: "pending",
      mdBy: null,
      mdAt: null,
      mdComment: null,
      approvalTrail: [
        { role: "hod", decision: "approved", by: "Ravi Shankar", at: "2026-11-28T11:30:00+05:30" },
        { role: "hr", decision: "approved", by: "Asha", at: "2026-11-29T11:00:00+05:30" },
      ],
    },
  ],
};

const byTestId = (p: RenderedPage, id: string) => p.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("Resignations waiting for management", () => {
  it("lists them with the earlier decisions in the house words, and rejects only with a reason", async () => {
    const posts: unknown[] = [];
    page = await renderMdPage(
      MdResignations,
      {
        "/api/md/offboarding/waiting": WAITING,
        "/api/md/offboarding/12/decide": (_params, init) => {
          posts.push(JSON.parse(String(init?.body)));
          return { item: { ...WAITING.items[0], mdStatus: "rejected" }, decision: "rejected" };
        },
      },
      { path: "/md/approvals/resignations" },
    );
    const card = byTestId(page, "md-resignation-12")!;
    expect(card.textContent).toContain("Arun Kumar");
    expect(card.textContent).toContain("Department Head approved by Ravi Shankar");
    expect(card.textContent).not.toContain("HOD");
    expect(byTestId(page, "md-resignation-lwd")?.textContent).toBe("28 Dec 2026");
    await page.click('[data-testid="md-resignation-reject"]');
    await page.click('[data-testid="md-resignation-send"]');
    expect(byTestId(page, "md-resignation-problem")?.textContent).toContain("Write the reason for rejecting");
    expect(posts).toHaveLength(0);
    await page.type('[data-testid="md-resignation-comment"]', "Needed till the audit closes");
    await page.click('[data-testid="md-resignation-send"]');
    expect(posts).toEqual([{ decision: "reject", comment: "Needed till the audit closes" }]);
  });

  it("approves with a changed last working date", async () => {
    const posts: unknown[] = [];
    page = await renderMdPage(
      MdResignations,
      {
        "/api/md/offboarding/waiting": WAITING,
        "/api/md/offboarding/12/decide": (_params, init) => {
          posts.push(JSON.parse(String(init?.body)));
          return { item: { ...WAITING.items[0], mdStatus: "approved" }, decision: "approved" };
        },
      },
      { path: "/md/approvals/resignations" },
    );
    await page.click('[data-testid="md-resignation-approve"]');
    await page.type('[data-testid="md-resignation-lwd-input"]', "2027-01-15");
    await page.click('[data-testid="md-resignation-send"]');
    expect(posts).toEqual([{ decision: "approve", lastWorkingDate: "2027-01-15" }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Approved: Arun Kumar's resignation" }));
  });

  it("says when nothing waits and the setting is off", async () => {
    page = await renderMdPage(MdResignations, {}, { path: "/md/approvals/resignations" });
    expect(byTestId(page, "md-resignations-off")).not.toBeNull();
    expect(page.text()).toContain("No resignation is waiting for you.");
  });

  it("shows the way there on the HOD Approvals page while management approval is on", async () => {
    page = await renderMdPage(MdApprovals, { "/api/md/offboarding/waiting": WAITING }, { path: "/md/approvals" });
    const banner = byTestId(page, "md-resignations-banner")!;
    expect(banner.getAttribute("href")).toBe("/md/approvals/resignations");
    expect(byTestId(page, "md-resignations-waiting")?.textContent).toBe("1");
    page.unmount();
    page = await renderMdPage(MdApprovals, {}, { path: "/md/approvals" });
    expect(byTestId(page, "md-resignations-banner")).toBeNull();
  });
});
