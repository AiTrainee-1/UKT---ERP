import { describe, expect, it } from "vitest";
import { SETTINGS, detail, doc } from "./fixtures";
import {
  EMPTY_NEW_CANDIDATE,
  allowed,
  checkLabel,
  documentPreview,
  newCandidateBody,
  newCandidateProblems,
  normalisePhone,
  pendingCorrections,
  progressOf,
  splitName,
  tilesOf,
} from "./logic";
import { candidateAddress, candidatePath, tabOf } from "./routes";

// Staff Onboarding's own rules on the HR side: the addresses, the Overview figures, the progress figures, what may be done,
// the correction items, the New candidate form's checks and body, the document preview.

describe("addresses", () => {
  it("reads a tab and a candidate's address", () => {
    expect(tabOf("/hr/recruitment/onboarding/verification")).toBe("verification");
    expect(tabOf("/hr/recruitment/onboarding/nope")).toBeNull();
    expect(candidateAddress("/hr/recruitment/onboarding/candidates/12/documents")).toEqual({
      id: 12,
      tab: "documents",
    });
    expect(candidateAddress("/hr/recruitment/onboarding/candidates/12")).toEqual({ id: 12, tab: null });
    expect(candidateAddress("/hr/recruitment/onboarding/candidates")).toBeNull();
    expect(candidatePath(12, "letters")).toBe("/hr/recruitment/onboarding/candidates/12/letters");
  });
});

describe("figures", () => {
  it("takes the server's tiles, else adds the counts up", () => {
    expect(
      tilesOf({ counts: {}, tiles: { total: 4, overdue: 1, readyToInsert: 2 }, pendingActions: [] }),
    ).toMatchObject({
      total: 4,
      overdue: 1,
      readyToInsert: 2,
    });
    const added = tilesOf({
      counts: { registered: 1, in_progress: 2, submitted: 3, resubmitted: 1 },
      pendingActions: [],
    });
    expect(added.awaitingSubmission).toBe(3);
    expect(added.underVerification).toBe(4);
    expect(added.total).toBe(7);
  });

  it("reads the candidate's progress from the server's figures", () => {
    expect(progressOf(detail())).toEqual({
      profilePercent: 100,
      documentsVerified: 8,
      documentsTotal: 10,
      lettersAccepted: 2,
      lettersTotal: 3,
    });
  });
});

describe("what may be done", () => {
  it("follows the server's allowedActions", () => {
    const d = detail();
    expect(allowed(d, "review")).toBe(true);
    expect(allowed(d, "issueLetters")).toBe(false);
    expect(allowed({ ...d, allowedActions: { ...d.allowedActions, issueLetters: true } }, "issueLetters")).toBe(true);
  });

  it("lists the items a correction request would send (marked ones and extra documents not uploaded)", () => {
    const d = detail({
      sections: detail().sections.map((s) =>
        s.key === "bank" ? { ...s, status: "correction", remark: "Wrong IFSC" } : s,
      ),
      documents: [
        doc({ key: "typing", label: "Typing certificate", status: "missing", requestedExtra: true, file: null }),
      ],
    });
    expect(pendingCorrections(d).map((i) => i.label)).toEqual(["Bank details", "Typing certificate"]);
    const sent = {
      ...d,
      corrections: [
        {
          id: 1,
          items: [{ kind: "section" as const, key: "bank", label: "Bank details", reason: "x" }],
          requestedAt: null,
          deadline: null,
          resolvedAt: null,
        },
      ],
    };
    expect(pendingCorrections(sent).map((i) => i.label)).toEqual(["Typing certificate"]);
  });

  it("says Department Head, never HOD", () => {
    expect(checkLabel({ key: "department_hod", label: "Department and HOD assigned" })).toBe(
      "Department and Department Head assigned",
    );
  });
});

describe("the New candidate form", () => {
  const good = {
    ...EMPTY_NEW_CANDIDATE,
    name: "Arun  Kumar Raja",
    email: "arun@example.com",
    phone: "098765 43210",
    code: "30085",
    branchId: "1",
    departmentId: "4",
    designationId: "9",
    joiningDate: "2099-12-01",
  };

  it("checks every field, the code check's answer and the joining date", () => {
    expect(newCandidateProblems(good, { needsBranch: true, today: "2026-11-28" })).toEqual({});
    expect(newCandidateProblems({ ...good, joiningDate: "2026-11-01" }, { today: "2026-11-28" }).joiningDate).toBe(
      "The joining date has already passed.",
    );
    expect(newCandidateProblems(good, { codeTaken: "Reserved by ONB-2026-0001." }).code).toBe(
      "Reserved by ONB-2026-0001.",
    );
    expect(newCandidateProblems({ ...good, submissionDays: "45" }).submissionDays).toBe(
      "A whole number from 1 to 30 days.",
    );
    expect(newCandidateProblems({ ...good, branchId: "" }, { needsBranch: true }).branchId).toBe(
      "Choose the working unit.",
    );
  });

  it("splits the name, tidies the mobile and sends only the changed documents", () => {
    expect(splitName("Arun")).toEqual({ firstName: "Arun", lastName: "" });
    expect(normalisePhone("+91 98765-43210")).toBe("9876543210");
    const body = newCandidateBody(good, { resume: "optional" });
    expect(body).toMatchObject({
      firstName: "Arun Kumar",
      lastName: "Raja",
      phone: "9876543210",
      documents: [{ key: "resume", requirement: "optional" }],
    });
    expect(newCandidateBody(good, {})).not.toHaveProperty("documents");
  });

  it("previews the documents of a fresher and of an experienced candidate", () => {
    const fresher = documentPreview(SETTINGS.documentRequirements, "fresher");
    expect(fresher.find((d) => d.key === "experience_certificate")!.requirement).toBe("not_applicable");
    const experienced = documentPreview(SETTINGS.documentRequirements, "experienced", { resume: "optional" });
    expect(experienced.find((d) => d.key === "experience_certificate")!.requirement).toBe("mandatory");
    expect(experienced.find((d) => d.key === "resume")).toMatchObject({ requirement: "optional", changed: true });
  });
});
