import { describe, expect, it } from "vitest";
import type { IdentifyResult, PublicField } from "@/lib/api-client/custom-hooks/forms";
import {
  EMPTY_ANSWER,
  MAX_FILE_BYTES,
  answerProblem,
  answerText,
  changeStart,
  cleanIdentity,
  fileProblem,
  fileSizeText,
  formProblems,
  hasAnswer,
  identifyRefusal,
  identityProblems,
  markAllCorrect,
  onRecord,
  recordText,
  remainingCount,
  reviewLines,
  sameAsRecord,
  sectionsOf,
  prefillAnswers,
  recordHint,
  sendsValue,
  submissionBody,
  valueProblem,
  visibleFields,
  type Answer,
} from "./logic";

const field = (patch: Partial<PublicField> = {}): PublicField => ({
  id: 1,
  label: "Field",
  help: "",
  type: "text",
  options: [],
  required: false,
  section: "Personal",
  sectionDescription: "",
  existing: null,
  sensitive: false,
  mapped: true,
  validation: { min: null, max: null, minLength: null, maxLength: null, regex: null, regexMessage: null },
  correctionRemark: "",
  readOnly: false,
  verify: true,
  previousValue: null,
  ...patch,
});
const ans = (patch: Partial<Answer> = {}): Answer => ({ ...EMPTY_ANSWER, ...patch });
const file = (name: string, type: string, size = 1000) => {
  const f = new File(["x"], name, { type });
  Object.defineProperty(f, "size", { value: size });
  return f;
};

describe("the identity check", () => {
  const today = new Date(2026, 11, 1);
  it("asks for a code and a real date of birth", () => {
    expect(identityProblems({ employeeCode: " ", dateOfBirth: "" }, today)).toEqual({
      employeeCode: "Enter your employee code.",
      dateOfBirth: "Enter your date of birth.",
    });
    expect(identityProblems({ employeeCode: "1", dateOfBirth: "12/05/1990" }, today).dateOfBirth).toContain(
      "day, month",
    );
    expect(identityProblems({ employeeCode: "1", dateOfBirth: "1890-01-01" }, today).dateOfBirth).toContain("real");
    expect(identityProblems({ employeeCode: "1", dateOfBirth: "1990-02-31" }, today).dateOfBirth).toContain("real");
    expect(identityProblems({ employeeCode: "1", dateOfBirth: "2027-01-01" }, today).dateOfBirth).toContain("real");
    expect(identityProblems({ employeeCode: "30020", dateOfBirth: "1990-05-12" }, today)).toEqual({});
    expect(cleanIdentity({ employeeCode: " 30020 ", dateOfBirth: "1990-05-12" })).toEqual({
      employeeCode: "30020",
      dateOfBirth: "1990-05-12",
    });
  });

  it("never says which part was wrong, and explains the lock", () => {
    expect(identifyRefusal(400, null, "Employee 30020 not found")).toContain("could not find you");
    expect(identifyRefusal(404, "not_matched", null)).toContain("could not find you");
    expect(identifyRefusal(429, null, null)).toContain("15 minutes");
    expect(identifyRefusal(403, "locked", null)).toContain("15 minutes");
    expect(identifyRefusal(403, "not_in_audience", null)).toContain("not meant for you");
    expect(identifyRefusal(403, "not_in_audience", "Only for staff")).toBe("Only for staff");
    expect(identifyRefusal(410, "closed", null)).toBe("This form is closed.");
    // the server's own lock sentence (it says how long), and the tries left after a wrong one
    expect(identifyRefusal(429, "locked", "Please wait 12 minutes.")).toContain("Please wait 12 minutes.");
    expect(identifyRefusal(400, "no_match", "x", 4)).not.toContain("left");
    expect(identifyRefusal(400, "no_match", "x", 2)).toContain("2 tries left");
    expect(identifyRefusal(400, "no_match", "x", 1)).toContain("1 try left");
    expect(identifyRefusal(400, "no_match", "x", 0)).toContain("now locked");
  });
});

