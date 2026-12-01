import { describe, expect, it } from "vitest";
import { ApiError } from "../custom-fetch";
import {
  changeKindOf,
  fieldTypeOf,
  formsErrorCode,
  formsErrorText,
  formsFieldErrors,
  listOf,
  optionsOf,
  pagedOf,
  readApply,
  readAudience,
  readCatalog,
  readEmployee,
  readForm,
  readIdentify,
  readPublicInfo,
  readStats,
  readSubmission,
  readSubmissionRow,
  readValidation,
  readValue,
  statusVerb,
  apiFileUrl,
  formsAttemptsLeft,
  formsServerText,
} from "./forms";

// The Forms module's readers: the backend was built in parallel, so each reader takes the camelCase shape of the
// contract, the snake_case one, and the usual list / page wrappers, and never invents a value.

const apiError = (status: number, body: unknown) =>
  new ApiError(new Response(JSON.stringify(body), { status }), body, { method: "POST", url: "/x" });

describe("lists and pages", () => {
  it("reads a list as an array or wrapped", () => {
    expect(listOf([1, 2])).toEqual([1, 2]);
    expect(listOf({ results: [1] })).toEqual([1]);
    expect(listOf({ items: [2] })).toEqual([2]);
    expect(listOf({ forms: [3] })).toEqual([3]);
    expect(listOf(null)).toEqual([]);
    expect(listOf("x")).toEqual([]);
  });

  it("reads a page with its total, or the rows' length", () => {
    const p = pagedOf({ results: [{ id: 1 }], count: 40, page: 2, pageSize: 10 }, (r) => r, 1, 25);
    expect(p).toEqual({ items: [{ id: 1 }], total: 40, page: 2, pageSize: 10 });
    const q = pagedOf([{ id: 1 }, { id: 2 }], (r) => r, 3, 25);
    expect(q.total).toBe(2);
    expect(q.page).toBe(3);
    expect(pagedOf({ items: [], total: "7", page_size: 50 }, (r) => r).pageSize).toBe(50);
  });
});

describe("small readers", () => {
  it("cleans options from arrays, objects and text", () => {
    expect(optionsOf(["A", " B ", "A", ""])).toEqual(["A", "B"]);
    expect(optionsOf([{ label: "X" }, { value: "Y" }])).toEqual(["X", "Y"]);
    expect(optionsOf("One, Two\nThree")).toEqual(["One", "Two", "Three"]);
    expect(optionsOf(undefined)).toEqual([]);
  });

  it("maps field types and their aliases", () => {
    expect(fieldTypeOf("multi_checkbox")).toBe("multi_checkbox");
    expect(fieldTypeOf("choice")).toBe("dropdown");
    expect(fieldTypeOf("bool")).toBe("checkbox");
    expect(fieldTypeOf("integer")).toBe("number");
    expect(fieldTypeOf("tel")).toBe("phone");
    expect(fieldTypeOf("image")).toBe("file");
    expect(fieldTypeOf("long_text")).toBe("textarea");
    expect(fieldTypeOf("whatever")).toBe("text");
    expect(fieldTypeOf(undefined)).toBe("text");
  });

  it("reads the validation in either spelling", () => {
    expect(readValidation({ min: "1", max: 9, min_length: 2, maxLength: "8", pattern: "^a", message: "m" })).toEqual({
      min: 1,
      max: 9,
      minLength: 2,
      maxLength: 8,
      regex: "^a",
      regexMessage: "m",
    });
    expect(readValidation(null)).toEqual({
      min: null,
      max: null,
      minLength: null,
      maxLength: null,
      regex: null,
      regexMessage: null,
    });
  });

  it("says the status verb the server reads", () => {
    expect(statusVerb("closed")).toBe("close");
    expect(statusVerb("open")).toBe("open");
    expect(statusVerb("draft")).toBe("draft");
  });
});

