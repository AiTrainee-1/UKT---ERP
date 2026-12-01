import { describe, expect, it } from "vitest";
import {
  PROFILE_TABS,
  acceptOf,
  dialogFields,
  toOptions,
  withOptions,
  SECTION_FIELDS,
  absoluteUrl,
  ageOn,
  categoryOf,
  changedValues,
  clampShareDays,
  displayValue,
  editableFields,
  extraFields,
  fieldsFor,
  fileKind,
  formToRows,
  formatBytes,
  formatDate,
  humanize,
  initialForm,
  isMasked,
  missingByTab,
  parseTab,
  previewable,
  rawOf,
  rowsToForm,
  rupees,
  serviceLength,
  tabOfSection,
  uploadProblem,
  validateForm,
  validateRows,
  visibleTabs,
  writeKeyOf,
  type FieldDef,
} from "./logic";

const field = (section: keyof typeof SECTION_FIELDS, key: string): FieldDef =>
  SECTION_FIELDS[section].find((f) => f.key === key)!;

describe("tabs", () => {
  it("has ten tabs in the owner's order, and an unknown ?tab= opens the Overview", () => {
    expect(PROFILE_TABS).toEqual([
      "overview",
      "personal",
      "contact",
      "employment",
      "education",
      "family",
      "bank",
      "salary",
      "documents",
      "history",
    ]);
    expect(parseTab("Documents")).toBe("documents");
    expect(parseTab("nope")).toBe("overview");
    expect(parseTab(null)).toBe("overview");
  });

  it("leaves out a tab whose every key is hidden, never Overview or History", () => {
    const hidden = new Set(["employees.profile.salary", "employees.profile.documents"]);
    const tabs = () => visibleTabs((k) => (hidden.has(k) ? "hidden" : "view"));
    // Salary & Statutory stays for the statutory numbers (the government_ids key's), Documents goes
    expect(tabs()).toContain("salary");
    expect(tabs()).not.toContain("documents");
    hidden.add("employees.profile.government_ids");
    expect(tabs()).not.toContain("salary");
    // Bank & IDs stays while the bank key is visible, goes when both of its keys are hidden
    expect(tabs()).toContain("bank");
    hidden.add("employees.profile.bank");
    expect(tabs()).not.toContain("bank");
    expect(visibleTabs(() => "hidden")).toEqual(["overview", "history"]);
  });

  it("finds the tab of a section", () => {
    expect(tabOfSection("emergency")).toBe("contact");
    expect(tabOfSection("governmentIds")).toBe("bank");
    expect(tabOfSection("statutory")).toBe("salary");
    expect(tabOfSection("experience")).toBe("education");
    expect(tabOfSection("other")).toBe("employment");
    expect(tabOfSection("documents")).toBe("documents");
    expect(tabOfSection("unknown")).toBeNull();
  });
});

describe("fields of a section", () => {
  it("draws the core fields and every catalogue field the server sent, by key or alias", () => {
    const keys = fieldsFor("bank", { accountHolder: "Asha", ifsc: "SBIN0001234" }).map((f) => f.key);
    expect(keys).toEqual(["accountHolder", "bankName", "bankAccount", "bankIfsc"]);
    expect(fieldsFor("bank", null).map((f) => f.key)).toEqual(["bankName", "bankAccount", "bankIfsc"]);
    expect(rawOf(field("bank", "bankIfsc"), { ifsc: "SBIN0001234" })).toBe("SBIN0001234");
    expect(rawOf(field("employment", "departmentName"), { department: { id: 2, name: "Stores" } })).toEqual({
      id: 2,
      name: "Stores",
    });
  });

  it("shows unknown scalar keys read-only with a readable label, never ids or objects", () => {
    const extra = extraFields("personal", {
      firstName: "Asha",
      caste: "OC",
      departmentId: 4,
      nested: { a: 1 },
      photoUrl: "x",
    });
    expect(extra.map((f) => [f.key, f.label, f.readOnly])).toEqual([["caste", "Caste", true]]);
    expect(humanize("aadhaar_number")).toBe("Aadhaar number");
    expect(humanize("uanNumber")).toBe("Uan number");
  });

  it("writes in the server's own spelling", () => {
    expect(writeKeyOf(field("bank", "bankIfsc"), { ifsc: "x" })).toBe("ifsc");
    expect(writeKeyOf(field("bank", "bankIfsc"), { bankIfsc: "x" })).toBe("bankIfsc");
    expect(writeKeyOf(field("employment", "departmentName"), { departmentName: "Stores" })).toBe("departmentId");
  });
});

