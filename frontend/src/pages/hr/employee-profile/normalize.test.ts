import { describe, expect, it } from "vitest";
import { legacyDocuments } from "./api";
import {
  completenessOf,
  docHistoryOf,
  documentsOf,
  historyOf,
  historyPageOf,
  localCompleteness,
  permissionsOf,
  profileFromEmployee,
  profileOf,
  sectionsOf,
  shareResultOf,
  withDownload,
} from "./normalize";

// The profile API was built alongside the page: every answer is read defensively (other spellings, missing parts).

describe("the profile answer", () => {
  it("reads the header, the sections, completeness and the permissions", () => {
    const p = profileOf(
      {
        employee: {
          id: 7,
          employeeCode: "30020",
          firstName: "Asha",
          lastName: "Devi",
          designation: { title: "Tailor" },
          departmentName: "Stitching",
          branch: { name: "Tiruppur" },
          status: "active",
          joinDate: "2023-09-15",
          hod: { name: "Ravi Kumar" },
        },
        sections: {
          personal: { firstName: "Asha", fatherName: "Mani", motherName: "Lakshmi" },
          government_ids: { aadhaarNumber: "XXXX XXXX 1234" },
          family: [{ id: 1, name: "Meena", relation: "child" }],
          education: { items: [{ level: "12th" }] },
        },
        completeness: {
          filled: 12,
          total: 16,
          missing: ["Blood group", { section: "bank", field: "bankIfsc", label: "IFSC" }],
        },
        permissions: { canEdit: { personal: true, bank: false }, canView: ["personal", "government_ids"] },
      },
      7,
    );
    expect(p.source).toBe("profile");
    expect(p.header).toMatchObject({
      id: 7,
      name: "Asha Devi",
      designation: "Tailor",
      department: "Stitching",
      branch: "Tiruppur",
      hod: "Ravi Kumar",
    });
    expect(p.sections.governmentIds).toEqual({ aadhaarNumber: "XXXX XXXX 1234" });
    expect(p.sections.family).toEqual([{ id: 1, name: "Meena", relation: "child" }]);
    expect(p.sections.education).toEqual([{ level: "12th" }]);
    expect(p.sections.experience).toBeNull();
    expect(p.sections.parents).toEqual({ fatherName: "Mani", motherName: "Lakshmi" });
    expect(p.sections.parentsSection).toBe("personal");
    expect(p.completeness).toEqual({
      percent: 75,
      filled: 12,
      total: 16,
      missing: [
        { section: null, field: "Blood group", label: "Blood group" },
        { section: "bank", field: "bankIfsc", label: "IFSC" },
      ],
    });
    expect(p.permissions).toEqual({
      canEdit: { personal: true, bank: false },
      canView: { personal: true, governmentIds: true },
      provided: true,
    });
  });

  it("fills the header's facts the header block left out from the Employment section", () => {
    const p = profileOf(
      {
        employee: { id: 7, firstName: "Asha", lastName: "Devi" },
        sections: {
          employment: {
            designationTitle: "Tailor",
            department: { name: "Stitching" },
            reportingManager: { name: "Selvi", designationTitle: "Supervisor" },
            hodName: "Ravi",
            confirmationDate: "2024-03-15",
          },
        },
      },
      7,
    );
    expect(p.header).toMatchObject({
      designation: "Tailor",
      department: "Stitching",
      reportingManager: "Selvi",
      hod: "Ravi",
      confirmationDate: "2024-03-15",
    });
  });

  it("takes the parents from a family object when the server keeps them there", () => {
    const s = sectionsOf({ family: { fatherName: "Mani", motherName: null, dependents: [{ name: "Meena" }] } });
    expect(s.parentsSection).toBe("family");
    expect(s.parents).toEqual({ fatherName: "Mani", motherName: null });
    expect(s.family).toEqual([{ name: "Meena" }]);
  });

  it("builds a profile from the flat employee record while the profile API is missing", () => {
    const p = profileFromEmployee(
      {
        id: 7,
        name: "Asha Devi",
        employeeCode: "30020",
        bankName: "SBI",
        fatherName: "Mani",
        salaryAmount: 24000,
        reportingManager: { name: "Ravi" },
      },
      7,
    );
    expect(p.source).toBe("employee");
    expect(p.permissions.provided).toBe(false);
    expect(p.sections.bank).toEqual({ bankName: "SBI" });
    expect(p.sections.salary).toEqual({ salaryAmount: 24000 });
    expect(p.sections.parents).toEqual({ fatherName: "Mani" });
    expect(p.header.reportingManager).toBe("Ravi");
    expect(p.completeness.total).toBe(16);
    expect(p.completeness.filled).toBe(2);
  });

  it("reads completeness given as a number, a percent or nothing", () => {
    expect(completenessOf(82.4).percent).toBe(82);
    expect(completenessOf({ percent: 140 }).percent).toBe(100);
    expect(completenessOf(undefined)).toEqual({ percent: null, filled: null, total: null, missing: [] });
    expect(localCompleteness({ gender: "male", phone: "9" }).percent).toBe(13);
  });

  it("reads permissions given as lists or levels, and none at all", () => {
    expect(permissionsOf({ edit: ["salary"], view: { bank: "view", salary: "hidden" } })).toEqual({
      canEdit: { salary: true },
      canView: { bank: true, salary: false },
      provided: true,
    });
    expect(permissionsOf(null)).toEqual({ canEdit: {}, canView: {}, provided: false });
  });
});