describe("which fields, in which sections", () => {
  const result = (patch: Partial<IdentifyResult>): Pick<IdentifyResult, "fields" | "previous"> => ({
    fields: [field({ id: 1 }), field({ id: 2, section: "Bank" }), field({ id: 3, section: "" })],
    previous: null,
    ...patch,
  });

  it("shows every field, or only the ones HR sent back", () => {
    expect(visibleFields(result({})).map((f) => f.id)).toEqual([1, 2, 3]);
    const back = {
      status: "correction_requested" as const,
      submittedAt: null,
      version: 1,
      remark: "",
      correctionFieldIds: [2],
      fieldRemarks: {},
    };
    expect(visibleFields(result({ previous: back })).map((f) => f.id)).toEqual([2]);
    expect(visibleFields(result({ previous: { ...back, correctionFieldIds: [] } })).map((f) => f.id)).toEqual([
      1, 2, 3,
    ]);
    expect(visibleFields(result({ previous: { ...back, status: "pending" } })).map((f) => f.id)).toEqual([1, 2, 3]);
  });

  it("groups by section in order, untitled ones under Details", () => {
    const s = sectionsOf(result({}).fields.concat(field({ id: 4 })));
    expect(s.map((x) => [x.title, x.fields.map((f) => f.id)])).toEqual([
      ["Personal", [1, 4]],
      ["Bank", [2]],
      ["Details", [3]],
    ]);
  });
});

describe("what a field asks", () => {
  it("asks Correct / Change when something is on record", () => {
    expect(onRecord(field({ existing: "98" }))).toBe(true);
    expect(onRecord(field({ existing: " " }))).toBe(false);
    expect(onRecord(field())).toBe(false);
  });

  it("starts a Change from what is on record, never from a masked value", () => {
    expect(changeStart(field({ existing: "Tiruppur" }))).toEqual({ value: "Tiruppur" });
    expect(changeStart(field({ existing: "XXXX1234", sensitive: true }))).toEqual({});
    expect(changeStart(field())).toEqual({});
    expect(changeStart(field({ type: "file", existing: "x.pdf" }))).toEqual({});
    expect(changeStart(field({ type: "checkbox", existing: "Yes" }))).toEqual({ checked: true });
    expect(changeStart(field({ type: "multi_checkbox", options: ["A", "B"], existing: "A, C" }))).toEqual({
      values: ["A"],
    });
    expect(changeStart(field({ type: "dropdown", options: ["O+"], existing: "O+" }))).toEqual({ value: "O+" });
    expect(changeStart(field({ type: "dropdown", options: ["O+"], existing: "B+" }))).toEqual({});
  });

  it("reads an answer as the server stores it", () => {
    expect(answerText(field({ type: "checkbox" }), ans({ checked: true }))).toBe("Yes");
    expect(answerText(field({ type: "checkbox" }), ans())).toBe("No");
    expect(answerText(field({ type: "multi_checkbox" }), ans({ values: ["A", "B"] }))).toBe("A, B");
    expect(answerText(field({ type: "file" }), ans({ file: file("a.pdf", "application/pdf") }))).toBe("a.pdf");
    expect(answerText(field({ type: "file" }), ans())).toBe("");
    expect(answerText(field(), ans({ value: " x " }))).toBe("x");
    expect(hasAnswer(field({ type: "multi_checkbox" }), ans())).toBe(false);
  });

  it("knows when a new value says the same as the record", () => {
    expect(sameAsRecord(field({ existing: "a" }), ans({ value: " a " }))).toBe(true);
    expect(sameAsRecord(field({ type: "checkbox", existing: "yes" }), ans({ checked: true }))).toBe(true);
    expect(sameAsRecord(field({ type: "checkbox", existing: "yes" }), ans({ checked: false }))).toBe(false);
    expect(sameAsRecord(field({ type: "multi_checkbox", existing: "B, A" }), ans({ values: ["A", "B"] }))).toBe(true);
    expect(sameAsRecord(field({ type: "multi_checkbox", existing: "A" }), ans({ values: ["A", "B"] }))).toBe(false);
  });
});

