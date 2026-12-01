import { describe, expect, it } from "vitest";
import { readForm, type CatalogField, type FormStats, type SubmissionValue } from "@/lib/api-client/custom-hooks/forms";
import {
  CHANGE_META,
  SAMPLE_MASKED,
  SAMPLE_RECORD,
  STAT_TILES,
  addField,
  addSection,
  audienceText,
  catalogGroups,
  checkDraft,
  cleanOptions,
  dateText,
  dateTimeText,
  draftToInput,
  emptyDraft,
  fieldCount,
  fieldFromCatalog,
  formStatusMeta,
  formToDraft,
  fromLocalInput,
  groupBySection,
  isApplicable,
  isDecidable,
  masterSectionsFromCatalog,
  moveField,
  moveFieldBy,
  moveSection,
  newField,
  newSection,
  previewFields,
  removeField,
  removeSection,
  reviewCounts,
  shown,
  sumStats,
  toLocalInput,
  updateField,
  updateSection,
  usedMappings,
  validRegex,
  windowText,
  type FormDraft,
} from "./logic";
import {
  FORMS_BASE,
  editFormPath,
  formsScreen,
  newFormPath,
  parseFormsTab,
  publicFormUrl,
  reviewPath,
  tabPath,
} from "./routes";

const cat = (key: string, patch: Partial<CatalogField> = {}): CatalogField => ({
  key,
  label: key,
  section: "personal",
  sectionLabel: "Personal",
  type: "text",
  choices: [],
  sensitive: false,
  employeeEditable: true,
  help: "",
  validation: { min: null, max: null, minLength: null, maxLength: null, regex: null, regexMessage: null },
  ...patch,
});

const CATALOG = {
  sections: [
    { key: "personal", label: "Personal" },
    { key: "bank", label: "Bank" },
    { key: "employment", label: "Employment" },
  ],
  fields: [
    cat("bloodGroup", { type: "dropdown", choices: ["A+", "O+"] }),
    cat("bankAccount", { section: "bank", sectionLabel: "Bank", sensitive: true }),
    cat("designation", { section: "employment", sectionLabel: "Employment", employeeEditable: false }),
    cat("hobby", { section: "other", sectionLabel: "Other" }),
  ],
};

/** A draft with two sections: A [a1, a2, a3] and B [b1]. */
function twoSections(): FormDraft {
  const d = emptyDraft("custom");
  d.title = "T";
  d.sections = [
    newSection({ title: "A", fields: ["a1", "a2", "a3"].map((label) => newField({ label })) }),
    newSection({ title: "B", fields: [newField({ label: "b1" })] }),
  ];
  return d;
}
const labels = (d: FormDraft) => d.sections.map((s) => s.fields.map((f) => f.label));