describe("a form", () => {
  it("reads the contract's shape", () => {
    const f = readForm({
      id: 3,
      title: "Master",
      kind: "master_data",
      mode: "verify_existing",
      status: "open",
      enabled: false,
      opensAt: "2026-12-01T00:00:00Z",
      audience: { mode: "filters", employmentType: "staff", branchIds: [1], departmentIds: [{ id: 4 }] },
      token: "abc",
      sections: [
        {
          id: 2,
          title: "B",
          order: 1,
          fields: [
            { id: 9, label: "Two", order: 1 },
            { id: 8, label: "One", order: 0 },
          ],
        },
        { id: 1, title: "A", order: 0, fields: [] },
      ],
      stats: { submitted: 4, pending: 1, partially_approved: 2 },
      createdBy: { id: 1, name: "Asha" },
    });
    expect(f.kind).toBe("master_data");
    expect(f.mode).toBe("verify_existing");
    expect(f.status).toBe("open");
    expect(f.enabled).toBe(false);
    expect(f.sections.map((s) => s.title)).toEqual(["A", "B"]);
    expect(f.sections[1].fields.map((x) => x.label)).toEqual(["One", "Two"]);
    expect(f.fieldCount).toBe(2);
    expect(f.audience).toEqual({
      mode: "filters",
      employmentType: "staff",
      branchIds: [1],
      departmentIds: [4],
      employeeIds: [],
    });
    expect(f.stats?.partiallyApproved).toBe(2);
    expect(f.stats?.approved).toBeNull();
    expect(f.createdBy?.name).toBe("Asha");
  });

  it("reads snake_case and fills sensible defaults", () => {
    const f = readForm({
      id: "5",
      kind: "custom",
      master_data_mode: "missing_only",
      status: "weird",
      opens_at: null,
      closes_at: "2026-12-31",
      allow_resubmit_while_pending: true,
      slug: "tok",
      public_url: "/f/tok",
      field_count: 12,
      counts: { not_responded: 3 },
      updated_by: "Ravi",
    });
    expect(f.id).toBe(5);
    expect(f.mode).toBe("missing_only");
    expect(f.status).toBe("draft");
    expect(f.enabled).toBe(true);
    expect(f.closesAt).toBe("2026-12-31");
    expect(f.allowResubmitWhilePending).toBe(true);
    expect(f.token).toBe("tok");
    expect(f.publicUrl).toBe("/f/tok");
    expect(f.fieldCount).toBe(12);
    expect(f.stats?.notResponded).toBe(3);
    expect(f.updatedBy).toEqual({ id: null, name: "Ravi" });
    expect(readForm({ kind: "custom" }).mode).toBe("custom_fields");
    expect(readForm({ kind: "master_data" }).mode).toBe("missing_only");
  });

  it("works out the audience's mode when the server did not name it", () => {
    expect(readAudience({ employee_ids: [1, 2] }).mode).toBe("selected");
    expect(readAudience({ filters: { employmentType: "production", branchIds: [3] } })).toEqual({
      mode: "filters",
      employmentType: "production",
      branchIds: [3],
      departmentIds: [],
      employeeIds: [],
    });
    expect(readAudience({ filters: { department_ids: [7] } }).departmentIds).toEqual([7]);
    expect(readAudience({}).mode).toBe("all");
    expect(readAudience({ type: "all_active" }).mode).toBe("all");
    expect(readAudience({ kind: "employees", employees: [{ id: 5 }] })).toMatchObject({
      mode: "selected",
      employeeIds: [5],
    });
    expect(readAudience({ mode: "filter", employmentType: "other" }).employmentType).toBe("");
  });

  it("reads the stats only from an object", () => {
    expect(readStats(null)).toBeNull();
    expect(
      readStats({ audience_count: "10", total_submissions: 4, correction_requested: 1, applied: 2 }),
    ).toMatchObject({
      audience: 10,
      submitted: 4,
      correctionRequested: 1,
      applied: 2,
    });
  });
});

describe("the field catalog", () => {
  it("reads {fields, sections} with declared section labels", () => {
    const c = readCatalog({
      sections: [{ key: "bank", label: "Bank details" }],
      fields: [
        { key: "bankAccount", label: "Account number", section: "bank", type: "text", sensitive: true },
        { key: "designation", label: "Designation", section: "employment", employee_editable: false },
        { label: "no key" },
      ],
    });
    expect(c.fields.map((f) => f.key)).toEqual(["bankAccount", "designation"]);
    expect(c.fields[0]).toMatchObject({ sensitive: true, employeeEditable: true, sectionLabel: "Bank details" });
    expect(c.fields[1]).toMatchObject({ employeeEditable: false, sectionLabel: "Employment" });
    expect(c.sections).toEqual([{ key: "bank", label: "Bank details" }]);
  });

  it("reads a bare array and makes the sections from it", () => {
    const c = readCatalog([
      { key: "bloodGroup", section: "personal", type: "choice", choices: ["A+", "O+"] },
      { key: "city", section: "address" },
    ]);
    expect(c.fields[0]).toMatchObject({ label: "bloodGroup", type: "dropdown", choices: ["A+", "O+"] });
    expect(c.sections).toEqual([
      { key: "personal", label: "Personal" },
      { key: "address", label: "Address" },
    ]);
  });
});

