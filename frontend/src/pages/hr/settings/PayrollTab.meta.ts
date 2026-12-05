import type { SettingMeta } from "./kit/catalog";

export type PayrollSubTab = "rates" | "bonus" | "otCompensation";

type PayrollSettingMeta = Omit<SettingMeta, "tab"> & { subTab: PayrollSubTab };

/** Section headings, so the blocks and this list cannot drift apart. */
export const PAYROLL_SECTIONS = {
  calendar: "Pay calendar (company-wide)",
  bonus: "Staff statutory bonus",
  features: "OT & Compensation Features",
} as const;

const S = PAYROLL_SECTIONS;

/**
 * Every setting block on the Staff Payroll tab (tab id "payroll"): its anchor id, the sub-tab it sits in, and the words the
 * block shows. The suggested rate per shift for new production employees and the production bonus are on the Production
 * Payroll tab (Pay & Bonus).
 */
const BLOCKS: PayrollSettingMeta[] = [
  {
    id: "pay-day",
    subTab: "rates",
    section: S.calendar,
    title: "Salary pay day",
    purpose:
      "The day of the month by which last month's salary should be paid. One company-wide value that applies to staff and production alike. Only the MD portal uses it, to warn when payroll is late; it does not change any pay.",
    keywords: ["salary day", "due date", "late payroll", "md portal", "company wide", "everyone", "production"],
  },
  {
    id: "fy-start-month",
    subTab: "rates",
    section: S.calendar,
    title: "Financial year start month",
    purpose:
      "The month your financial year begins. One company-wide value that applies to staff and production alike: the financial-year periods of payroll reports and the MD portal. The statutory bonus has a financial year of its own for each category (Settings, Bonus).",
    keywords: ["fy", "april", "financial year", "company wide", "everyone", "production"],
  },
  {
    id: "bonus-percent",
    subTab: "bonus",
    section: S.bonus,
    title: "Staff bonus settings moved",
    purpose:
      "The staff statutory bonus has its own settings now, apart from production: Settings, Bonus, Staff bonus settings (rate, wage ceiling, eligibility limit, minimum days, wage base, leavers, financial year and rounding).",
    keywords: ["bonus", "staff bonus", "moved", "where"],
  },
  {
    id: "compensation-features",
    subTab: "otCompensation",
    section: S.features,
    title: "OT & Compensation features",
    purpose:
      "One switch that pauses or resumes everything the Compensation features do by themselves: finding overtime and giving the next-day allowance, adding OT pay to payslips, announced late-in / early-out days, birthday leave, and Compensation Days excusing late and permission marks. The Compensation page always stays in the sidebar; each feature has its own switch on the Compensation tab.",
    keywords: ["overtime", "compensation", "master switch", "compensation day", "ot pay", "birthday", "allowance"],
  },
];

/** Every setting on the Staff Payroll tab, for the page's search (see kit/catalog.ts). */
export const PAYROLL_SETTINGS: SettingMeta[] = BLOCKS.map(({ subTab: _subTab, ...meta }) => ({
  ...meta,
  tab: "payroll",
}));

/** Which sub-tab holds each setting, so a link or a search result can open it. */
export const PAYROLL_SUB_TAB_OF: Record<string, PayrollSubTab> = Object.fromEntries(
  BLOCKS.map((b) => [b.id, b.subTab]),
);

/** The title and purpose a block shows (the same words the search finds). */
export function payrollText(id: string): { title: string; purpose: string } {
  const block = BLOCKS.find((b) => b.id === id);
  if (!block) throw new Error(`No Payroll setting "${id}"`);
  return { title: block.title, purpose: block.purpose };
}