describe("words and dates", () => {
  it("names a form's status, a link switched off included", () => {
    expect(formStatusMeta({ status: "open", enabled: true })).toEqual({ label: "Open", tone: "success" });
    expect(formStatusMeta({ status: "open", enabled: false })).toEqual({ label: "Link off", tone: "warning" });
    expect(formStatusMeta({ status: "closed", enabled: true }).label).toBe("Closed");
    expect(formStatusMeta({ status: "draft", enabled: true }).label).toBe("Draft");
    // open and switched on, but outside its dates (the server's "open" flag)
    expect(formStatusMeta({ status: "open", enabled: true, isOpenNow: false })).toEqual({
      label: "Outside dates",
      tone: "caution",
    });
    expect(formStatusMeta({ status: "open", enabled: true, isOpenNow: true }).label).toBe("Open");
  });

  it("colours the changes as the owner asked: added green, modified amber, unchanged grey", () => {
    expect(CHANGE_META.added.tone).toBe("success");
    expect(CHANGE_META.modified.tone).toBe("warning");
    expect(CHANGE_META.same.tone).toBe("neutral");
  });

  it("writes dates and the open window", () => {
    expect(dateText("2026-12-05")).toBe("5 Dec 2026");
    expect(dateText("nonsense")).toBe("");
    expect(dateText(null)).toBe("");
    expect(dateTimeText("2026-12-05T09:05:00")).toBe("5 Dec 2026, 09:05");
    expect(dateTimeText("")).toBe("");
    expect(windowText({ opensAt: "2026-12-01", closesAt: "2026-12-15" })).toBe("1 Dec 2026 – 15 Dec 2026");
    expect(windowText({ opensAt: null, closesAt: "2026-12-15" })).toBe("Until 15 Dec 2026");
    expect(windowText({ opensAt: "2026-12-01", closesAt: null })).toBe("From 1 Dec 2026");
    expect(windowText({ opensAt: null, closesAt: null })).toBe("No dates");
  });

  it("turns an ISO time into the datetime-local box and back", () => {
    const local = toLocalInput("2026-12-05T09:30:00");
    expect(local).toBe("2026-12-05T09:30");
    expect(new Date(fromLocalInput(local) as string).getTime()).toBe(new Date("2026-12-05T09:30").getTime());
    expect(fromLocalInput("")).toBeNull();
    expect(fromLocalInput("garbage")).toBeNull();
    expect(toLocalInput(null)).toBe("");
  });

  it("says who a form is for", () => {
    const base = {
      mode: "all" as const,
      employmentType: "" as const,
      branchIds: [],
      departmentIds: [],
      employeeIds: [],
    };
    expect(audienceText(base)).toBe("All active employees");
    expect(audienceText({ ...base, mode: "selected", employeeIds: [1] })).toBe("1 selected employee");
    expect(audienceText({ ...base, mode: "selected", employeeIds: [1, 2] })).toBe("2 selected employees");
    const branches = new Map([[1, "Unit 1"]]);
    expect(audienceText({ ...base, mode: "filters", employmentType: "staff", branchIds: [1] }, { branches })).toBe(
      "Staff · Unit 1",
    );
    expect(audienceText({ ...base, mode: "filters", employmentType: "production", departmentIds: [1, 2, 3] })).toBe(
      "Production · 3 departments",
    );
    expect(audienceText({ ...base, mode: "filters", branchIds: [9] }, { branches })).toBe("All types · 1 unit");
  });
});

