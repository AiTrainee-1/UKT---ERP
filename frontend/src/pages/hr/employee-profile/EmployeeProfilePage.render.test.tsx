import { createElement } from "react";
import { Route } from "wouter";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  all,
  apiError,
  choose,
  click,
  installBrowserStubs,
  mount,
  must,
  press,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";
import EmployeeProfilePage from "./EmployeeProfilePage";

// The Employee Profile (/hr/employees/:id, 2026-12-01): the header, ONE row of ten tabs, per-section Edit only where the
// server allows it (only the changed fields are sent), masked / hidden sensitive sections, the salary split, and the
// Documents tab (four categories, the in-app viewer, Share with 1-30 days and Revoke, Upload / new version, History).
// The page still works on a server without the profile API (it reads the old endpoints).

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

// The shapes of backend/api/employee_profile.py + employee_documents.py (api-database-reference.md, "Employee Profile +
// Documents (2026-12-01)").

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let profileMissing: boolean;
let documentsMissing: boolean;

const EDITABLE = {
  personal: [
    "firstName",
    "lastName",
    "gender",
    "dateOfBirth",
    "bloodGroup",
    "nationality",
    "fatherName",
    "motherName",
    "photoUrl",
  ],
  contact: ["phone", "email", "address"],
  employment: [
    "employeeCode",
    "employmentType",
    "departmentId",
    "designationId",
    "branchId",
    "role",
    "joinDate",
    "reportingManagerId",
    "workstation",
    "zone",
    "staffTier",
    "probationEndDate",
    "confirmationDate",
    "biometricDeviceId",
  ],
  education: ["items"],
  experience: ["items"],
  family: ["items"],
  governmentIds: ["aadhaarNumber", "panNumber", "voterId", "passportNumber", "drivingLicence", "idProof"],
  statutory: ["pfNumber", "esiNumber", "uanNumber"],
  salary: ["salaryType", "salaryAmount", "salaryBreakup", "salaryPerShift"],
};

const HISTORY_ROWS = [
  {
    id: "chg-21",
    kind: "profile",
    section: "bank",
    sectionLabel: "Bank account",
    summary: "IFSC changed",
    changes: [{ field: "bankIfsc", label: "IFSC", old: "SBIN0000001", new: "SBIN0001234", masked: false }],
    by: "Hema",
    at: "2026-11-30T10:00:00Z",
  },
  {
    id: "log-20",
    kind: "activity",
    section: "personal",
    sectionLabel: "Personal details",
    summary: "Edit Employee form",
    changes: [{ field: "bloodGroup", label: "Blood group", old: null, new: "B+", masked: false }],
    by: "Admin",
    at: "2026-11-29T10:00:00Z",
  },
];

