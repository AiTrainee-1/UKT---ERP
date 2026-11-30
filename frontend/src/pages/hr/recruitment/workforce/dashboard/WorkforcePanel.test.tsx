import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RecruitmentDashboard, RecruitmentDashboardWorkforce } from "@/lib/api-client/custom-hooks";
import WorkforcePanel, { hasWorkforceFigures } from "./WorkforcePanel";
import { installBrowserStubs, mount, must, q, text, unmount } from "@/pages/hr/settings/endpoint-sharing/testing";

// The Recruitment Dashboard's Phase 4 figures: shown only when the server sends them (an older server: nothing changes).

const OLD: RecruitmentDashboard = {
  totalStaffEmployees: 120,
  totalDepartments: 9,
  recentLeaves: 3,
  newJoinees: 2,
  openRoles: 1,
  pendingResignations: 0,
  positionsNeedingStaff: 4,
  departmentAnalysis: [],
  recentJoineeList: [],
  recentLeavesList: [],
};

const NEW: RecruitmentDashboard & RecruitmentDashboardWorkforce = {
  ...OLD,
  workforce: { sanctioned: 140, active: 120, joining: 3, leaving: 2, open: 5, gap: 14 },
  requisitionsByStatus: { submitted: 2, md_review: 1, open: 4 },
  openingsPublished: 4,
  pipeline: { applied: 30, screening: 12, shortlisted: 6, interview: 4, selected: 2, offered: 1, hired: 1 },
  applicantsBySource: { careers: 20, referral: 5 },
  timeToHireDays: 18.4,
  interviewsThisWeek: 6,
  upcomingJoiners: [
    {
      id: 7,
      refNo: "ONB-2026-0007",
      name: "Arun Kumar",
      department: "IT",
      designation: "Developer",
      expectedJoiningDate: "2026-12-05",
    },
  ],
  suggestions: { departmentsShort: 3, resignationsWithoutReplacement: 2 },
};

beforeAll(installBrowserStubs);
afterEach(unmount);

describe("the dashboard's workforce figures", () => {
  it("stay away when the server does not send them", () => {
    expect(hasWorkforceFigures(OLD)).toBe(false);
    mount("/hr/recruitment/dashboard", () => <WorkforcePanel data={OLD} />);
    expect(q("workforce-panel")).toBeNull();
  });

  it("show the suggestions, the workforce tiles, the funnel, the sources, time to hire and the joiners", () => {
    mount("/hr/recruitment/dashboard", () => <WorkforcePanel data={NEW} />);
    expect(text(must("workforce-suggestions"))).toContain("3 departments short · 2 resignations without a replacement");
    expect(must("workforce-suggestions").getAttribute("href")).toContain(
      "/hr/recruitment/requirements/open?show=suggested",
    );
    expect(text(must("wf-gap-value"))).toBe("14");
    expect(text(must("wf-joining-value"))).toBe("3");
    expect(text(must("funnel-applied"))).toContain("30");
    expect(text(must("sources-careers"))).toContain("Careers page");
    expect(text(must("wf-time-to-hire"))).toBe("18 days");
    expect(text(must("wf-glance"))).toContain("Requirements waiting approval3");
    expect(text(must("joiner-7"))).toContain("Arun Kumar");
  });
});