describe("the builder's draft", () => {
  it("starts a custom form with one section, a master form in missing-only mode", () => {
    const c = emptyDraft();
    expect(c.kind).toBe("custom");
    expect(c.mode).toBe("custom_fields");
    expect(c.sections).toHaveLength(1);
    expect(emptyDraft("master_data").mode).toBe("missing_only");
  });

  it("adds, renames, moves and removes sections", () => {
    let d = twoSections();
    d = addSection(d);
    expect(d.sections[2].title).toBe("Section 3");
    d = updateSection(d, d.sections[2].key, { title: "C" });
    d = moveSection(d, d.sections[2].key, -1);
    expect(d.sections.map((s) => s.title)).toEqual(["A", "C", "B"]);
    expect(moveSection(d, d.sections[0].key, -1)).toBe(d);
    expect(moveSection(d, "missing", 1)).toBe(d);
    d = removeSection(d, d.sections[1].key);
    expect(d.sections.map((s) => s.title)).toEqual(["A", "B"]);
  });

  it("moves a field up / down, across sections at the edges", () => {
    let d = twoSections();
    const [a1, a2, a3] = d.sections[0].fields;
    d = moveFieldBy(d, d.sections[0].key, a2.key, -1);
    expect(labels(d)).toEqual([["a2", "a1", "a3"], ["b1"]]);
    d = moveFieldBy(d, d.sections[0].key, a3.key, 1);
    expect(labels(d)).toEqual([
      ["a2", "a1"],
      ["a3", "b1"],
    ]);
    d = moveFieldBy(d, d.sections[1].key, a3.key, -1);
    expect(labels(d)).toEqual([["a2", "a1", "a3"], ["b1"]]);
    // the very first field cannot go up, nor an unknown one move
    expect(moveFieldBy(d, d.sections[0].key, d.sections[0].fields[0].key, -1)).toBe(d);
    expect(moveFieldBy(d, d.sections[0].key, "nope", 1)).toBe(d);
    expect(moveFieldBy(d, "nope", a1.key, 1)).toBe(d);
  });

  it("drags a field to a place in its own section or another one", () => {
    let d = twoSections();
    const [a1, , a3] = d.sections[0].fields;
    // a1 dropped on a3 (before it) -> a2, a1, a3
    d = moveField(d, { section: d.sections[0].key, field: a1.key }, { section: d.sections[0].key, index: 2 });
    expect(labels(d)[0]).toEqual(["a2", "a1", "a3"]);
    // a3 dropped on the first row -> a3 first
    d = moveField(d, { section: d.sections[0].key, field: a3.key }, { section: d.sections[0].key, index: 0 });
    expect(labels(d)[0]).toEqual(["a3", "a2", "a1"]);
    // to the end of the section
    d = moveField(d, { section: d.sections[0].key, field: a3.key }, { section: d.sections[0].key, index: -1 });
    expect(labels(d)[0]).toEqual(["a2", "a1", "a3"]);
    // into section B, before b1, and to its end
    d = moveField(d, { section: d.sections[0].key, field: a1.key }, { section: d.sections[1].key, index: 0 });
    expect(labels(d)).toEqual([
      ["a2", "a3"],
      ["a1", "b1"],
    ]);
    d = moveField(d, { section: d.sections[0].key, field: a3.key }, { section: d.sections[1].key, index: -1 });
    expect(labels(d)).toEqual([["a2"], ["a1", "b1", "a3"]]);
    expect(moveField(d, { section: "x", field: "y" }, { section: d.sections[0].key, index: 0 })).toBe(d);
    expect(
      moveField(d, { section: d.sections[0].key, field: d.sections[0].fields[0].key }, { section: "x", index: 0 }),
    ).toBe(d);
  });

  it("adds, changes and removes fields, and knows the mappings in use", () => {
    let d = twoSections();
    const f = fieldFromCatalog(CATALOG.fields[1]);
    expect(f).toMatchObject({ label: "bankAccount", mapping: "bankAccount" });
    expect(f.help).toContain("masked");
    d = addField(d, d.sections[1].key, f);
    expect(fieldCount(d)).toBe(5);
    d = updateField(d, d.sections[1].key, f.key, { required: true });
    expect(d.sections[1].fields[1].required).toBe(true);
    expect([...usedMappings(d)]).toEqual(["bankAccount"]);
    expect(usedMappings(d, f.key).size).toBe(0);
    d = removeField(d, d.sections[1].key, f.key);
    expect(fieldCount(d)).toBe(4);
    expect(fieldFromCatalog(CATALOG.fields[0]).options).toEqual(["A+", "O+"]);
    // the catalog's own help and checks come along
    const ifsc = fieldFromCatalog(
      cat("ifsc", { help: "11 characters", validation: { ...CATALOG.fields[0].validation, regex: "^[A-Z]{4}0" } }),
    );
    expect(ifsc.help).toBe("11 characters");
    expect(ifsc.validation.regex).toBe("^[A-Z]{4}0");
  });

  it("fills a master form from the catalog: only employee fields, one section per part", () => {
    const sections = masterSectionsFromCatalog(CATALOG);
    expect(sections.map((s) => s.title)).toEqual(["Personal", "Bank", "hobby"]);
    expect(sections.flatMap((s) => s.fields.map((f) => f.mapping))).toEqual(["bloodGroup", "bankAccount", "hobby"]);
  });

  it("round-trips a saved form and builds the payload with orders and a trimmed audience", () => {
    const form = readForm({
      id: 4,
      title: " Bank ",
      kind: "custom",
      audience: { mode: "selected", employeeIds: [3], branchIds: [1] },
      sections: [
        {
          id: 1,
          title: "S",
          fields: [
            { id: 10, label: " Size ", type: "dropdown", options: ["S", "", "S", "M"] },
            { id: 11, label: "Note", type: "text", options: ["junk"], validation: { regex: " ^a$ " } },
          ],
        },
      ],
    });
    const d = formToDraft(form);
    expect(d.id).toBe(4);
    const input = draftToInput(d);
    expect(input.title).toBe("Bank");
    expect(input.mode).toBe("custom_fields");
    expect(input.audience).toEqual({
      mode: "selected",
      employmentType: "",
      branchIds: [],
      departmentIds: [],
      employeeIds: [3],
    });
    expect(input.sections[0].fields.map((f) => [f.id, f.label, f.order, f.options])).toEqual([
      [10, "Size", 0, ["S", "M"]],
      [11, "Note", 1, []],
    ]);
    expect(input.sections[0].fields[1].validation.regex).toBe("^a$");
    // the copy is its own: changing the draft leaves the form alone
    d.audience.employeeIds.push(9);
    expect(form.audience.employeeIds).toEqual([3]);
    const filters = draftToInput({
      ...emptyDraft(),
      audience: { mode: "filters", employmentType: "staff", branchIds: [1], departmentIds: [2], employeeIds: [5] },
    });
    expect(filters.audience).toEqual({
      mode: "filters",
      employmentType: "staff",
      branchIds: [1],
      departmentIds: [2],
      employeeIds: [],
    });
    expect(cleanOptions([" a ", "a", "", "b"])).toEqual(["a", "b"]);
  });
});

