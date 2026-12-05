import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMdPage, type RenderedPage } from "@/pages/md/testing/renderMdPage";
import ProductionPayrollTab from "../ProductionPayrollTab";
import { PRODUCTION_PAYROLL_SETTINGS } from "../ProductionPayrollTab.meta";

// jsdom render checks of Settings -> Production Payroll with a fake server: the five sub-tabs (the read-only Overview, one per
// pay cycle, Pay & Bonus). Weekly (the payroll source of truth since 2026-12-04): its next periods as the SERVER answers them
// (the saved schedule, or the server's preview of what is typed, never the page's own maths), its Save sending only its period
// keys (never a late value, so it can never overwrite what Late Detection saved) and its schedule tools (history, Reset,
// Remove generated payroll). BiWeekly / Monthly generate nothing: their windows of the Weekly payroll counted from a first
// week (saved, or derived from the old first period start), the server's preview of a typed first week (its windows or why
// it cannot be saved), the save sending only {prodCycles: {[cycle]: {firstWeek}}} (null = derived), Remove generated payroll
// for old per-cycle drafts only. Pay & Bonus sends only what changed.

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

type Slab = { fromLates: number; deductionShifts: number };
type Stored = {
  weekStart?: string;
  anchorDate?: string;
  firstWeek?: string;
  lateFreeAllowance?: number;
  lateSlabs?: Slab[];
};

const SAVED = {
  companyName: "UK Textiles",
  companyLogo: null,
  prodAttendanceMode: "strict",
  prodLateDetectionEnabled: true,
  prodLateFreeAllowance: 3,
  prodLateDeductionSlabs: [
    { fromLates: 3, deductionShifts: 0.25 },
    { fromLates: 6, deductionShifts: 0.5 },
  ],
  defaultSalaryPerShift: 300,
  bonusFyStartMonth: 4,
  companyWideRulesEditable: true,
};
/** What PayrollSettings.prod_cycles holds: Weekly set up, BiWeekly with a date and its own late rules, Monthly empty. */
const STORED: Record<string, Stored> = {
  weekly: { weekStart: "monday" },
  biweekly: {
    weekStart: "monday",
    anchorDate: "2026-09-21",
    lateFreeAllowance: 1,
    lateSlabs: [{ fromLates: 1, deductionShifts: 0.5 }],
  },
  monthly: {},
};
const NEXT: Record<string, unknown> = {
  weekly: {
    cycle: "weekly",
    label: "Weekly",
    days: 7,
    periodStart: "2026-10-05",
    periodEnd: "2026-10-11",
    periodEnded: true,
  },
  biweekly: {
    cycle: "biweekly",
    label: "BiWeekly",
    days: 14,
    periodStart: "2026-09-21",
    periodEnd: "2026-10-04",
    periodEnded: true,
  },
  monthly: {
    status: 400,
    body: { error: "Set the first period start date for Monthly in Settings -> Production Payroll -> Monthly." },
  },
};
const RUNS: Record<string, unknown[]> = {
  weekly: [
    { id: 1, periodStart: "2026-10-05", periodEnd: "2026-10-11", salaryMode: "shift", payCycle: null },
    { id: 2, periodStart: "2026-09-28", periodEnd: "2026-10-04", salaryMode: "shift", payCycle: "weekly" },
  ],
  biweekly: [],
  monthly: [],
};
type Period = { periodStart: string; periodEnd: string; days: number; label: string; periodEnded?: boolean };
const per = (periodStart: string, periodEnd: string, days: number, label: string, periodEnded = false): Period => ({
  periodStart,
  periodEnd,
  days,
  label,
  periodEnded,
});
/** The server's schedule of each saved rule (production_schedule_views.production_schedule), today Mon 12 Oct 2026. */
const SCHEDULE_VIEW: Record<string, { current: Period; next: Period; then: Period[] } | null> = {
  weekly: {
    current: per("2026-10-12", "2026-10-18", 7, "12 Oct – 18 Oct 2026"),
    next: per("2026-10-05", "2026-10-11", 7, "5 Oct – 11 Oct 2026", true),
    then: [
      per("2026-10-12", "2026-10-18", 7, "12 Oct – 18 Oct 2026"),
      per("2026-10-19", "2026-10-25", 7, "19 Oct – 25 Oct 2026"),
      per("2026-10-26", "2026-11-01", 7, "26 Oct – 1 Nov 2026"),
    ],
  },
  biweekly: {
    current: per("2026-10-05", "2026-10-18", 14, "5 Oct – 18 Oct 2026"),
    next: per("2026-09-21", "2026-10-04", 14, "21 Sep – 4 Oct 2026", true),
    then: [
      per("2026-10-05", "2026-10-18", 14, "5 Oct – 18 Oct 2026"),
      per("2026-10-19", "2026-11-01", 14, "19 Oct – 1 Nov 2026"),
      per("2026-11-02", "2026-11-15", 14, "2 Nov – 15 Nov 2026"),
    ],
  },
  monthly: null,
};
const DRAFTS = [
  {
    ...per("2026-09-28", "2026-10-04", 7, "28 Sep – 4 Oct 2026", true),
    people: 2,
    inactive: 1,
    net: 7000,
    onSchedule: true,
  },
];
function scheduleFor(cycle: string, frontier: string | null) {
  const view = SCHEDULE_VIEW[cycle];
  const label = { weekly: "Weekly", biweekly: "BiWeekly", monthly: "Monthly" }[cycle];
  return {
    cycle,
    label,
    frontier,
    history: [],
    historyText: frontier ? "Monday weeks." : null,
    configError: view
      ? null
      : `Set the first period start date for ${label} in Settings -> Production Payroll -> ${label}.`,
    aligned: true,
    current: view?.current ?? null,
    next: view?.next ?? null,
    then: view?.then ?? [],
    generatedPeriods: cycle === "weekly" ? DRAFTS : [],
    reset: {
      cycle,
      label,
      frontier,
      effectiveFrom: frontier ? "2026-09-28" : null,
      after: view,
      drafts: cycle === "weekly" ? DRAFTS : [],
      people: cycle === "weekly" ? 2 : 0,
      net: cycle === "weekly" ? 7000 : 0,
      problem: null,
    },
    wholeCompany: true,
    can: { reset: true, remove: true },
    why: { reset: null, remove: null },
  };
}
/**
 * The server's preview of the values typed (production_schedule_views.production_schedule_preview), for the values these
 * tests type. Weekly is finalized up to Sun 4 Oct, so a new week start applies from Mon 5 Oct with one longer period.
 */