describe("submissions", () => {
  it("reads a row with the employee as an object or flat", () => {
    const a = readSubmissionRow({
      id: 1,
      form: { id: 3, title: "Master" },
      employee: { id: 7, first_name: "Arun", last_name: "Kumar", employee_code: "30020", department_name: "Cutting" },
      status: "partially_approved",
      version: 2,
      changes: 3,
      reviewed_by: { name: "Asha" },
    });
    expect(a).toMatchObject({
      formId: 3,
      formTitle: "Master",
      status: "partially_approved",
      version: 2,
      changedCount: 3,
    });
    expect(a.employee).toMatchObject({ id: 7, name: "Arun Kumar", code: "30020", department: "Cutting" });
    expect(a.reviewedBy?.name).toBe("Asha");
    const b = readSubmissionRow({ id: 2, employeeId: 8, employeeName: "Meena", employeeCode: "31", status: "nope" });
    expect(b.employee).toMatchObject({ id: 8, name: "Meena", code: "31" });
    expect(b.status).toBe("pending");
    expect(b.version).toBe(1);
  });

  it("reads the values, the history and the correction", () => {
    const s = readSubmission({
      id: 4,
      status: "correction_requested",
      correction: { remark: "Fix IFSC", fieldIds: [11] },
      form: { mode: "verify_existing" },
      values: [
        { fieldId: 10, label: "Phone", existing: "", new: "9876543210", mapping: "phone" },
        { field: { id: 11, label: "IFSC", mapping: "ifsc" }, existing_value: "SBIN0001", new_value: "SBIN0002" },
        { field_id: 12, label: "T-shirt size", new: "L", changeKind: "custom", decision: "approved" },
        { fieldId: 13, label: "Account", existing: "XXXX1234", new: "XXXX9876", mapping: "acc", masked: true },
        { fieldId: 14, label: "City", existing: "Tiruppur", new: "Tiruppur", mapping: "city" },
      ],
      decisions: [{ created_at: "2026-12-01T10:00:00Z", actor: { name: "Asha" }, event: "approved", remark: "ok" }],
    });
    expect(s.values.map((v) => v.changeKind)).toEqual(["added", "modified", "custom", "modified", "same"]);
    expect(s.values[1]).toMatchObject({ fieldId: 11, label: "IFSC", mapping: "ifsc", existing: "SBIN0001" });
    expect(s.values[2].decision).toBe("approved");
    expect(s.values[3].sensitive).toBe(true);
    expect(s.history[0]).toEqual({ at: "2026-12-01T10:00:00Z", by: "Asha", action: "approved", detail: "ok" });
    expect(s.correctionRemark).toBe("Fix IFSC");
    expect(s.correctionFieldIds).toEqual([11]);
    expect(s.formMode).toBe("verify_existing");
    expect(readSubmission({ id: 1 }).formMode).toBeNull();
  });

  it("works out the change kind when it was not sent", () => {
    expect(changeKindOf(null, "x", null)).toBe("custom");
    expect(changeKindOf(null, "x", "k")).toBe("added");
    expect(changeKindOf("", "", "k")).toBe("same");
    expect(changeKindOf("a", "a", "k")).toBe("same");
    expect(changeKindOf("a", "", "k")).toBe("same");
    expect(changeKindOf("a", "b", "k")).toBe("modified");
  });

  it("reads the apply answer (dry run or real)", () => {
    const r = readApply({
      changes: [{ field_id: 10, label: "Phone", from: null, to: "98" }],
      applied_count: 1,
      status: "applied",
      message: "Done",
    });
    expect(r).toEqual({
      items: [{ fieldId: 10, label: "Phone", mapping: null, old: null, new: "98", custom: false }],
      skipped: [],
      applied: 1,
      status: "applied",
      message: "Done",
    });
    expect(readApply([{ fieldId: 1, old: "a", new: "b" }]).applied).toBe(1);
    expect(readApply({ status: "odd" }).status).toBeNull();
  });

  it("reads an employee with a photo and a unit", () => {
    expect(readEmployee({ id: 1, name: "X", photo: "/p.jpg", unit: "U1", phone: "9" })).toMatchObject({
      photoUrl: "/p.jpg",
      branch: "U1",
      phone: "9",
    });
  });
});