describe("the checks before a save", () => {
  it("passes a good form", () => {
    expect(checkDraft(twoSections(), CATALOG.fields).list).toEqual([]);
  });

  it("names every problem and where it is", () => {
    const d = twoSections();
    d.title = " ";
    d.opensAt = "2026-12-10T10:00";
    d.closesAt = "2026-12-01T10:00";
    d.audience = { ...d.audience, mode: "selected", employeeIds: [] };
    d.sections[1].title = "";
    const [a1, a2, a3] = d.sections[0].fields;
    a1.label = "";
    a2.type = "dropdown";
    a3.mapping = "nowhere";
    d.sections[1].fields[0].validation = { ...a1.validation, regex: "([" };
    const p = checkDraft(d, CATALOG.fields);
    expect(p.byKey.title).toBe("Give the form a title.");
    expect(p.byKey.dates).toContain("after the opening");
    expect(p.byKey.audience).toContain("Pick at least one employee");
    expect(p.byKey[`section:${d.sections[1].key}`]).toBe("Section 2 needs a title.");
    expect(p.byKey[`field:${a1.key}`]).toContain("needs a label");
    expect(p.byKey[`field:${a2.key}`]).toContain("needs at least one option");
    expect(p.byKey[`field:${a3.key}`]).toContain("no longer exists");
    expect(p.byKey[`field:${d.sections[1].fields[0].key}`]).toContain("not a valid regular expression");
    expect(p.list.length).toBe(8);
  });

  it("refuses a repeated mapping, ranges upside down and custom fields in a profile mode; a shown-only field is fine", () => {
    const d = twoSections();
    const [a1, a2, a3] = d.sections[0].fields;
    a1.mapping = "bloodGroup";
    a2.mapping = "bloodGroup";
    a3.mapping = "designation";
    d.sections[1].fields[0].type = "number";
    d.sections[1].fields[0].validation = { ...a1.validation, min: 9, max: 1 };
    let p = checkDraft(d, CATALOG.fields);
    expect(p.byKey[`field:${a2.key}`]).toContain('fills the same profile field as "a1"');
    // an HR-only profile field may be on a form: the employee reads it, never sends it (the server's rule)
    expect(p.byKey[`field:${a3.key}`]).toBeUndefined();
    expect(p.byKey[`field:${d.sections[1].fields[0].key}`]).toContain("smallest value");

    const m = twoSections();
    m.kind = "master_data";
    m.mode = "verify_existing";
    m.sections[1].fields[0].validation = { ...m.sections[1].fields[0].validation, minLength: 5, maxLength: 2 };
    m.sections[1].fields[0].mapping = "hobby";
    p = checkDraft(m, CATALOG.fields);
    expect(p.byKey[`field:${m.sections[0].fields[0].key}`]).toContain("must come from the employee profile");
    expect(p.byKey[`field:${m.sections[1].fields[0].key}`]).toContain("shortest length");
    // without a catalog the existence checks wait
    const n = twoSections();
    n.sections[0].fields[0].mapping = "anything";
    expect(checkDraft(n).list).toEqual([]);
    const empty = emptyDraft();
    empty.title = "x";
    expect(checkDraft(empty).byKey.fields).toBe("Add at least one field.");
  });

  it("checks a pattern", () => {
    expect(validRegex(null)).toBe(true);
    expect(validRegex("  ")).toBe(true);
    expect(validRegex("^[A-Z]{4}$")).toBe(true);
    expect(validRegex("([")).toBe(false);
  });
});