function previewFor(params: URLSearchParams) {
  const cycle = params.get("cycle") ?? "";
  const weekStart = params.get("weekStart") ?? "monday";
  const anchorDate = params.get("anchorDate") ?? "";
  const label = { weekly: "Weekly", biweekly: "BiWeekly", monthly: "Monthly" }[cycle];
  const base = { cycle, label, problem: null, current: null, draftsReplaced: [], gapDays: [] };
  const view = (next: Period, then: Period[], extra: Record<string, unknown> = {}) => ({
    current: next,
    next,
    then,
    history: [],
    historyText: null,
    aligned: true,
    weekStart,
    anchorDate: anchorDate || null,
    firstPeriod: null,
    effectiveFrom: null,
    ...extra,
  });
  if (cycle === "weekly" && weekStart === "sunday") {
    const first = per("2026-10-05", "2026-10-17", 13, "5 Oct – 17 Oct 2026");
    return {
      ...base,
      frontier: "2026-10-04",
      proposed: view(first, [per("2026-10-18", "2026-10-24", 7, "18 Oct – 24 Oct 2026")], {
        firstPeriod: first,
        effectiveFrom: "2026-10-05",
        historyText: "Sunday weeks from 5 Oct 2026; Monday weeks before.",
      }),
      change: { anchorMoved: false, effectiveFrom: "2026-10-05", firstPeriod: first },
    };
  }
  if (cycle === "weekly") {
    // no frontier in this answer: the rule replaces the old one, and the Monday-week drafts are replaced when generated
    return {
      ...base,
      frontier: null,
      proposed: view(per("2026-09-30", "2026-10-06", 7, "30 Sep – 6 Oct 2026", true), []),
      change: { anchorMoved: false, effectiveFrom: null, firstPeriod: null },
      draftsReplaced: DRAFTS,
    };
  }
  if (cycle === "monthly" && anchorDate === "2026-10-07") {
    return {
      ...base,
      frontier: null,
      proposed: view(
        per("2026-10-12", "2026-11-08", 28, "12 Oct – 8 Nov 2026"),
        [per("2026-11-09", "2026-12-06", 28, "9 Nov – 6 Dec 2026")],
        { anchorDate: "2026-10-12" },
      ),
      change: { anchorMoved: true, effectiveFrom: null, firstPeriod: null },
    };
  }
  if (cycle === "monthly" && anchorDate === "2026-08-31") {
    return {
      ...base,
      frontier: "2026-09-27",
      problem: "Monthly first period start Mon 31 Aug 2026 is inside a finalized period.",
      proposed: null,
      change: null,
    };
  }
  return {
    ...base,
    frontier: null,
    proposed: view(per("2026-10-05", "2026-11-01", 28, "5 Oct – 1 Nov 2026"), []),
    change: { anchorMoved: false, effectiveFrom: null, firstPeriod: null },
  };
}

// ── BiWeekly / Monthly (2026-12-04): windows of the Weekly payroll counted from a first week ─────────────────────────
// The Weekly page has finalized every week up to Sun 4 Oct; the last finalized BiWeekly window ends Sun 20 Sep (and was
// paid); nothing is finalized on Monthly. GET payroll/production/consolidated/schedule answers like the server: the first
// week (saved, or derived from the old first period start), the frontier, the windows around today (newest first), and
// with ?firstWeek= the same for a first week not saved yet, or why it cannot be saved.