const PROFILE = (nationality: string | null = null) => ({
  employee: {
    id: 7,
    employeeCode: "30020",
    name: "Asha Devi",
    firstName: "Asha",
    lastName: "Devi",
    photoUrl: null,
    designationId: 9,
    designationTitle: "Tailor",
    departmentId: 3,
    departmentName: "Stitching",
    branchId: 1,
    branchName: "Tiruppur",
    unitCode: "U1",
    employmentType: "staff",
    status: "active",
    joinDate: "2023-09-15",
    isConfirmed: true,
    hod: { id: 2, name: "Ravi Kumar", employeeCode: "1002", designationTitle: "HOD" },
    reportingManager: { id: 3, name: "Selvi", employeeCode: "1003", designationTitle: "Supervisor" },
    isFactory: false,
  },
  sections: {
    personal: {
      firstName: "Asha",
      lastName: "Devi",
      fullName: "Asha Devi",
      gender: "female",
      dateOfBirth: "1995-06-01",
      age: 31,
      bloodGroup: "B+",
      nationality,
      fatherName: "Mani",
      motherName: "Lakshmi",
      photoUrl: null,
    },
    contact: {
      phone: "9876543210",
      email: "asha@example.com",
      address: "12 Mill Road, Tiruppur",
      branchAddress: "Mill Road",
    },
    emergency: { hidden: true, emergencyContact: null },
    employment: {
      employeeCode: "30020",
      employmentType: "staff",
      departmentId: 3,
      departmentName: "Stitching",
      designationId: 9,
      designationTitle: "Tailor",
      branchId: 1,
      branchName: "Tiruppur",
      unitCode: "U1",
      role: null,
      joinDate: "2023-09-15",
      reportingManagerId: 3,
      reportingManager: { id: 3, name: "Selvi", employeeCode: "1003", designationTitle: "Supervisor" },
      hod: { id: 2, name: "Ravi Kumar", employeeCode: "1002", designationTitle: "HOD" },
      workstation: null,
      zone: null,
      staffTier: null,
      probationEndDate: null,
      confirmationDate: "2024-03-15",
      isConfirmed: true,
      biometricDeviceId: "30020",
      status: "active",
      isFactory: false,
      factoryLabel: null,
      productionPayCycle: null,
      currentShift: { id: 1, name: "General" },
      shift: "General 09:00 - 17:30",
      exitDate: null,
      promotions: [
        {
          effectiveDate: "2025-04-01",
          fromDepartment: "Stitching",
          fromDesignation: "Helper",
          toDepartment: "Stitching",
          toDesignation: "Tailor",
          notes: "Good work",
          by: "Hema",
        },
      ],
    },
    education: [
      {
        id: 1,
        level: "12th",
        course: "Commerce",
        institution: "GHSS Tiruppur",
        boardUniversity: null,
        yearOfPassing: 2012,
        score: "78%",
      },
    ],
    experience: [],
    family: [
      {
        id: 4,
        name: "Meena",
        relation: "child",
        relationLabel: "Child",
        dateOfBirth: "2018-02-01",
        isInsuranceNominee: true,
        coveredUnderHealthScheme: false,
      },
    ],
    bank: { masked: true, bankName: null, bankAccount: "XXXXXX1234", bankIfsc: null },
    governmentIds: {
      aadhaarNumber: "123456789012",
      panNumber: "ABCDE1234F",
      voterId: null,
      passportNumber: null,
      drivingLicence: null,
      idProof: null,
    },
    statutory: {
      pfNumber: "TN/123",
      esiNumber: null,
      uanNumber: "100200300400",
      coEmpEnabled: false,
      tdsEnabled: false,
      tdsPercent: null,
      pfEsiCategory: "none",
    },
    salary: {
      salaryType: "monthly",
      salaryAmount: 24000,
      salaryBreakup: {
        basic: 4000,
        da: 4000,
        retainingAllowance: 4000,
        otherAllowance: 2400,
        petrolAllowance: 2400,
        hra: 2400,
        specialAllowance: 2400,
        ca: 2400,
      },
      salaryPerShift: null,
      productionPayCycle: null,
      initialSalary: 20000,
      increments: [
        { effectiveDate: "2025-04-01", previousSalary: 20000, newSalary: 24000, percent: 20, notes: null, by: "Hema" },
      ],
    },
    other: {
      hasPassword: true,
      passwordUpdatedAt: "2026-10-01T10:00:00Z",
      lastMobileLoginAt: null,
      locationTrackingEnabled: false,
      createdAt: "2023-09-15T10:00:00Z",
      updatedAt: "2026-11-30T10:00:00Z",
    },
  },
  completeness: {
    percent: 75,
    filled: 18,
    total: 24,
    missing: [
      { section: "personal", field: "nationality", label: "Nationality" },
      { section: "statutory", field: "esiNumber", label: "ESI number" },
    ],
  },
  permissions: {
    canView: {
      personal: true,
      contact: true,
      emergency: false,
      employment: true,
      education: true,
      experience: true,
      family: true,
      bank: false,
      governmentIds: true,
      statutory: true,
      salary: true,
      other: true,
      documents: true,
    },
    canEdit: {
      personal: true,
      contact: true,
      emergency: false,
      employment: true,
      education: true,
      experience: true,
      family: true,
      bank: false,
      governmentIds: true,
      statutory: true,
      salary: true,
      other: false,
      documents: true,
    },
  },
  editable: EDITABLE,
  options: {
    genders: [
      { value: "male", label: "Male" },
      { value: "female", label: "Female" },
      { value: "other", label: "Other" },
    ],
    bloodGroups: ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"],
    relations: [
      { value: "spouse", label: "Spouse" },
      { value: "child", label: "Child" },
    ],
    educationLevels: ["10th", "12th", "diploma", "ug", "pg", "other"],
    employmentTypes: [
      { value: "staff", label: "Staff" },
      { value: "production", label: "Production" },
    ],
    salaryTypes: ["monthly", "weekly"],
  },
  meta: {
    educationSource: "onboarding",
    experienceSource: "none",
    governmentIdsSource: "onboarding",
    onboardingCandidateId: 12,
    onboardingRef: "ONB-0012",
  },
  recentActivity: HISTORY_ROWS,
});