describe("the public link", () => {
  it("reads the form's facts, closed or open", () => {
    expect(
      readPublicInfo({ title: "T", open: false, closed_message: "Ask HR", company: { name: "UKT", logo: "/l" } }),
    ).toEqual({
      title: "T",
      description: "",
      open: false,
      closedMessage: "Ask HR",
      company: { name: "UKT", logoUrl: "/l" },
      closesAt: null,
    });
    expect(readPublicInfo({}).open).toBe(true);
    expect(readPublicInfo({}).company).toBeNull();
  });

  it("reads flat fields, or fields grouped as sections, and the previous submission", () => {
    const flat = readIdentify({
      session: "s1",
      employee: { name: "Arun", code: "30020" },
      mode: "verify_existing",
      fields: [{ id: 1, label: "Phone", section: "Contact", existing: "98", sensitive: false, mapping: "phone" }],
      previous: {
        status: "correction_requested",
        remark: "Fix",
        correction_field_ids: [1],
        field_remarks: { 1: "wrong" },
      },
    });
    expect(flat.session).toBe("s1");
    expect(flat.fields[0]).toMatchObject({ id: 1, section: "Contact", existing: "98", mapped: true });
    expect(flat.previous).toMatchObject({ status: "correction_requested", remark: "Fix", correctionFieldIds: [1] });
    expect(flat.previous?.fieldRemarks).toEqual({ 1: "wrong" });
    expect(flat.canSubmit).toBe(true);

    const grouped = readIdentify({
      sessionToken: "s2",
      can_submit: false,
      sections: [
        { title: "Bank", description: "Your salary account", fields: [{ field_id: 5, label: "IFSC", existing: " " }] },
      ],
      previous: { status: "pending", remarks: [{ fieldId: 5, remark: "check" }] },
    });
    expect(grouped.session).toBe("s2");
    expect(grouped.canSubmit).toBe(false);
    expect(grouped.mode).toBe("custom_fields");
    expect(grouped.fields[0]).toMatchObject({ id: 5, section: "Bank", sectionDescription: "Your salary account" });
    expect(grouped.fields[0].existing).toBeNull();
    expect(grouped.previous?.fieldRemarks).toEqual({ 5: "check" });
    expect(readIdentify({}).previous).toBeNull();
  });
});

describe("refusals", () => {
  it("gives the server's sentence, else a fallback", () => {
    expect(formsErrorText(apiError(400, { error: "No title" }), "f")).toBe("No title");
    expect(formsErrorText(apiError(400, { detail: "Bad" }), "f")).toBe("Bad");
    expect(formsErrorText(apiError(403, {}), "f")).toBe("Your role may not do this.");
    expect(formsErrorText(apiError(429, {}), "f")).toContain("Too many tries");
    expect(formsErrorText(apiError(500, {}), "f")).toBe("f");
    expect(formsErrorText(new Error("x"), "f")).toBe("f");
  });

  it("gives the machine code and the per-field problems", () => {
    expect(formsErrorCode(apiError(401, { code: "session_expired" }))).toBe("session_expired");
    expect(formsErrorCode(apiError(401, {}))).toBeNull();
    expect(formsErrorCode("x")).toBeNull();
    expect(formsFieldErrors(apiError(400, { errors: { 5: ["Too long", "really"], 6: "" } }))).toEqual({
      5: "Too long really",
    });
    expect(formsFieldErrors(apiError(400, { errors: [{ fieldId: 7, message: "Bad file" }, { x: 1 }] }))).toEqual({
      7: "Bad file",
    });
    expect(formsFieldErrors(new Error("x"))).toEqual({});
  });
});

