import type { TiffinRow } from "@/lib/api-client/custom-hooks";
import { renderTablePdf, type PdfColumn, type PdfRow } from "@/pages/hr/attendance/export";
import { STATE_META, rupees, shiftsText, shortDates, unitLabel } from "./logic";

// The Tiffin Allowance tab's PDF (A4 landscape, the shared table renderer of the HR exports): the list as filtered, one
// line per worker with the eligible dates written out, and a total line. Loaded only when the PDF is asked for.

const COLUMNS: PdfColumn[] = [
  { header: "S.No", mm: 11, align: "center" },
  { header: "Code", mm: 18, align: "left" },
  { header: "Name", mm: 44, align: "left" },
  { header: "Department / Unit", mm: 42, align: "left" },
  { header: "Total shifts", mm: 18, align: "center" },
  { header: "Eligible days", mm: 17, align: "center" },
  { header: "Eligible dates", mm: 44, align: "left" },
  { header: "Per day", mm: 20, align: "center" },
  { header: "Tiffin earned", mm: 22, align: "center" },
  { header: "In payroll", mm: 22, align: "center" },
  { header: "Status", mm: 19, align: "left" },
];

const plain = (text: string) => text.replace(/₹/g, "Rs ");

export async function downloadTiffinPdf(input: {
  rows: (TiffinRow & { sno: number })[];
  company: string;
  subtitle: string;
  ruleText: string;
  fileStem: string;
}): Promise<void> {
  const body: PdfRow[] = input.rows.map((r) => ({
    cells: [
      String(r.sno),
      r.code,
      r.name,
      `${r.department}\n${unitLabel(r)}`,
      shiftsText(r.totalShifts),
      String(r.eligibleDays),
      shortDates(r.eligibleDates),
      plain(rupees(r.amountPerDay ?? 0)),
      plain(rupees(r.earned)),
      plain(rupees(r.included)),
      STATE_META[r.state].label,
    ],
  }));
  const sum = (pick: (r: TiffinRow) => number) => input.rows.reduce((a, r) => a + pick(r), 0);
  body.push({
    total: true,
    cells: [
      "",
      "",
      `TOTAL ${input.rows.length} workers`,
      "",
      shiftsText(sum((r) => r.totalShifts)),
      String(sum((r) => r.eligibleDays)),
      "",
      "",
      plain(rupees(sum((r) => r.earned))),
      plain(rupees(sum((r) => r.included))),
      "",
    ],
  });
  const doc = await renderTablePdf({
    title: "Tiffin Allowance",
    subtitle: input.subtitle,
    company: { company: input.company, branchLabel: plain(input.ruleText) },
    columns: COLUMNS,
    rows: body,
    notes: [
      "Tiffin earned = the amount per day x the days that earned the minimum shifts, under the rule saved now.",
      "In payroll = what the generated payroll holds (a finalized or paid week keeps what it paid).",
    ],
    now: new Date(),
  });
  doc.save(`${input.fileStem}.pdf`);
}
