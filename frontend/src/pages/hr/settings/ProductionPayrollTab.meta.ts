import type { PayCycle } from "@/lib/api-client/custom-hooks";
import type { SettingMeta } from "./kit/catalog";
import { CYCLE_INFO, CYCLES, isConsolidated } from "./production-payroll/cycles";

/** The sub-tabs: the read-only Overview, one per pay cycle (its period rule), and Pay & Bonus. */
export type ProductionPayrollSubTab = "overview" | PayCycle | "payBonus";

type ProductionSettingMeta = Omit<SettingMeta, "tab"> & { subTab: ProductionPayrollSubTab };

/** Section headings, so the blocks and this list cannot drift apart. */
export const PRODUCTION_SECTIONS = {
  shift: "Shifts earned, pay and PF / ESI",
  pay: "Rate for new production employees",
  bonus: "Production statutory bonus",
} as const;

/**
 * Each cycle's section heading: "Weekly pay period"; "BiWeekly pay windows" / "Monthly pay windows" (2026-12-04: windows
 * of 2 / 4 weeks of the Weekly payroll). What a late day costs is on Late Detection -> Production (the Weekly rules).
 */
export const CYCLE_SECTIONS: Record<PayCycle, { period: string }> = Object.fromEntries(
  CYCLES.map((cycle) => [
    cycle,
    { period: `${CYCLE_INFO[cycle].label} ${isConsolidated(cycle) ? "pay windows" : "pay period"}` },
  ]),
) as Record<PayCycle, { period: string }>;

const S = PRODUCTION_SECTIONS;

const CYCLE_WORDS: Record<PayCycle, string[]> = {
  weekly: ["weekly", "week", "one week", "7 days"],
  biweekly: ["biweekly", "bi-weekly", "fortnight", "two weeks", "2 weeks", "14 days"],
  monthly: ["monthly", "four weeks", "4 weeks", "28 days"],
};

/**
 * The two setting blocks of one cycle's sub-tab. Weekly: its period rule (week start, first period start). BiWeekly /
 * Monthly (2026-12-04): the weeks they follow (the Weekly ones, read only) and their first week. The ids stay the same, so
 * old links (#biweekly-first-period) still open the right block.
 */
function cycleBlocks(cycle: PayCycle): ProductionSettingMeta[] {
  const { label, weeks, days, every } = CYCLE_INFO[cycle];
  const length = weeks === 1 ? "one whole week" : `${weeks} whole weeks`;
  const words = CYCLE_WORDS[cycle];
  if (isConsolidated(cycle)) {
    return [
      {
        id: `${cycle}-week-start`,
        subTab: cycle,
        section: CYCLE_SECTIONS[cycle].period,
        title: `Weeks (${label})`,
        purpose: `${label} has no week start of its own: its windows are made of the Weekly weeks, so changing the Weekly week start moves them too. Payroll is generated only on the Weekly page, for every production worker.`,
        keywords: [...words, "week start", "weekday", "weekly weeks", "window", "pay period"],
      },
      {
        id: `${cycle}-first-period`,
        subTab: cycle,
        section: CYCLE_SECTIONS[cycle].period,
        title: `First week (${label})`,
        purpose: `The weekly period the ${label} windows are counted from: every window is ${weeks} consecutive weeks of the Weekly payroll, forwards and backwards from it. It must be the first day of a weekly period and after the last finalized ${label} window. Until one is saved it is derived from the old first period start.`,
        keywords: [...words, "first week", "window", "anchor", "start date", "first period", "counted from"],
      },
    ];
  }
  return [
    {
      id: `${cycle}-week-start`,
      subTab: cycle,
      section: CYCLE_SECTIONS[cycle].period,
      title: `Week starts on (${label})`,
      purpose: `Which weekday each ${label} pay period starts on, any of the seven; the week ends the day before (Monday → Sunday, Wednesday → Tuesday). A ${label} period is ${length}, ${days} days, paid ${every}. The BiWeekly and Monthly windows are made of these weeks.`,
      keywords: [
        ...words,
        "week start",
        "weekday",
        "week day",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
        "pay period",
      ],
    },
    {
      id: `${cycle}-first-period`,
      subTab: cycle,
      section: CYCLE_SECTIONS[cycle].period,
      title: `First period starts on (${label})`,
      purpose:
        "Optional for Weekly: every week starts on the weekday above whatever date is here, so Weekly periods are the same with or without it.",
      keywords: [...words, "anchor", "start date", "first period", "counted from"],
    },
  ];
}

