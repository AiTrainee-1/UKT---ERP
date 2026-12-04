import type { FormEmployeeRef } from "@/lib/api-client/custom-hooks/forms";
import { exportTableToExcel, type TableColumn } from "@/components/payroll/kit/export-table";
import { pdfSafe } from "@/components/payroll/statement/export-statement-pdf";
import { fileSafe } from "@/lib/exportUtils";

// Forms -> Not responded: the employees a form is for who have not sent it, as an Excel sheet or a PDF list (the whole
// list under the search, not only the page on screen).

export type NotRespondedRow = FormEmployeeRef & { sno: number };

export type NotRespondedMeta = {
  formTitle: string;
  company: string;
  /** The search in use ("" = none). */
  search: string;
  now: Date;
};

export const NOT_RESPONDED_COLUMNS: TableColumn<NotRespondedRow>[] = [
  { key: "sno", label: "S.No", width: 7, type: "int" },
  { key: "code", label: "Employee code", width: 15 },
  { key: "name", label: "Name", width: 30 },
  { key: "department", label: "Department", width: 22 },
  { key: "designation", label: "Designation", width: 24 },
  { key: "branch", label: "Unit", width: 16 },
  { key: "phone", label: "Phone", width: 16 },
];

export const numbered = (rows: FormEmployeeRef[]): NotRespondedRow[] => rows.map((r, i) => ({ ...r, sno: i + 1 }));

const stamp = (d: Date) =>
  d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export const exportTitle = (meta: Pick<NotRespondedMeta, "formTitle">) => `Not responded - ${meta.formTitle}`;

export function exportSubtitle(count: number, meta: Pick<NotRespondedMeta, "search" | "now">): string {
  const who = count === 1 ? "1 employee who has not responded" : `${count} employees who have not responded`;
  return [who, meta.search ? `search "${meta.search}"` : "", `as of ${stamp(meta.now)}`].filter(Boolean).join(" · ");
}

export const exportFileName = (meta: Pick<NotRespondedMeta, "formTitle" | "now">, ext: "xlsx" | "pdf") =>
  `${fileSafe(`Not_responded_${meta.formTitle}`)}_${meta.now.toISOString().slice(0, 10)}.${ext}`;

export async function exportNotRespondedExcel(rows: NotRespondedRow[], meta: NotRespondedMeta): Promise<void> {
  await exportTableToExcel({
    rows,
    columns: NOT_RESPONDED_COLUMNS,
    filename: exportFileName(meta, "xlsx").replace(/\.xlsx$/, ""),
    sheetName: "Not responded",
    company: meta.company,
    subtitle: exportSubtitle(rows.length, meta),
    title: exportTitle(meta),
  });
}

const cell = (row: NotRespondedRow, col: TableColumn<NotRespondedRow>): string => {
  const v = (row as unknown as Record<string, unknown>)[col.key];
  return v === null || v === undefined || v === "" ? "-" : pdfSafe(String(v));
};

/** An A4 landscape list: the company and title on top, a header row repeated on every page, page numbers below. */
export async function buildNotRespondedPdf(rows: NotRespondedRow[], meta: NotRespondedMeta) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 12;
  const totalW = NOT_RESPONDED_COLUMNS.reduce((s, c) => s + (c.width ?? 16), 0);
  const scale = (pageW - margin * 2) / totalW;
  const widths = NOT_RESPONDED_COLUMNS.map((c) => (c.width ?? 16) * scale);
  const rowH = 7;

  const header = (first: boolean): number => {
    let y = margin;
    if (first) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(13);
      doc.text(pdfSafe(meta.company), margin, y + 4);
      doc.setFontSize(11);
      doc.text(pdfSafe(exportTitle(meta)), margin, y + 11);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(90);
      doc.text(pdfSafe(exportSubtitle(rows.length, meta)), margin, y + 17);
      doc.setTextColor(0);
      y += 23;
    }
    doc.setFillColor(30, 58, 95);
    doc.rect(margin, y, pageW - margin * 2, rowH, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(255);
    let x = margin;
    NOT_RESPONDED_COLUMNS.forEach((c, i) => {
      doc.text(pdfSafe(c.label), x + 2, y + 4.8);
      x += widths[i];
    });
    doc.setTextColor(0);
    doc.setFont("helvetica", "normal");
    return y + rowH;
  };

  let y = header(true);
  if (rows.length === 0) {
    doc.setFontSize(10);
    doc.text("Everyone the form is for has responded.", margin, y + 6);
  }
  rows.forEach((row, r) => {
    if (y + rowH > pageH - margin - 6) {
      doc.addPage();
      y = header(false);
    }
    if (r % 2 === 1) {
      doc.setFillColor(243, 246, 250);
      doc.rect(margin, y, pageW - margin * 2, rowH, "F");
    }
    doc.setFontSize(9);
    let x = margin;
    NOT_RESPONDED_COLUMNS.forEach((c, i) => {
      const text = doc.splitTextToSize(cell(row, c), widths[i] - 3)[0] ?? "";
      doc.text(text, x + 2, y + 4.8);
      x += widths[i];
    });
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + rowH, pageW - margin, y + rowH);
    y += rowH;
  });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.setTextColor(120);
    doc.text(`Page ${p} of ${pages}`, pageW - margin, pageH - 6, { align: "right" });
    doc.setTextColor(0);
  }
  return doc;
}

export async function exportNotRespondedPdf(rows: NotRespondedRow[], meta: NotRespondedMeta): Promise<void> {
  const doc = await buildNotRespondedPdf(rows, meta);
  doc.save(exportFileName(meta, "pdf"));
}