const file = (key: string) => `/api/employees/7/documents/${key}/file`;
const doc = (key: string, extra: Record<string, unknown>) => ({
  key,
  source: "employee_document",
  sourceId: 5,
  title: "Document",
  fileName: "file.pdf",
  category: "employee",
  categoryLabel: "Employee documents",
  docType: null,
  docTypeLabel: null,
  fileType: "application/pdf",
  extension: "pdf",
  size: 52000,
  uploadedAt: null,
  issuedAt: null,
  date: "2026-11-01T10:00:00Z",
  by: "Hema",
  version: 1,
  status: "current",
  generated: false,
  salaryRelated: false,
  note: null,
  previewUrl: file(key),
  downloadUrl: `${file(key)}?download=1`,
  canReplace: false,
  canShare: true,
  historyCount: 0,
  activeShares: 0,
  ...extra,
});

const DOCUMENTS = {
  employeeId: 7,
  categories: [
    {
      key: "onboarding",
      label: "Onboarding",
      count: 2,
      items: [
        doc("letter-11", {
          source: "letter",
          title: "Appointment letter",
          fileName: "appointment.pdf",
          historyCount: 2,
        }),
        doc("generated-offer", {
          source: "generated",
          title: "Offer letter",
          fileName: null,
          generated: true,
          canShare: false,
          version: null,
          previewUrl: "/api/employees/7/offer-letter/pdf",
          downloadUrl: "/api/employees/7/offer-letter/pdf",
        }),
      ],
    },
    { key: "employment", label: "Employment", count: 0, items: [] },
    {
      key: "employee",
      label: "Employee documents",
      count: 1,
      items: [
        doc("emp-5", {
          title: "Degree certificate",
          docType: "educational_certificate",
          docTypeLabel: "Educational Certificates",
          fileName: "degree.jpg",
          fileType: "image/jpeg",
          extension: "jpg",
          version: 2,
          canReplace: true,
          activeShares: 1,
        }),
      ],
    },
    { key: "exit", label: "Resignation & Exit", count: 0, items: [] },
  ],
  total: 3,
  hiddenCount: 1,
  permissions: { canView: true, canUpload: true, canShare: true },
  uploadCategories: [
    { value: "pan_card", label: "PAN Card" },
    { value: "educational_certificate", label: "Educational Certificates" },
  ],
  limits: { maxBytes: 10 * 1024 * 1024, extensions: ["pdf", "jpg", "jpeg", "png", "webp", "docx"] },
  shareDays: { default: 7, min: 1, max: 30 },
};