describe("the checks before review", () => {
  it("needs a choice on a required field on record, and a real change", () => {
    const f = field({ existing: "Tiruppur", required: true });
    expect(answerProblem(f, ans())).toBe("Tap Correct or Change.");
    expect(answerProblem({ ...f, required: false }, ans())).toBeNull();
    expect(answerProblem(f, ans({ choice: "correct" }))).toBeNull();
    expect(answerProblem(f, ans({ choice: "change" }))).toBe("Enter the new value.");
    expect(answerProblem(f, ans({ choice: "change", value: "Tiruppur" }))).toContain("same as on record");
    expect(answerProblem(f, ans({ choice: "change", value: "Erode" }))).toBeNull();
    // a masked value cannot be compared: a change is taken as it is
    expect(
      answerProblem({ ...f, sensitive: true, existing: "XXXX1234" }, ans({ choice: "change", value: "1234" })),
    ).toBeNull();
    // a checkbox's change is ticked or not; a file's change needs the file
    expect(answerProblem(field({ type: "checkbox", existing: "Yes" }), ans({ choice: "change" }))).toBeNull();
    expect(answerProblem(field({ type: "file", existing: "a.pdf" }), ans({ choice: "change" }))).toBe(
      "Choose the file to send.",
    );
  });

  it("needs an answer on a required plain field, in that field's words", () => {
    expect(answerProblem(field({ required: true }), ans())).toBe("This is required.");
    expect(answerProblem(field({ required: true, type: "checkbox" }), ans())).toBe("Please tick this box.");
    expect(answerProblem(field({ required: true, type: "file" }), ans())).toBe("Choose a file to upload.");
    expect(answerProblem(field({ required: true, type: "multi_checkbox" }), ans())).toBe("Choose at least one.");
    expect(answerProblem(field({ required: true, type: "dropdown" }), ans())).toBe("Choose one.");
    expect(answerProblem(field(), ans())).toBeNull();
  });

  it("checks each type's value", () => {
    expect(valueProblem(field({ type: "email" }), ans({ value: "a@b" }))).toContain("email");
    expect(valueProblem(field({ type: "email" }), ans({ value: "a@b.in" }))).toBeNull();
    expect(valueProblem(field({ type: "phone" }), ans({ value: "98765" }))).toContain("phone");
    expect(valueProblem(field({ type: "phone" }), ans({ value: "98x6543210" }))).toContain("phone");
    expect(valueProblem(field({ type: "phone" }), ans({ value: "+91 98765-43210" }))).toBeNull();
    const n = field({ type: "number", validation: { ...field().validation, min: 1, max: 10 } });
    expect(valueProblem(n, ans({ value: "abc" }))).toBe("Enter a number.");
    expect(valueProblem(n, ans({ value: "0" }))).toBe("Enter 1 or more.");
    expect(valueProblem(n, ans({ value: "11" }))).toBe("Enter 10 or less.");
    expect(valueProblem(n, ans({ value: "5" }))).toBeNull();
    expect(valueProblem(n, ans())).toBeNull();
    expect(valueProblem(field({ type: "date" }), ans({ value: "5/12/2026" }))).toBe("Enter a valid date.");
    expect(valueProblem(field({ type: "date" }), ans({ value: "2026-12-05" }))).toBeNull();
    expect(valueProblem(field({ type: "dropdown", options: ["A"] }), ans({ value: "B" }))).toBe(
      "Choose from the list.",
    );
    expect(valueProblem(field({ type: "dropdown", options: ["A"] }), ans({ value: "A" }))).toBeNull();
    expect(valueProblem(field({ type: "multi_checkbox", options: ["A"] }), ans({ values: ["Z"] }))).toBe(
      "Choose from the list.",
    );
    expect(valueProblem(field({ type: "checkbox" }), ans({ checked: true }))).toBeNull();
  });

  it("checks lengths and the pattern of text", () => {
    const v = { ...field().validation, minLength: 3, maxLength: 5, regex: "^[A-Z]+$", regexMessage: "Capitals only" };
    const f = field({ validation: v });
    expect(valueProblem(f, ans({ value: "AB" }))).toBe("At least 3 characters.");
    expect(valueProblem(f, ans({ value: "ABCDEF" }))).toBe("At most 5 characters.");
    expect(valueProblem(f, ans({ value: "abc" }))).toBe("Capitals only");
    expect(valueProblem(f, ans({ value: "ABC" }))).toBeNull();
    expect(valueProblem(field({ validation: { ...v, regexMessage: null } }), ans({ value: "abc" }))).toContain(
      "format",
    );
    // a broken pattern from the server is not the employee's problem
    expect(valueProblem(field({ validation: { ...v, regex: "([" } }), ans({ value: "ABC" }))).toBeNull();
  });

  it("checks a file's size and type", () => {
    expect(fileProblem(file("a.pdf", "application/pdf"))).toBeNull();
    expect(fileProblem(file("photo.JPG", ""))).toBeNull();
    expect(fileProblem(file("a.exe", "application/x-msdownload"))).toContain("Only PDF");
    expect(fileProblem(file("big.png", "image/png", MAX_FILE_BYTES + 1))).toContain("5 MB");
    expect(valueProblem(field({ type: "file" }), ans({ file: file("a.gif", "image/gif") }))).toContain("Only PDF");
    expect(valueProblem(field({ type: "file" }), ans())).toBeNull();
    expect(fileSizeText(2 * 1024 * 1024)).toBe("2.0 MB");
    expect(fileSizeText(10)).toBe("1 KB");
  });

  it("lists every problem by field, and how many remain", () => {
    const fields = [
      field({ id: 1, required: true }),
      field({ id: 2 }),
      field({ id: 3, existing: "x", required: true }),
    ];
    expect(formProblems(fields, {})).toEqual({ 1: "This is required.", 3: "Tap Correct or Change." });
    expect(remainingCount(fields, { 1: ans({ value: "a" }) })).toBe(1);
  });
});

