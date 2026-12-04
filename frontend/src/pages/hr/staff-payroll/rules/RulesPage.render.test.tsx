import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPLOYEE_RULES, makeRules } from "@/components/payroll/panels/rules/fixtures";
import { renderMdPage, type RenderedPage } from "@/pages/md/testing/renderMdPage";
import type {
  AutoGenerationConfig,
  AutoGenerationRun,
  AutoGenerationRunsPage,
  PayrollRulesResponse,
  PolicyGroup,
} from "@/lib/api-client/custom-hooks";
import { RulesPage } from "./RulesPage";

// jsdom render checks of Staff Payroll -> Payroll -> Rules with a fake server: the section list (no tabs), Automatic
// generation (what a Save sends, Run now behind a confirm that says what it does, the history and a run's details), who
// may change it, and the rule sections with their current values and the links to the Settings blocks that change them.

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

const ADMIN = { role: "hr", employeeId: null, name: "Meena", isSuperAdmin: true, permissions: {} };
const VIEWER = { role: "hr", employeeId: null, name: "Ravi", isSuperAdmin: false, permissions: { payroll: "view" } };

const MONTHS = [
  {
    month: 11,
    year: 2026,
    label: "November 2026",
    willGenerate: false,
    reason: "November 2026 payroll is confirmed: the automatic run leaves it alone.",
  },
  {
    month: 12,
    year: 2026,
    label: "December 2026",
    willGenerate: true,
    reason: "This month: worked out with the attendance recorded so far.",
  },
];

function config(over: Partial<AutoGenerationConfig> = {}): AutoGenerationConfig {
  return {
    enabled: false,
    runAt: "23:30",
    timezone: "Asia/Kolkata",
    updatedAt: null,
    updatedBy: null,
    lastRunAt: null,
    lastSuccessAt: null,
    nextRunAt: null,
    months: MONTHS,
    runNowMonths: MONTHS,
    running: false,
    lastRun: null,
    canEdit: true,
    ...over,
  };
}

const RUN: AutoGenerationRun = {
  id: 7,
  trigger: "schedule",
  triggerLabel: "Scheduled",
  status: "partial",
  startedAt: "2026-12-02T18:00:00Z",
  finishedAt: "2026-12-02T18:02:05Z",
  durationSeconds: 125,
  runBy: "Automatic payroll generation",
  months: [
    {
      month: 11,
      year: 2026,
      label: "November 2026",
      action: "generated",
      generated: 140,
      skipped: 1,
      reason: "Last month: worked out again on every run until November 2026 is confirmed.",
      skippedDetails: [
        {
          employeeId: 5,
          employeeCode: "2961",
          name: "Gokul K",
          reason: "No Salary Amount set on this employee's profile",
        },
      ],
    },
    {
      month: 12,
      year: 2026,
      label: "December 2026",
      action: "generated",
      generated: 141,
      skipped: 0,
      reason: "This month: worked out with the attendance recorded so far.",
      skippedDetails: [],
    },
  ],
  generated: 281,
  skipped: 1,
  message: "November 2026: 140 worked out, 1 skipped. December 2026: 141 worked out.",
  error: null,
};

const POLICIES: PolicyGroup[] = [
  {
    key: "eligibility",
    group: "Who is paid",
    items: [
      {
        key: "added_to_payroll",
        label: "Added to the payroll",
        value: "After Add to Payroll on New Joiners",
        detail: "A new staff employee is parked on New Joiners until HR presses Add to Payroll.",
        source: "settings",
        settingsPath: null,
        pagePath: null,
        pageLabel: null,
      },
    ],
  },
  {
    key: "advances",
    group: "Advances & loans",
    items: [
      {
        key: "salary_advance_limit",
        label: "Salary Advance: how much",
        value: "Up to 50% of the salary earned 1st-20th",
        detail: null,
        source: "settings",
        settingsPath: "/hr/settings?tab=settlement#sl-sa-amount",
        pagePath: null,
        pageLabel: null,
      },
    ],
  },
  {
    key: "pay_days",
    group: "Pay days & salary",
    items: [
      {
        key: "holidays",
        label: "Company holidays in December 2026",
        value: "1 paid holiday",
        detail: "Christmas (25 Dec).",
        source: "settings",
        settingsPath: null,
        pagePath: "/hr/leave?tab=holidays",
        pageLabel: "Open Holidays",
      },
    ],
  },
];

const RULES: PayrollRulesResponse = makeRules({
  settings: [
    {
      group: "Attendance & late detection",
      items: [
        {
          key: "late_free_allowance",
          label: "Free late marks a month",
          value: "3 free marks a month",
          detail: null,
          source: "settings",
          settingsPath: "/hr/settings?tab=late_detection#free-allowance",
        },
      ],
    },
  ],
  employees: EMPLOYEE_RULES,
  policies: POLICIES,
});

let page: RenderedPage | undefined;
let puts: Record<string, unknown>[];
let runNows: number;
let current: AutoGenerationConfig;
const url: Record<string, string> = {};
const setUrl = vi.fn();