const DOC_HISTORY = {
  key: "emp-5",
  title: "Degree certificate",
  fileName: "degree.jpg",
  versions: [
    {
      version: 1,
      current: false,
      key: "emp-5",
      fileName: "degree-old.jpg",
      size: 90000,
      uploadedAt: "2026-10-01T10:00:00Z",
      by: "Hema",
      replacedAt: "2026-11-01T10:00:00Z",
      replacedBy: "Hema",
      fileUrl: `${file("emp-5")}?version=1`,
    },
    {
      version: 2,
      current: true,
      key: "emp-5",
      fileName: "degree.jpg",
      size: 120000,
      uploadedAt: "2026-11-01T10:00:00Z",
      by: "Hema",
      replacedAt: null,
      replacedBy: null,
      fileUrl: file("emp-5"),
    },
  ],
  views: [{ id: 1, action: "view", by: "Admin", actorType: "hr", at: "2026-11-02T10:00:00Z", ip: null, detail: null }],
  shares: [
    {
      id: 5,
      status: "active",
      days: 7,
      createdBy: "Hema",
      createdAt: "2026-11-30T10:00:00Z",
      expiresAt: "2026-12-07T10:00:00Z",
      revokedAt: null,
      revokedBy: null,
      openCount: 1,
      lastOpenedAt: "2026-11-30T12:00:00Z",
    },
  ],
  events: [
    {
      id: 3,
      action: "shared_open",
      by: null,
      actorType: "public",
      at: "2026-11-30T12:00:00Z",
      ip: "1.2.3.4",
      detail: null,
      shareId: 5,
    },
    {
      id: 2,
      action: "share",
      by: "Hema",
      actorType: "hr",
      at: "2026-11-30T10:00:00Z",
      ip: null,
      detail: null,
      shareId: 5,
    },
    { id: 1, action: "view", by: "Admin", actorType: "hr", at: "2026-11-02T10:00:00Z", ip: null, detail: null },
  ],
};

const FLAT_EMPLOYEE = {
  id: 7,
  employeeCode: "30020",
  firstName: "Asha",
  lastName: "Devi",
  name: "Asha Devi",
  departmentName: "Stitching",
  designationTitle: "Tailor",
  employmentType: "staff",
  status: "active",
  bankName: "SBI",
  bankAccount: "123456781234",
  salaryType: "monthly",
  salaryAmount: 24000,
};

beforeAll(() => {
  installBrowserStubs();
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  Object.defineProperty(navigator, "clipboard", { value: { writeText: vi.fn(async () => {}) }, configurable: true });
});