describe("showing a value", () => {
  const today = "2026-12-01";
  it("reads dates, the age, the length of service, money, choices and switches", () => {
    expect(formatDate("2024-03-12")).toBe("12 Mar 2024");
    expect(formatDate("2024-13-12")).toBeNull();
    expect(displayValue(field("personal", "dateOfBirth"), "1990-12-02", today)).toBe("2 Dec 1990 (35 years)");
    expect(displayValue(field("employment", "joinDate"), "2023-09-15", today)).toBe("15 Sep 2023 · 3 years 2 months");
    expect(displayValue(field("salary", "salaryAmount"), 125000, today)).toBe("₹1,25,000");
    expect(displayValue(field("salary", "salaryAmount"), "312.5", today)).toBe("₹312.50");
    expect(displayValue(field("personal", "gender"), "female", today)).toBe("Female");
    expect(displayValue(field("statutory", "coEmpEnabled"), false, today)).toBe("No");
    expect(
      displayValue(field("employment", "reportingManager"), { name: "Ravi", designationTitle: "HOD" }, today),
    ).toBe("Ravi · HOD");
  });

  it("says nothing (Not provided) for empty values and keeps a masked one as sent", () => {
    expect(displayValue(field("personal", "nationality"), "  ", today)).toBeNull();
    expect(displayValue(field("personal", "nationality"), null, today)).toBeNull();
    expect(isMasked("XXXX XXXX 1234")).toBe(true);
    expect(isMasked("••••5678")).toBe(true);
    expect(isMasked("SBIN0001234")).toBe(false);
    expect(displayValue(field("bank", "bankAccount"), "XXXXXX1234", today)).toBe("XXXXXX1234");
  });

  it("counts age and service from the calendar", () => {
    expect(ageOn("2000-12-02", "2026-12-01")).toBe(25);
    expect(ageOn("2000-12-01", "2026-12-01")).toBe(26);
    expect(serviceLength("2026-11-20", "2026-12-01")).toBe("Less than a month");
    expect(serviceLength("2025-12-01", "2026-12-01")).toBe("1 year");
    expect(serviceLength("2027-01-01", "2026-12-01")).toBe("Not joined yet");
    expect(rupees("abc")).toBeNull();
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(3.2 * 1024 * 1024)).toBe("3.2 MB");
    expect(formatBytes(0)).toBeNull();
  });
});

describe("editing a section", () => {
  const bank = SECTION_FIELDS.bank;

  it("sends only what changed, typed, and keeps a masked number left blank", () => {
    const data = { bankName: "SBI", bankAccount: "XXXXXX1234", bankIfsc: "SBIN0001234" };
    const initial = initialForm(bank, data);
    expect(initial.bankAccount).toBe(""); // masked: starts empty
    expect(changedValues(bank, initial, { ...initial }, data)).toEqual({});
    expect(changedValues(bank, initial, { ...initial, bankIfsc: "hdfc0000123" }, data)).toEqual({
      bankIfsc: "HDFC0000123",
    });
    expect(changedValues(bank, initial, { ...initial, bankName: "" }, data)).toEqual({ bankName: null });
    expect(changedValues(bank, initial, { ...initial, bankAccount: "123456789" }, data)).toEqual({
      bankAccount: "123456789",
    });
  });

  it("sends ids and amounts as numbers and switches as booleans", () => {
    const fields = SECTION_FIELDS.employment.filter((f) => ["departmentName", "joinDate"].includes(f.key));
    const data = { departmentId: 3, departmentName: "Stores", joinDate: "2024-01-05T00:00:00" };
    const initial = initialForm(fields, data);
    expect(initial).toEqual({ departmentId: "3", joinDate: "2024-01-05" });
    expect(changedValues(fields, initial, { departmentId: "7", joinDate: "2024-01-05" }, data)).toEqual({
      departmentId: 7,
    });
    const flag: FieldDef[] = [{ key: "isInsuranceNominee", label: "Nominee", kind: "bool" }];
    expect(changedValues(flag, { isInsuranceNominee: "false" }, { isInsuranceNominee: "true" })).toEqual({
      isInsuranceNominee: true,
    });
  });

  it("never offers a read-only field", () => {
    expect(editableFields(SECTION_FIELDS.employment).some((f) => f.key === "status")).toBe(false);
    expect(editableFields(SECTION_FIELDS.statutory).map((f) => f.key)).toEqual(["pfNumber", "esiNumber", "uanNumber"]);
  });

  it("checks required fields and the formats of numbers people read out", () => {
    const contact = SECTION_FIELDS.contact;
    expect(validateForm(contact, { phone: "", email: "x@y" })).toEqual({
      phone: "Mobile is required.",
      email: "Enter a valid email address.",
    });
    expect(validateForm(contact, { phone: "+91 98765 43210", email: "a@b.in" })).toEqual({});
    expect(validateForm(bank, { bankIfsc: "SBIN1234", bankAccount: "12ab" })).toEqual({
      bankIfsc: "IFSC is 11 characters, e.g. SBIN0001234.",
      bankAccount: "Account number is 6 to 20 digits.",
    });
    const ids = SECTION_FIELDS.governmentIds;
    expect(validateForm(ids, { aadhaarNumber: "1234 5678 9012", panNumber: "abcde1234f" })).toEqual({});
    expect(validateForm(ids, { aadhaarNumber: "1234", panNumber: "ABC" })).toEqual({
      aadhaarNumber: "Aadhaar has 12 digits.",
      panNumber: "PAN looks like ABCDE1234F.",
    });
  });
});