type Consolidated = "biweekly" | "monthly";
const DAY_MS = 86_400_000;
const addIso = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`)).getUTCDay();
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (iso: string) => `${Number(iso.slice(8))} ${MONTH_NAMES[Number(iso.slice(5, 7)) - 1]}`;
const rangeLabel = (a: string, b: string) => `${shortDay(a)} – ${shortDay(b)} ${b.slice(0, 4)}`;
const WEEKS_FINALIZED_TO = "2026-10-04";
const FRONTIER: Record<Consolidated, string | null> = { biweekly: "2026-09-20", monthly: null };
const WINDOW_WEEKS: Record<Consolidated, number> = { biweekly: 2, monthly: 4 };
const CYCLE_LABEL: Record<string, string> = { weekly: "Weekly", biweekly: "BiWeekly", monthly: "Monthly" };
const STATE_LABEL: Record<string, string> = {
  open: "Open",
  ready: "Ready to finalize",
  finalized: "Finalized",
  paid: "Paid",
};

/** The first Monday on or after the old first period start (production_consolidation.derived_first_week). */
const derivedFirstWeek = (cycle: Consolidated) => {
  const anchor = stored[cycle]?.anchorDate;
  return anchor ? addIso(anchor, (8 - weekdayOf(anchor)) % 7) : null;
};
const firstWeekOf = (cycle: Consolidated) => {
  const saved = stored[cycle]?.firstWeek ?? null;
  const firstWeek = saved ?? derivedFirstWeek(cycle);
  const label = CYCLE_LABEL[cycle];
  return {
    firstWeek,
    firstWeekSaved: !!saved,
    firstWeekProblem: firstWeek
      ? null
      : `Set the first week of ${label} in Settings -> Production Payroll -> ${label}.`,
    windowWeeks: WINDOW_WEEKS[cycle],
  };
};

/** Five windows of the grid counted from `firstWeek`: two before the one holding today (Mon 12 Oct), it, two after. */
function windowsFrom(cycle: Consolidated, firstWeek: string) {
  const size = WINDOW_WEEKS[cycle];
  const span = size * 7;
  const frontier = FRONTIER[cycle];
  const k = Math.floor((Date.parse("2026-10-12T00:00:00Z") - Date.parse(`${firstWeek}T00:00:00Z`)) / (span * DAY_MS));
  const out = [];
  for (let i = k - 2; i <= k + 2; i++) {
    const start = addIso(firstWeek, i * span);
    const end = addIso(start, span - 1);
    const weeks = Array.from({ length: size }, (_, w) => {
      const ws = addIso(start, w * 7);
      const we = addIso(ws, 6);
      const finalized = we <= WEEKS_FINALIZED_TO;
      return {
        periodStart: ws,
        periodEnd: we,
        label: rangeLabel(ws, we),
        state: finalized ? "finalized" : "not_generated",
        stateLabel: finalized ? "Payroll Done" : "Not generated",
        finalized,
        weeklyPaid: false,
        rows: 0,
        ended: we < "2026-10-12",
      };
    });
    const weeksFinalized = weeks.filter((w) => w.finalized).length;
    const state = frontier && end <= frontier ? "paid" : weeksFinalized === size ? "ready" : "open";
    out.push({
      periodStart: start,
      periodEnd: end,
      label: rangeLabel(start, end),
      days: span,
      weeks,
      weeksFinalized,
      state,
      stateLabel: STATE_LABEL[state],
      ended: end < "2026-10-12",
      // the window after the last finalized one; with none finalized, the one holding the first week
      isNext: frontier ? false : start === firstWeek,
      rows: 0,
      paid: state === "paid",
    });
  }
  if (frontier) {
    const next = out.find((w) => w.periodStart > frontier);
    if (next) next.isNext = true;
  }
  return out.reverse();
}

/** Why a typed first week cannot be saved (production_consolidation.anchor_problem), else null. */
function firstWeekProblem(cycle: Consolidated, day: string): string | null {
  const label = CYCLE_LABEL[cycle];
  const frontier = FRONTIER[cycle];
  if (weekdayOf(day) !== 1) {
    const held = addIso(day, -((weekdayOf(day) + 6) % 7));
    return `${label} first week ${day} is not the first day of a weekly period: the weekly period holding it is ${rangeLabel(held, addIso(held, 6))}. Windows are made of whole weeks.`;
  }
  if (frontier && day <= frontier) {
    return `${label} windows up to Sun 20 Sep 2026 are finalized and never move: choose a weekly period starting after Sun 20 Sep 2026.`;
  }
  return null;
}

function consolidatedFor(params: URLSearchParams) {
  const cycle = params.get("cycle") as Consolidated;
  const typed = params.get("firstWeek");
  const info = firstWeekOf(cycle);
  const problem = typed ? firstWeekProblem(cycle, typed) : null;
  return {
    cycle,
    label: CYCLE_LABEL[cycle],
    windowWeeks: WINDOW_WEEKS[cycle],
    firstWeek: info.firstWeek,
    firstWeekSaved: info.firstWeekSaved,
    frontier: FRONTIER[cycle],
    weekStart: stored.weekly?.weekStart ?? "monday",
    problem: info.firstWeekProblem,
    windows: info.firstWeek ? windowsFrom(cycle, info.firstWeek) : [],
    proposed: typed ? { firstWeek: typed, problem, windows: problem ? [] : windowsFrom(cycle, typed) } : null,
  };
}

/** A first week the preview accepts but the save refuses (a window was finalized meanwhile on another screen). */
const REFUSED_ON_SAVE = "2026-10-19";
const REFUSED_TEXT =
  "BiWeekly windows up to Sun 1 Nov 2026 are finalized and never move: choose a weekly period starting after Sun 1 Nov 2026.";

/** Old per-cycle BiWeekly drafts (generated before 4 Dec 2026), which Remove generated payroll can still delete. */
const OLD_DRAFTS = [
  {
    ...per("2026-09-21", "2026-10-04", 14, "21 Sep – 4 Oct 2026", true),
    people: 1,
    inactive: 0,
    net: 4200,
    onSchedule: true,
  },
];

const SHIFTS = [
  {
    id: 1,
    name: "Production A",
    shiftType: "production",
    startTime: "08:00:00",
    endTime: "17:00:00",
    genderRule: "any",
    gracePeriodMinutes: 10,
    isDefault: true,
    isActive: true,
  },
  {
    id: 2,
    name: "Office",
    shiftType: "staff",
    startTime: "09:00:00",
    endTime: "17:30:00",
    genderRule: "any",
    gracePeriodMinutes: 10,
    isDefault: false,
    isActive: true,
  },
];

let page: RenderedPage | undefined;
let puts: Record<string, unknown>[];
let posts: { path: string; body: Record<string, unknown> }[];
let stored: Record<string, Stored>;

beforeEach(() => {
  puts = [];
  posts = [];
  toast.mockClear();
  vi.setSystemTime(new Date(2026, 9, 12, 10, 0, 0)); // Mon 12 Oct 2026
});
afterEach(() => {
  page?.unmount();
  page = undefined;
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

/**
 * A fake /api/payroll-settings that stores prodCycles the way the server does (merge_prod_cycles: only the cycles and
 * keys sent change, null clears a key) and answers the way it does (every cycle, every key, shared values filled in).
 */
async function open(
  options: {
    saved?: Record<string, unknown>;
    stored?: Record<string, Stored>;
    readOnly?: boolean;
    frontier?: string | null;
    /** BiWeekly still has draft payroll generated per period before 2026-12-04. */
    oldDrafts?: boolean;
  } = {},
) {
  let base: Record<string, unknown> = { ...SAVED, ...options.saved };
  stored = JSON.parse(JSON.stringify(options.stored ?? STORED));
  const respond = () =>
    Object.fromEntries(
      ["weekly", "biweekly", "monthly"].map((cycle) => {
        const raw = stored[cycle] ?? {};
        return [
          cycle,
          {
            weekStart: raw.weekStart ?? "monday",
            anchorDate: raw.anchorDate ?? null,
            lateFreeAllowance: raw.lateFreeAllowance ?? base.prodLateFreeAllowance,
            lateSlabs: raw.lateSlabs ?? base.prodLateDeductionSlabs,
            ownLateRules: raw.lateFreeAllowance !== undefined || raw.lateSlabs !== undefined,
            ...(cycle === "weekly" ? {} : firstWeekOf(cycle as Consolidated)),
          },
        ];
      }),
    );
  page = await renderMdPage(
    () => <ProductionPayrollTab readOnly={options.readOnly} />,
    {
      "/api/auth/me": { role: "hr", employeeId: null, name: "Test HR", isSuperAdmin: true, permissions: {} },
      "/api/payroll-settings": (_params, init) => {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          puts.push(body);
          const { prodCycles, ...rest } = body;
          // a BiWeekly window was finalized on another screen after the preview: the server refuses (400)
          if (
            (prodCycles as { biweekly?: { firstWeek?: unknown } } | undefined)?.biweekly?.firstWeek === REFUSED_ON_SAVE
          ) {
            return { status: 400, body: { error: REFUSED_TEXT } };
          }
          base = { ...base, ...rest };
          for (const [cycle, patch] of Object.entries((prodCycles ?? {}) as Record<string, Record<string, unknown>>)) {
            const entry: Record<string, unknown> = { ...(stored[cycle] ?? {}) };
            for (const [key, value] of Object.entries(patch)) {
              if (value === null) delete entry[key];
              else entry[key] = value;
            }
            stored[cycle] = entry as Stored;
          }
        }
        return { ...base, prodCycles: respond() };
      },
      "/api/payroll/production/next-period": (params) => NEXT[params.get("cycle") ?? ""] as object,
      // the Tiffin Allowance sub-tab (2026-12-05): its own rule, never saved yet
      "/api/production-tiffin-settings": () => ({
        rule: {
          enabled: true,
          minShifts: 2,
          amountPerDay: 30,
          categories: ["weekly", "biweekly", "monthly"],
          updatedAt: null,
          updatedBy: null,
          isDefault: true,
          summary: "On: Rs 30.00 a day with 2.00 shifts or more (Weekly, BiWeekly, Monthly)",
          categoryLabels: {},
        },
        companyWide: true,
        canEdit: true,
      }),
      // the schedule (2026-12-03): the saved rule's periods, the server's preview of what is typed, Reset and Remove
      "/api/payroll/production/schedule": (params) => {
        const cycle = params.get("cycle") ?? "";
        const view = scheduleFor(cycle, options.frontier ?? null);
        // BiWeekly / Monthly: Reset is refused (409 "consolidated"); Remove still deletes old per-cycle drafts
        return cycle === "weekly"
          ? view
          : {
              ...view,
              generatedPeriods: cycle === "biweekly" && options.oldDrafts ? OLD_DRAFTS : [],
              can: { reset: false, remove: true },
            };
      },
      // BiWeekly / Monthly (2026-12-04): the first week, the frontier, the windows, and the preview of a typed first week
      "/api/payroll/production/consolidated/schedule": (params) => consolidatedFor(params),
      "/api/payroll/production/schedule/preview": (params) => previewFor(params),
      "/api/payroll/production/schedule/reset": (_params, init) => {
        posts.push({ path: "reset", body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        const view = SCHEDULE_VIEW.weekly!;
        return {
          cycle: "weekly",
          label: "Weekly",
          frontier: null,
          effectiveFrom: null,
          after: { ...view, history: [], historyText: null, aligned: true },
          removed: DRAFTS,
          people: 2,
          net: 7000,
        };
      },
      "/api/payroll/production/schedule/remove-preview": (params) => ({
        ...DRAFTS[0],
        cycle: params.get("cycle"),
        label: "28 Sep – 4 Oct 2026",
        rows: [
          {
            payrollId: 1,
            employeeId: 1,
            employeeCode: "W1",
            name: "Asha K",
            employeeStatus: "active",
            net: 3500,
            cleared: false,
            parked: false,
          },
          {
            payrollId: 2,
            employeeId: 2,
            employeeCode: "W2",
            name: "Ravi M",
            employeeStatus: "inactive",
            net: 3500,
            cleared: false,
            parked: false,
          },
        ],
        kept: [],
        excess: [],
        refusal: null,
        can: true,
        why: null,
      }),
      "/api/payroll/production/schedule/remove": (_params, init) => {
        posts.push({ path: "remove", body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return {
          ...DRAFTS[0],
          label: "28 Sep – 4 Oct 2026",
          rows: [],
          kept: [],
          excess: [],
          refusal: null,
          reason: "x",
        };
      },
      // the Overview's cards: one request for all three cycles (production_cycles_summary), as the server answers it
      "/api/payroll/production/cycles": () => ({
        cycles: (["weekly", "biweekly", "monthly"] as const).map((cycle) => {
          const card = {
            cycle,
            label: CYCLE_LABEL[cycle],
            days: { weekly: 7, biweekly: 14, monthly: 28 }[cycle],
            assigned: { weekly: 12, biweekly: 1, monthly: 0 }[cycle],
            generates: cycle === "weekly",
            consolidated: cycle !== "weekly",
            weekStart: stored[cycle]?.weekStart ?? "monday",
            anchorDate: stored[cycle]?.anchorDate ?? null,
            pending: { records: 0, employees: 0, amount: 0 },
          };
          if (cycle !== "weekly") {
            // the next window to finalize / pay, with its state (open / ready / finalized / paid)
            const info = firstWeekOf(cycle);
            const next = info.firstWeek ? windowsFrom(cycle, info.firstWeek).find((w) => w.isNext) : undefined;
            return {
              ...card,
              ...info,
              configured: !!info.firstWeek,
              configError: info.firstWeekProblem,
              next: next
                ? {
                    periodStart: next.periodStart,
                    periodEnd: next.periodEnd,
                    periodEnded: next.ended,
                    state: next.state,
                  }
                : null,
            };
          }
          const next = NEXT[cycle] as { periodStart?: string; periodEnd?: string; periodEnded?: boolean };
          return {
            ...card,
            roster: 13,
            configured: true,
            configError: null,
            next: { periodStart: next.periodStart, periodEnd: next.periodEnd, periodEnded: next.periodEnded },
          };
        }),
        totalProduction: 13,
        unassigned: 0,
      }),
      "/api/payroll/production": (params) => RUNS[params.get("cycle") ?? ""] ?? [],
      "/api/shifts": SHIFTS,
    },
    { path: "/hr/settings?tab=production_payroll" },
  );
  return page;
}

const q = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const text = (selector: string) => (q(selector)?.textContent ?? "").replace(/\s+/g, " ");
const buttonNamed = (name: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);
const tabNamed = (name: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (b) => b.querySelector(".ptab-label")?.textContent?.trim() === name,
  );
const input = (selector: string) => q(selector) as HTMLInputElement;
const hrefsIn = (selector: string) =>
  [...document.body.querySelectorAll<HTMLAnchorElement>(`${selector} a`)].map((a) => a.getAttribute("href"));
const requestsTo = (prefix: string) => page!.requests().filter((r) => r.startsWith(prefix));

async function press(name: string) {
  const b = buttonNamed(name);
  if (!b) throw new Error(`no button "${name}"`);
  await act(async () => b.click());
  await page!.settle();
}
async function openSubTab(name: string) {
  const b = tabNamed(name);
  if (!b) throw new Error(`no sub-tab "${name}"`);
  await act(async () => b.click());
  await page!.settle();
}
/** Presses the confirm button of the open "Save these changes?" dialog. */
async function confirm() {
  const b = q('[data-testid="confirm-settings-save"]');
  if (!b) throw new Error("no confirm dialog open");
  await act(async () => b.click());
  await page!.settle();
}
async function choose(selector: string, value: string) {
  await act(async () => {
    const select = q(selector) as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page!.settle();
}

const SUB_TABS = ["Overview", "Weekly", "BiWeekly", "Monthly", "Pay & Bonus", "Tiffin Allowance"];

describe("Settings -> Production Payroll", () => {
  it("opens on the Overview with the six sub-tabs: the chain, each cycle's rule in a line, and nothing to edit", async () => {
    await open();
    expect(SUB_TABS.map((n) => !!tabNamed(n))).toEqual([true, true, true, true, true, true]);
    expect(tabNamed("Late Detection")).toBeUndefined();
    expect(tabNamed("Attendance & Shift")).toBeUndefined();
    expect(tabNamed("Overview")?.getAttribute("aria-selected")).toBe("true");
    // the chain overview, from the saved settings: generated weekly for everyone, paid by pay category
    const overview = text('[data-testid="production-pay-overview"]');
    expect(overview).toContain("Generated weekly, paid by pay category");
    expect(overview).toContain("Every worker's weeks are generated and finalized on the Weekly page.");
    expect(overview).toContain("Late deductions are ON, by the Weekly late rules for every worker.");
    expect(overview).toContain("Statutory bonus");
    expect(overview).not.toContain("Confirm");
    // Weekly: the cycle that generates, for every production worker
    const weekly = text('[data-testid="production-cycle-summary-weekly"]');
    expect(weekly).toContain("7 days, paid every week · 12 workers paid weekly");
    expect(weekly).toContain("Generates the payroll of every production worker (13 now), week by week.");
    expect(weekly).toContain("First periodNot needed");
    expect(weekly).toContain("Current weekMon 12 Oct – Sun 18 Oct 2026");
    expect(weekly).toContain("Next to generateMon 5 Oct – Sun 11 Oct 2026 (ended)");
    expect(weekly).toContain("× 4 a week's pay");
    expect(weekly).toContain("Late days3 free, 2 slabs (Weekly rules)");
    // BiWeekly / Monthly: windows of the Weekly payroll, never generated, with the first week and the next window
    const biweekly = text('[data-testid="production-cycle-summary-biweekly"]');
    expect(biweekly).toContain("2 weeks (14 days), paid every two weeks · 1 worker");
    expect(biweekly).toContain("Never generated: each window is 2 weeks of the Weekly payroll");
    expect(biweekly).toContain("Weeks runMonday → Sunday (Weekly)");
    expect(biweekly).toContain("First weekMon 21 Sep 2026 (derived)");
    expect(biweekly).toContain("Next windowMon 21 Sep – Sun 4 Oct 2026 (ready to finalize)");
    expect(biweekly).toContain("× 4 a week's pay, each week");
    // BiWeekly's own late rules (1 free day, one slab) are not used: the Weekly ones are
    expect(biweekly).toContain("Late days3 free, 2 slabs (Weekly rules)");
    expect(biweekly).not.toContain("Next to generate");
    const monthly = text('[data-testid="production-cycle-summary-monthly"]');
    expect(monthly).toContain("4 weeks (28 days), paid every four weeks · 0 workers");
    expect(monthly).toContain("First weekNot set");
    expect(monthly).toContain("Next windowNot known");
    expect(text('[data-testid="production-cycle-problem-monthly"]')).toBe(
      "Set the first week of Monthly in Settings -> Production Payroll -> Monthly.",
    );
    expect(hrefsIn('[data-testid="production-cycle-summary-monthly"]')).toContain(
      "/hr/settings?tab=production_payroll#monthly-first-period",
    );
    // the three cycles come from one request
    expect(requestsTo("/api/payroll/production/cycles")).toHaveLength(1);
    // the steps, short, and where the production bonus is set now (Settings -> Bonus, 2026-12-04)
    expect(text('[data-testid="production-pay-steps"]')).toContain("New production employees start from ₹300 a shift.");
    expect(text('[data-testid="production-bonus-summary"]')).toContain("has its own settings, apart from staff");
    const bonusLinks = [
      ...document.body.querySelectorAll<HTMLAnchorElement>('[data-testid="production-bonus-summary"] a'),
    ].map((a) => a.getAttribute("href"));
    expect(bonusLinks).toEqual(["/hr/settings?tab=bonus#production-bonus-percent", "/hr/bonus/production"]);
    // links to where each part is set now
    const hrefs = [
      ...document.body.querySelectorAll<HTMLAnchorElement>('[data-testid="production-pay-overview"] a'),
    ].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/hr/settings?tab=production_payroll#default-salary-per-shift");
    expect(hrefs).toContain("/hr/settings?tab=late_detection#prod-late-switch");
    expect(hrefs).toContain("/hr/settings?tab=late_detection#weekly-late-allowance");
    expect(hrefs).not.toContain("/hr/settings?tab=late_detection#biweekly-late-allowance");
    // the read-only content of the old "Attendance & Shift" sub-tab
    expect(page!.text()).toContain("Shifts earned, pay and PF / ESI");
    expect(q('[data-testid="production-shifts-elsewhere"] a')?.getAttribute("href")).toBe(
      "/hr/settings?tab=production_shifts",
    );
    expect(q('[data-testid="production-attendance-elsewhere"] a')?.getAttribute("href")).toBe(
      "/hr/settings?tab=attendance#production-attendance",
    );
    expect(q('[data-testid="production-pf-esi-elsewhere"] a')?.getAttribute("href")).toBe(
      "/hr/settings?tab=pf_esi#prod-pf-rules",
    );
    // every worker's payslip is a week: 6 shifts at ₹600 is an estimate of ₹14,400 (x4), whatever the pay category
    const pf = text('[data-testid="production-pf-esi-preview"]');
    expect(text('[data-testid="production-pf-esi-week"]')).toBe(
      "One week: 6 shifts = ₹3,600.00, estimate ₹14,400.00 (x4)rules tested on ₹14,400.00 a month",
    );
    expect(pf).toContain(
      "BiWeekly: 2 such weekseach week tested on ₹14,400.00; the payment adds up the 2 weeks' deductions",
    );
    expect(pf).toContain(
      "Monthly: 4 such weekseach week tested on ₹14,400.00; the payment adds up the 4 weeks' deductions",
    );
    expect(pf).not.toContain("(x2)");
    expect(pf).not.toContain("(x1)");
    expect(text('[data-testid="production-pf-esi-how"]')).toContain("switched ON in Employees - Co Emp");
    expect(pf).not.toContain("flat rates");
    // the production shifts, not the staff one
    expect(text('[data-testid="production-shift-table"]')).toContain("Production A");
    expect(text('[data-testid="production-shift-table"]')).not.toContain("Office");
    // nothing is set on the Overview
    expect(document.body.querySelector('[data-slot="input"], select')).toBeNull();
    expect(buttonNamed("Save Weekly settings")).toBeUndefined();
    // only the open cycle's rows and next period are asked for, and none while the Overview is open
    expect(requestsTo("/api/payroll/production?cycle=")).toHaveLength(0);
  });

  it("Weekly shows the live next period of the cycle, and no late controls (those are on Late Detection)", async () => {
    await open();
    await openSubTab("Weekly");
    expect(page!.text()).toContain("Weekly pay period");
    expect(page!.text()).not.toContain("Weekly late deductions");
    expect(q("#weekly-late-allowance-input")).toBeNull();
    expect(q('[data-testid="weekly-slab-table"]')).toBeNull();
    expect(buttonNamed("Use the shared rules again")).toBeUndefined();
    expect(q('[data-testid="weekly-late-pointer"] a')?.getAttribute("href")).toBe(
      "/hr/settings?tab=late_detection#weekly-late-allowance",
    );
    // the server's schedule of the saved rule (2026-12-03), never this page's own maths
    const preview = text('[data-testid="weekly-next-period-preview"]');
    expect(preview).toContain("With the saved settings. Nothing is finalized or paid on Weekly yet.");
    expect(preview).toContain("5 Oct – 11 Oct 2026 (7 days)");
    expect(preview).toContain("now (it has ended)");
    expect(preview).toContain("12 Oct – 18 Oct 2026, 19 Oct – 25 Oct 2026");
    expect(preview).toContain("2026-10-05 to 2026-10-11 (ended)");
    expect(requestsTo("/api/payroll/production/schedule?cycle=weekly")).toHaveLength(1);
    expect(requestsTo("/api/payroll/production/schedule/preview")).toHaveLength(0); // nothing typed: no preview asked
    expect(text('[data-testid="weekly-current"]')).toContain("Mon 12 Oct – Sun 18 Oct 2026");
    // only the open cycle's rows and next period are asked for
    expect(requestsTo("/api/payroll/production?cycle=weekly&limit=20")).toHaveLength(1);
    expect(requestsTo("/api/payroll/production?cycle=biweekly")).toHaveLength(0);
  });

  it("after a finalized period a new week start applies from the next day: the server's first period, confirmed before the save", async () => {
    await open({ frontier: "2026-10-04" });
    await openSubTab("Weekly");
    await choose("#weekly-week-start-input", "sunday");
    // the server's preview of the values typed: from Mon 5 Oct (the day after the last finalized day) to the end of the
    // first Sunday week starting on or after it
    expect(requestsTo("/api/payroll/production/schedule/preview?cycle=weekly&weekStart=sunday")).toHaveLength(1);
    const preview = text('[data-testid="weekly-next-period-preview"]');
    expect(preview).toContain("Worked out by the server from the values on screen");
    expect(preview).toContain("Mon 5 Oct 2026 (the day after the last finalized day, Sun 4 Oct 2026)");
    expect(preview).toContain("First period after the change5 Oct – 17 Oct 2026 (13 days)");
    expect(preview).toContain("Sunday weeks from 5 Oct 2026; Monday weeks before.");
    expect(text('[data-testid="weekly-next"]')).toContain("Mon 5 Oct – Sat 17 Oct 2026");
    await press("Save Weekly settings");
    expect(text('[data-testid="confirm-settings-save"]')).toContain("Save");
    expect(text('[role="alertdialog"]')).toContain("Monday -> Sunday");
    expect(text('[data-testid="weekly-confirm-server"]')).toContain(
      "First period after the change: 5 Oct – 17 Oct 2026 (13 days)",
    );
    expect(puts).toHaveLength(0);
    await press("Save");
    expect(puts).toEqual([{ prodCycles: { weekly: { weekStart: "sunday", anchorDate: null } } }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Weekly settings saved" }));
    // the server's next period for the cycle is asked again after the save
    expect(requestsTo("/api/payroll/production/next-period?cycle=weekly")).toHaveLength(2);
    expect(q('[data-testid="save-bar"]')?.dataset.dirty).toBe("false");
  });

  it("offers every weekday as the week start, and the Weekly save sends the one chosen", async () => {
    await open();
    await openSubTab("Weekly");
    const select = q("#weekly-week-start-input") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual([
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
      "sunday",
    ]);
    expect([...select.options].map((o) => o.textContent)).toContain("Wednesday (weeks run Wednesday to Tuesday)");

    await choose("#weekly-week-start-input", "wednesday");
    // nothing finalized yet: the new rule replaces the old one, and the server lists the drafts the new weeks replace
    const preview = text('[data-testid="weekly-next-period-preview"]');
    expect(preview).toContain("30 Sep – 6 Oct 2026 (7 days)");
    expect(preview).toContain("every Weekly period (nothing finalized or paid yet)");
    expect(text('[data-testid="weekly-preview-drafts"]')).toContain(
      "28 Sep – 4 Oct 2026 (7 days)2 payslips (1 inactive)",
    );
    await press("Save Weekly settings");
    expect(text('[data-testid="weekly-confirm-server"]')).toContain("28 Sep – 4 Oct 2026");
    await press("Save");
    expect(puts).toEqual([{ prodCycles: { weekly: { weekStart: "wednesday", anchorDate: null } } }]);
    await openSubTab("Overview");
    expect(text('[data-testid="production-cycle-summary-weekly"]')).toContain("Week runsWednesday → Tuesday");
  });

  it("Monthly has no first week yet: it says why, the server previews a typed first week's windows, and the save sends only it", async () => {
    await open();
    await openSubTab("Monthly");
    expect(page!.text()).toContain("Monthly pay windows");
    expect(text('[data-testid="monthly-first-start"]')).toContain("Not set");
    expect(text('[data-testid="monthly-first-start"]')).toContain(
      "Set the first week of Monthly in Settings -> Production Payroll -> Monthly.",
    );
    expect(text('[data-testid="monthly-windows-none"]')).toContain("Set the first week of Monthly");
    expect(text('[data-testid="monthly-first-week-preview"]')).toContain("No first week");
    expect(text('[data-testid="monthly-frontier"]')).toContain("No Monthly window is finalized yet");
    expect(input("#monthly-first-week-input").value).toBe("");
    // nothing is generated on Monthly: no week start of its own, no first period start, no Reset
    expect(q("#monthly-week-start-input")).toBeNull();
    expect(q("#monthly-first-period-input")).toBeNull();
    expect(buttonNamed("Reset")).toBeUndefined();
    expect(page!.text()).not.toContain("Next period to generate");

    await page!.type("#monthly-first-week-input", "2026-10-05");
    expect(requestsTo("/api/payroll/production/consolidated/schedule?cycle=monthly&firstWeek=2026-10-05")).toHaveLength(
      1,
    );
    expect(text('[data-testid="monthly-first-week-preview"]')).toContain(
      "Worked out by the server for the first week typed",
    );
    const lines = text('[data-testid="monthly-proposed-windows"]');
    expect(lines).toContain("7 Sep – 4 Oct 2026Ready to finalize");
    expect(lines).toContain("5 Oct – 1 Nov 2026Open · 0 of 4 weeks finalized on Weekly · next due");
    expect(lines).toContain("2 Nov – 29 Nov 2026Open · 0 of 4 weeks finalized on Weekly");
    // the window strip shows the typed first week's windows, oldest first, the one due next ringed
    const strip = [...document.body.querySelectorAll<HTMLElement>('[data-testid="monthly-windows"] li')];
    expect(strip.map((li) => `${li.dataset.state}${li.dataset.next === "true" ? "*" : ""}`)).toEqual([
      "ready",
      "ready",
      "open*",
      "open",
      "open",
    ]);
    expect(page!.text()).toContain("Windows with the first week typed (not saved yet)");

    await press("Save Monthly first week");
    expect(text('[role="alertdialog"]')).toContain("First week(none) -> Mon 5 Oct 2026");
    expect(text('[data-testid="monthly-confirm-first-week"]')).toContain("in 4-week steps from the first week");
    expect(text('[data-testid="monthly-confirm-first-week"]')).toContain(
      "Windows then: 10 Aug – 6 Sep 2026, 7 Sep – 4 Oct 2026, 5 Oct – 1 Nov 2026.",
    );
    expect(puts).toHaveLength(0);
    await confirm();
    expect(puts).toEqual([{ prodCycles: { monthly: { firstWeek: "2026-10-05" } } }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Monthly first week saved" }));
    // read again: the windows now come from the saved first week
    expect(text('[data-testid="monthly-first-start"]')).toContain("Mon 5 Oct 2026");
    expect(text('[data-testid="monthly-first-start"]')).toContain("Saved: every window is counted from it.");
    expect(input("#monthly-first-week-input").value).toBe("2026-10-05");
    expect(q('[data-testid="save-bar"]')?.dataset.dirty).toBe("false");
  });

  it("a first week the server refuses cannot be saved, and says why", async () => {
    await open();
    await openSubTab("BiWeekly");
    // on or before the last finalized BiWeekly window
    await page!.type("#biweekly-first-week-input", "2026-09-14");
    expect(text('[data-testid="biweekly-first-week-problem"]')).toContain(
      "BiWeekly windows up to Sun 20 Sep 2026 are finalized and never move",
    );
    expect(buttonNamed("Save BiWeekly first week")?.disabled).toBe(true);
    expect(text('[data-testid="save-bar"]')).toContain("are finalized and never move");
    // the strip keeps the saved windows while the typed date cannot be used
    expect(page!.text()).toContain("Windows around today");
    // not the first day of a weekly period
    await page!.type("#biweekly-first-week-input", "2026-10-07");
    expect(text('[data-testid="biweekly-first-week-problem"]')).toContain(
      "is not the first day of a weekly period: the weekly period holding it is 5 Oct – 11 Oct 2026",
    );
    expect(buttonNamed("Save BiWeekly first week")?.disabled).toBe(true);
    expect(puts).toHaveLength(0);
  });

  it("the BiWeekly save sends only its first week: never a week start, a first period start or a late value", async () => {
    await open();
    await openSubTab("BiWeekly");
    // BiWeekly has late rules of its own (1 free day, one slab) and an old first period start: both stay as they are
    expect(q("#biweekly-late-allowance-input")).toBeNull();
    await page!.type("#biweekly-first-week-input", "2026-10-05");
    expect(text('[data-testid="biweekly-proposed-windows"]')).toContain(
      "21 Sep – 4 Oct 2026Ready to finalize · next due",
    );
    await press("Save BiWeekly first week");
    expect(text('[role="alertdialog"]')).toContain("First weekMon 21 Sep 2026 (derived) -> Mon 5 Oct 2026");
    await confirm();
    expect(puts).toEqual([{ prodCycles: { biweekly: { firstWeek: "2026-10-05" } } }]);
    expect(stored.biweekly.firstWeek).toBe("2026-10-05");
    expect(stored.biweekly.weekStart).toBe("monday");
    expect(stored.biweekly.anchorDate).toBe("2026-09-21");
    expect(stored.biweekly.lateFreeAllowance).toBe(1);
    expect(stored.biweekly.lateSlabs).toEqual([{ fromLates: 1, deductionShifts: 0.5 }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "BiWeekly first week saved" }));
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Saved: every window is counted from it.");
  });

  it("a first week the server refuses on save is not kept, and the refusal is shown", async () => {
    await open();
    await openSubTab("BiWeekly");
    await page!.type("#biweekly-first-week-input", REFUSED_ON_SAVE);
    await press("Save BiWeekly first week");
    await confirm();
    expect(puts).toEqual([{ prodCycles: { biweekly: { firstWeek: REFUSED_ON_SAVE } } }]);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Failed to save the BiWeekly first week",
        description: REFUSED_TEXT,
        variant: "destructive",
      }),
    );
    expect(stored.biweekly.firstWeek).toBeUndefined();
    // the typed date stays on screen, not saved
    expect(input("#biweekly-first-week-input").value).toBe(REFUSED_ON_SAVE);
    expect(q('[data-testid="save-bar"]')?.dataset.dirty).toBe("true");
  });

  it("a saved first week says so, and Use the derived first week sends null after asking", async () => {
    await open({ stored: { ...STORED, biweekly: { ...STORED.biweekly, firstWeek: "2026-10-05" } } });
    await openSubTab("BiWeekly");
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Mon 5 Oct 2026");
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Saved: every window is counted from it.");
    expect(input("#biweekly-first-week-input").value).toBe("2026-10-05");
    expect(text('[data-testid="biweekly-first-week-hint"]')).toContain("Saved. Pick the first day of a Weekly week");
    expect(text('[data-testid="biweekly-first-week-preview"]')).toContain(
      "With the saved first week: Mon 5 Oct 2026 (saved).",
    );
    expect(text('[data-testid="biweekly-saved-windows"]')).toContain("5 Oct – 18 Oct 2026Open · 0 of 2 weeks");
    await press("Use the derived first week");
    expect(text('[role="alertdialog"]')).toContain("Use the derived BiWeekly first week?");
    expect(text('[role="alertdialog"]')).toContain(
      "First weekMon 5 Oct 2026 -> derived from the old first period start",
    );
    expect(puts).toHaveLength(0);
    await confirm();
    expect(puts).toEqual([{ prodCycles: { biweekly: { firstWeek: null } } }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "BiWeekly uses the derived first week" }));
    // back to the first week derived from the old first period start (Mon 21 Sep)
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Mon 21 Sep 2026");
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Derived from the old first period start");
    expect(buttonNamed("Use the derived first week")).toBeUndefined();
  });

  it("keeps a Weekly edit while Monthly's first week is saved, and says so on the pill row", async () => {
    await open();
    await openSubTab("Weekly");
    await choose("#weekly-week-start-input", "sunday");
    await openSubTab("Monthly");
    expect(page!.text()).toContain("Not saved yet: Weekly");
    await page!.type("#monthly-first-week-input", "2026-10-05");
    await press("Save Monthly first week");
    await confirm();
    expect(Object.keys(puts[0])).toEqual(["prodCycles"]);
    expect(Object.keys(puts[0].prodCycles as object)).toEqual(["monthly"]);
    expect(page!.text()).toContain("Not saved yet: Weekly");
    await openSubTab("Weekly");
    expect((q("#weekly-week-start-input") as HTMLSelectElement).value).toBe("sunday");
    expect(page!.text()).not.toContain("Not saved yet");
  });

  it("tells a branch login the pay periods are one company-wide schedule, which it sees but cannot change", async () => {
    // 2026-12-03: the server refuses a branch's week start / first period start / first week (company_wide_rule)
    await open({ saved: { companyWideRulesEditable: false } });
    const notice = text('[data-testid="settings-branch-notice"]');
    expect(notice).toContain("one schedule for the whole company");
    await openSubTab("Weekly");
    expect(text('[data-testid="weekly-company-wide"]')).toContain("only an administrator can change them");
    expect(input("#weekly-week-start-input").disabled).toBe(true);
    expect(input("#weekly-first-period-input").disabled).toBe(true);
    expect(text('[data-testid="weekly-next"]')).toContain("Mon 5 Oct – Sun 11 Oct 2026");
    await openSubTab("BiWeekly");
    expect(text('[data-testid="biweekly-company-wide"]')).toContain("only an administrator can change it");
    expect(input("#biweekly-first-week-input").disabled).toBe(true);
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Mon 21 Sep 2026");
  });

  it("shows BiWeekly as windows of the Weekly payroll: a derived first week, the frontier and the windows the server counts", async () => {
    await open();
    await openSubTab("BiWeekly");
    expect(page!.text()).toContain("BiWeekly pay windows");
    expect(text('[data-testid="biweekly-weekly-rules-line"]')).toContain(
      "BiWeekly pays 2 consecutive weeks of the Weekly payroll. Weeks, their start day and the late rules are the Weekly ones (Settings -> Production Payroll -> Weekly) and apply to every production worker.",
    );
    expect(q('[data-testid="biweekly-weekly-rules-line"] a')?.getAttribute("href")).toBe(
      "/hr/settings?tab=production_payroll#weekly-week-start",
    );
    expect(text('[data-testid="biweekly-length"]')).toContain("2 weeks (14 days)");
    expect(text('[data-testid="biweekly-week-runs"]')).toContain("Monday → Sunday");
    expect(text('[data-testid="biweekly-week-runs"]')).toContain("The Weekly weeks");
    // no first week saved yet: the one derived from the old first period start (Mon 21 Sep)
    expect(text('[data-testid="biweekly-first-start"]')).toContain("Mon 21 Sep 2026");
    expect(text('[data-testid="biweekly-first-start"]')).toContain(
      "Derived from the old first period start until one is saved.",
    );
    expect(input("#biweekly-first-week-input").value).toBe("2026-09-21");
    expect(text('[data-testid="biweekly-first-week-hint"]')).toContain(
      "Derived from the old first period start until you save one.",
    );
    expect(text('[data-testid="biweekly-first-week-preview"]')).toContain(
      "With the saved first week: Mon 21 Sep 2026 (derived from the old first period start, not saved yet).",
    );
    expect(buttonNamed("Use the derived first week")).toBeUndefined();
    expect(text('[data-testid="biweekly-factor"]')).toContain("× 4 a week's pay");
    expect(text('[data-testid="biweekly-frontier"]')).toContain(
      "The last finalized BiWeekly window ends Sun 20 Sep 2026",
    );
    // the windows around today as the server counts them, oldest first, the one due next ringed
    const strip = [...document.body.querySelectorAll<HTMLElement>('[data-testid="biweekly-windows"] li')];
    expect(strip.map((li) => `${li.dataset.state}${li.dataset.next === "true" ? "*" : ""}`)).toEqual([
      "paid",
      "ready*",
      "open",
      "open",
      "open",
    ]);
    expect(strip[1].textContent).toContain(
      "21 Sep – 4 Oct 2026Ready to finalizeNext due2 of 2 weeks finalized on Weekly",
    );
    expect(text('[data-testid="biweekly-saved-windows"]')).toContain("7 Sep – 20 Sep 2026Paid");
    // retired: no week start of its own, no first period start, no Reset, nothing generated here
    expect(q("#biweekly-week-start-input")).toBeNull();
    expect(q("#biweekly-first-period-input")).toBeNull();
    expect(text('[data-testid="biweekly-week-runs-line"]')).toBe("Week runs Monday → Sunday (the Weekly week)");
    expect(hrefsIn('[data-setting-id="biweekly-week-start"]')).toContain(
      "/hr/settings?tab=production_payroll#weekly-week-start",
    );
    expect(buttonNamed("Reset")).toBeUndefined();
    expect(q('[data-testid="biweekly-old-drafts"]')).toBeNull();
    expect(page!.text()).not.toMatch(/Next period to generate|Can be generated|Confirm/);
    expect(requestsTo("/api/payroll/production/next-period?cycle=biweekly")).toHaveLength(0);
    expect(requestsTo("/api/payroll/production/consolidated/schedule?cycle=biweekly")).toHaveLength(1);

    await openSubTab("Weekly");
    expect(text('[data-testid="weekly-first-start"]')).toContain("Not needed");
    expect(text('[data-testid="weekly-factor"]')).toContain("× 4");
    // the latest generated Weekly period comes first in the strip, then the next one to generate
    expect(
      [...document.body.querySelectorAll<HTMLElement>('[data-testid="weekly-strip"] li')].map((li) => li.dataset.tags),
    ).toEqual(["generated", "next", "today", "", ""]);
    // Weekly generates for every worker; only the Weekly category is paid on it
    expect(text('[data-testid="weekly-period-section"]')).toContain(
      "The Weekly page generates these weeks for every production worker, whatever their pay category; only workers in the Weekly category are paid on it",
    );
    expect(text('[data-testid="weekly-late-pointer"]')).toContain(
      "the Weekly late rules apply to every production worker, whatever their pay category",
    );
  });

  it("old per-cycle BiWeekly drafts can still be removed; Reset is gone", async () => {
    await open({ oldDrafts: true });
    await openSubTab("BiWeekly");
    expect(text('[data-testid="biweekly-old-drafts"]')).toContain(
      "Draft BiWeekly payroll generated per period before 4 Dec 2026",
    );
    expect(buttonNamed("Reset")).toBeUndefined();
    await press("See what goes");
    await page!.type("#biweekly-remove-reason", "old draft");
    await press("Remove 2 draft payslips");
    expect(posts).toEqual([
      {
        path: "remove",
        body: {
          cycle: "biweekly",
          periodStart: "2026-09-21",
          periodEnd: "2026-10-04",
          reason: "old draft",
          confirm: true,
        },
      },
    ]);
  });

  it("shows the schedule's history and frontier, and Reset lists the drafts it removes before it does anything", async () => {
    await open({ frontier: "2026-09-27" });
    await openSubTab("Weekly");
    expect(text('[data-testid="weekly-schedule-history"]')).toContain("Monday weeks.");
    expect(text('[data-testid="weekly-schedule-frontier"]')).toContain("Last finalized or paid day: Sun 27 Sep 2026.");
    await press("Reset");
    const dialog = text('[data-testid="weekly-reset-dialog"]');
    expect(dialog).toContain("applies from Mon 28 Sep 2026");
    expect(dialog).toContain("The next period becomes 5 Oct – 11 Oct 2026 (7 days).");
    expect(text('[data-testid="weekly-reset-drafts"]')).toContain(
      "28 Sep – 4 Oct 2026 (7 days)2 payslips (1 inactive) · net ₹7,000.00",
    );
    expect(posts).toHaveLength(0);
    await press("Reset and remove 2 draft payslips");
    expect(posts).toEqual([{ path: "reset", body: { cycle: "weekly", confirm: true } }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Weekly periods reset" }));
  });

  it("Remove generated payroll shows what goes and needs a reason", async () => {
    await open();
    await openSubTab("Weekly");
    await press("See what goes");
    const rows = text('[data-testid="weekly-remove-rows"]');
    expect(rows).toContain("Asha K W1₹3,500.00");
    expect(rows).toContain("Ravi M W2inactive₹3,500.00");
    expect(buttonNamed("Remove 2 draft payslips")?.disabled).toBe(true); // no reason yet
    await page!.type("#weekly-remove-reason", "generated too early");
    await press("Remove 2 draft payslips");
    expect(posts).toEqual([
      {
        path: "remove",
        body: {
          cycle: "weekly",
          periodStart: "2026-09-28",
          periodEnd: "2026-10-04",
          reason: "generated too early",
          confirm: true,
        },
      },
    ]);
  });

  it("view only: every field and every Save button is disabled", async () => {
    await open({ readOnly: true });
    await openSubTab("Weekly");
    expect(input("#weekly-week-start-input").disabled).toBe(true);
    expect(input("#weekly-first-period-input").disabled).toBe(true);
    expect(buttonNamed("Save Weekly settings")?.disabled).toBe(true);
    await openSubTab("BiWeekly");
    expect(input("#biweekly-first-week-input").disabled).toBe(true);
    expect(buttonNamed("Save BiWeekly first week")?.disabled).toBe(true);
    await openSubTab("Pay & Bonus");
    expect(input("#default-salary-per-shift-input").disabled).toBe(true);
    // the production bonus is not edited here any more, only pointed to
    expect(q("#prod-bonus-percent-input")).toBeNull();
    expect(buttonNamed("Save Pay & Bonus settings")?.disabled).toBe(true);
  });

  it("an address naming a setting opens the sub-tab that holds it", async () => {
    window.history.replaceState(null, "", "/hr/settings?tab=production_payroll#biweekly-first-period");
    await open();
    expect(tabNamed("BiWeekly")?.getAttribute("aria-selected")).toBe("true");
    // the BiWeekly first week (the old first-period id, so links to it keep working)
    expect(q('[data-setting-id="biweekly-first-period"]')).not.toBeNull();
    expect(q('[data-setting-id="biweekly-first-period"] h4')?.textContent).toBe("First week (BiWeekly)");
    expect(text('[data-testid="biweekly-first-week-preview"]')).toContain("21 Sep – 4 Oct 2026Ready to finalize");
    page!.unmount();
    window.history.replaceState(null, "", "/hr/settings?tab=production_payroll#default-salary-per-shift");
    await open();
    expect(tabNamed("Pay & Bonus")?.getAttribute("aria-selected")).toBe("true");
    expect(q('[data-setting-id="default-salary-per-shift"]')).not.toBeNull();
    page!.unmount();
    window.history.replaceState(null, "", "/hr/settings?tab=production_payroll#prod-assigned-shifts");
    await open();
    expect(tabNamed("Overview")?.getAttribute("aria-selected")).toBe("true");
    expect(q('[data-setting-id="prod-assigned-shifts"]')).not.toBeNull();
  });
});

describe("Settings -> Production Payroll -> Pay & Bonus", () => {
  it("shows the suggested rate, and points the production bonus to its own settings on the Bonus tab", async () => {
    await open();
    await openSubTab("Pay & Bonus");
    expect(page!.text()).toContain("Rate for new production employees");
    expect(page!.text()).toContain("Production statutory bonus");
    expect(page!.text()).toContain("Production bonus settings moved");
    expect(input("#default-salary-per-shift-input").value).toBe("300");
    // no bonus box and no financial-year control here: they are on Settings -> Bonus -> Production bonus settings
    for (const id of [
      "#prod-bonus-percent-input",
      "#prod-bonus-wage-ceiling-input",
      "#prod-bonus-eligibility-ceiling-input",
      "#fy-start-month-input",
    ]) {
      expect(q(id), id).toBeNull();
    }
    expect(q('[data-setting-id="prod-bonus-percent"]')).not.toBeNull();
    expect(q('[data-testid="production-bonus-moved-link"]')?.getAttribute("href")).toBe(
      "/hr/settings?tab=bonus#production-bonus-percent",
    );
    expect(buttonNamed("Save Pay & Bonus settings")?.disabled).toBe(true);
  });

  it("shows the suggested rate as a card with a line and an example, follows the box, and points to the bonus", async () => {
    await open();
    await openSubTab("Pay & Bonus");
    const card = (id: string) => text(`[data-testid="pay-bonus-glance-${id}"]`);
    expect(card("default-salary-per-shift")).toContain("₹300 a shift");
    expect(card("default-salary-per-shift")).toContain("Pre-fills Salary Per Shift on Add Employee");
    expect(card("default-salary-per-shift")).toContain("Example: 26 shifts at ₹300 = ₹7,800.00");
    expect(card("prod-bonus")).toContain("Own settings");
    expect(q('[data-testid="pay-bonus-glance-unsaved"]')).toBeNull();
    await page!.type("#default-salary-per-shift-input", "0");
    expect(card("default-salary-per-shift")).toContain("No suggestion");
    expect(q('[data-testid="pay-bonus-glance-unsaved"]')).not.toBeNull();
  });

  it("saves the suggested rate alone, sending that one key and no bonus value", async () => {
    await open();
    await openSubTab("Pay & Bonus");
    await page!.type("#default-salary-per-shift-input", "350");
    expect(text('[data-testid="save-bar"]')).toContain("You have changes that are not saved yet.");
    await press("Save Pay & Bonus settings");
    // no question: it moves no money
    expect(q('[role="alertdialog"]')).toBeNull();
    expect(puts).toEqual([{ defaultSalaryPerShift: 350 }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Pay & Bonus settings saved" }));
    expect(input("#default-salary-per-shift-input").value).toBe("350");
    expect(q('[data-testid="save-bar"]')?.dataset.dirty).toBe("false");
  });

  it("refuses a bad number and does not send anything until it is fixed", async () => {
    await open();
    await openSubTab("Pay & Bonus");
    await page!.type("#default-salary-per-shift-input", "300.505");
    expect(buttonNamed("Save Pay & Bonus settings")?.disabled).toBe(true);
    expect(text('[data-testid="production-pay-bonus"]')).toContain("Fix the values marked in red first.");
    expect(puts).toHaveLength(0);
  });

  it("a Pay & Bonus edit stays while a cycle is saved, and says so on the pill row", async () => {
    await open();
    await openSubTab("Pay & Bonus");
    await page!.type("#default-salary-per-shift-input", "325");
    await openSubTab("Monthly");
    expect(page!.text()).toContain("Not saved yet: Pay & Bonus");
    await page!.type("#monthly-first-week-input", "2026-10-05");
    await press("Save Monthly first week");
    await confirm();
    expect(Object.keys(puts[0])).toEqual(["prodCycles"]);
    await openSubTab("Pay & Bonus");
    expect(input("#default-salary-per-shift-input").value).toBe("325");
  });
});

describe("Settings -> Production Payroll: the search catalogue", () => {
  it("has a search entry for every setting it draws, with the same title and words", async () => {
    await open();
    const seen = new Map<string, HTMLElement>();
    for (const name of SUB_TABS) {
      await openSubTab(name);
      const ids = [...page!.container.querySelectorAll("[id]")].map((e) => e.id);
      expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
      for (const b of page!.container.querySelectorAll<HTMLElement>("[data-setting-id]")) {
        seen.set(b.dataset.settingId!, b);
        const meta = PRODUCTION_PAYROLL_SETTINGS.find((m) => m.id === b.dataset.settingId);
        expect(meta, b.dataset.settingId).toBeTruthy();
        expect(b.querySelector("h4")?.textContent?.trim(), meta!.id).toBe(meta!.title);
        expect(b.querySelector('[data-testid="setting-purpose"]')?.textContent?.trim(), meta!.id).toBe(meta!.purpose);
        expect(b.closest("section:not([data-setting-id])")?.querySelector("h3")?.textContent?.trim()).toBe(
          meta!.section,
        );
      }
    }
    expect([...seen.keys()].sort()).toEqual(PRODUCTION_PAYROLL_SETTINGS.map((m) => m.id).sort());
  });
});
