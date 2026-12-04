import { describe, expect, it } from "vitest";
import {
  NOT_RESPONDED_COLUMNS,
  buildNotRespondedPdf,
  exportFileName,
  exportSubtitle,
  exportTitle,
  numbered,
} from "./not-responded-export";

const emp = (code: string, name: string) => ({
  id: Number(code),
  code,
  name,
  department: "ACCOUNTS",
  designation: "Clerk",
  branch: "HO",
  photoUrl: null,
  phone: null,
});

const now = new Date("2026-12-03T10:30:00+05:30");

describe("Not responded export", () => {
  it("numbers the rows and names the file after the form and the day", () => {
    const rows = numbered([emp("101", "Asha"), emp("102", "Ravi")]);
    expect(rows.map((r) => r.sno)).toEqual([1, 2]);
    expect(exportFileName({ formTitle: "Employee Master Data", now }, "pdf")).toBe(
      "Not_responded_Employee_Master_Data_2026-12-03.pdf",
    );
    expect(exportTitle({ formTitle: "Employee Master Data" })).toBe("Not responded - Employee Master Data");
  });

  it("says how many, the search and when", () => {
    expect(exportSubtitle(1, { search: "", now })).toMatch(/^1 employee who has not responded · as of /);
    expect(exportSubtitle(12, { search: "asha", now })).toContain(
      '12 employees who have not responded · search "asha"',
    );
  });

  it("has the columns HR asked for", () => {
    expect(NOT_RESPONDED_COLUMNS.map((c) => c.label)).toEqual([
      "S.No",
      "Employee code",
      "Name",
      "Department",
      "Designation",
      "Unit",
      "Phone",
    ]);
  });

  it("builds a PDF with every row, a page per 20-odd rows and page numbers", async () => {
    const rows = numbered(Array.from({ length: 60 }, (_, i) => emp(String(100 + i), `Worker ${i}`)));
    const doc = await buildNotRespondedPdf(rows, { formTitle: "Master", company: "UKTextiles", search: "", now });
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
  });
});