beforeEach(() => {
  puts = [];
  runNows = 0;
  toast.mockClear();
  setUrl.mockClear();
  for (const k of Object.keys(url)) delete url[k];
});
afterEach(() => {
  page?.unmount();
  page = undefined;
});

async function open({
  saved = config(),
  runs = { items: [RUN], total: 1, page: 1, pageSize: 10 } as AutoGenerationRunsPage,
  me = ADMIN,
  section = "",
}: { saved?: AutoGenerationConfig; runs?: AutoGenerationRunsPage; me?: object; section?: string } = {}) {
  current = saved;
  if (section) url.rsec = section;
  page = await renderMdPage(
    () => <RulesPage month={12} year={2026} periodLabel="December 2026" status={undefined} url={url} setUrl={setUrl} />,
    {
      "/api/auth/me": me,
      "/api/payroll/auto-generation": (_params, init) => {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          puts.push(body);
          current = {
            ...current,
            ...body,
            nextRunAt: body.enabled === false ? null : "2026-12-04T16:30:00Z",
            updatedBy: "Meena",
            updatedAt: "2026-12-03T06:00:00Z",
          };
        }
        return current;
      },
      "/api/payroll/auto-generation/runs": runs,
      "/api/payroll/auto-generation/run-now": () => {
        runNows += 1;
        current = { ...current, running: false };
        return { ...RUN, id: 8, trigger: "manual", triggerLabel: "Run now", runBy: "Meena", status: "running" };
      },
      "/api/payroll/rules": RULES,
      "/api/pf-esi-settings": {
        scope: { branchId: null, branchName: null, isOverride: false },
        canEdit: true,
        staff: { pfRules: [], esiRules: [] },
        production: { pfRules: [], esiRules: [] },
        branches: [],
      },
    },
    { path: "/hr/payroll?view=rules" },
  );
  return page;
}

const q = <T extends Element = HTMLElement>(selector: string) =>
  page!.container.querySelector<T>(selector) ?? document.body.querySelector<T>(selector);
const byTestId = <T extends Element = HTMLElement>(id: string) => q<T>(`[data-testid="${id}"]`);

async function press(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
  await page!.settle();
}