beforeEach(() => {
  calls = [];
  profileMissing = false;
  documentsMissing = false;
  h.user = null;
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit & { responseType?: string }) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : init?.body instanceof FormData ? init.body : null;
    calls.push({ method, url, body });
    const [path, query = ""] = url.split("?");
    const params = new URLSearchParams(query);
    if (init?.responseType === "blob")
      return new Blob(["x"], { type: path.includes("emp-5") ? "image/jpeg" : "application/pdf" });
    if (path === "/api/employees/7/profile" && method === "GET") {
      if (profileMissing) throw apiError(404, { error: "Not found" });
      return PROFILE();
    }
    if (path === "/api/employees/7") return FLAT_EMPLOYEE;
    if (path === "/api/employees") return [];
    if (path === "/api/employees/7/profile/history") {
      const section = params.get("section");
      const items = HISTORY_ROWS.filter((r) => !section || r.section === section);
      return {
        items,
        total: items.length,
        page: Number(params.get("page") ?? 1),
        pageSize: Number(params.get("pageSize") ?? 20),
      };
    }
    if (
      path === "/api/employees/7/profile/contact" &&
      method === "PATCH" &&
      (body as { email?: string }).email === "taken@x.com"
    )
      throw apiError(400, {
        error: "Check the highlighted fields.",
        code: "invalid",
        errors: { email: "This email is used by another employee." },
      });
    if (path === "/api/employees/7/profile/personal" && method === "PATCH")
      return {
        ok: true,
        section: "personal",
        changes: [{ field: "nationality", label: "Nationality", old: null, new: "Indian", masked: false }],
        profile: PROFILE("Indian"),
      };
    if (path.startsWith("/api/employees/7/profile/") && method === "PATCH")
      return { ok: true, section: path.split("/").pop(), changes: [], profile: PROFILE() };
    if (path === "/api/employees/7/documents" && method === "GET") {
      if (documentsMissing) throw apiError(404, null);
      return DOCUMENTS;
    }
    if (path === "/api/employees/7/documents" && method === "POST") return doc("emp-9", { title: "PAN Card" });
    if (path.endsWith("/history") && path.startsWith("/api/employees/7/documents/")) return DOC_HISTORY;
    if (path.endsWith("/share"))
      return {
        id: 9,
        status: "active",
        days: 14,
        createdBy: "Hema",
        createdAt: "2026-12-01T10:00:00Z",
        expiresAt: "2026-12-15T10:00:00Z",
        revokedAt: null,
        revokedBy: null,
        openCount: 0,
        lastOpenedAt: null,
        url: "http://hrms-api.local/api/shared-docs/tok123",
        key: "emp-5",
      };
    if (path.includes("/shares/") && method === "DELETE") return { id: 5, status: "revoked" };
    if (path.endsWith("/replace")) return doc("emp-5", { version: 3 });
    if (path === "/api/recruitment/employee-documents/7")
      return [
        {
          id: 1,
          employeeId: 7,
          category: "pan_card",
          categoryLabel: "PAN Card",
          originalFilename: "pan.pdf",
          uploadedBy: "Hema",
          uploadedAt: "2026-10-01T10:00:00Z",
          fileUrl: "/api/employee-documents/1/file",
        },
      ];
    if (path === "/api/idcard") return [];
    if (path.startsWith("/api/attendance/employee/7"))
      return { totalPresent: 18, totalAbsent: 2, summary: { onLeave: 1 } };
    if (path === "/api/leave-requests")
      return [
        { status: "approved", totalDays: 2 },
        { status: "rejected", totalDays: 5 },
      ];
    if (path === "/api/salary-records")
      return [{ id: 1, month: 10, year: 2026, type: "salary", amount: 24000, status: "paid", notes: null }];
    if (path.startsWith("/api/departments") || path.startsWith("/api/designations") || path.startsWith("/api/branches"))
      return [];
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const Page = () => createElement(Route, { path: "/hr/employees/:id", component: EmployeeProfilePage });
const open = async (search = "") => {
  mount(`/hr/employees/7${search}`, Page);
  await waitFor(() => !!q("employee-profile"), "the profile");
};
const callsTo = (method: string, start: string) => calls.filter((c) => c.method === method && c.url.startsWith(start));

describe("the profile", () => {
  it("shows the header, ONE row of ten tabs and the Overview", async () => {
    await open();
    expect(text(must("profile-name"))).toBe("Asha Devi");
    expect(text(must("profile-code"))).toBe("30020");
    expect(text(must("profile-status"))).toBe("Active");
    expect(text(must("profile-role"))).toBe("Tailor · Stitching");
    expect(text(must("profile-facts"))).toContain("HOD:Ravi Kumar");
    expect(text(must("profile-facts"))).toContain("Joined:15 Sep 2023");
    expect(document.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    expect(all("profile-tabs")[0].querySelectorAll('[role="tab"]')).toHaveLength(10);
    await waitFor(() => text(q("kpi-present-value")) === "18", "the month's figures");
    expect(text(must("kpi-working-value"))).toBe("21");
    expect(text(must("kpi-leave-value"))).toBe("2");
    expect(text(must("completeness-percent"))).toBe("75%");
    expect(text(must("completeness-missing"))).toContain("Personal: Nationality");
    const facts = text(must("overview-facts"));
    expect(facts).toContain("Confirmed on 15 Mar 2024");
    expect(facts).toContain("Selvi");
    expect(facts).toContain("9876543210"); // the mobile, from the Contact section
    // the five recent rows come with the profile (no second request)
    expect(text(must("overview-recent"))).toContain("Bank account: IFSC changed");
    expect(callsTo("GET", "/api/employees/7/profile/history")).toHaveLength(0);
    // a missing item opens its tab
    await click(must("missing-salary"));
    expect(window.location.search).toBe("?tab=salary");
    expect(q("salary-tab")).not.toBeNull();
  });

  it("edits one section: only the changed field is sent, and the answer's profile is shown at once", async () => {
    await open("?tab=personal");
    expect(text(must("field-nationality"))).toContain("Not provided");
    await click(must("edit-personal"));
    must("edit-dialog-personal");
    // the dialog offers what the server's `editable` lists, without the parents (Family tab) and with the photo
    expect(q("input-fatherName")).toBeNull();
    must("input-photoUrl");
    // nothing changed yet: Save waits
    expect((must("edit-save") as HTMLButtonElement).disabled).toBe(true);
    typeInto(must("input-nationality") as HTMLInputElement, "Indian");
    await click(must("edit-save"));
    await waitFor(() => callsTo("PATCH", "/api/employees/7/profile/").length === 1, "the save");
    expect(callsTo("PATCH", "/api/employees/7/profile/")[0]).toMatchObject({
      url: "/api/employees/7/profile/personal",
      body: { nationality: "Indian" },
    });
    await waitFor(() => !q("edit-dialog-personal"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith({ title: "Personal details saved", description: "Nationality" });
    expect(text(must("field-nationality"))).toContain("Indian");
    expect(callsTo("GET", "/api/employees/7/profile").filter((c) => c.url === "/api/employees/7/profile")).toHaveLength(
      1,
    );
  });

  it("checks a section before saving it, and shows the server's own refusal under its field", async () => {
    await open("?tab=contact");
    await click(must("edit-contact"));
    typeInto(must("input-phone") as HTMLInputElement, "");
    typeInto(must("input-email") as HTMLInputElement, "not-an-email");
    await click(must("edit-save"));
    expect(text(must("edit-dialog-contact"))).toContain("Mobile is required.");
    expect(text(must("edit-dialog-contact"))).toContain("Enter a valid email address.");
    expect(callsTo("PATCH", "/api/employees/7/profile/")).toHaveLength(0);
    typeInto(must("input-phone") as HTMLInputElement, "9876543210");
    typeInto(must("input-email") as HTMLInputElement, "taken@x.com");
    await click(must("edit-save"));
    await waitFor(
      () => text(q("edit-dialog-contact")).includes("This email is used by another employee."),
      "the refusal",
    );
    expect(text(must("edit-error"))).toContain("Check the highlighted fields.");
  });

  it("masks the bank account without its view key, hides a plain section, and offers no Edit there", async () => {
    await open("?tab=bank");
    must("section-bank-masked");
    expect(q("edit-bank")).toBeNull();
    expect(text(must("field-bankAccount"))).toContain("XXXXXX1234");
    expect(text(must("field-bankName"))).toContain("Hidden");
    // Government IDs: visible, editable, and still the onboarding form's numbers
    expect(text(must("field-aadhaarNumber"))).toContain("123456789012");
    must("edit-governmentIds");
    expect(text(must("source-onboarding"))).toContain("ONB-0012");
    unmount();
    await open("?tab=contact");
    must("section-emergency-locked");
    expect(q("edit-emergency")).toBeNull();
  });

  it("shows the salary with its 50% + 50% split, its increments and the salary history", async () => {
    await open("?tab=salary");
    const split = must("salary-split-summary");
    expect(text(split)).toContain("First portion · 50%");
    expect(text(split)).toContain("Retaining Allowance");
    expect(text(split)).toContain("₹4,000.00");
    expect(text(must("field-salaryAmount"))).toContain("₹24,000");
    expect(text(must("field-initialSalary"))).toContain("₹20,000");
    expect(text(must("salary-increments"))).toContain("₹20,000 → ₹24,000 (+20%)");
    expect(text(must("field-coEmpEnabled"))).toContain("No");
    expect(text(must("field-pfEsiCategory"))).toContain("None");
    await waitFor(() => text(q("salary-history")).includes("10/2026"), "the salary history");
  });

  it("shows the employment with its promotions and the read-only Other details", async () => {
    await open("?tab=employment");
    expect(text(must("field-reportingManager"))).toContain("Selvi · Supervisor");
    expect(text(must("field-hod"))).toContain("Ravi Kumar · HOD");
    expect(text(must("employment-promotions"))).toContain("Helper, Stitching → Tailor, Stitching");
    expect(text(must("field-hasPassword"))).toContain("Yes");
    expect(q("edit-other")).toBeNull();
    await click(must("edit-employment"));
    must("input-reportingManagerId");
    must("input-role");
  });

  it("lists the family with the parents, and education with its rows", async () => {
    await open("?tab=family");
    expect(text(must("field-fatherName"))).toContain("Mani");
    expect(text(must("family-0"))).toContain("Meena");
    expect(text(must("family-0"))).toContain("Nominee");
    await click(must("edit-parents"));
    must("edit-dialog-personal");
    must("input-fatherName");
    expect(q("input-nationality")).toBeNull();
    unmount();
    await open("?tab=education");
    expect(text(must("education-0"))).toContain("12th");
    must("section-experience-empty");
    expect(text(must("source-onboarding"))).toContain("Staff Onboarding form");
  });

  it("offers the editable sections and the full edit form in the Edit menu", async () => {
    await open();
    press(must("action-edit"), "Enter");
    await waitFor(() => !!q("edit-menu-personal"), "the menu");
    expect(q("edit-menu-bank")).toBeNull(); // the server says no
    expect(q("edit-menu-emergency")).toBeNull(); // hidden for this login
    expect(q("edit-menu-salary")).not.toBeNull();
    expect(must("edit-menu-full").getAttribute("href")).toBe("/hr/employees/7/edit");
    await click(must("edit-menu-employment"));
    expect(window.location.search).toBe("?tab=employment");
    must("edit-dialog-employment");
  });

  it("pages the History on the server and narrows it by section", async () => {
    await open("?tab=history");
    await waitFor(() => !!q("history-chg-21"), "the history");
    expect(text(must("history-chg-21"))).toContain("IFSC");
    expect(text(must("history-chg-21"))).toContain("SBIN0000001");
    expect(text(must("history-log-20"))).toContain("Blood group");
    expect(text(must("history-log-20"))).toContain("Activity log");
    expect(callsTo("GET", "/api/employees/7/profile/history")[0].url).toBe(
      "/api/employees/7/profile/history?page=1&pageSize=20",
    );
    choose('[data-testid="history-section"]', "bank");
    await waitFor(() => !q("history-log-20"), "the bank rows only");
    expect(callsTo("GET", "/api/employees/7/profile/history").at(-1)!.url).toContain("section=bank");
    expect(text(must("history-summary"))).toBe("1 change");
  });

  it("leaves out Salary & Statutory for a login whose salary and government-ID keys are hidden", async () => {
    // statutory (PF / ESI / UAN) follows the government-ID key, so hiding salary alone keeps the tab
    h.user = {
      role: "hr",
      employeeId: null,
      permissions: {
        employees: "edit",
        "employees.profile.salary": "hidden",
        "employees.profile.government_ids": "hidden",
      },
    };
    await open("?tab=salary");
    const tabs = [...all("profile-tabs")[0].querySelectorAll('[role="tab"]')].map((t) => text(t));
    expect(tabs).not.toContain("Salary");
    expect(q("salary-tab")).toBeNull();
    expect(q("overview-tab")).not.toBeNull();
  });

  it("still opens on a server without the profile API (the employee record, nothing editable)", async () => {
    profileMissing = true;
    documentsMissing = true;
    await open();
    expect(text(must("profile-name"))).toBe("Asha Devi");
    expect(q("edit-menu-personal")).toBeNull();
    unmount();
    await open("?tab=bank");
    expect(text(must("field-bankAccount"))).toContain("123456781234");
    expect(q("edit-bank")).toBeNull();
    unmount();
    await open("?tab=documents");
    await waitFor(() => !!q("doc-employee-document-1"), "the old documents list");
    must("documents-legacy");
    expect(q("documents-upload")).toBeNull();
  });
});

describe("the Documents tab", () => {
  const openDocs = async () => {
    await open("?tab=documents");
    await waitFor(() => !!q("doc-letter-11"), "the documents");
  };

  it("lists every document in the four categories, empty ones included", async () => {
    await openDocs();
    expect(all("group-onboarding")).toHaveLength(1);
    must("group-employment-empty");
    must("group-exit-empty");
    expect(text(must("group-employee"))).toContain("Employee documents");
    expect(text(must("documents-summary"))).toContain("3 documents");
    expect(text(must("documents-hidden"))).toContain("1 not shown for your role");
    expect(text(must("doc-emp-5"))).toContain("Educational Certificates · v2");
    expect(text(must("doc-emp-5"))).toContain("1 live link");
    // the generated letters are in the list: no separate Letters menu
    expect(q("documents-letters")).toBeNull();
    // the category chooser narrows the table
    choose('[data-testid="documents-category"]', "employee");
    expect(q("group-onboarding")).toBeNull();
    expect(q("doc-emp-5")).not.toBeNull();
  });

  it("previews a file in the page's own viewer, and a generated letter through its own dialog", async () => {
    await openDocs();
    await click(must("doc-letter-11-preview"));
    await waitFor(() => !!document.querySelector('[data-testid="doc-viewer"] iframe'), "the viewer");
    expect(callsTo("GET", "/api/employees/7/documents/letter-11/file")).toHaveLength(1);
    must("doc-viewer-download");
    unmount();
    await openDocs();
    expect((must("doc-generated-offer-share") as HTMLButtonElement).disabled).toBe(true);
    await click(must("doc-generated-offer-preview"));
    must("letter-dialog-offer");
  });

  it("shares a link for 7 days by default or the days chosen, copies it, and revokes a live one", async () => {
    await openDocs();
    await click(must("doc-emp-5-share"));
    must("share-dialog");
    expect((must("share-days") as HTMLSelectElement).value).toBe("7");
    expect((must("share-days") as HTMLSelectElement).options).toHaveLength(30);
    choose('[data-testid="share-days"]', "14");
    await click(must("share-create"));
    await waitFor(() => !!q("share-url"), "the link");
    expect(callsTo("POST", "/api/employees/7/documents/emp-5/share")[0].body).toEqual({ days: 14 });
    expect((must("share-url") as HTMLInputElement).value).toBe("http://hrms-api.local/api/shared-docs/tok123");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("http://hrms-api.local/api/shared-docs/tok123");
    await waitFor(() => h.toast.mock.calls.some(([t]) => t.title === "Link copied"), "the copy");
    await waitFor(() => !!q("share-revoke-5"), "the live links");
    await click(must("share-revoke-5"));
    await waitFor(() => callsTo("DELETE", "/api/employees/7/documents/emp-5/shares/5").length === 1, "the revoke");
  });

  it("uploads a checked file under its category, and a new version only where it is allowed", async () => {
    await openDocs();
    expect(q("doc-letter-11-replace")).toBeNull();
    must("doc-emp-5-replace");
    await click(must("documents-upload"));
    await click(must("upload-save"));
    expect(text(must("upload-dialog"))).toContain("Choose a file.");
    const input = must("upload-file") as HTMLInputElement;
    expect(input.accept).toBe(".pdf,.jpg,.jpeg,.png,.webp,.docx");
    const pdf = new File(["%PDF"], "pan.pdf", { type: "application/pdf" });
    Object.defineProperty(input, "files", { value: [pdf], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    choose('[data-testid="upload-type"]', "pan_card");
    await click(must("upload-save"));
    await waitFor(() => callsTo("POST", "/api/employees/7/documents").length === 1, "the upload");
    const form = callsTo("POST", "/api/employees/7/documents")[0].body as FormData;
    expect(form.get("category")).toBe("pan_card");
    expect((form.get("file") as File).name).toBe("pan.pdf");
  });

  it("shows a document's versions (each downloadable) and its activity log", async () => {
    await openDocs();
    await click(must("doc-emp-5-history"));
    await waitFor(() => !!q("version-2"), "the versions");
    expect(text(must("version-2"))).toContain("Current");
    must("version-1");
    const activity = text(must("doc-activity"));
    expect(activity).toContain("Viewed by Admin");
    expect(activity).toContain("Opened through a shared link");
    expect(activity).toContain("Shared by Hema for 7 days");
    await click(must("version-1-download"));
    await waitFor(
      () => callsTo("GET", "/api/employees/7/documents/emp-5/file?version=1&download=1").length === 1,
      "the old version's download",
    );
  });
});
