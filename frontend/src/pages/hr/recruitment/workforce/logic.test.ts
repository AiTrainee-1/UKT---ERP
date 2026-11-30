import { describe, expect, it } from "vitest";
import {
  EMPTY_APPLICANT,
  appliedFrom,
  EMPTY_OPENING,
  EMPTY_REQUIREMENT,
  applicantBody,
  applicantProblems,
  boldRuns,
  canStartOnboarding,
  experienceRange,
  gapOf,
  gapText,
  groupHeadcount,
  normalisePhone,
  openingBody,
  openingProblems,
  openingStatusOf,
  parseRichText,
  requirementBody,
  requirementProblems,
  requisitionMay,
  resumeProblem,
  salaryRange,
  splitList,
  splitName,
  statusOfGap,
} from "./logic";
import {
  applicantAddress,
  interviewTabOf,
  openingEditorAddress,
  prefillOf,
  raiseRequirementPath,
  requirementAddress,
  requirementTabOf,
  withoutPrefill,
} from "./routes";
import { HEADCOUNT, hcRow } from "./fixtures";

// Recruitment & Workforce's pure rules: the gap, the grouping of the headcount rows, the forms' checks and bodies (the
// salary fields never sent by a login without salary access), the job description's markdown-lite and the addresses.

describe("the headcount gap", () => {
  it("is sanctioned − active + leaving − joining − open, with its words", () => {
    expect(gapOf({ sanctioned: 10, active: 7, leaving: 1, joining: 1, open: 0 })).toBe(3);
    expect(gapOf({ sanctioned: 4, active: 5, leaving: 0, joining: 0, open: 0 })).toBe(-1);
    expect(statusOfGap(3)).toBe("short");
    expect(statusOfGap(0)).toBe("balanced");
    expect(statusOfGap(-1)).toBe("over");
    expect(gapText(3)).toBe("Short by 3");
    expect(gapText(-2)).toBe("Over by 2");
    expect(gapText(0)).toBe("Balanced");
  });

  it("groups designations under their department, short departments first", () => {
    const groups = groupHeadcount(HEADCOUNT.departments, HEADCOUNT.rows);
    expect(groups.map((g) => g.department.departmentName)).toEqual(["Accounts", "Stores", "Security"]);
    expect(groups[0].designations.map((d) => d.designationTitle)).toEqual(["Accountant"]);
    expect(groups[1].designations).toEqual([]);
  });

  it("builds a department the server left out from its designations", () => {
    const groups = groupHeadcount(
      [],
      [
        hcRow({ designationId: 1, designationTitle: "B", sanctioned: 2, active: 1, joining: 0, leaving: 0, gap: 1 }),
        hcRow({ designationId: 2, designationTitle: "A", sanctioned: 3, active: 3, joining: 0, leaving: 0, gap: 0 }),
      ],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].department.sanctioned).toBe(5);
    expect(groups[0].department.gap).toBe(1);
    expect(groups[0].department.designationId).toBeNull();
    expect(groups[0].designations.map((d) => d.designationTitle)).toEqual(["A", "B"]);
  });
});