describe("Staff Payroll Rules page", () => {
  it("lists its sections down the side (no row of tabs) and opens on Automatic generation", async () => {
    await open();
    const nav = byTestId("rules-nav")!;
    expect(nav.querySelector('[role="tab"]')).toBeNull();
    const labels = [...nav.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels[0]).toBe("Automatic generation");
    expect(labels).toEqual(
      expect.arrayContaining(["Who is paid", "Workflow", "Advances & loans", "PF, ESI & TDS", "Each employee"]),
    );
    expect(byTestId("rules-section-auto")).not.toBeNull();
    expect(byTestId("rules-nav-auto")!.getAttribute("aria-current")).toBe("true");
    await press(byTestId("rules-nav-advances"));
    expect(setUrl).toHaveBeenCalledWith({ rsec: "advances" });
  });

  it("saves the switch and the daily time, sending only what changed", async () => {
    await open();
    expect(byTestId("autogen-next-value")!.textContent).toBe("Switched off");
    const save = byTestId<HTMLButtonElement>("autogen-save")!;
    expect(save.disabled).toBe(true);
    await press(byTestId("autogen-enabled"));
    await page!.type('[data-testid="autogen-time"]', "22:15");
    expect(byTestId("autogen-time-12h")!.textContent).toBe("10:15 PM");
    expect(save.disabled).toBe(false);
    await press(save);
    expect(puts).toEqual([{ enabled: true, runAt: "22:15" }]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Automatic generation is on" }));
    expect(byTestId("autogen-updated-value")!.textContent).toBe("By Meena");
  });

  it("has a production cycles switch of its own and says what the next run does per cycle (2026-12-03)", async () => {
    const production = [
      {
        cycle: "weekly" as const,
        label: "Weekly",
        configured: true,
        reason: "",
        more: 0,
        periods: [
          {
            periodStart: "2026-11-30",
            periodEnd: "2026-12-07",
            label: "30 Nov – 7 Dec 2026",
            willGenerate: true,
            reason: "Ended: its draft payroll is worked out (again) with the attendance recorded.",
          },
        ],
      },
      {
        cycle: "monthly" as const,
        label: "Monthly",
        configured: true,
        reason: "Next period 30 Nov – 27 Dec 2026 has not ended: it is worked out from 28 Dec 2026.",
        more: 0,
        periods: [],
      },
    ];
    await open({ saved: config({ productionEnabled: false, production }) });
    expect(byTestId("autogen-production")!.textContent).toContain("Production cycles: switched off");
    expect(byTestId("autogen-production-weekly")!.textContent).toContain("30 Nov – 7 Dec 2026 · worked out");
    expect(byTestId("autogen-production-monthly")!.textContent).toContain("has not ended");
    await press(byTestId("autogen-production-enabled"));
    await press(byTestId("autogen-save"));
    // only the production switch is sent: the staff switch and the time stay as they are
    expect(puts).toEqual([{ productionEnabled: true }]);
    expect(byTestId("autogen-next-value")!.textContent).not.toBe("Switched off");
  });

  it("refuses a time that is not a time of day", async () => {
    await open();
    await page!.type('[data-testid="autogen-time"]', "");
    expect(byTestId<HTMLButtonElement>("autogen-save")!.disabled).toBe(true);
    expect(page!.text()).toContain("Pick a time of day");
  });

  it("shows what the next run will do per month", async () => {
    await open({ saved: config({ enabled: true, nextRunAt: "2026-12-03T18:00:00Z" }) });
    expect(byTestId("autogen-month-2026-11")!.getAttribute("data-will")).toBe("skip");
    expect(byTestId("autogen-month-2026-11")!.textContent).toContain("is confirmed");
    expect(byTestId("autogen-month-2026-12")!.getAttribute("data-will")).toBe("generate");
  });

  it("runs now only after a confirm that says what it does", async () => {
    await open();
    await press(byTestId("autogen-run-now"));
    const dialog = byTestId("autogen-confirm")!;
    expect(dialog.textContent).toContain("December 2026");
    expect(dialog.textContent).toContain("November 2026 is left alone");
    expect(dialog.textContent).toContain("Nothing is confirmed, finalized or marked paid");
    expect(runNows).toBe(0);
    await press(byTestId("autogen-confirm-run"));
    expect(runNows).toBe(1);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Automatic generation started" }));
  });

  it("lists the runs and opens one to its months and skipped employees", async () => {
    await open();
    const row = byTestId("autogen-run-7")!;
    expect(row.textContent).toContain("2 Dec 2026, 23:30");
    expect(row.textContent).toContain("Scheduled");
    expect(row.textContent).toContain("Nov 2026 140 worked out, 1 skipped");
    expect(byTestId("autogen-run-status-7")!.textContent).toBe("Done, some skipped");
    expect(byTestId("autogen-run-detail-7")).toBeNull();
    await press(byTestId("autogen-run-toggle-7"));
    const detail = byTestId("autogen-run-detail-7")!;
    expect(detail.textContent).toContain("Gokul K");
    expect(detail.textContent).toContain("2961");
    expect(detail.textContent).toContain("No Salary Amount");
  });

  it("is read only for a view-only login and when the server says the login may not change it", async () => {
    await open({ me: VIEWER });
    expect(byTestId("autogen-read-only")!.textContent).toContain("View only");
    expect(byTestId("autogen-save")).toBeNull();
    expect(byTestId("autogen-run-now")).toBeNull();
    expect(byTestId<HTMLButtonElement>("autogen-enabled")!.disabled).toBe(true);
    page!.unmount();
    page = undefined;
    await open({ saved: config({ canEdit: false }) });
    expect(byTestId("autogen-read-only")!.textContent).toContain("whole-company login");
    expect(byTestId("autogen-run-now")).toBeNull();
  });

  it("shows each rule's current value with a link to the Settings block that changes it", async () => {
    await open({ section: "advances" });
    const rule = byTestId("rule-salary_advance_limit")!;
    expect(rule.textContent).toContain("Up to 50% of the salary earned 1st-20th");
    const link = rule.querySelector<HTMLAnchorElement>('[data-testid="rule-link"]')!;
    expect(link.textContent).toContain("Change in Settings");
    expect(link.getAttribute("href")).toBe("/hr/settings?tab=settlement#sl-sa-amount");
  });

  it("links a rule that is not a setting to the page that manages it", async () => {
    await open({ section: "pay_days" });
    const link = byTestId("rule-holidays")!.querySelector('[data-testid="rule-link"]')!;
    expect(link.textContent).toContain("Open Holidays");
    expect(link.getAttribute("href")).toBe("/hr/leave?tab=holidays");
  });

  it("puts the Settings page's attendance rules under Attendance deductions", async () => {
    await open({ section: "attendance" });
    const link = byTestId("rule-late_free_allowance")!.querySelector('[data-testid="rule-link"]')!;
    expect(link.getAttribute("href")).toBe("/hr/settings?tab=late_detection#free-allowance");
  });

  it("opens the Hold and New Joiners pages from Who is paid", async () => {
    await open({ section: "eligibility" });
    expect(byTestId("rule-added_to_payroll")!.textContent).toContain("After Add to Payroll on New Joiners");
    await press(byTestId("rules-go-new-joiners"));
    expect(setUrl).toHaveBeenCalledWith({ view: "new_joiners" });
  });

  it("lists each employee's rules in the house table", async () => {
    await open({ section: "employees" });
    const table = byTestId("rules-employees-table")!;
    const heads = [...table.querySelectorAll("th")].map((th) => th.textContent);
    expect(heads).toEqual(["Employee", "Department", "Rules", "Problems"]);
    expect(table.querySelectorAll("th.uppercase").length).toBe(0);
    expect(byTestId("rules-employee-PC-S1")!.textContent).toContain("Asha Worker");
  });
});