describe("the profile history", () => {
  it("joins one save's field rows and keeps saves with their own change lists", () => {
    const rows = historyOf({
      rows: [
        {
          id: 1,
          at: "2026-12-01T10:00:00Z",
          by: "Hema",
          section: "bank",
          field: "bankIfsc",
          label: "IFSC",
          old: "SBIN0001",
          new: "SBIN0002",
        },
        {
          id: 2,
          at: "2026-12-01T10:00:00Z",
          by: "Hema",
          section: "bank",
          field: "bankName",
          oldValue: null,
          newValue: "SBI",
        },
        {
          id: 3,
          changedAt: "2026-11-30T09:00:00Z",
          changedBy: { name: "Admin" },
          section: "personal",
          changes: [{ field: "gender", label: "Gender", before: "male", after: "female" }],
        },
        {
          id: 4,
          at: "2026-11-29T09:00:00Z",
          by: "Admin",
          section: "documents",
          action: "upload",
          note: "Degree certificate",
        },
      ],
    });
    expect(rows).toHaveLength(3);
    expect(rows[0].changes).toEqual([
      { field: "bankIfsc", label: "IFSC", before: "SBIN0001", after: "SBIN0002" },
      { field: "bankName", label: "Bank", before: null, after: "SBI" },
    ]);
    expect(rows[1]).toMatchObject({
      by: "Admin",
      section: "personal",
      changes: [{ label: "Gender", after: "female" }],
    });
    expect(rows[2]).toMatchObject({ action: "upload", note: "Degree certificate", changes: [] });
    expect(historyOf(null)).toEqual([]);
  });
});