describe("the hiring requirement form", () => {
  it("asks for the department, a count of 1 or more and the resignation a replacement replaces", () => {
    expect(requirementProblems({ ...EMPTY_REQUIREMENT, count: "0" }, true)).toMatchObject({
      departmentId: expect.any(String),
      count: expect.any(String),
    });
    expect(
      requirementProblems({ ...EMPTY_REQUIREMENT, departmentId: "4", reason: "replacement" }, true).replacementForId,
    ).toBeTruthy();
    expect(
      requirementProblems({ ...EMPTY_REQUIREMENT, departmentId: "4", salaryMin: "30000", salaryMax: "20000" }, true)
        .salaryMax,
    ).toBe("The highest salary is below the lowest.");
    // a login without salary access is never asked about the salary
    expect(
      requirementProblems({ ...EMPTY_REQUIREMENT, departmentId: "4", salaryMin: "x" }, false).salaryMin,
    ).toBeUndefined();
  });

  it("sends the salary only from a login that may see it", () => {
    const form = {
      ...EMPTY_REQUIREMENT,
      departmentId: "4",
      salaryMin: "20000",
      salaryMax: "30000",
      skills: "Tally, GST, tally",
    };
    const shown = requirementBody(form, true);
    expect(shown).toMatchObject({
      departmentId: 4,
      count: 1,
      salaryMin: 20000,
      salaryMax: 30000,
      skills: ["Tally", "GST"],
    });
    const hidden = requirementBody(form, false);
    expect("salaryMin" in hidden).toBe(false);
    expect("salaryMax" in hidden).toBe(false);
  });

  it("follows the server's allowed actions, else the status rule", () => {
    expect(requisitionMay({ status: "draft" }, "submit")).toBe(true);
    expect(requisitionMay({ status: "submitted" }, "decide")).toBe(true);
    expect(requisitionMay({ status: "approved", remaining: 2 }, "createOpening")).toBe(true);
    expect(requisitionMay({ status: "approved", remaining: 0 }, "createOpening")).toBe(false);
    expect(requisitionMay({ status: "filled" }, "cancel")).toBe(false);
    expect(requisitionMay({ status: "submitted" }, "decide", { decide: false })).toBe(false);
  });
});

describe("the job opening form", () => {
  it("needs a title and a department, and a description and a place to publish when publishing", () => {
    const base = { ...EMPTY_OPENING, title: "Accountant", departmentId: "4" };
    expect(openingProblems(base, true)).toEqual({});
    expect(openingProblems({ ...base, description: "" }, true, { publish: true }).description).toBeTruthy();
    expect(
      openingProblems({ ...base, description: "x".repeat(30), channels: [] }, true, { publish: true }).channels,
    ).toBeTruthy();
    expect(
      openingProblems({ ...base, closingDate: "2020-01-01" }, true, { now: new Date(2026, 10, 30) }).closingDate,
    ).toBeTruthy();
  });

  it("leaves the salary and Show salary out for a login without salary access", () => {
    const body = openingBody(
      { ...EMPTY_OPENING, title: "X", departmentId: "4", salaryMin: "1", showSalary: true },
      false,
    );
    expect("salaryMin" in body).toBe(false);
    expect("showSalary" in body).toBe(false);
  });

  it("reads the legacy open job as published", () => {
    expect(openingStatusOf("open")).toBe("published");
    expect(openingStatusOf("paused")).toBe("paused");
  });
});

describe("the applicant form", () => {
  it("checks contact, opening, referral, numbers and the resume", () => {
    const p = applicantProblems({ ...EMPTY_APPLICANT, source: "referral" }, null, true);
    expect(Object.keys(p).sort()).toEqual(["email", "name", "openingId", "phone", "referredBy"]);
    expect(
      applicantProblems({ ...EMPTY_APPLICANT, name: "Kavya", phone: "12345", openingId: "3" }, null, true).phone,
    ).toBeTruthy();
    expect(resumeProblem(new File(["x"], "cv.txt"))).toBe("Upload a PDF or Word (.docx) file.");
    expect(resumeProblem(new File(["x"], "cv.pdf"))).toBeNull();
  });

  it("normalises the phone and keeps the CTC out without salary access", () => {
    expect(normalisePhone("+91 98765-00001")).toBe("9876500001");
    const body = applicantBody(
      { ...EMPTY_APPLICANT, name: " Kavya ", phone: "09876500001", openingId: "3", currentCtc: "20000" },
      null,
      false,
    );
    expect(body).toMatchObject({ name: "Kavya", phone: "9876500001", openingId: 3 });
    expect("currentCtc" in body).toBe(false);
  });

  it("splits the name for Staff Onboarding and hands only selected / offered staff applicants to it", () => {
    expect(splitName("Kavya Raman Iyer")).toEqual({ firstName: "Kavya", lastName: "Raman Iyer" });
    expect(splitName("Kavya")).toEqual({ firstName: "Kavya", lastName: "" });
    const staff = { employmentType: "staff" };
    expect(canStartOnboarding({ stage: "selected", onboardingCandidateId: null, opening: staff })).toBe(true);
    expect(canStartOnboarding({ stage: "interview", onboardingCandidateId: null, opening: staff })).toBe(false);
    expect(canStartOnboarding({ stage: "offered", onboardingCandidateId: 3, opening: staff })).toBe(false);
    expect(
      canStartOnboarding({ stage: "offered", onboardingCandidateId: null, opening: { employmentType: "production" } }),
    ).toBe(false);
  });
});