describe("list sections", () => {
  it("round-trips rows with their ids and drops empty ones", () => {
    const form = rowsToForm("family", [
      { id: 5, name: "Meena", relation: "spouse", isInsuranceNominee: true, coveredUnderHealthScheme: false },
    ]);
    expect(form[0].id).toBe("5");
    const rows = formToRows("family", [...form, { name: "", relation: "", isInsuranceNominee: "false" }]);
    expect(rows).toEqual([
      {
        id: 5,
        name: "Meena",
        relation: "spouse",
        dateOfBirth: null,
        isInsuranceNominee: true,
        coveredUnderHealthScheme: false,
      },
    ]);
  });

  it("checks each filled row (required, year, an end before the start)", () => {
    expect(validateRows("education", [{ level: "", yearOfPassing: "99" }, { level: "" }])).toEqual({
      0: {
        level: "Level is required.",
        yearOfPassing: "Enter a year like 2018.",
        course: "Enter the course or the institution.",
      },
    });
    expect(validateRows("experience", [{ company: "Acme", fromDate: "2024-05-01", toDate: "2023-01-01" }])).toEqual({
      0: { toDate: "The end date is before the start date." },
    });
  });
});

describe("documents", () => {
  it("files a server's category, in its own words, under one of the four", () => {
    expect(categoryOf("onboarding")).toBe("onboarding");
    expect(categoryOf("Employment")).toBe("employment");
    expect(categoryOf("employee_documents")).toBe("employee");
    expect(categoryOf("Employee documents")).toBe("employee");
    expect(categoryOf("Resignation & Exit")).toBe("exit");
    expect(categoryOf("resignation_exit")).toBe("exit");
    expect(categoryOf("misc")).toBe("other");
    expect(categoryOf(null)).toBe("other");
  });

  it("knows the kind of a file and what the page can show itself", () => {
    expect(fileKind("application/pdf")).toBe("pdf");
    expect(fileKind(null, "scan.JPEG")).toBe("image");
    expect(fileKind("", "letter.docx")).toBe("word");
    expect(fileKind("", "data.xlsx")).toBe("sheet");
    expect(previewable("image")).toBe(true);
    expect(previewable("word")).toBe(false);
  });

  it("refuses the wrong type, an empty file and one over 10 MB", () => {
    expect(uploadProblem(null)).toBe("Choose a file.");
    expect(uploadProblem({ name: "a.exe", size: 10 })).toBe("Only PDF, JPG, JPEG, PNG, WEBP, DOCX files.");
    // the server's own limits when it gives them
    const limits = { maxBytes: 5 * 1024 * 1024, extensions: ["pdf", "png"] };
    expect(uploadProblem({ name: "a.jpg", size: 10 }, limits)).toBe("Only PDF, PNG files.");
    expect(uploadProblem({ name: "a.png", size: 6 * 1024 * 1024 }, limits)).toBe("The file is larger than 5 MB.");
    expect(acceptOf(limits.extensions)).toBe(".pdf,.png");
    expect(acceptOf(null)).toBe(".pdf,.jpg,.jpeg,.png,.webp,.docx");
    expect(uploadProblem({ name: "a.pdf", size: 11 * 1024 * 1024 })).toBe("The file is larger than 10 MB.");
    expect(uploadProblem({ name: "a.pdf", size: 0 })).toBe("The file is empty.");
    expect(uploadProblem({ name: "a.webp", size: 10 })).toBeNull();
  });

  it("keeps a share link between 1 and 30 days, 7 by default", () => {
    expect(clampShareDays(undefined)).toBe(7);
    expect(clampShareDays("abc")).toBe(7);
    expect(clampShareDays(0)).toBe(7);
    expect(clampShareDays(45)).toBe(30);
    expect(clampShareDays("14")).toBe(14);
    expect(clampShareDays(1.4)).toBe(1);
  });

  it("makes a returned link whole", () => {
    expect(absoluteUrl("/api/shared-docs/abc", "", "http://hrms.local")).toBe("http://hrms.local/api/shared-docs/abc");
    expect(absoluteUrl("/api/shared-docs/abc", "https://api.x.com/", "http://hrms.local")).toBe(
      "https://api.x.com/api/shared-docs/abc",
    );
    expect(absoluteUrl("https://x.com/s/1", "", "http://y")).toBe("https://x.com/s/1");
  });
});