describe("the documents answer", () => {
  it("reads categories as a list or a map, and items with other spellings", () => {
    const a = documentsOf({
      categories: [
        {
          key: "onboarding",
          items: [{ key: "letter:1", title: "Offer letter", issuedAt: "2026-01-02", issuedBy: "HR" }],
        },
        { key: "resignation_exit", documents: [{ id: 9, label: "Relieving letter" }] },
      ],
      canUpload: true,
      uploadTypes: [{ value: "pan_card", label: "PAN Card" }],
    });
    expect(a.items.map((d) => [d.key, d.title, d.category, d.date, d.by])).toEqual([
      ["letter:1", "Offer letter", "onboarding", "2026-01-02", "HR"],
      ["9", "Relieving letter", "exit", null, null],
    ]);
    expect(a.canUpload).toBe(true);
    expect(a.uploadTypes).toEqual([{ value: "pan_card", label: "PAN Card" }]);

    const b = documentsOf({
      categories: { employment: [{ key: "c1", title: "Confirmation", canReplace: true, historyCount: 3 }] },
    });
    expect(b.items[0]).toMatchObject({ category: "employment", canReplace: true, historyCount: 3, canShare: true });
    expect(b.canUpload).toBe(false);

    const c = documentsOf([
      { key: "x", category: "Employee documents", file: { name: "pan.pdf", size: 2048, type: "application/pdf" } },
    ]);
    expect(c.items[0]).toMatchObject({
      category: "employee",
      filename: "pan.pdf",
      size: 2048,
      fileType: "application/pdf",
    });
  });

  it("maps the old uploaded-documents list into the categories", () => {
    const d = legacyDocuments([
      {
        id: 1,
        category: "pan_card",
        categoryLabel: "PAN Card",
        originalFilename: "pan.pdf",
        fileUrl: "/api/employee-documents/1/file",
      },
      { id: 2, category: "resignation_letter", categoryLabel: "Resignation Letter", fileUrl: "/f/2" },
      { id: 3, category: "offer_letter", categoryLabel: "Offer Letter", fileUrl: "/f/3" },
    ]);
    expect(d.items.map((i) => [i.key, i.category, i.canShare, i.previewUrl])).toEqual([
      ["employee-document-1", "employee", false, "/api/employee-documents/1/file"],
      ["employee-document-2", "exit", false, "/f/2"],
      ["employee-document-3", "onboarding", false, "/f/3"],
    ]);
    expect(d.canUpload).toBe(false);
  });

  it("reads a document's history: versions (newest first, the current one marked), views and shares", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    const h = docHistoryOf(
      {
        versions: [
          { version: 1, uploadedAt: "2026-10-01", uploadedBy: "Hema", filename: "a.pdf" },
          { version: 2, uploadedAt: "2026-11-01", uploadedBy: { name: "Admin" } },
        ],
        views: [{ at: "2026-11-02T10:00:00Z", by: "Hema", via: "share link" }],
        shares: [
          { id: 4, createdAt: "2026-11-20", days: 7, expiresAt: "2026-11-27T00:00:00Z" },
          { id: 5, createdAt: "2026-11-30", days: 7, expiresAt: "2026-12-07T00:00:00Z", openCount: 2 },
          { id: 6, createdAt: "2026-11-30", expiresAt: "2026-12-07T00:00:00Z", revokedAt: "2026-11-30T10:00:00Z" },
        ],
      },
      now,
    );
    expect(h.versions.map((v) => [v.version, v.current, v.by])).toEqual([
      [2, true, "Admin"],
      [1, false, "Hema"],
    ]);
    expect(h.views).toEqual([{ at: "2026-11-02T10:00:00Z", by: "Hema", via: "share link" }]);
    expect(h.shares.map((s) => [s.id, s.active, s.opens])).toEqual([
      ["4", false, null],
      ["5", true, 2],
      ["6", false, null],
    ]);
  });

  it("reads the server's history: versions with their file links, the event log, shares by status", () => {
    const h = docHistoryOf({
      key: "emp-5",
      versions: [
        {
          version: 1,
          current: false,
          fileName: "old.pdf",
          uploadedAt: "2026-10-01",
          by: "Hema",
          fileUrl: "/f/emp-5?version=1",
        },
        { version: 2, current: true, fileName: "new.pdf", uploadedAt: "2026-11-01", by: "Hema", fileUrl: "/f/emp-5" },
      ],
      views: [{ id: 1, action: "download", by: null, actorType: "public", at: "2026-11-02" }],
      shares: [
        { id: 7, status: "active", days: 7, createdBy: "Hema", expiresAt: "2000-01-01", openCount: 3 },
        { id: 8, status: "revoked", days: 7, createdBy: "Hema", revokedAt: "2026-11-30", revokedBy: "Admin" },
      ],
      events: [{ id: 9, action: "shared_open", by: null, actorType: "public", at: "2026-11-30", detail: "1.2.3.4" }],
    });
    expect(h.versions.map((v) => [v.version, v.current, v.previewUrl, v.downloadUrl])).toEqual([
      [2, true, "/f/emp-5", "/f/emp-5?download=1"],
      [1, false, "/f/emp-5?version=1", "/f/emp-5?version=1&download=1"],
    ]);
    expect(h.views).toEqual([{ at: "2026-11-02", by: null, via: "downloaded, through a shared link" }]);
    // the server's status decides, not the clock
    expect(h.shares.map((s) => [s.id, s.active, s.by, s.revokedBy, s.opens])).toEqual([
      ["7", true, "Hema", null, 3],
      ["8", false, "Hema", "Admin", null],
    ]);
    expect(h.events).toEqual([
      { id: "9", action: "shared_open", by: null, public: true, at: "2026-11-30", detail: "1.2.3.4" },
    ]);
    expect(withDownload("/f?download=1")).toBe("/f?download=1");
    expect(withDownload(null)).toBeNull();
  });

  it("reads a share's answer", () => {
    expect(shareResultOf({ url: "/api/shared-docs/t1", expiresAt: "2026-12-08", id: 3 })).toEqual({
      url: "/api/shared-docs/t1",
      expiresAt: "2026-12-08",
      id: "3",
    });
    expect(shareResultOf({ share: { link: "https://x/s/1", expires: "2026-12-08", token: "t" } })).toEqual({
      url: "https://x/s/1",
      expiresAt: "2026-12-08",
      id: "t",
    });
  });
});

