import { inr2 } from "@/components/payroll/kit/format";
import type { Tone } from "@/lib/statusTones";
import type { BonusBase, BonusPreviewRow, BonusRounding, BonusRow, BonusRules, BonusStatus } from "./api";
import type { BonusCategory } from "./routes";

// The bonus pages' arithmetic and wording, kept apart from the screens so it can be tested on its own.

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** ₹1,23,456.78: Indian grouping, always two decimals (₹3,498.60, never ₹3,498.6), as on the payroll pages. */
export const money = (n: number): string => inr2(n);

/** 312 / 24.5 days, without a trailing ".0". */
export const days = (n: number | null | undefined): string =>
  n === null || n === undefined ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: 1 });

export const percent = (n: number): string => `${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;

export const STATUS_LABEL: Record<BonusStatus, string> = {
  calculated: "Calculated",
  approved: "Approved",
  paid: "Paid",
};

export const STATUS_TONE: Record<BonusStatus, Tone> = {
  calculated: "neutral",
  approved: "info",
  paid: "success",
};

export const STATUSES: BonusStatus[] = ["calculated", "approved", "paid"];

/** What a payslip contributes to the bonus wage, per category (the server's api/bonus/engine.py). */
export const BASE_LABEL: Record<BonusCategory, Record<BonusBase, string>> = {
  staff: { basic: "Basic on each payslip", gross: "Gross earned on each payslip" },
  production: { gross: "Whole period pay on each payslip", basic: "Basic share of the pay (rate split)" },
};

export const ROUNDING_LABEL: Record<BonusRounding, string> = {
  paise: "To the paisa",
  rupee: "To the nearest rupee",
  rupee_up: "Up to the next rupee",
};

/** The rules of a category as short "label: value" chips (the strip at the top of a category page and the hub). */
export function rulesChips(
  category: BonusCategory,
  rules: BonusRules,
): { key: string; label: string; value: string }[] {
  return [
    { key: "percent", label: "Rate", value: percent(rules.percent) },
    { key: "wageCeiling", label: "Wage ceiling", value: `${money(rules.wageCeiling)} a payslip` },
    { key: "eligibilityCeiling", label: "Eligible up to", value: money(rules.eligibilityCeiling) },
    {
      key: "minDaysWorked",
      label: "Minimum days",
      value: `${rules.minDaysWorked}${rules.enforceMinDays ? "" : " (not enforced)"}`,
    },
    { key: "base", label: "Bonus wage", value: BASE_LABEL[category][rules.base] },
    { key: "fyStartMonth", label: "Year starts", value: MONTHS[rules.fyStartMonth - 1] ?? String(rules.fyStartMonth) },
    { key: "includeLeavers", label: "Leavers", value: rules.includeLeavers ? "Included" : "Left out" },
    { key: "rounding", label: "Rounding", value: ROUNDING_LABEL[rules.rounding] },
  ];
}

// ── filters ──

export type RowFilter = {
  search: string;
  department: string;
  /** Register: a status or "all". Preview: "eligible", "ineligible" or "all". */
  state: string;
};

export const EMPTY_FILTER: RowFilter = { search: "", department: "all", state: "all" };

const matches = (row: { employeeName: string; employeeCode: string }, search: string) => {
  const s = search.trim().toLowerCase();
  return !s || row.employeeName.toLowerCase().includes(s) || row.employeeCode.toLowerCase().includes(s);
};

export function filterPreview(rows: BonusPreviewRow[], f: RowFilter): BonusPreviewRow[] {
  return rows.filter(
    (r) =>
      matches(r, f.search) &&
      (f.department === "all" || (r.department ?? "") === f.department) &&
      (f.state === "all" || (f.state === "eligible") === r.eligible),
  );
}

export function filterRegister(rows: BonusRow[], f: RowFilter): BonusRow[] {
  return rows.filter(
    (r) =>
      matches(r, f.search) &&
      (f.department === "all" || (r.department ?? "") === f.department) &&
      (f.state === "all" || r.status === f.state),
  );
}

/** The departments in the rows, sorted, for the department chooser (a row without one is "No department"). */
export function departmentsOf(rows: { department: string | null }[]): string[] {
  return [...new Set(rows.map((r) => r.department ?? ""))].sort((a, b) => a.localeCompare(b));
}

// ── totals ──

export type RegisterTotals = {
  employees: number;
  total: number;
  average: number;
  byStatus: Record<BonusStatus, { count: number; amount: number }>;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function registerTotals(rows: BonusRow[]): RegisterTotals {
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, { count: 0, amount: 0 }])) as RegisterTotals["byStatus"];
  let total = 0;
  for (const r of rows) {
    byStatus[r.status].count += 1;
    byStatus[r.status].amount = round2(byStatus[r.status].amount + r.bonusAmount);
    total = round2(total + r.bonusAmount);
  }
  return { employees: rows.length, total, average: rows.length ? round2(total / rows.length) : 0, byStatus };
}

// ── row actions ──

export type RowAction = { to: BonusStatus; label: string; color: "emerald" | "blue" | "amber" };

/** The status changes offered on a row: forward one step, and back one step (both audited on the server). */
export function rowActions(status: BonusStatus): RowAction[] {
  switch (status) {
    case "calculated":
      return [{ to: "approved", label: "Approve", color: "emerald" }];
    case "approved":
      return [
        { to: "paid", label: "Mark as paid", color: "blue" },
        { to: "calculated", label: "Back to calculated", color: "amber" },
      ];
    case "paid":
      return [{ to: "approved", label: "Back to approved", color: "amber" }];
  }
}

// ── the financial year ──

/** "2025-26" for a date and the year's first month (1-12), as the server labels it. */
export function fyLabelFor(d: Date, fyStartMonth: number): string {
  const start = d.getMonth() + 1 >= fyStartMonth ? d.getFullYear() : d.getFullYear() - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

/** The years a picker offers: the server's list, with the year asked for kept in it when it is not. */
export function yearChoices(options: string[], asked: string): string[] {
  return options.includes(asked) || !asked ? options : [asked, ...options];
}

// ── paging ──

export function pageOf<T>(rows: T[], page: number, size: number): { rows: T[]; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(Math.max(1, page), pages);
  return { rows: rows.slice((at - 1) * size, at * size), pages, page: at };
}