// The shapes of the real backend (api/forms_module, 2026-12-01), as its captured replies send them.
describe("the backend's own shapes", () => {
  it("reads the form's open-now flag and a catalog's shown-only fields, help and checks", () => {
    expect(readForm({ id: 1, status: "open", open: false }).isOpenNow).toBe(false);
    expect(readForm({ id: 1 }).isOpenNow).toBeNull();
    const c = readCatalog({
      sections: [],
      fields: [
        { key: "designation", section: "employment", employeeEditable: false, writable: false, readOnly: true },
        { key: "photo", section: "personal", employeeEditable: true, writable: false },
        { key: "bank_account", help: "As on the passbook", validation: { regex: "^[0-9]+$" }, readOnly: false },
      ],
    });
    expect(c.fields.map((f) => f.employeeEditable)).toEqual([false, false, true]);
    expect(c.fields[2]).toMatchObject({ help: "As on the passbook", validation: { regex: "^[0-9]+$" } });
  });

  it("reads a value's decidable flag and the verifier's full sensitive value", () => {
    const v = readValue({
      id: 64,
      valueId: 64,
      fieldId: 190,
      label: "Account number",
      changeKind: "same",
      decidable: false,
      sensitive: true,
      new: "XXXX7777",
      newFull: "999988887777",
    });
    expect(v).toMatchObject({ id: 64, decidable: false, newFull: "999988887777", newValue: "XXXX7777" });
    expect(readValue({ fieldId: 1, changeKind: "custom" }).decidable).toBe(true);
    expect(readValue({ fieldId: 1, changeKind: "same" }).decidable).toBe(false);
  });

  it("reads the server's rights on a submission and its versions", () => {
    const d = readSubmission({
      id: 18,
      canDecide: false,
      canApply: true,
      superseded: false,
      versions: [
        { id: 17, version: 1, status: "correction_requested", superseded: true },
        { id: 18, version: 2, status: "pending", superseded: false },
      ],
    });
    expect(d).toMatchObject({ canDecide: false, canApply: true, superseded: false });
    expect(d.versions.map((x) => [x.id, x.version, x.superseded])).toEqual([
      [17, 1, true],
      [18, 2, false],
    ]);
    expect(readSubmission({ id: 17, supersededAt: "2026-12-01T10:00:00Z" }).superseded).toBe(true);
    expect(readSubmission({ id: 17 }).canDecide).toBeNull();
  });

  it("reads what Apply skipped, and custom answers", () => {
    const r = readApply({
      dryRun: true,
      items: [{ valueId: 66, fieldId: 194, label: "T-shirt size", mapping: null, new: "M", custom: true }],
      skipped: [
        { valueId: 70, fieldId: 9, label: "Photo", reason: "This profile field cannot be changed from a form." },
      ],
      applied: 0,
    });
    expect(r.items[0].custom).toBe(true);
    expect(r.skipped).toEqual([
      { fieldId: 9, label: "Photo", reason: "This profile field cannot be changed from a form." },
    ]);
    expect(r.applied).toBe(0);
  });

  it("reads a public field's flags and a complete record", () => {
    const r = readIdentify({
      session: "s",
      complete: true,
      canSubmit: false,
      fields: [
        { id: 1, label: "Code", existing: "1209", readOnly: true, verify: false, hasExisting: true },
        { id: 2, label: "Account", existing: "XXXX9012", sensitive: true, verify: false, hasExisting: true },
        { id: 3, label: "City", existing: "-", verify: true, hasExisting: false },
        { id: 4, label: "Spouse", existing: null, previousValue: "Ravi", correctionRemark: "Full name" },
      ],
    });
    expect(r.complete).toBe(true);
    expect(r.fields.map((f) => [f.readOnly, f.verify, f.existing, f.previousValue])).toEqual([
      [true, false, "1209", null],
      [false, false, "XXXX9012", null],
      [false, true, null, null],
      [false, false, null, "Ravi"],
    ]);
  });

  it("re-bases a file link on the API's origin, and reads the tries left", () => {
    expect(apiFileUrl("http://localhost/api/forms/files/67?exp=1&sig=a")).toBe("/api/forms/files/67?exp=1&sig=a");
    expect(apiFileUrl("/api/forms/files/1")).toBe("/api/forms/files/1");
    expect(apiFileUrl("https://cdn.example.com/x/api/y")).toBe("https://cdn.example.com/x/api/y");
    expect(apiFileUrl("https://files.example.com/a.pdf")).toBe("https://files.example.com/a.pdf");
    expect(apiFileUrl(null)).toBeNull();
    expect(formsAttemptsLeft(apiError(400, { code: "no_match", attemptsLeft: 4 }))).toBe(4);
    expect(formsAttemptsLeft(apiError(400, {}))).toBeNull();
    expect(formsAttemptsLeft("x")).toBeNull();
    expect(formsServerText(apiError(429, { error: "Wait 15 minutes." }))).toBe("Wait 15 minutes.");
    expect(formsServerText(apiError(429, {}))).toBeNull();
    expect(formsServerText(new Error("x"))).toBeNull();
  });
});
