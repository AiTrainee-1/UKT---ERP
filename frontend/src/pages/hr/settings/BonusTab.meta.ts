import type { SettingMeta } from "./kit/catalog";

/** The two pages of the tab (owner 2026-12-04): one per category. Each has its own values and its own Save. */
export type BonusSubTab = "staff" | "production";

type BonusSettingMeta = Omit<SettingMeta, "tab"> & { subTab: BonusSubTab };

/** Section headings, so the blocks and this list cannot drift apart. */
export const BONUS_SECTIONS = {
  staff: "Staff bonus settings",
  production: "Production bonus settings",
} as const;

/** The anchor id prefix of each page's settings ("staff-bonus-percent", "production-bonus-percent"). */
export const ID_PREFIX: Record<BonusSubTab, string> = { staff: "staff-bonus", production: "production-bonus" };

const WHO: Record<BonusSubTab, string> = { staff: "staff member", production: "production worker" };
function blocksOf(subTab: BonusSubTab): BonusSettingMeta[] {
  const id = (name: string) => `${ID_PREFIX[subTab]}-${name}`;
  const who = WHO[subTab];
  // not naming the other category, so a search for "production bonus" finds only production settings
  const other = "The other category keeps its own value.";
  const section = BONUS_SECTIONS[subTab];
  const kind = subTab === "staff" ? "staff" : "production";
  return [
    {
      id: id("percent"),
      subTab,
      section,
      title: "Bonus rate",
      purpose: `The share of each eligible ${who}'s bonus wage for the financial year that is paid as statutory bonus. ${other}`,
      keywords: ["bonus percent", "8.33", "payment of bonus act", "statutory", kind, "rate"],
    },
    {
      id: id("band"),
      subTab,
      section,
      title: "Lowest and highest rate allowed",
      purpose:
        "The band the bonus rate must stay in. The Payment of Bonus Act allows 8.33% to 20%; an establishment the Act does not cover can widen it on purpose.",
      keywords: ["minimum", "maximum", "8.33", "20", "act range", kind],
    },
    {
      id: id("wage-ceiling"),
      subTab,
      section,
      title: "Wage ceiling",
      purpose: `The most of one payslip's wage that counts towards a ${who}'s bonus wage: a payslip above it counts as this amount. ${other}`,
      keywords: ["7000", "wage ceiling", "cap", "per payslip", kind],
    },
    {
      id: id("eligibility"),
      subTab,
      section,
      title: "Eligibility limit",
      purpose: `Who gets a bonus at all: a ${who} whose latest payslip wage in the year is above this amount gets none. ${other}`,
      keywords: ["eligibility ceiling", "21000", "eligible", "salary limit", kind],
    },
    {
      id: id("min-days"),
      subTab,
      section,
      title: "Minimum days worked",
      purpose: `The days a ${who} must have worked in the year (present and paid-leave days on the year's payslips${
        subTab === "production" ? "; a production payslip counts its shifts" : ""
      }). Shown on every row; it leaves people out only when it is enforced.`,
      keywords: ["30 days", "minimum days", "worked days", "enforce", "eligibility", kind],
    },
    {
      id: id("base"),
      subTab,
      section,
      title: "Bonus wage base",
      purpose:
        subTab === "staff"
          ? "What each staff payslip contributes to the bonus wage: its Basic, or its whole earned gross."
          : "What each production payslip contributes to the bonus wage: its whole period pay, or the Basic share of it from the worker's rate split (Basic of the rate per shift).",
      keywords: ["basic", "gross", "wage", "base", "calculation method", "rate split", kind],
    },
    {
      id: id("leavers"),
      subTab,
      section,
      title: "Include employees who left during the year",
      purpose: `Off: only active ${who}s are listed. On: those who are no longer active but have a payslip in the year are listed and paid too.`,
      keywords: ["leavers", "resigned", "inactive", "left", "exit", "full and final", kind],
    },
    {
      id: id("fy-start"),
      subTab,
      section,
      title: "Financial year start month",
      purpose: `The month the bonus year of ${kind} begins: it decides which payslips make up a year and which year the ${kind} bonus page opens on.`,
      keywords: ["fy", "april", "bonus year", "financial year", "accounting year", kind],
    },
    {
      id: id("rounding"),
      subTab,
      section,
      title: "Rounding",
      purpose: "How each bonus amount is rounded: to the paisa, to the nearest rupee or up to the next rupee.",
      keywords: ["round", "rupee", "paisa", "decimal", kind],
    },
  ];
}

const BLOCKS: BonusSettingMeta[] = [...blocksOf("staff"), ...blocksOf("production")];

/** Every setting on the Bonus tab, for the page's search (see kit/catalog.ts). */
export const BONUS_SETTINGS: SettingMeta[] = BLOCKS.map(({ subTab: _subTab, ...meta }) => ({ ...meta, tab: "bonus" }));

/** The page each setting is on (the address `?tab=bonus#production-bonus-percent` opens it). */
export const BONUS_SUB_TAB_OF: Record<string, BonusSubTab> = Object.fromEntries(BLOCKS.map((b) => [b.id, b.subTab]));

/** The title and purpose a block shows (the same words the search finds). */
export function bonusText(id: string): { title: string; purpose: string } {
  const block = BLOCKS.find((b) => b.id === id);
  if (!block) throw new Error(`No bonus setting "${id}"`);
  return { title: block.title, purpose: block.purpose };
}