const value = (patch: Partial<SubmissionValue>): SubmissionValue => ({
  id: null,
  fieldId: 1,
  label: "L",
  section: "S",
  type: "text",
  mapping: "k",
  existing: null,
  newValue: "v",
  changeKind: "added",
  decidable: true,
  decision: "pending",
  newFull: null,
  remark: "",
  sensitive: false,
  fileUrl: null,
  fileName: null,
  appliedAt: null,
  appliedBy: null,
  ...patch,
});

describe("stats and the review", () => {
  it("has the six tiles of the brief in order", () => {
    expect(STAT_TILES.map((t) => t.label)).toEqual([
      "Total submissions",
      "Pending",
      "Approved",
      "Rejected",
      "Partially approved",
      "Not responded",
    ]);
  });

  it("adds up the forms' figures, leaving a figure nobody sent empty", () => {
    const s = (patch: Partial<FormStats>): FormStats => ({
      audience: null,
      submitted: null,
      pending: null,
      approved: null,
      rejected: null,
      partiallyApproved: null,
      correctionRequested: null,
      applied: null,
      notResponded: null,
      ...patch,
    });
    const total = sumStats([s({ submitted: 2, pending: 1 }), null, s({ submitted: 3 })]);
    expect(total.submitted).toBe(5);
    expect(total.pending).toBe(1);
    expect(total.approved).toBeNull();
  });

  it("counts what can be decided and applied", () => {
    const values = [
      value({ fieldId: 1, changeKind: "added", decision: "approved" }),
      value({ fieldId: 2, changeKind: "modified", decision: "rejected" }),
      value({ fieldId: 3, changeKind: "same", decidable: false }),
      value({ fieldId: 4, changeKind: "custom", decision: "approved", mapping: null }),
      value({ fieldId: 5, changeKind: "modified", decision: "approved", appliedAt: "2026-12-01" }),
      value({ fieldId: 6, changeKind: "modified" }),
    ];
    expect(values.filter(isDecidable).map((v) => v.fieldId)).toEqual([1, 2, 4, 5, 6]);
    // an approved custom answer is taken by Apply too (accepted into the submission, never written to the profile)
    expect(values.filter(isApplicable).map((v) => v.fieldId)).toEqual([1, 4]);
    expect(reviewCounts(values)).toEqual({
      decidable: 5,
      undecided: 1,
      approved: 3,
      rejected: 1,
      applicable: 2,
      applied: 1,
    });
  });

  it("groups rows under their section in the order they came", () => {
    const g = groupBySection([
      { section: "A", n: 1 },
      { section: "B", n: 2 },
      { section: "A", n: 3 },
    ]);
    expect(g.map((x) => [x.section, x.rows.map((r) => r.n)])).toEqual([
      ["A", [1, 3]],
      ["B", [2]],
    ]);
    expect(shown(null)).toBe("—");
    expect(shown("  ")).toBe("—");
    expect(shown("x")).toBe("x");
  });
});