describe("what is sent", () => {
  const fields = [
    field({ id: 1, label: "Phone", existing: "98" }),
    field({ id: 2, label: "City", existing: "Tiruppur" }),
    field({ id: 3, label: "Email", type: "email" }),
    field({ id: 4, label: "Hobbies", type: "multi_checkbox", options: ["Music", "Cricket"] }),
    field({ id: 5, label: "Consent", type: "checkbox" }),
    field({ id: 6, label: "Passbook", type: "file" }),
    field({ id: 7, label: "Blank" }),
    field({ id: 8, label: "Married", type: "checkbox", existing: "No" }),
  ];
  const answers: Record<number, Answer> = {
    1: ans({ choice: "correct" }),
    2: ans({ choice: "change", value: " Erode " }),
    3: ans({ value: "a@b.in" }),
    4: ans({ values: ["Music"] }),
    5: ans({ checked: true }),
    6: ans({ file: file("pass.pdf", "application/pdf") }),
    8: ans({ choice: "change", checked: true }),
  };

  it("marks every field on record without a choice as correct", () => {
    const out = markAllCorrect(fields, { 2: ans({ choice: "change", value: "x" }) });
    expect(out[1].choice).toBe("correct");
    expect(out[2].choice).toBe("change");
    expect(out[8].choice).toBe("correct");
    expect(out[3]).toBeUndefined();
  });

  it("lists the review: new values, changes and what was confirmed", () => {
    expect(reviewLines(fields, answers).map((l) => [l.field.id, l.kind, l.text])).toEqual([
      [1, "correct", "98"],
      [2, "change", "Erode"],
      [3, "new", "a@b.in"],
      [4, "new", "Music"],
      [5, "new", "Yes"],
      [6, "new", "pass.pdf"],
      [8, "change", "Yes"],
    ]);
    expect(sendsValue(fields[6], ans())).toBe(false);
    expect(sendsValue(fields[0], ans({ choice: "correct" }))).toBe(false);
  });

  it("builds the multipart body: values, confirmed ids and the files", () => {
    const body = submissionBody(fields, answers);
    expect(JSON.parse(body.get("values") as string)).toEqual({
      2: "Erode",
      3: "a@b.in",
      4: ["Music"],
      5: true,
      8: true,
    });
    expect(JSON.parse(body.get("confirmed") as string)).toEqual([1]);
    expect((body.get("file_6") as File).name).toBe("pass.pdf");
    expect(body.has("file_7")).toBe(false);
  });

  it("shows a value on record as the employee reads it", () => {
    expect(recordText(field({ type: "date", existing: "1990-05-12" }))).toBe("12 May 1990");
    expect(recordText(field({ type: "checkbox", existing: "true" }))).toBe("Yes");
    expect(recordText(field({ type: "checkbox", existing: "false" }))).toBe("No");
    expect(recordText(field({ type: "checkbox", existing: null }))).toBe("");
    expect(recordText(field({ existing: " XXXX1234 " }))).toBe("XXXX1234");
  });
});