describe("the real profile and documents answers (2026-12-01 contract)", () => {
  it("reads editable, options, meta, recent activity and the masked / hidden flags", () => {
    const p = profileOf(
      {
        employee: { id: 7, name: "Asha Devi", isConfirmed: false, hod: { id: 2, name: "Ravi" }, isFactory: true },
        sections: {
          contact: { phone: "9876543210", email: "a@b.in" },
          bank: { masked: true, bankName: null, bankAccount: "XXXXXX1234", bankIfsc: null },
          emergency: { hidden: true, emergencyContact: null },
        },
        editable: { personal: ["firstName"], government_ids: ["panNumber"], other: "nope" },
        options: {
          bloodGroups: ["A+", "B+"],
          educationLevels: ["ug"],
          relations: [{ value: "child", label: "Child" }],
        },
        meta: { educationSource: "onboarding", onboardingCandidateId: 12, onboardingRef: "ONB-0012" },
        recentActivity: [
          {
            id: "chg-1",
            kind: "profile",
            section: "bank",
            sectionLabel: "Bank account",
            summary: "IFSC changed",
            changes: [{ field: "bankIfsc", label: "IFSC", old: "A", new: "B", masked: false }],
            by: "Hema",
            at: "2026-11-30T10:00:00Z",
          },
        ],
      },
      7,
    );
    expect(p.header).toMatchObject({
      isConfirmed: false,
      isFactory: true,
      hod: "Ravi",
      phone: "9876543210",
      email: "a@b.in",
    });
    expect(p.editable).toEqual({ personal: ["firstName"], governmentIds: ["panNumber"] });
    expect(p.options).toEqual({
      bloodGroups: [
        { value: "A+", label: "A+" },
        { value: "B+", label: "B+" },
      ],
      educationLevels: [{ value: "ug", label: "Degree (UG)" }],
      relations: [{ value: "child", label: "Child" }],
    });
    expect(p.meta).toMatchObject({
      educationSource: "onboarding",
      onboardingCandidateId: 12,
      onboardingRef: "ONB-0012",
    });
    expect(p.activity[0]).toMatchObject({
      id: "chg-1",
      kind: "profile",
      sectionLabel: "Bank account",
      note: "IFSC changed",
      changes: [{ label: "IFSC", before: "A", after: "B" }],
    });
    expect(p.sections.bank).toMatchObject({ masked: true, bankAccount: "XXXXXX1234" });
    expect(p.sections.emergency).toMatchObject({ hidden: true });
  });

  it("reads one page of History with its total", () => {
    const page = historyPageOf(
      {
        items: [{ id: "log-3", kind: "activity", section: "personal", summary: "Edit Employee form", changes: [] }],
        total: 41,
        page: 3,
        pageSize: 20,
      },
      { page: 1, pageSize: 20 },
    );
    expect(page).toMatchObject({ total: 41, page: 3, pageSize: 20 });
    expect(page.entries[0]).toMatchObject({ id: "log-3", kind: "activity", note: "Edit Employee form" });
    expect(historyPageOf(null, { page: 2, pageSize: 20 })).toEqual({ entries: [], total: 0, page: 2, pageSize: 20 });
  });

  it("reads the documents answer: permissions, upload categories, limits, share days, generated letters", () => {
    const d = documentsOf({
      employeeId: 7,
      categories: [
        {
          key: "onboarding",
          label: "Onboarding",
          count: 1,
          items: [
            {
              key: "generated-offer",
              source: "generated",
              title: "Offer letter",
              docType: "offer_letter",
              docTypeLabel: "Offer Letter",
              generated: true,
              canShare: false,
              activeShares: 0,
              previewUrl: "/api/employees/7/offer-letter/pdf",
            },
          ],
        },
        {
          key: "employee",
          label: "Employee documents",
          count: 1,
          items: [
            {
              key: "emp-5",
              source: "employee_document",
              title: "PAN",
              fileName: "pan.pdf",
              activeShares: 2,
              status: "current",
            },
          ],
        },
      ],
      total: 2,
      hiddenCount: 3,
      permissions: { canView: true, canUpload: true, canShare: false },
      uploadCategories: [{ value: "pan_card", label: "PAN Card" }],
      limits: { maxBytes: 5242880, extensions: [".pdf", "PNG"] },
      shareDays: { default: 5, min: 1, max: 14 },
    });
    expect(
      d.items.map((i) => [i.key, i.category, i.generated, i.typeLabel, i.docType, i.activeShares, i.filename]),
    ).toEqual([
      ["generated-offer", "onboarding", true, "Offer Letter", "offer_letter", 0, null],
      ["emp-5", "employee", false, null, null, 2, "pan.pdf"],
    ]);
    expect(d).toMatchObject({
      canUpload: true,
      canShare: false,
      hiddenCount: 3,
      uploadTypes: [{ value: "pan_card", label: "PAN Card" }],
      limits: { maxBytes: 5242880, extensions: ["pdf", "png"] },
      shareDays: { default: 5, min: 1, max: 14 },
    });
  });
});