it("groups what is missing by the tab that holds it", () => {
  expect(
    missingByTab([
      { section: "bank", field: "bankIfsc", label: "IFSC" },
      { section: "personal", field: "bloodGroup", label: "Blood group" },
      { section: "bank", field: "bankName", label: "Bank" },
      { section: null, field: "x", label: "Something" },
    ]),
  ).toEqual([
    { tab: "personal", labels: ["Blood group", "Something"] },
    { tab: "bank", labels: ["IFSC", "Bank"] },
  ]);
});

describe("the server's editable fields and choices", () => {
  it("offers exactly the fields `editable` lists, in the catalogue's order, the unknown ones as text", () => {
    const fields = dialogFields("employment", { departmentName: "Stores" }, [
      "employeeCode",
      "departmentId",
      "reportingManagerId",
      "role",
      "newThing",
    ]);
    expect(fields.map((f) => [f.key, f.editKey ?? null, f.kind])).toEqual([
      ["employeeCode", null, "text"],
      ["departmentName", "departmentId", "department"],
      ["reportingManager", "reportingManagerId", "employee"],
      ["role", null, "text"],
      ["newThing", null, "text"],
    ]);
    // the salary split and list rows are their own dialogs'
    expect(dialogFields("salary", {}, ["salaryType", "salaryBreakup"]).map((f) => f.key)).toEqual(["salaryType"]);
    // the photo is edited in the Personal dialog, never drawn on the card
    expect(dialogFields("personal", {}, ["photoUrl"]).map((f) => f.kind)).toEqual(["photo"]);
    expect(fieldsFor("personal", { photoUrl: "x" }).some((f) => f.key === "photoUrl")).toBe(false);
  });

  it("takes the dropdown choices from the server's options", () => {
    expect(toOptions(["ug", "B+"], [{ value: "ug", label: "Degree (UG)" }])).toEqual([
      { value: "ug", label: "Degree (UG)" },
      { value: "B+", label: "B+" },
    ]);
    const [gender] = withOptions(
      SECTION_FIELDS.personal.filter((f) => f.key === "gender"),
      {
        genders: [{ value: "f", label: "Female" }],
      },
    );
    expect(gender.options).toEqual([{ value: "f", label: "Female" }]);
    expect(withOptions(SECTION_FIELDS.personal, null)).toBe(SECTION_FIELDS.personal);
  });

  it("sends the reporting manager as an id and reads date-times", () => {
    const [manager] = dialogFields("employment", null, ["reportingManagerId"]);
    expect(changedValues([manager], { reportingManagerId: "3" }, { reportingManagerId: "8" })).toEqual({
      reportingManagerId: 8,
    });
    const created = SECTION_FIELDS.other.find((f) => f.key === "createdAt")!;
    expect(displayValue(created, "not a date", "2026-12-01")).toBe("—");
  });
});