describe("what the server says about a field (verify, shown only, sent before)", () => {
  it("asks Correct / Change only when the form verifies; else the record is a hint and blank keeps it", () => {
    const hinted = field({ existing: "XXXX9012", sensitive: true, verify: false, required: true });
    expect(onRecord(hinted)).toBe(false);
    expect(recordHint(hinted)).toBe(true);
    expect(answerProblem(hinted, ans())).toBeNull();
    expect(sendsValue(hinted, ans())).toBe(false);
    expect(sendsValue(hinted, ans({ value: "123456789012" }))).toBe(true);
    // with nothing on record a required field still needs an answer
    expect(answerProblem(field({ verify: false, required: true }), ans())).toBe("This is required.");
  });

  it("never asks or sends a shown-only field", () => {
    const shownOnly = field({ id: 9, existing: "Tailor", readOnly: true, required: true });
    expect(onRecord(shownOnly)).toBe(false);
    expect(recordHint(shownOnly)).toBe(false);
    expect(answerProblem(shownOnly, ans())).toBeNull();
    expect(sendsValue(shownOnly, ans({ value: "x" }))).toBe(false);
    expect(markAllCorrect([shownOnly], {})).toEqual({});
    expect(reviewLines([shownOnly], { 9: ans({ value: "x" }) })).toEqual([]);
    expect(JSON.parse(submissionBody([shownOnly], { 9: ans({ value: "x" }) }).get("values") as string)).toEqual({});
  });

  it("starts a correction from what was sent last time, keeping answers already given", () => {
    const fields = [
      field({ id: 1, previousValue: "Ravi Kumar" }),
      field({ id: 2, existing: "Tiruppur", previousValue: "Erode" }),
      field({ id: 3, type: "dropdown", options: ["S", "M"], previousValue: "M" }),
      field({ id: 4, type: "dropdown", options: ["S"], previousValue: "XL" }),
      field({ id: 5, type: "multi_checkbox", options: ["A", "B"], previousValue: "A, Z" }),
      field({ id: 6, type: "checkbox", previousValue: "Yes" }),
      field({ id: 7, sensitive: true, previousValue: "1234" }),
      field({ id: 8, type: "file", previousValue: "a.pdf" }),
      field({ id: 9, readOnly: true, previousValue: "x" }),
      field({ id: 10, previousValue: "old" }),
    ];
    const out = prefillAnswers(fields, { 10: ans({ value: "typed" }) });
    expect(out[1]).toMatchObject({ value: "Ravi Kumar", choice: "" });
    expect(out[2]).toMatchObject({ value: "Erode", choice: "change" });
    expect(out[3].value).toBe("M");
    expect(out[4].value).toBe("");
    expect(out[5].values).toEqual(["A"]);
    expect(out[6].checked).toBe(true);
    expect(out[7]).toBeUndefined();
    expect(out[8]).toBeUndefined();
    expect(out[9]).toBeUndefined();
    expect(out[10].value).toBe("typed");
  });
});