/** Every setting block on the Production Payroll tab: its anchor id, its sub-tab, and the words the block shows. */
const BLOCKS: ProductionSettingMeta[] = [
  {
    id: "prod-shifts-earned",
    subTab: "overview",
    section: S.shift,
    title: "How a production day earns pay",
    purpose:
      "A day's punches become shifts earned by the rules on the Production Shifts tab (the day's group, its ladder, the unpaid breaks left out). Pay is the shifts earned times the worker's own Salary Per Shift. Days before the rules' start date keep the old calculation.",
    keywords: [
      "shifts earned",
      "production shifts",
      "ladder",
      "segments",
      "punch times",
      "salary per shift",
      "attendance",
      "overview",
    ],
  },
  {
    id: "prod-pf-esi-where",
    subTab: "overview",
    section: S.shift,
    title: "PF and ESI on production payslips",
    purpose:
      "Production PF and ESI are rules on the PF & ESI tab, Production page: a salary range, what it is measured on and a percentage. Only workers switched ON in Employees, Co Emp pay them. Here you only see how a week's pay is scaled to a month, the same for every pay category.",
    keywords: ["pf", "esi", "provident fund", "production", "monthly estimate", "co emp", "rules", "pf & esi"],
  },
  {
    id: "prod-assigned-shifts",
    subTab: "overview",
    section: S.shift,
    title: "Assigned production shift rules",
    purpose:
      "Read-only: the production shifts kept in Manage Shifts. Before the Production Shifts rules start, late detection compares a worker's punches with the shift assigned that day (no assigned shift: never late). From their start date the day's group on the Production Shifts tab is used instead.",
    keywords: ["assigned shift", "grace", "shift template", "manage shift", "late"],
  },
  ...CYCLES.flatMap(cycleBlocks),
  {
    id: "default-salary-per-shift",
    subTab: "payBonus",
    section: S.pay,
    title: "Suggested rate per shift for new production employees",
    purpose:
      "The Salary Per Shift filled in for you when you add a new production employee. Pay always uses each employee's own rate, so changing it never changes anyone's pay.",
    keywords: ["default salary per shift", "rate", "add employee", "production", "new employee"],
  },
  {
    id: "prod-bonus-percent",
    subTab: "payBonus",
    section: S.bonus,
    title: "Production bonus settings moved",
    purpose:
      "The production statutory bonus has its own settings now, apart from staff: Settings, Bonus, Production bonus settings (rate, wage ceiling, eligibility limit, minimum days, wage base, leavers, financial year and rounding).",
    keywords: ["bonus", "production bonus", "moved", "where"],
  },
];

/** Every setting on the Production Payroll tab, for the page's search (see kit/catalog.ts). */
export const PRODUCTION_PAYROLL_SETTINGS: SettingMeta[] = BLOCKS.map(({ subTab: _subTab, ...meta }) => ({
  ...meta,
  tab: "production_payroll",
}));

/** Which sub-tab holds each setting, so a link or a search result can open it. */
export const PRODUCTION_SUB_TAB_OF: Record<string, ProductionPayrollSubTab> = Object.fromEntries(
  BLOCKS.map((b) => [b.id, b.subTab]),
);

/** The title and purpose a block shows (the same words the search finds). */
export function productionText(id: string): { title: string; purpose: string } {
  const block = BLOCKS.find((b) => b.id === id);
  if (!block) throw new Error(`No Production Payroll setting "${id}"`);
  return { title: block.title, purpose: block.purpose };
}