describe("the live preview", () => {
  it("draws the fields with preview ids, and sample values on record in verification", () => {
    const d = twoSections();
    d.sections[0].fields[0].mapping = "bankAccount";
    d.sections[0].fields[1].mapping = "bloodGroup";
    d.sections[1].title = "";
    let f = previewFields(d, CATALOG.fields);
    expect(f.map((x) => x.id)).toEqual([1, 2, 3, 4]);
    expect(f[3].section).toBe("Section 2");
    expect(f.every((x) => x.existing === null)).toBe(true);
    d.kind = "master_data";
    d.mode = "verify_existing";
    f = previewFields(d, CATALOG.fields);
    expect(f[0]).toMatchObject({ existing: SAMPLE_MASKED, sensitive: true });
    expect(f[1].existing).toBe(SAMPLE_RECORD);
    expect(f[2].existing).toBeNull();
    expect(f[0].verify).toBe(true);
    expect(f[2].verify).toBe(false);
    d.sections[0].fields[2].label = " ";
    expect(previewFields(d)[2].label).toBe("Untitled field");
    // a shown-only profile field is drawn read-only with a sample value, in any mode
    d.mode = "missing_only";
    d.sections[1].fields[0].mapping = "designation";
    const shownOnly = previewFields(d, CATALOG.fields)[3];
    expect(shownOnly).toMatchObject({ readOnly: true, verify: false, existing: SAMPLE_RECORD });
  });

  it("groups the catalog for the mapping picker, sections first, unknown sections after", () => {
    const g = catalogGroups(CATALOG);
    expect(g.map((x) => x.label)).toEqual(["Personal", "Bank", "Employment", "Other"]);
    expect(g[3].fields.map((x) => x.key)).toEqual(["hobby"]);
  });
});

describe("the page's addresses", () => {
  it("reads every screen from the path, in any letter case", () => {
    expect(formsScreen(FORMS_BASE)).toEqual({ kind: "home" });
    expect(formsScreen("/hr/forms-creation/")).toEqual({ kind: "home" });
    expect(formsScreen(`${FORMS_BASE}?tab=submissions`)).toEqual({ kind: "home" });
    expect(formsScreen(newFormPath())).toEqual({ kind: "builder", id: null });
    expect(formsScreen(editFormPath(12))).toEqual({ kind: "builder", id: 12 });
    expect(formsScreen(reviewPath(7))).toEqual({ kind: "review", submissionId: 7 });
    expect(formsScreen(`${FORMS_BASE}/12`)).toEqual({ kind: "unknown" });
    expect(formsScreen(`${FORMS_BASE}/x/edit`)).toEqual({ kind: "unknown" });
    expect(formsScreen("/hr/other")).toEqual({ kind: "unknown" });
  });

  it("builds the tab addresses and the employees' link", () => {
    expect(tabPath("forms")).toBe(FORMS_BASE);
    expect(tabPath("submissions", { form: 3, status: "", q: null })).toBe(`${FORMS_BASE}?tab=submissions&form=3`);
    expect(parseFormsTab("not-responded")).toBe("not-responded");
    expect(parseFormsTab("bogus")).toBe("forms");
    expect(parseFormsTab(null)).toBe("forms");
    expect(publicFormUrl({ token: "a b", publicUrl: "https://api/f/x" }, "https://hr.test")).toBe(
      "https://hr.test/f/a%20b",
    );
    expect(publicFormUrl({ token: "", publicUrl: "https://x.test/f/y" }, "https://hr.test")).toBe("https://x.test/f/y");
    expect(publicFormUrl({ token: "", publicUrl: "/f/y" }, "https://hr.test")).toBe("https://hr.test/f/y");
    expect(publicFormUrl({ token: "", publicUrl: null }, "https://hr.test")).toBe("");
  });
});