describe("words and markdown-lite", () => {
  it("writes ranges in plain English", () => {
    expect(salaryRange(20000, 30000)).toBe("₹20,000 – ₹30,000");
    expect(salaryRange(null, 30000)).toBe("Up to ₹30,000");
    expect(experienceRange(0, null)).toBe("Fresher welcome");
    expect(experienceRange(2, 5)).toBe("2–5 years");
    expect(splitList("a,\n b ,, A")).toEqual(["a", "b"]);
  });

  it("reads headings, bullets, paragraphs and bold", () => {
    expect(parseRichText("Intro line\nsame para\n\n# Duties\n- one\n- **two**\nAfter")).toEqual([
      { kind: "paragraph", text: "Intro line same para" },
      { kind: "heading", text: "Duties" },
      { kind: "list", items: ["one", "**two**"] },
      { kind: "paragraph", text: "After" },
    ]);
    expect(boldRuns("a **b** c")).toEqual([
      { text: "a ", bold: false },
      { text: "b", bold: true },
      { text: " c", bold: false },
    ]);
  });
});

describe("the addresses", () => {
  it("tells a tab from a record's page", () => {
    expect(requirementTabOf("/hr/recruitment/requirements/waiting")).toBe("waiting");
    expect(requirementTabOf("/hr/recruitment/requirements/12/details")).toBeNull();
    expect(requirementAddress("/hr/recruitment/requirements/12/approval")).toEqual({ id: 12, tab: "approval" });
    expect(requirementAddress("/hr/recruitment/requirements/12")).toEqual({ id: 12, tab: null });
    expect(applicantAddress("/hr/recruitment/applicants/41/screening")).toEqual({ id: 41, tab: "screening" });
    expect(applicantAddress("/hr/recruitment/applicants/board")).toBeNull();
    expect(openingEditorAddress("/hr/recruitment/openings/new")).toEqual({ id: null });
    expect(openingEditorAddress("/hr/recruitment/openings/31/edit")).toEqual({ id: 31 });
    expect(openingEditorAddress("/hr/recruitment/openings/drafts")).toBeNull();
    expect(interviewTabOf("/hr/interviews")).toBeNull();
    expect(interviewTabOf("/hr/interviews/postings")).toBe("postings");
  });

  it("carries a Raise requirement prefill and drops it again", () => {
    const path = raiseRequirementPath({
      departmentId: 4,
      designationId: 9,
      count: 3,
      employmentType: "staff",
      reason: "new_position",
    });
    const search = path.split("?")[1];
    expect(path.startsWith("/hr/recruitment/requirements/open?")).toBe(true);
    expect(prefillOf(search)).toMatchObject({
      departmentId: 4,
      designationId: 9,
      count: 3,
      employmentType: "staff",
      branchId: null,
    });
    expect(prefillOf("q=x")).toBeNull();
    expect(withoutPrefill(`${search}&q=x`)).toBe("q=x");
  });

  it("turns the Applied filter into a from-date", () => {
    const now = new Date(2026, 10, 30);
    expect(appliedFrom("7", now)).toBe("2026-11-23");
    expect(appliedFrom("month", now)).toBe("2026-11-01");
    expect(appliedFrom("", now)).toBeUndefined();
  });
});
